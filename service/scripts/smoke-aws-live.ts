// Deploy smoke against REAL AWS (docs/setup.md step 12, C155). Kickoff goes through the real kickoff path
// (QUEUE_MODE=sqs: SQS send + DynamoDB markBoosted rights only) as a real learner, the Lambdas build the map, and this
// script polls the tree from Postgres until the run finishes. No secret is printed.
//
// Needs in service/.env: SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (the Lambdas write there) and, to test the kickoff
// user's least-privilege policy, the polaris-kickoff key as AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY. Without that
// key the AWS SDK falls back to your own login, which proves the pipeline but not the kickoff policy - the script
// says which it used.
// Run: npm run smoke:aws-live -- <account-id> ["prompt"] [maxDepth=1] [--user <uuid>] [--region <region>]
// Region: --region, else AWS_REGION / AWS_DEFAULT_REGION, else the AWS CLI's configured region (scripts/aws-region.ts).
import "dotenv/config";
import { createContainer } from "../src/composition/container";
import { parseEnv, supabaseEnv } from "../src/config/env";
import { createSupabaseServiceClient } from "../src/infrastructure/postgres/supabase.client";
import { createLogger } from "../src/shared/logger";
import { secretValues } from "../src/composition/secrets";
import { regionFromArgs } from "./aws-region";

const TIMEOUT_MS = 15 * 60_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const valueOf = (name: string): string | undefined => {
    const at = args.indexOf(name);
    return at === -1 ? undefined : args[at + 1];
  };
  const explicitUser = valueOf("--user");
  const flagged = new Set(["--user", "--region"].flatMap((name) => {
    const at = args.indexOf(name);
    return at === -1 ? [] : [at, at + 1];
  }));
  const positional = args.filter((_, i) => !flagged.has(i));
  const REGION = regionFromArgs(args);
  const [account, prompt = "Photosynthesis", depthArg = "1"] = positional;
  if (account === undefined || !/^\d{12}$/.test(account)) throw new Error("usage: smoke:aws-live -- <12-digit account id> [prompt] [maxDepth]");
  const queue = (name: string): string => `https://sqs.${REGION}.amazonaws.com/${account}/${name}`;

  const usingKickoffKey = (process.env.AWS_ACCESS_KEY_ID ?? "") !== "";
  const env = parseEnv({
    ...process.env,
    QUEUE_MODE: "sqs",
    AWS_REGION: REGION,
    NODES_TABLE_NAME: "PolarisNodes",
    NODE_EXPAND_QUEUE_URL: queue("polaris-node-expand"),
    ARTICLE_WRITE_QUEUE_URL: queue("polaris-article-write"),
    ARTICLE_PRIORITY_QUEUE_URL: queue("polaris-article-write-priority"),
    INSIGHT_QUEUE_URL: queue("polaris-insight-refresh"),
    LOG_LEVEL: "warn",
  });
  const supabase = supabaseEnv(env);
  if (supabase === undefined) throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required: the Lambdas write to Postgres");
  const logger = createLogger({ level: "warn", secrets: secretValues(env) });
  console.log(`credentials: ${usingKickoffKey ? "polaris-kickoff key from service/.env" : "your own AWS login (kickoff policy NOT exercised)"}`);

  // The learner the run belongs to: --user, else the newest profile (a build needs an owner when auth is on).
  let userId = explicitUser;
  if (userId === undefined) {
    const result = await createSupabaseServiceClient(supabase).from("profiles").select("id").order("created_at", { ascending: false }).limit(1);
    if (result.error !== null || result.data === null || result.data.length === 0) throw new Error("no profile found; sign in once in the UI, or pass --user <uuid>");
    userId = String((result.data[0] as { id: unknown }).id);
  }
  const caller = { userId };

  const container = createContainer(env, logger);
  await container.checkStorage();
  const started = Date.now();
  const { runId } = await container.startTreeBuild().execute(prompt, { maxDepth: Number(depthArg), caller });
  console.log(`run ${runId} started (maxDepth ${depthArg}); polling Postgres every 10 s`);

  let last = "";
  while (Date.now() - started < TIMEOUT_MS) {
    await sleep(10_000);
    const tree = await container.getTree().execute(runId, caller);
    const line = `${Math.round((Date.now() - started) / 1000)}s ${tree.run.status} nodes ${tree.stats.nodesDone}/${tree.stats.nodesFailed} failed, lessons ${tree.stats.articlesDone}/${tree.stats.articlesFailed} failed`;
    if (line.replace(/^\d+s /, "") !== last) console.log(line);
    last = line.replace(/^\d+s /, "");
    if (["done", "failed", "halted"].includes(tree.run.status)) {
      if (tree.run.haltReason !== undefined) console.log(`halt reason: ${tree.run.haltReason}`);
      const walk = (node: NonNullable<typeof tree.tree>, depth: number): void => {
        console.log(`${"  ".repeat(depth)}- ${node.topic} [${node.status}${node.articleStatus === undefined ? "" : `, lesson ${node.articleStatus}`}]${node.articleFailureReason === undefined ? "" : ` ${node.articleFailureReason}`}`);
        for (const child of node.children) walk(child, depth + 1);
      };
      if (tree.tree !== null) walk(tree.tree, 0);
      process.exit(tree.run.status === "done" ? 0 : 1);
    }
  }
  console.log("timed out after 15 min");
  process.exit(1);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? `${error.name}: ${error.message}` : String(error));
  process.exit(1);
});
