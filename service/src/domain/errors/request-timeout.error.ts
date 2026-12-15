import { DomainError } from "./domain-error";

// A request was still open after HTTP_EDGE.REQUEST_TIMEOUT_MS (Phase 11S). No route builds in-request (C100), so this
// is a dependency that stopped answering. Mapped to 503 `request_timeout` with `Retry-After`.
export class RequestTimeoutError extends DomainError {
  readonly code = "REQUEST_TIMEOUT";

  constructor(readonly timeoutMs: number) {
    super("The request took too long; retry shortly.");
  }
}
