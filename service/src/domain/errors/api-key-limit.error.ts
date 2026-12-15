import { DomainError } from "./domain-error";

// A learner already holds API_KEYS.MAX_PER_USER active keys (C156). HTTP 409 `api_key_limit`.
export class ApiKeyLimitError extends DomainError {
  readonly code = "API_KEY_LIMIT";

  constructor(readonly limit: number) {
    super(`You already have ${limit} active API keys. Revoke one to create another.`);
  }
}
