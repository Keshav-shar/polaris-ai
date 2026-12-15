# api/

**Purpose:** The Vercel function entry (Phase 14). `index.ts` default-exports the Express app built by
`src/composition/serverless-app.ts`; `../vercel.json` rewrites every path to it. Nothing else lives here.

**May depend on:** `src/composition/` (it is an entry point, like `scripts/` and `src/interfaces/http/server.ts`).

**Must not depend on:** Anything below `src/composition/` directly.

**Design notes:**
- Production only runs `QUEUE_MODE=sqs` with Supabase: a frozen serverless instance would lose in-process builds, and the
  Lambdas write the tree to Postgres. Any other env answers 503 `service_misconfigured`, naming the variables.
- The startup check (schema probe) runs once per cold start, never per request.
- Env: `service/.env.vercel.example`. Steps: `docs/deployment.md` → "Vercel".
