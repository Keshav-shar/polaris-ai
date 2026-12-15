import { Router, type Express } from "express";
import type { Env } from "../config/env";
import { StorageNotReadyError } from "../domain/errors/storage-not-ready.error";
import { createApp } from "../interfaces/http/app";
import { createAuthMiddleware } from "../interfaces/http/middleware/auth.middleware";
import { createNodesRouter } from "../interfaces/http/routes/nodes.routes";
import { createKeysRouter } from "../interfaces/http/routes/keys.routes";
import { createMcpRouter } from "../interfaces/mcp/mcp.routes";
import { createRunsRouter } from "../interfaces/http/routes/runs.routes";
import { createTreesRouter } from "../interfaces/http/routes/trees.routes";
import type { Logger } from "../shared/logger";
import { type ApiContainer, createContainer } from "./container";

export type HttpApp = {
  app: Express;
  container: ApiContainer;
  // The startup checks (schema probe, then halting runs a restart interrupted). Never throws: an unreachable or
  // unmigrated database must not keep /health from answering; it is reported once, with the command that fixes it.
  startup(): Promise<void>;
};

// The Express app with its full wiring, shared by the local server (server.ts, which adds listen + signals) and the
// Vercel function (service/api/index.ts, which only exports it) - Phase 14. Constructs nothing at import time.
export function createHttpApp(env: Env, logger: Logger, version: string): HttpApp {
  const container = createContainer(env, logger);
  const api = Router();
  // Before every router: establishes who is calling; each use-case decides what they may do (C105).
  api.use(createAuthMiddleware(container.authVerifier));
  api.use("/trees", createTreesRouter(container));
  api.use("/runs", createRunsRouter(container));
  api.use("/nodes", createNodesRouter(container));
  api.use("/keys", createKeysRouter(container));

  // /mcp (C157): the only place a personal API key is accepted; every tool acts as the key's owner.
  const mcp = Router();
  mcp.use(createAuthMiddleware(container.authVerifier, { apiKeys: container.resolveApiKey }));
  mcp.use(createMcpRouter(container, { uiOrigin: env.CORS_ORIGIN, version, logger }));

  const app = createApp({
    corsOrigin: env.CORS_ORIGIN,
    version,
    llmConfigured: container.llmConfigured,
    authRequired: container.authRequired,
    logger,
    api,
    mcp,
    edge: {
      trustProxy: env.TRUST_PROXY,
      treesPerMinute: env.RATE_LIMIT_TREES_PER_MIN,
      writesPerMinute: env.RATE_LIMIT_WRITES_PER_MIN,
      mcpPerMinute: env.RATE_LIMIT_MCP_PER_MIN,
    },
  });

  // The recovery runs whatever the schema check says: a schema missing only the newest tables still has `runs`, and an
  // interrupted run left `constructing` would block MAX_CONCURRENT_RUNS (C143).
  const recover = (): Promise<void> =>
    container
      .recoverInterruptedRuns()
      .then((halted) => {
        if (halted > 0) logger.warn("halted runs interrupted by the last restart", { halted });
      })
      .catch((err: unknown) => logger.error("could not halt interrupted runs at startup", { err }));
  const startup = (): Promise<void> =>
    container
      .checkStorage()
      .catch((err: unknown) => {
        if (err instanceof StorageNotReadyError) {
          logger.error("Supabase is configured but part of its schema is missing: requests that touch it answer 503", {
            fix: "npm --prefix service run db:push (after `npx supabase link --project-ref <ref>` once)",
            detail: err.detail,
          });
          return;
        }
        logger.error("could not check the database at startup", { err });
      })
      .then(recover);

  return { app, container, startup };
}
