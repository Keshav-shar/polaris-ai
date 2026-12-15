import type { Env } from "../config/env";

// The env variables that hold a secret. One list, so a new secret is redacted everywhere by adding it here once - the
// old `llmKeys` covered only the LLM key, which left a Tavily, Supabase or AWS credential echoed by its own SDK error
// free to reach a stored failure reason (docs/conflicts.md C103). The same list keeps secrets out of plain Lambda env
// (scripts/lambda-env.ts): on AWS they live in SSM SecureStrings (C108).
export const SECRET_ENV_NAMES = [
  "LLM_API_KEY",
  "LLM_API_KEY_NEXT",
  "TAVILY_API_KEY",
  "OPENALEX_API_KEY",
  "IEEE_API_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
] as const satisfies readonly (keyof Env)[];

// Every secret VALUE this process holds, for redaction by value (shared/redact.ts). Empty and unset values are
// skipped: redacting "" would match everywhere.
export function secretValues(env: Env): string[] {
  return SECRET_ENV_NAMES.map((name) => env[name]).filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
}
