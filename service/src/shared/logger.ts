import { redactSecrets } from "./redact";

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogContext = Record<string, unknown>;

export interface Logger {
  debug(msg: string, context?: LogContext): void;
  info(msg: string, context?: LogContext): void;
  warn(msg: string, context?: LogContext): void;
  error(msg: string, context?: LogContext): void;
}

export type LogWriter = (level: LogLevel, line: string) => void;

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const SECRET_KEY = /key|secret|token|password|authorization/i;
// Deep enough for an SDK error's `cause` chain and a request's headers; deeper is noise, and a cap keeps a hostile
// object from costing unbounded time.
const MAX_DEPTH = 6;

function isLogLevel(value: unknown): value is LogLevel {
  return typeof value === "string" && value in LEVEL_ORDER;
}

const defaultWriter: LogWriter = (level, line) => {
  if (level === "warn" || level === "error") process.stderr.write(line + "\n");
  else process.stdout.write(line + "\n");
};

const isCount = (v: unknown): boolean => v === null || v === undefined || typeof v === "number" || typeof v === "boolean";

// Errors don't serialize with JSON.stringify, and secrets must never reach the logs (security.md, 11S):
// - by VALUE: every configured secret is replaced wherever it appears - in a message, a stack, a nested field - since
//   an SDK error that echoes a request can echo its key under any name;
// - by NAME: a field named like a credential is hidden whole, UNLESS it holds a number, boolean or null - that is a
//   count (`completionTokens`, `keyCount`), not a credential, and hiding it made the C133 diagnosis unreadable.
function sanitize(value: unknown, secrets: readonly string[], depth: number, seen: WeakSet<object>): unknown {
  if (typeof value === "string") return redactSecrets(value, secrets);
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return "[circular]";
  if (depth >= MAX_DEPTH) return "[truncated]";
  seen.add(value);
  const next = (v: unknown): unknown => sanitize(v, secrets, depth + 1, seen);
  if (value instanceof Error) {
    const out: Record<string, unknown> = { name: value.name, message: next(value.message), stack: next(value.stack) };
    if (value.cause !== undefined) out.cause = next(value.cause);
    return out;
  }
  if (Array.isArray(value)) return value.map(next);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = SECRET_KEY.test(k) && !isCount(v) ? "[redacted]" : next(v);
  }
  return out;
}

// Reads LOG_LEVEL itself (the one sanctioned exception to "getEnv() only in composition"). `secrets` are the
// VALUES to scrub (composition/secrets.ts `secretValues`), passed in so this module reads no config.
export function createLogger(
  options: { level?: LogLevel; write?: LogWriter; secrets?: readonly string[] } = {},
): Logger {
  const envLevel = process.env.LOG_LEVEL;
  const level: LogLevel = options.level ?? (isLogLevel(envLevel) ? envLevel : "info");
  const write = options.write ?? defaultWriter;
  const secrets = options.secrets ?? [];

  const log = (entryLevel: LogLevel, msg: string, context: LogContext = {}): void => {
    if (LEVEL_ORDER[entryLevel] < LEVEL_ORDER[level]) return;
    const fields = sanitize(context, secrets, 0, new WeakSet()) as LogContext;
    const entry = { time: new Date().toISOString(), level: entryLevel, msg: redactSecrets(msg, secrets), ...fields };
    write(entryLevel, JSON.stringify(entry));
  };

  return {
    debug: (msg, context) => log("debug", msg, context),
    info: (msg, context) => log("info", msg, context),
    warn: (msg, context) => log("warn", msg, context),
    error: (msg, context) => log("error", msg, context),
  };
}
