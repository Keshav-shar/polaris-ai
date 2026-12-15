# routes/

**Purpose:** One router per resource. Handlers stay a few lines long.

**May depend on:** application/use-cases, domain/schemas, interfaces/http/middleware.

**Must not depend on:** Repositories, queues or agents.

**Contents:**
- `trees.routes.ts` — `createTreesRouter({ startTreeBuild(), getTree() })`, mounted at `/api/trees` (Phase 7):
  - `POST /` — body `TreeRequestBody` (`prompt`, optional `maxDepth`) → **202** `StartTreeResponse`. Kickoff only: it sends the root message and returns, so the build never runs inside the request
  - `GET /:runId` — uuid-validated → **200** `TreeResponse` (run status + every known node with its real status + stats; articles from Phase 10)
- `nodes.routes.ts` — `createNodesRouter({ getNode(), boostArticle() })`, mounted at `/api/nodes` (Phase 10; `POST /:nodeId/boost` → 202 `BoostResponse` since 10.10, C128 - no body, no LLM call; auth as the run since Phase 12, the per-IP writes bucket since 11S):
  - `GET /:nodeId` — uuid-validated → **200** `NodeResponse` (the node, its parent, its children, its article and its 3 questions in ONE call). `article: null` = not yet written, `articleFailureReason` = written and lost (C90), `quiz: null` = no credible evidence to cite (C80). There is no `/quiz` route: C74 bundled the questions into the writer's own call, so nothing is generated on demand
- `runs.routes.ts` — `createRunsRouter({ listRuns() })`, mounted at `/api/runs` (Phase 9): `GET /` with an optional `limit` (1..`RUNS_LIST_LIMIT`) → the recent runs the Codex lists, newest first

**Design notes:**
- The read routes never touch AWS: they read the repositories (Postgres from Phase 12).
- Deps are **accessor functions**, not use-case instances: `composition/container.ts` builds the stack on first use, so an unconfigured LLM surfaces as a 503 per request instead of a dead process, and `startTreeBuild()` also restarts a halted worker (docs/conflicts.md C64, C55).
- Express 5 forwards a rejected handler promise to the error middleware, so handlers need no try/catch.
- 202, never 201: the tree does not exist when the response is sent.

**Phase 12:** every handler passes `readCaller(res)` to its use-case. `PATCH /api/trees/:runId { visibility }` (owner
only) is new; `GET /api/runs` reads `scope`. Each handler states its auth and limits in a comment.

**Phase C (C106, C138):** `nodes.routes.ts` adds `POST /:nodeId/quiz-attempts` (strict `QuizAttemptBody`, anyone who
may read the node), `PUT /:nodeId/progress` and `PUT /:nodeId/feedback` (signed in; strict bodies, so free text is a
400). Auth and rate limit are stated above each handler; none makes an LLM call.

**Phase 10.11 / 11S (2026-11-10):** `trees.routes.ts` adds `GET /estimate` (before `/:runId`; deps gain `estimateBuild()`)
and `?since=` on `GET /:runId` (`validateQuery(TreeQuery)`). `GET /api/trees/:runId` and `GET /api/nodes/:nodeId` answer
through `sendRevalidating` (ETag + 304, `Cache-Control: private, no-cache`). Rate limits sit in `app.ts` in front of the
routers, not in the route files.

**C156 (2026-12-02):** `keys.routes.ts` - `createKeysRouter({ manageApiKeys() })` at `/api/keys`: `POST` (201, the only
response carrying a key's plaintext, `Cache-Control: no-store`), `GET` (active keys, no secrets), `DELETE /:keyId` (204;
404 when not the caller's). Signed-in learners only; an API key is refused on `/api`.
