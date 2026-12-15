import { DomainError } from "./domain-error";

// One client address sent more requests than its per-minute budget (Phase 11S, HTTP_EDGE). A refusal that costs
// nothing - the request never reached a use-case. Mapped to 429 `rate_limited` with `Retry-After`.
export class RateLimitedError extends DomainError {
  readonly code = "RATE_LIMITED";

  constructor(readonly retryAfterMs: number) {
    super("Too many requests from this address; wait a moment and try again.");
  }
}
