import cors from "cors";
import express, { type Express, type Request, type Router } from "express";
import { HTTP_EDGE, MCP } from "../../config/constants";
import type { HealthResponse } from "../../domain/schemas/api.schema";
import type { Logger } from "../../shared/logger";
import { createErrorHandler, notFoundHandler } from "./middleware/error-handler.middleware";
import { createRateLimit } from "./middleware/rate-limit.middleware";
import { createRequestId } from "./middleware/request-id.middleware";
import { createRequestTimeout } from "./middleware/request-timeout.middleware";
import { createSecurityHeaders } from "./middleware/security-headers.middleware";

export type EdgeOptions = {
  // Proxy hops whose X-Forwarded-For is trusted (TRUST_PROXY). 0 = none; also turns HSTS on when above 0.
  trustProxy: number;
  treesPerMinute: number;
  writesPerMinute: number;
  mcpPerMinute: number;
  requestTimeoutMs: number;
  // Injected for the rate limiter, so tests control refill without waiting.
  now: () => number;
};

export type AppOptions = {
  corsOrigin: string;
  version: string;
  llmConfigured: boolean;
  // Whether building needs sign-in (Supabase configured, C105). Reported on /health so the UI can ask for it.
  authRequired?: boolean;
  logger: Logger;
  // Mounted at /api. Built in composition/ and passed in, so createApp itself still constructs nothing.
  // Optional: /health must answer even on a process with no API wiring at all.
  api?: Router;
  // Mounted at /mcp with its own per-address bucket (C157). Built in composition with its own auth (API keys).
  mcp?: Router;
  // Phase 11S edge controls; every field defaults from HTTP_EDGE.
  edge?: Partial<EdgeOptions>;
};

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const isTreeKickoff = (req: Request): boolean => req.method === "POST" && req.path.replace(/\/+$/, "") === "/trees";

// Exported separately from listen() so tests can start it on an ephemeral port, and so the Vercel entry
// (service/api/index.ts) can export it without listening.
export function createApp({ corsOrigin, version, llmConfigured, authRequired = false, logger, api, mcp, edge = {} }: AppOptions): Express {
  const {
    trustProxy = 0,
    treesPerMinute = HTTP_EDGE.TREES_PER_MINUTE,
    writesPerMinute = HTTP_EDGE.WRITES_PER_MINUTE,
    mcpPerMinute = MCP.CALLS_PER_MINUTE,
    requestTimeoutMs = HTTP_EDGE.REQUEST_TIMEOUT_MS,
    now = Date.now,
  } = edge;
  const app = express();
  app.disable("x-powered-by");
  // The polled reads send their own validator (conditional.middleware.ts); Express's would be ignored by its own
  // freshness check whenever the request says `Cache-Control: no-cache`, as every revalidating poll does.
  app.set("etag", false);
  if (trustProxy > 0) app.set("trust proxy", trustProxy);
  const errorHandler = createErrorHandler(logger);

  app.use(createRequestId());
  app.use(createSecurityHeaders({ hsts: trustProxy > 0 }));
  // A function origin sends the CORS header only to the allowed origin; a plain string would send it to everyone.
  // Before the limits, so a browser can read a 429 and show it.
  app.use(cors({ origin: (origin, callback) => callback(null, origin === corsOrigin), exposedHeaders: ["Retry-After", "x-request-id"] }));
  app.use(createRequestTimeout({ timeoutMs: requestTimeoutMs, onTimeout: errorHandler }));
  app.use(express.json({ limit: "10kb" }));

  app.get("/health", (_req, res) => {
    const body: HealthResponse = { status: "ok", service: "polaris-service", version, llmConfigured, authRequired };
    res.json(body);
  });

  if (api !== undefined) {
    // Per-address buckets, before auth so a flood costs no token check (11S). Reads are not limited: a building map
    // polls every 2 s, and every read is bounded by Zod params and one indexed query.
    const limits = { maxKeys: HTTP_EDGE.RATE_LIMIT_MAX_KEYS, now };
    const trees = createRateLimit({ perMinute: treesPerMinute, ...limits });
    const writes = createRateLimit({ perMinute: writesPerMinute, ...limits });
    app.use("/api", (req, res, next) => {
      if (READ_METHODS.has(req.method)) next();
      else if (isTreeKickoff(req)) trees(req, res, next);
      else writes(req, res, next);
    });
    app.use("/api", api);
  }

  if (mcp !== undefined) {
    app.use("/mcp", createRateLimit({ perMinute: mcpPerMinute, maxKeys: HTTP_EDGE.RATE_LIMIT_MAX_KEYS, now }), mcp);
  }

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
