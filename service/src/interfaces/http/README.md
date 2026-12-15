# http/

**Purpose:** Express application bootstrap.

**May depend on:** interfaces/http/*, application/use-cases, composition.

**Must not depend on:** infrastructure directly.

**Contents:**
- `app.ts` — `createApp({corsOrigin, version, llmConfigured, authRequired?, logger, api?, edge?})`: request id, security headers, CORS limited to `CORS_ORIGIN`, request timeout, `express.json({ limit: "10kb" })`, `GET /health`, per-address rate limits on `/api` writes, the optional `api` router at `/api`, 404, error handler (Phase 2; `api` Phase 7; `edge` Phase 11S). It constructs nothing itself — the router is built in `composition/http-app.ts`
- `server.ts` — the local/container entry: `dotenv`, `getEnv()`, a logger that scrubs `secretValues`, `createHttpApp(env, logger, version)` (composition), `listen(API_PORT)` then `startup()`, and `SIGINT`/`SIGTERM` → `server.close()` + `container.shutdown()` so in-flight expansions finish. The Vercel entry (`service/api/index.ts`, Phase 14) exports the same app without listening

**Design notes:**
- The container is lazy: `createApp` must be reachable even when the LLM is unconfigured, because answering **503** is the API's job in that state (docs/conflicts.md C64).
