import express, { type Express } from "express";
import { EnvError, parseEnv, type Env } from "../config/env";
import { misconfiguredHandler } from "../interfaces/http/middleware/misconfigured.middleware";
import { createLogger, type Logger } from "../shared/logger";
import { createHttpApp } from "./http-app";
import { secretValues } from "./secrets";

// The Express app as a Vercel function (Phase 14, service/api/index.ts). A serverless instance lives for minutes and
// is frozen between requests, so the in-process workers of QUEUE_MODE=memory would lose every build they held: here
// the build path MUST be SQS + Lambda, and the stores MUST be Postgres - the Lambdas write there, and an in-memory
// read model would never see a single node. Both are refused rather than silently run.
export function serverlessEnvProblem(env: Env): string | undefined {
  if (env.QUEUE_MODE !== "sqs") {
    return "QUEUE_MODE must be sqs on Vercel: in-process workers die with the function instance (service/.env.vercel.example)";
  }
  if (env.SUPABASE_URL === undefined) {
    return "SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required on Vercel: the Lambdas write the tree to Postgres";
  }
  return undefined;
}

function misconfiguredApp(message: string): Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(misconfiguredHandler(message));
  return app;
}

export function createServerlessApp(
  source: Record<string, string | undefined>,
  version: string,
  // `startup: false` skips the cold-start schema probe (a network read) - for tests only.
  options: { logger?: Logger; startup?: boolean } = {},
): Express {
  let env: Env;
  try {
    env = parseEnv(source);
  } catch (error) {
    const message = error instanceof EnvError ? error.message : "invalid environment configuration";
    (options.logger ?? createLogger()).error("Polaris API misconfigured", { detail: message });
    return misconfiguredApp(message);
  }
  const logger = options.logger ?? createLogger({ level: env.LOG_LEVEL, secrets: secretValues(env) });
  const problem = serverlessEnvProblem(env);
  if (problem !== undefined) {
    logger.error("Polaris API misconfigured", { detail: problem });
    return misconfiguredApp(problem);
  }
  const { app, startup } = createHttpApp(env, logger, version);
  // Once per instance (cold start), not per request, and never awaited: /health must answer either way.
  if (options.startup !== false) void startup();
  return app;
}
