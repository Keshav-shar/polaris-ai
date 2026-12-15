# .github/

**Purpose:** GitHub automation (Phase 11S / 14).

**Contents:**
- `workflows/ci.yml` - on every push to `main` and every PR: the service job (`npm ci`, typecheck, unit tests,
  `build:lambdas`, `npm audit --audit-level=high`), the UI job (typecheck via `next typegen`, `npm test`, `next build`
  with placeholder public env, `npm audit`) and gitleaks over the whole history. `docs:check` is not here: `docs/` is
  gitignored (C150).
- `workflows/keep-alive.yml` - weekly read of `GET /api/runs?scope=public&limit=1` against the `POLARIS_API_URL` secret,
  so Supabase's free project is never paused; a no-op while the secret is unset.
- `dependabot.yml` - weekly dependency PRs for `service/`, `ui/` and the actions.

**Design notes:** Node comes from `.nvmrc`. Workflows hold no secrets except `POLARIS_API_URL` and request
`permissions: contents: read` (CI) or none (keep-alive).
