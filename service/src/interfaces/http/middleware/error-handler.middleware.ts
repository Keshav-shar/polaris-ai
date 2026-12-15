import type { ErrorRequestHandler, Request, RequestHandler, Response } from "express";
import { ZodError } from "zod";
import { HTTP_RETRY_AFTER } from "../../../config/constants";
import { EnvError } from "../../../config/env";
import { ApiKeyLimitError } from "../../../domain/errors/api-key-limit.error";
import { ApiKeyNotFoundError } from "../../../domain/errors/api-key-not-found.error";
import { DependencyUnavailableError } from "../../../domain/errors/dependency-unavailable.error";
import { MethodNotAllowedError } from "../../../domain/errors/method-not-allowed.error";
import { StorageNotReadyError } from "../../../domain/errors/storage-not-ready.error";
import { NodeNotFoundError } from "../../../domain/errors/node-not-found.error";
import { QuizNotFoundError } from "../../../domain/errors/quiz-not-found.error";
import { QuotaExhaustedError } from "../../../domain/errors/quota-exhausted.error";
import { RateLimitedError } from "../../../domain/errors/rate-limited.error";
import { RequestTimeoutError } from "../../../domain/errors/request-timeout.error";
import { RunInProgressError } from "../../../domain/errors/run-in-progress.error";
import { RunNotFoundError } from "../../../domain/errors/run-not-found.error";
import { StructuredOutputError } from "../../../domain/errors/structured-output.error";
import { TransportUnavailableError } from "../../../domain/errors/transport-unavailable.error";
import { TruncatedOutputError } from "../../../domain/errors/truncated-output.error";
import { UnauthenticatedError } from "../../../domain/errors/unauthenticated.error";
import { UserQuotaExhaustedError } from "../../../domain/errors/user-quota-exhausted.error";
import type { ApiError } from "../../../domain/schemas/api.schema";
import type { Logger } from "../../../shared/logger";
import { readRequestId } from "./request-id.middleware";
import { hasTimedOut } from "./request-timeout.middleware";

function apiError(code: string, message: string, issues?: ApiError["error"]["issues"]): ApiError {
  return { error: issues ? { code, message, issues } : { code, message } };
}

// body-parser marks its own failures with `type` and an HTTP status.
function bodyParserType(err: unknown): string | undefined {
  if (typeof err === "object" && err !== null && "type" in err && typeof err.type === "string") {
    return err.type;
  }
  return undefined;
}

// Retry-After is seconds, and must be at least 1: a sub-second value rounds to 0, which tells a client to
// retry immediately - the opposite of what a 429 means.
function retryAfter(res: Response, seconds: number): void {
  res.set("Retry-After", String(Math.max(1, Math.ceil(seconds))));
}

// Every error log line names the request, so a user's report can be matched to it (11S).
function where(req: Request, res: Response): { method: string; path: string; requestId: string | undefined } {
  return { method: req.method, path: req.path, requestId: readRequestId(res) };
}

export const notFoundHandler: RequestHandler = (req, res) => {
  res.status(404).json(apiError("not_found", `No route for ${req.method} ${req.path}`));
};

// The only place that maps errors to HTTP status codes.
export function createErrorHandler(logger: Logger): ErrorRequestHandler {
  return (err: unknown, req, res, next) => {
    if (res.headersSent) {
      // The request was already answered 503 by the timeout; this is the route finishing late. Nothing to send.
      if (hasTimedOut(res)) {
        logger.warn("request finished after it timed out", { ...where(req, res), err });
        return;
      }
      next(err);
      return;
    }
    const parserType = bodyParserType(err);
    if (parserType === "entity.parse.failed") {
      res.status(400).json(apiError("invalid_json", "Request body is not valid JSON"));
      return;
    }
    if (parserType === "entity.too.large") {
      res.status(413).json(apiError("payload_too_large", "Request body is too large"));
      return;
    }
    if (err instanceof ZodError) {
      const issues = err.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
      res.status(400).json(apiError("invalid_request", "Request failed validation", issues));
      return;
    }
    // Sign-in is missing, expired or invalid (C105). The message is ours, never the verifier's.
    if (err instanceof UnauthenticatedError) {
      res.set("WWW-Authenticate", "Bearer");
      res.status(401).json(apiError("unauthenticated", err.message));
      return;
    }
    if (err instanceof RunNotFoundError) {
      res.status(404).json(apiError("run_not_found", err.message));
      return;
    }
    if (err instanceof NodeNotFoundError) {
      res.status(404).json(apiError("node_not_found", err.message));
      return;
    }
    if (err instanceof MethodNotAllowedError) {
      res.set("Allow", err.allow.join(", "));
      res.status(405).json(apiError("method_not_allowed", err.message));
      return;
    }
    if (err instanceof ApiKeyNotFoundError) {
      res.status(404).json(apiError("api_key_not_found", err.message));
      return;
    }
    // A cap, not a failure: the learner revokes a key to make room (C156).
    if (err instanceof ApiKeyLimitError) {
      res.status(409).json(apiError("api_key_limit", err.message));
      return;
    }
    if (err instanceof QuizNotFoundError) {
      res.status(404).json(apiError("quiz_not_found", err.message));
      return;
    }
    // Per-address speed bump at the edge (11S): the request never reached a use-case.
    if (err instanceof RateLimitedError) {
      retryAfter(res, err.retryAfterMs / 1000);
      res.status(429).json(apiError("rate_limited", err.message));
      return;
    }
    // Answered by the timeout middleware through this handler, so the status lives here with the rest.
    if (err instanceof RequestTimeoutError) {
      logger.warn("request timed out", { ...where(req, res), timeoutMs: err.timeoutMs });
      retryAfter(res, HTTP_RETRY_AFTER.TRANSPORT_SECONDS);
      res.status(503).json(apiError("request_timeout", err.message));
      return;
    }
    // Both 429s are refusals to spend LLM quota, not failures - the caller retries and gets a real answer.
    if (err instanceof RunInProgressError) {
      retryAfter(res, HTTP_RETRY_AFTER.RUN_IN_PROGRESS_SECONDS);
      res.status(429).json(apiError("run_in_progress", err.message));
      return;
    }
    // A per-user cost guard (C105): the caller's builds for today are spent; it resets at UTC midnight.
    if (err instanceof UserQuotaExhaustedError) {
      retryAfter(res, err.retryAfterMs / 1000);
      res.status(429).json(apiError("user_quota_exhausted", err.message));
      return;
    }
    if (err instanceof QuotaExhaustedError) {
      // A provider-stated wait beats our guess; without one, a daily quota is hours away, not seconds.
      retryAfter(
        res,
        err.retryAfterMs === undefined ? HTTP_RETRY_AFTER.QUOTA_FALLBACK_SECONDS : err.retryAfterMs / 1000,
      );
      res.status(429).json(apiError("quota_exhausted", err.message));
      return;
    }
    // The request never reached the provider, so nothing about it is the caller's fault and nothing is
    // wrong with this service either: it is unavailable for as long as the network is, and the caller
    // should try again shortly. Since C100 no route makes an LLM call in-request, so this is a backstop.
    if (err instanceof TransportUnavailableError) {
      logger.error("LLM provider unreachable", { ...where(req, res), err });
      retryAfter(res, HTTP_RETRY_AFTER.TRANSPORT_SECONDS);
      // The DIAGNOSIS stays in the log, like StructuredOutputError's raw output: `detail` is a provider
      // string, and a provider that echoes the request could echo its key with it. The caller only needs
      // to know it is upstream and worth retrying.
      res.status(503).json(
        apiError("transport_unavailable", "Cannot reach the language model provider; retry shortly"),
      );
      return;
    }
    // The database answered but has no Polaris schema: the migrations were never applied. The fix belongs to whoever
    // runs the service, so the log names it; the client gets a stable code and no PostgREST text.
    if (err instanceof StorageNotReadyError) {
      logger.error("database schema missing - apply the migrations (npm --prefix service run db:push)", {
        ...where(req, res),
        operation: err.operation,
        detail: err.detail,
      });
      res.status(503).json(apiError("storage_not_ready", "The database is not set up yet"));
      return;
    }
    // The database or the sign-in key set did not answer. `detail` is an SDK string, so it stays in the log.
    if (err instanceof DependencyUnavailableError) {
      logger.error("dependency unreachable", {
        ...where(req, res),
        dependency: err.dependency,
        operation: err.operation,
        detail: err.detail,
      });
      retryAfter(res, HTTP_RETRY_AFTER.TRANSPORT_SECONDS);
      res.status(503).json(apiError("service_unavailable", "A service Polaris depends on is unreachable; retry shortly"));
      return;
    }
    // The model answered, just not with usable JSON: an upstream failure, so 502 rather than 500.
    if (err instanceof StructuredOutputError || err instanceof TruncatedOutputError) {
      logger.error("LLM returned unusable output", { ...where(req, res), err });
      res.status(502).json(apiError("structured_output_invalid", "The language model returned unusable output"));
      return;
    }
    // Misconfiguration, not a bad request: the message names the missing variables and echoes no values
    // (config/env.ts), so returning it is what makes the 503 actionable.
    if (err instanceof EnvError) {
      res.status(503).json(apiError("llm_not_configured", err.message));
      return;
    }
    logger.error("Unhandled request error", { ...where(req, res), err });
    res.status(500).json(apiError("internal", "Internal server error"));
  };
}
