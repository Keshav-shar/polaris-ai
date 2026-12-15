# polaris-ai

Polaris turns a topic into a navigable, evidence-grounded **knowledge tree**. A fixed-height construction pass writes
each node's children with a short brief. Beside it, one layer behind, an article pass writes every node's lesson from
multi-source evidence, plus 3 quiz questions from the same LLM call. Learners sign in, read, take the quick checks and
tag lessons, and their progress shapes their next map. Everything runs on free tiers.

## Architecture

```
            ┌──────────── read path (no AWS) ─────────────┐
UI (Next.js, Vercel) ──► Express API (Vercel function) ──► Postgres (Supabase)
                               │  POST /api/trees: kickoff only, no LLM call
                               ▼
                         SQS polaris-node-expand ──► Lambda expand-node ──► DynamoDB PolarisNodes (in-flight state, fan-in)
                                                         │ one message per expanded node
                                                         ▼
                         SQS polaris-article-write ──► Lambda write-article ──► Postgres (articles, evidence, quizzes)
                         (+ priority queue for boosts, insight queue, 3 DLQs ──► Lambda handle-dead-letter ──► SNS email)
```

- At most two LLM calls per node: one expansion (only for a node with children) and one writer call. Groq is the only
  provider, and a model pool rotates over its free models.
- Locally the same code runs on in-memory queues (`QUEUE_MODE=memory`). Docker (`infra/local/compose.yaml`) emulates
  SQS and DynamoDB for parity, never for hosting.
- `service/` is layered, `domain` ← `application` ← `infrastructure` / `interfaces`, and `composition/` wires them.

## Repository layout

```
polaris-ai/
├── service/        Backend: TypeScript, Express 5, Zod 4, vitest
│   ├── api/        the Vercel function entry (+ vercel.json)
│   ├── src/        domain, application, infrastructure, interfaces, composition, config, shared
│   ├── scripts/    smoke runs, evals, Lambda bundling, aws:lambda-env
│   ├── supabase/   Supabase CLI project + migrations 0001-0018
│   └── tests/      unit (no network), integration (local Supabase), fixtures
├── ui/             Next.js 16 / React 19 frontend
├── infra/          local/compose.yaml (parity) and aws/*.json (the copy-paste AWS kit); no IaC
└── .github/        CI, Supabase keep-alive, Dependabot
```

Each app has its own `package.json`; there is no root package. Every folder has a README describing its purpose and
allowed dependencies. The design docs (`docs/`) and agent instructions (`.claude/`) are kept out of the repository.

## Prerequisites

Node 22.14 (`.nvmrc`) and git. For a full deploy you also need the following, all on free tiers: a Groq key, a Supabase
project with the CLI (via `npx`), an AWS account with AWS CLI v2, a Vercel account, and Docker Desktop for local
parity and integration tests only.

## Configuration: what you supply

Every value you provide is listed, with where to get it and whether it is secret, in one example file per target.
Copy each, fill it in, and never commit the copy:

| Target | Example file | Copy to / paste into |
|---|---|---|
| Local API | `service/.env.example` | `service/.env` |
| Local UI / Vercel UI | `ui/.env.example` | `ui/.env.local` / the UI project's env |
| Express on Vercel | `service/.env.vercel.example` | the API project's env |
| AWS Lambdas | `service/.env.lambda.example` | `service/.env.lambda` → `npm --prefix service run aws:lambda-env` |

Secrets on AWS are SSM SecureStrings under `/polaris`, never plain Lambda env. The Supabase service-role key, the LLM
keys and the AWS keys never get a `NEXT_PUBLIC_` name.

## Run locally

```
npm --prefix service install && npm --prefix ui install
cp service/.env.example service/.env          # add your Groq key; Supabase optional (empty = memory + auth off)
cp ui/.env.example ui/.env.local
npm --prefix service run dev:api              # http://localhost:4000/health
npm --prefix ui run dev                       # http://localhost:3000
```

From the CLI: `npm --prefix service run smoke:node -- "Photosynthesis" 1` builds both passes and prints the tree, the
LLM calls by label and the token use (about 7 calls at depth 1). With Supabase configured, apply the migrations with
`npm --prefix service run db:push`.

Checks (the same ones CI runs): `npm --prefix service run typecheck`, `npm --prefix service test`,
`npm --prefix service run build:lambdas`, `npm --prefix ui run typecheck`, `npm --prefix ui test`,
`npm --prefix ui run build`.

## Use it from an AI assistant (MCP)

Polaris is also an MCP server at `<api-url>/mcp` (Streamable HTTP). Sign in, create a personal API key on the
**API keys** page, then for example:

```
claude mcp add --transport http polaris https://<api-url>/mcp --header "Authorization: Bearer pk_..."
```

Tools: `build_learning_map` (a topic → a map, built in the background), `get_map` (status + outline with node ids),
`get_lesson` (article, sources, questions), `find_lesson`, `list_maps`, `get_quiz`, `submit_quiz_answers`,
`mark_lesson_read`. A key acts as you, within your daily build limit, and works only on `/mcp`.

## Deploy

1. **Supabase**: create the project, enable Email + GitHub auth, then `db:push`.
2. **AWS**: run the copy-paste kit yourself. The JSON is in `infra/aws/`, and the commands, in bash and PowerShell, are in
   the setup guide's "AWS setup". That creates the budget, the table, the queues and DLQs, the role, the SSM secrets, the
   four Lambdas from `npm --prefix service run build:lambdas`, the triggers, the alarms and the kickoff IAM user.
3. **Vercel**: create two projects, root `service` (preset Other, install `npm ci --ignore-scripts`) and root `ui`
   (Next.js, install `npm ci && npm --prefix ../service ci --omit=dev --ignore-scripts`), each with its example env.
   Then set the API's `CORS_ORIGIN` to the UI origin, and add the UI's `/auth/callback` to Supabase's redirect URLs.
4. **GitHub**: add the secret `POLARIS_API_URL` for the weekly Supabase keep-alive.

On Vercel the API refuses to run builds in memory: it answers 503 `service_misconfigured` unless `QUEUE_MODE=sqs` and
Supabase are set.

## Deviations (decisions that shaped the build; C-ids from the decision log)

- No root `package.json`; one manifest per app (C18).
- No parser call: kickoff makes zero LLM calls, and the root expansion names the topic (C100). The final layer is written
  by its parent and never called (C99). No consolidator; a balanced branch cap applies instead (C101).
- Articles are written beside construction, not after it (C91). Their length is a band set by the node's shape, not a
  sitewide cap (C85). 3 questions come from the writer's own call (C74).
- One LLM provider (Groq) with a rotating model pool and a separate writer pool (C93, C92, C68). A reply cut at the
  provider's output ceiling is retried once at reasoning effort `low` (C152).
- Learner progress and scores are stored, reversing the original "never stored" (C105, C106). Feedback is closed tags
  only, with no free text (C138).
- Multi-source retrieval per lesson; no post-write groundedness re-check (C146, C147).
- AWS is created by hand from a copy-paste kit, not IaC (C148). Docker is used for parity only (C109).
- Polls are deltas with ETag/304 that the service evaluates itself (C153). Production Express is one Vercel function
  (C154).
- MCP over Streamable HTTP with personal API keys that work only on `/mcp` (C156, C157).

## Deferred

Teaching/traversal agents (personalities, DFS/custom traversal), semantic (pgvector) dedup, and the writer-effort quality
rule (Q16). A prompt-injection classifier on the root request was decided against (C160).
