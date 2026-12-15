// Turns a filled-in `.env.lambda` (from service/.env.lambda.example) into the JSON `aws lambda create-function
// --environment file://...` takes (C148). Pure: scripts/write-lambda-env.ts does the file I/O.
//
// What it refuses, so a mistake fails here rather than on AWS: a SECRET as plain Lambda env (secrets are SSM
// SecureStrings, C108), a name AWS reserves (`AWS_*`, `LAMBDA_*`, `_*` - Lambda rejects or overrides them), a name the
// service does not read (a typo would be silently ignored at runtime), a missing required name, and any value the
// service's own schema rejects (parseEnv, the same check a cold start runs).
import { ENV_NAMES, parseEnv } from "../src/config/env";
import { SECRET_ENV_NAMES } from "../src/composition/secrets";

// What every Polaris Lambda needs to start (aws-retrofit.md, env table): the build path, the permanent store, the
// secrets' location and the LLM endpoint. Secrets themselves come from SSM.
export const LAMBDA_REQUIRED = [
  "QUEUE_MODE",
  "SSM_PARAMETER_PREFIX",
  "SUPABASE_URL",
  "NODES_TABLE_NAME",
  "NODE_EXPAND_QUEUE_URL",
  "ARTICLE_WRITE_QUEUE_URL",
  "ARTICLE_PRIORITY_QUEUE_URL",
  "INSIGHT_QUEUE_URL",
  "LLM_BASE_URL",
  "LLM_MODEL",
] as const;

const RESERVED = /^(AWS_|LAMBDA_|_)/;
const SECRET_NAMES: ReadonlySet<string> = new Set(SECRET_ENV_NAMES);
const KNOWN: ReadonlySet<string> = new Set(ENV_NAMES);

export class LambdaEnvError extends Error {
  override readonly name = "LambdaEnvError";
}

export function lambdaEnvironment(source: Record<string, string>): { Variables: Record<string, string> } {
  const variables = Object.fromEntries(Object.entries(source).filter(([, value]) => value.trim() !== ""));
  const problems: string[] = [];
  for (const name of Object.keys(variables)) {
    if (SECRET_NAMES.has(name)) problems.push(`${name} is a secret: store it as the SSM SecureString /polaris/${name} instead`);
    else if (RESERVED.test(name)) problems.push(`${name} is reserved by AWS Lambda (the runtime provides AWS_REGION itself)`);
    else if (!KNOWN.has(name)) problems.push(`${name} is not a variable the service reads (typo?)`);
  }
  for (const name of LAMBDA_REQUIRED) {
    if (variables[name] === undefined) problems.push(`${name} is required`);
  }
  if (variables.QUEUE_MODE !== undefined && variables.QUEUE_MODE !== "sqs") problems.push("QUEUE_MODE must be sqs on Lambda");
  if (problems.length > 0) throw new LambdaEnvError(`Lambda env is not ready:\n  ${problems.join("\n  ")}`);

  // The schema's own value checks. AWS_REGION is the one value the runtime adds, so it is supplied for the check only.
  // Keys the search providers need are in SSM, so a keyed provider is checked with a placeholder key.
  const placeholders = Object.fromEntries(SECRET_ENV_NAMES.map((name) => [name, "ssm-placeholder"]));
  try {
    parseEnv({ ...placeholders, ...variables, AWS_REGION: "us-east-1" });
  } catch (error) {
    throw new LambdaEnvError(error instanceof Error ? error.message : String(error));
  }
  return { Variables: variables };
}

// The variables a Lambda reads that a working local service/.env already holds (none of them secret). Everything else
// in that file is local-only (API_PORT, CORS_ORIGIN, rate limits, worker concurrency) or a secret (SSM only).
export const LAMBDA_PASSTHROUGH = [
  "LLM_BASE_URL",
  "LLM_MODEL",
  "LLM_MODELS",
  "LLM_WRITER_MODELS",
  "LLM_MODEL_ROTATION",
  "LLM_DAILY_REQUEST_BUDGET",
  "LLM_JSON_MODE",
  "LLM_MAX_CONCURRENCY",
  "LLM_TEMPERATURE",
  "LLM_SEED_MODE",
  "SEARCH_PROVIDERS",
  "SEARCH_USER_AGENT",
  "SEARCH_CONTACT_EMAIL",
  "SUPABASE_URL",
  "MAX_NODES_PER_RUN",
  "LOG_LEVEL",
] as const;

const QUEUE_NAMES = {
  NODE_EXPAND_QUEUE_URL: "polaris-node-expand",
  ARTICLE_WRITE_QUEUE_URL: "polaris-article-write",
  ARTICLE_PRIORITY_QUEUE_URL: "polaris-article-write-priority",
  INSIGHT_QUEUE_URL: "polaris-insight-refresh",
} as const;

// The Lambda env built from a local service/.env plus the account and region the kit created the queues in (C148):
// the non-secret passthrough, then the build-path values computed from the fixed resource names in docs/setup.md.
// The result goes through lambdaEnvironment, so the same refusals apply.
export function lambdaEnvFromDotenv(
  local: Record<string, string>,
  target: { region: string; account: string },
): { Variables: Record<string, string> } {
  if (!/^[a-z]{2}(-[a-z]+)+-\d$/.test(target.region)) throw new LambdaEnvError(`not an AWS region: ${target.region}`);
  if (!/^\d{12}$/.test(target.account)) throw new LambdaEnvError("the account id must be 12 digits");
  const picked = Object.fromEntries(LAMBDA_PASSTHROUGH.flatMap((name) => (local[name] ? [[name, local[name]]] : [])));
  const queues = Object.fromEntries(
    Object.entries(QUEUE_NAMES).map(([name, queue]) => [name, `https://sqs.${target.region}.amazonaws.com/${target.account}/${queue}`]),
  );
  return lambdaEnvironment({ ...picked, ...queues, QUEUE_MODE: "sqs", SSM_PARAMETER_PREFIX: "/polaris", NODES_TABLE_NAME: "PolarisNodes" });
}
