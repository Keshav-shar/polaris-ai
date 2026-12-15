import { z } from "zod";
import { HTTP_EDGE, MAX_CONCURRENT_RUNS, MCP, MAX_NODES_PER_RUN, REASONING_EFFORTS, USER_LIMITS, WORKER } from "./constants";

export class EnvError extends Error {
  override readonly name = "EnvError";
}

// `KEY=` in a .env file means "not set", not "set to empty".
const optionalString = z.preprocess((v) => (v === "" ? undefined : v), z.string().optional());
const optionalUrl = z.preprocess((v) => (v === "" ? undefined : v), z.url().optional());
const optionalCount = z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(1).optional());

// The article pass's search providers (C146). Keyless by default; openalex, ieee and tavily need their key.
export const SEARCH_PROVIDER_NAMES = ["wikipedia", "crossref", "gdelt", "openalex", "ieee", "tavily"] as const;
export type SearchProviderName = (typeof SEARCH_PROVIDER_NAMES)[number];
const DEFAULT_SEARCH_PROVIDERS = "wikipedia,crossref,gdelt";
// A comma list, trimmed, de-duplicated, order kept (order is the round-robin order within a rank).
const searchProviderList = z.preprocess(
  (v) => (v === undefined || v === "" ? DEFAULT_SEARCH_PROVIDERS : v),
  z
    .string()
    .transform((v) => [...new Set(v.split(",").map((name) => name.trim().toLowerCase()).filter((name) => name !== ""))])
    .pipe(z.array(z.enum(SEARCH_PROVIDER_NAMES)).min(1)),
);

function withDefault<T extends z.ZodType>(schema: T, fallback: z.input<T>) {
  return z.preprocess((v) => (v === "" || v === undefined ? fallback : v), schema);
}

const EnvSchema = z
  .object({
    API_PORT: withDefault(z.coerce.number().int().min(1).max(65535), "4000"),
    CORS_ORIGIN: withDefault(z.url(), "http://localhost:3000"),
    LOG_LEVEL: withDefault(z.enum(["debug", "info", "warn", "error"]), "info"),
    QUEUE_MODE: withDefault(z.enum(["memory", "sqs"]), "memory"),
    // Proxy hops in front of Express whose X-Forwarded-For is trusted for the client address (rate limits). 0 locally;
    // 1 on Vercel, which sets the header itself. Above 0 the API also sends HSTS, since a proxy there terminates https.
    TRUST_PROXY: withDefault(z.coerce.number().int().min(0).max(5), "0"),
    RATE_LIMIT_TREES_PER_MIN: withDefault(z.coerce.number().int().min(1).max(1000), String(HTTP_EDGE.TREES_PER_MINUTE)),
    RATE_LIMIT_WRITES_PER_MIN: withDefault(z.coerce.number().int().min(1).max(10_000), String(HTTP_EDGE.WRITES_PER_MINUTE)),
    // POST /mcp per client address per minute (C157); each call is one tool.
    RATE_LIMIT_MCP_PER_MIN: withDefault(z.coerce.number().int().min(1).max(10_000), String(MCP.CALLS_PER_MINUTE)),

    // ONE provider (docs/conflicts.md C93, reversing C49/C58/C59): the OpenAI-compatible endpoint of a
    // Groq account. The only switching left is between that account's MODELS, which the pool below does.
    LLM_BASE_URL: optionalUrl,
    LLM_API_KEY: optionalString,
    // A key for a SECOND Groq account (organization). Groq limits each (organization, model), so every model
    // in both pools is offered once per key and the round-robin spreads calls across both accounts, doubling
    // real capacity. Same base URL, same models. Unset = one account, exactly as before. A second key from the
    // SAME organization adds nothing: it draws on the same buckets.
    LLM_API_KEY_NEXT: optionalString,
    LLM_MODEL: optionalString,
    // Extra rotation members, AFTER the LLM_MODEL lead. Comma-separated, order = rotation order. Each
    // entry may carry that model's own requests/day as `id=rpd`, which lets the pool retire a member
    // BEFORE it 429s: `openai/gpt-oss-20b=1000,qwen/qwen3.8-27b=1000`. `=` is the separator because it
    // appears in no provider model id, where `:` does (OpenRouter's `:free`). Members share the base URL
    // and key, so only ONE account is involved. Leaving this empty keeps single-model behaviour exactly.
    // The vetted list is `docs/models.md`; `npm run model-eval` is what puts a model on it.
    // An entry may also end in `@effort` (none|low|medium|high): the MOST reasoning that model may be asked
    // for, e.g. `qwen/qwen3.8-27b=1000@none`. Needed because defaults differ by model - gpt-oss reasons at
    // `medium` unless told otherwise, qwen not at all - so the per-label `low` saves tokens on one and spends
    // them on the other (measured 2026-10-07, C113). LLM_MODEL takes the same `@effort` suffix.
    LLM_MODELS: optionalString,
    // The pool the WRITER draws on, when it should differ from the one construction uses. Same format,
    // same account; the lead is this list's first entry, not LLM_MODEL. Unset = the writer shares
    // construction's pool, which is the behaviour before C92. It exists because the two calls are not the
    // same size: an expansion is a brief plus a handful of topics, an article is 350-1100 words plus 3
    // questions, so a model whose per-minute OUTPUT cap is under the band can expand all day and never
    // write a single scroll (`OTPM Limit 1000, Requested 2048`).
    LLM_WRITER_MODELS: optionalString,
    // off        - single model, even if LLM_MODELS is set (escape hatch).
    // exhaustion - rotate only when a member is out for the DAY. Per-minute limits still back off inside
    //              the member adapter, so C50 holds and a tree usually stays on one model. MEASURED to
    //              be near-useless on Groq: the binding limit there is 30 requests/MINUTE per model, which
    //              this policy ignores by design (139 s for a depth-2 build, against 153 s unpooled).
    // throttle   - rotate on a per-minute 429 too. It lifts the per-minute wall REACTIVELY: the same
    //              build takes 20.8 s. The cost is that models interleave within one tree (C68).
    // round-robin - throttle, but each call STARTS at the next member instead of always at the lead, so
    //              the load is spread BEFORE any limit is hit. The default since C92: under throttle the
    //              lead absorbs every request until it 429s, so one model's tokens/minute is the ceiling
    //              while the rest of the pool idles - which is what made the article pass, whose calls
    //              are ~10x larger than an expansion's, the place runs lost their scrolls.
    LLM_MODEL_ROTATION: withDefault(z.enum(["off", "exhaustion", "throttle", "round-robin"]), "round-robin"),
    LLM_JSON_MODE: withDefault(z.enum(["true", "false"]), "true").transform((v) => v === "true"),
    LLM_MAX_CONCURRENCY: withDefault(z.coerce.number().int().min(1), "4"),
    // Unset = the provider's default. Set 0-0.2 for models that tune well.
    LLM_TEMPERATURE: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().min(0).max(2).optional()),
    // node = send a seed derived from the node id (only if the provider accepts `seed`).
    LLM_SEED_MODE: withDefault(z.enum(["off", "node"]), "off"),
    // The LEAD model's documented requests-per-day, when it has one. Unset = no known ceiling. Used ONLY
    // to warn before an over-budget build; it never lowers maxDepth. Each pool member carries its own in
    // LLM_MODELS, and the run's budget is their sum.
    LLM_DAILY_REQUEST_BUDGET: optionalCount,

    // W_expand: messages one consumer handles at once. Mirrors the SQS event-source Maximum Concurrency.
    WORKER_EXPAND_CONCURRENCY: withDefault(z.coerce.number().int().min(1), String(WORKER.EXPAND_CONCURRENCY)),
    // W_article. The article pass spends a search AND an LLM call per node, so it is bounded
    // separately from construction (Q11: start at 2 + 2, raise from the provider's real RPM).
    WORKER_ARTICLE_CONCURRENCY: withDefault(z.coerce.number().int().min(1), String(WORKER.ARTICLE_CONCURRENCY)),
    // The run's total node ceiling (Q6). Raise it only as far as the provider quota genuinely allows -
    // every node is an LLM call, and a second one again in the article pass.
    MAX_NODES_PER_RUN: withDefault(z.coerce.number().int().min(1), String(MAX_NODES_PER_RUN)),
    // Concurrent `constructing` runs allowed. 1 keeps a single-user local build from racing itself through
    // the provider's per-minute limit; raise it only with a provider whose RPM genuinely allows it (C61).
    MAX_CONCURRENT_RUNS: withDefault(z.coerce.number().int().min(1), String(MAX_CONCURRENT_RUNS)),

    // Comma list, default wikipedia,crossref,gdelt (C146). Replaces the single SEARCH_PROVIDER.
    SEARCH_PROVIDERS: searchProviderList,
    // Read only to catch a pre-C146 config that chose Tavily and would otherwise silently lose it.
    SEARCH_PROVIDER: optionalString,
    TAVILY_API_KEY: optionalString,
    OPENALEX_API_KEY: optionalString,
    IEEE_API_KEY: optionalString,
    SEARCH_USER_AGENT: optionalString,
    // Crossref's polite pool and OpenAlex both ask for a contact address. Optional; never sent anywhere else.
    SEARCH_CONTACT_EMAIL: optionalString,

    // Both or neither (C137). Set = Postgres is the permanent store AND sign-in is required to build; unset =
    // in-memory stores and no auth, exactly as before Phase 12. Never in ui/: the key bypasses RLS.
    SUPABASE_URL: optionalUrl,
    SUPABASE_SERVICE_ROLE_KEY: optionalString,
    // Per-user cost guards, checked before any work (C105). Arithmetic in config/constants.ts USER_LIMITS.
    MAX_RUNS_PER_USER_PER_DAY: withDefault(
      z.coerce.number().int().min(1),
      String(USER_LIMITS.MAX_RUNS_PER_USER_PER_DAY),
    ),
    MAX_STORED_RUNS_PER_USER: withDefault(
      z.coerce.number().int().min(1),
      String(USER_LIMITS.MAX_STORED_RUNS_PER_USER),
    ),

    AWS_REGION: optionalString,
    AWS_ACCESS_KEY_ID: optionalString,
    AWS_SECRET_ACCESS_KEY: optionalString,
    NODE_EXPAND_QUEUE_URL: optionalUrl,
    ARTICLE_WRITE_QUEUE_URL: optionalUrl,
    // Phase 13 (A21, A24): the boost queue the article Lambda also consumes, and the learner-insight queue. Both
    // optional: without the first a boost only marks the node; without the second insights are not refreshed.
    ARTICLE_PRIORITY_QUEUE_URL: optionalUrl,
    INSIGHT_QUEUE_URL: optionalUrl,
    NODES_TABLE_NAME: optionalString,
    // Local parity (C109) needs no variable here: the AWS SDK itself reads AWS_ENDPOINT_URL_SQS and
    // AWS_ENDPOINT_URL_DYNAMODB (ElasticMQ and DynamoDB Local listen on different ports). Unset on AWS.
    // Lambdas only: SSM Parameter Store path whose SecureStrings are merged into the env at cold start (C108).
    SSM_PARAMETER_PREFIX: optionalString,
  })
  .superRefine((env, ctx) => {
    // Half a Supabase config would silently fall back to memory stores and no auth: refused instead.
    if ((env.SUPABASE_URL === undefined) !== (env.SUPABASE_SERVICE_ROLE_KEY === undefined)) {
      ctx.addIssue({
        code: "custom",
        path: [env.SUPABASE_URL === undefined ? "SUPABASE_URL" : "SUPABASE_SERVICE_ROLE_KEY"],
        message: "set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY together, or neither",
      });
    }
    // The SQS build path needs its queues, its table and a region, or every request would fail deep in the SDK.
    if (env.QUEUE_MODE === "sqs") {
      for (const name of ["AWS_REGION", "NODE_EXPAND_QUEUE_URL", "ARTICLE_WRITE_QUEUE_URL", "NODES_TABLE_NAME"] as const) {
        if (env[name] === undefined) ctx.addIssue({ code: "custom", path: [name], message: "is required when QUEUE_MODE=sqs" });
      }
    }
    const keys = { tavily: env.TAVILY_API_KEY, openalex: env.OPENALEX_API_KEY, ieee: env.IEEE_API_KEY } as const;
    for (const [provider, key] of Object.entries(keys)) {
      if (env.SEARCH_PROVIDERS.includes(provider as SearchProviderName) && !key) {
        ctx.addIssue({
          code: "custom",
          path: [`${provider.toUpperCase()}_API_KEY`],
          message: `is required when SEARCH_PROVIDERS includes ${provider}`,
        });
      }
    }
    // SEARCH_PROVIDER=wikipedia is harmless to leave behind (Wikipedia is in the default list); a leftover
    // SEARCH_PROVIDER=tavily would silently stop searching Tavily, so it is refused with the rename.
    if (env.SEARCH_PROVIDER === "tavily" && !env.SEARCH_PROVIDERS.includes("tavily")) {
      ctx.addIssue({
        code: "custom",
        path: ["SEARCH_PROVIDER"],
        message: "was renamed SEARCH_PROVIDERS (a comma list); add tavily to it",
      });
    }
  });

export type Env = z.infer<typeof EnvSchema>;

// Every variable the service reads, for tools that check an env FILE for typos (scripts/lambda-env.ts).
export const ENV_NAMES: readonly string[] = Object.keys(EnvSchema.shape);

export type RotationPolicy = "off" | "exhaustion" | "throttle" | "round-robin";

export type ReasoningEffortCeiling = (typeof REASONING_EFFORTS)[number];

// One rotation member: the model id plus its OWN requests/day when the provider publishes one, and the
// most reasoning it may be asked for (C113).
export type PoolModel = {
  id: string;
  dailyRequestBudget: number | undefined;
  maxReasoningEffort?: ReasoningEffortCeiling | undefined;
};

export type LlmEnv = {
  baseUrl: string;
  // The FIRST key, kept as its own field for the eval/smoke scripts that build one adapter directly.
  apiKey: string;
  // Every account key, in order: [LLM_API_KEY, LLM_API_KEY_NEXT?]. Each is a separate set of rate limits.
  apiKeys: readonly [string, ...string[]];
  // The LEAD model, always `models[0].id`. Kept as its own field so every existing reader (smoke scripts,
  // the selected-model log line, env tests) still sees the configured lead.
  model: string;
  // The ordered rotation pool, ALWAYS non-empty: [lead, ...LLM_MODELS].
  models: readonly [PoolModel, ...PoolModel[]];
  // The WRITER's own pool (LLM_WRITER_MODELS), or undefined when it shares `models`. Not merged with
  // the lead: its whole purpose is to leave out models that can expand but cannot write (C92).
  writerModels: readonly [PoolModel, ...PoolModel[]] | undefined;
  rotation: RotationPolicy;
  // The run's requests/day: the SUM over every member on every key, or undefined when ANY member's
  // ceiling is unknown - half a budget is a worse warning than none.
  dailyRequestBudget: number | undefined;
  jsonMode: boolean;
  maxConcurrency: number;
  temperature: number | undefined;
  seedMode: "off" | "node";
};

// Deleted with the second provider profile (C93). A stale one in `.env` must FAIL rather than be
// ignored: the live Groq key used to sit in `LLM_FALLBACK_API_KEY`, so silently dropping these would
// start the process against the empty `LLM_*` names and report "LLM is not configured" - or, worse,
// against a leftover Gemini key that is no longer wanted.
const REMOVED_LLM_VARS: Readonly<Record<string, string>> = {
  LLM_PROVIDER: "remove it: there is only one provider now",
  LLM_FALLBACK_BASE_URL: "move its value to LLM_BASE_URL",
  LLM_FALLBACK_API_KEY: "move its value to LLM_API_KEY",
  LLM_FALLBACK_MODEL: "move its value to LLM_MODEL",
  LLM_FALLBACK_MODELS: "move its value to LLM_MODELS",
  LLM_FALLBACK_WRITER_MODELS: "move its value to LLM_WRITER_MODELS",
  LLM_FALLBACK_DAILY_REQUEST_BUDGET: "move its value to LLM_DAILY_REQUEST_BUDGET",
};

export function parseEnv(source: Record<string, string | undefined>): Env {
  // Checked on the RAW source, before zod strips what it does not know about, and only for a non-empty
  // value: a leftover `LLM_FALLBACK_MODELS=` line carries nothing to migrate.
  const stale = Object.entries(REMOVED_LLM_VARS).filter(([name]) => {
    const value = source[name];
    return value !== undefined && value !== "";
  });
  if (stale.length > 0) {
    throw new EnvError(
      "service/.env still sets variables removed with the second provider profile:\n" +
        stale.map(([name, fix]) => `  ${name}: ${fix}`).join("\n") +
        "\nGroq is now the only provider; see docs/models.md for the exact block.",
    );
  }
  const result = EnvSchema.safeParse(source);
  if (!result.success) {
    // prettifyError reports paths and messages; with reportInput off (the default) no values are echoed.
    throw new EnvError(`Invalid environment configuration:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

let cached: Env | undefined;

// Lazy and memoized: never validated at import time, so tests and scripts need no .env.
export function getEnv(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}

// Splits a trailing `@effort` off an entry. Validated, because a typo would otherwise silently leave a
// model reasoning at a cost nobody chose.
function splitEffort(entry: string, varName: string): { rest: string; effort: ReasoningEffortCeiling | undefined } {
  const at = entry.lastIndexOf("@");
  if (at === -1) return { rest: entry, effort: undefined };
  const effort = entry.slice(at + 1).trim();
  if (!(REASONING_EFFORTS as readonly string[]).includes(effort)) {
    throw new EnvError(
      `${varName}: "${entry}" has an unknown reasoning effort "${effort}". Use one of ` +
        `${REASONING_EFFORTS.join(", ")} after "@". See docs/models.md.`,
    );
  }
  return { rest: entry.slice(0, at).trim(), effort: effort as ReasoningEffortCeiling };
}

// Parses `id`, `id=rpd`, `id@effort`, `id=rpd@effort`, comma-separated. Split on the LAST `=` so a model id
// containing one survives. A malformed budget is an error rather than a silent undefined: it would
// otherwise disable the proactive-retirement it was written to enable, and nothing would say so.
function parsePoolModels(raw: string | undefined, varName: string): PoolModel[] {
  if (raw === undefined) return [];
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")
    .map((entry) => {
      const { rest, effort } = splitEffort(entry, varName);
      const at = rest.lastIndexOf("=");
      if (at === -1) return { id: rest, dailyRequestBudget: undefined, maxReasoningEffort: effort };
      const id = rest.slice(0, at).trim();
      const budget = Number(rest.slice(at + 1).trim());
      if (id === "" || !Number.isInteger(budget) || budget < 1) {
        throw new EnvError(
          `${varName}: "${entry}" is malformed. Use "model-id", "model-id=requestsPerDay" (a positive ` +
            'integer) and optionally "@effort", comma-separated. See docs/setup.md.',
        );
      }
      return { id, dailyRequestBudget: budget, maxReasoningEffort: effort };
    });
}

export type SupabaseEnv = { url: string; serviceRoleKey: string };

// The Supabase project, when one is configured (parseEnv already refused half a pair).
export function supabaseEnv(env: Env): SupabaseEnv | undefined {
  if (env.SUPABASE_URL === undefined || env.SUPABASE_SERVICE_ROLE_KEY === undefined) return undefined;
  return { url: env.SUPABASE_URL, serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY };
}

export type AwsEnv = {
  region: string;
  tableName: string;
  expandQueueUrl: string;
  articleQueueUrl: string;
  articlePriorityQueueUrl: string | undefined;
  insightQueueUrl: string | undefined;
};

// The SQS build path's config (QUEUE_MODE=sqs). parseEnv already refused a partial one; this narrows the types.
export function awsEnv(env: Env): AwsEnv {
  const { AWS_REGION, NODES_TABLE_NAME, NODE_EXPAND_QUEUE_URL, ARTICLE_WRITE_QUEUE_URL } = env;
  if (!AWS_REGION || !NODES_TABLE_NAME || !NODE_EXPAND_QUEUE_URL || !ARTICLE_WRITE_QUEUE_URL) {
    throw new EnvError(
      "QUEUE_MODE=sqs needs AWS_REGION, NODES_TABLE_NAME, NODE_EXPAND_QUEUE_URL and ARTICLE_WRITE_QUEUE_URL (docs/setup.md).",
    );
  }
  return {
    region: AWS_REGION,
    tableName: NODES_TABLE_NAME,
    expandQueueUrl: NODE_EXPAND_QUEUE_URL,
    articleQueueUrl: ARTICLE_WRITE_QUEUE_URL,
    articlePriorityQueueUrl: env.ARTICLE_PRIORITY_QUEUE_URL,
    insightQueueUrl: env.INSIGHT_QUEUE_URL,
  };
}

export function isLlmConfigured(env: Env): boolean {
  return Boolean(env.LLM_BASE_URL && env.LLM_API_KEY && env.LLM_MODEL);
}

export function requireLlmEnv(env: Env): LlmEnv {
  const baseUrl = env.LLM_BASE_URL;
  const apiKey = env.LLM_API_KEY;
  const leadEntry = env.LLM_MODEL === undefined ? undefined : splitEffort(env.LLM_MODEL, "LLM_MODEL");
  const model = leadEntry?.rest;
  if (!baseUrl || !apiKey || !model) {
    // Names what the user must set, which is the whole point of failing here rather than at the call.
    const missing = (
      [
        ["LLM_BASE_URL", baseUrl],
        ["LLM_API_KEY", apiKey],
        ["LLM_MODEL", model],
      ] as const
    ).flatMap(([name, value]) => (value ? [] : [name]));
    throw new EnvError(
      `LLM is not configured. Set ${missing.join(", ")} in service/.env (see docs/setup.md).`,
    );
  }
  // The lead always heads the pool. Deduped against the lead and each other, first occurrence winning:
  // a repeat is harmless rather than wrong, and config here has no logger to warn through.
  const lead: PoolModel = {
    id: model,
    dailyRequestBudget: env.LLM_DAILY_REQUEST_BUDGET,
    maxReasoningEffort: leadEntry?.effort,
  };
  const seen = new Set([model]);
  const extras = parsePoolModels(env.LLM_MODELS, "LLM_MODELS").filter(
    (m) => !seen.has(m.id) && seen.add(m.id),
  );
  const models: [PoolModel, ...PoolModel[]] = [lead, ...extras];
  // A repeat of the first key is ignored rather than counted twice: it would double the budget below and
  // the pacing in composition for buckets that do not exist.
  const next = env.LLM_API_KEY_NEXT;
  const apiKeys: [string, ...string[]] = next !== undefined && next !== apiKey ? [apiKey, next] : [apiKey];
  // undefined if ANY member's ceiling is unknown: warning against a partial budget is worse than none.
  // Each key is its own organization, so each has the full per-model allowance.
  const poolBudget = models.some((m) => m.dailyRequestBudget === undefined)
    ? undefined
    : models.reduce((sum, m) => sum + (m.dailyRequestBudget ?? 0), 0) * apiKeys.length;
  // Its own list, NOT the lead plus extras: the point is to exclude models construction is happy with.
  // Deduped the same way, and undefined when unset so composition can reuse the one pool it already has.
  const writerSeen = new Set<string>();
  const writerPool = parsePoolModels(env.LLM_WRITER_MODELS, "LLM_WRITER_MODELS").filter(
    (m) => !writerSeen.has(m.id) && writerSeen.add(m.id),
  );
  return {
    baseUrl,
    apiKey,
    apiKeys,
    model,
    models,
    writerModels: writerPool.length === 0 ? undefined : (writerPool as [PoolModel, ...PoolModel[]]),
    rotation: env.LLM_MODEL_ROTATION,
    dailyRequestBudget: poolBudget,
    jsonMode: env.LLM_JSON_MODE,
    maxConcurrency: env.LLM_MAX_CONCURRENCY,
    temperature: env.LLM_TEMPERATURE,
    seedMode: env.LLM_SEED_MODE,
  };
}
