import dotenv from "dotenv";
import { createHttpApp } from "../../composition/http-app";
import { secretValues } from "../../composition/secrets";
import { getEnv } from "../../config/env";
import { createLogger } from "../../shared/logger";

// The local / container entry point: the same app the Vercel function exports (service/api/index.ts), plus listen()
// and graceful shutdown. Wiring lives in composition/http-app.ts.
dotenv.config({ quiet: true });

const env = getEnv();
const logger = createLogger({ level: env.LOG_LEVEL, secrets: secretValues(env) });
const { app, container, startup } = createHttpApp(env, logger, process.env.npm_package_version ?? "0.0.0");

const server = app.listen(env.API_PORT, () => {
  // Configuration flags only; key values are never logged.
  logger.info("Polaris API listening", {
    url: `http://localhost:${env.API_PORT}`,
    corsOrigin: env.CORS_ORIGIN,
    llmConfigured: container.llmConfigured,
    queueMode: env.QUEUE_MODE,
    storage: container.authRequired ? "postgres" : "memory",
    authRequired: container.authRequired,
  });
  if (!container.authRequired) {
    logger.warn("auth is OFF: SUPABASE_URL is not set, so runs are in memory and anyone can build", {
      note: "fine for a local run; never deploy like this (docs/setup.md item 6)",
    });
  }
  // Not awaited before listen: an unreachable database must not keep /health from answering.
  void startup();
});

// The worker holds the run in memory, so a restart loses it either way; stopping it still lets in-flight
// expansions finish and land in the tree instead of being cut mid-call.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    logger.info("shutting down", { signal });
    server.close(() => {
      void container.shutdown().then(() => process.exit(0));
    });
  });
}
