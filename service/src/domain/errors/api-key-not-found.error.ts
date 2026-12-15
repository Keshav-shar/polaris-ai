import { DomainError } from "./domain-error";

// No active key with this id belongs to the caller - whoever else's it is, or whether it ever existed, is not said
// (C156). HTTP 404 `api_key_not_found`.
export class ApiKeyNotFoundError extends DomainError {
  readonly code = "API_KEY_NOT_FOUND";

  constructor() {
    super("No such API key.");
  }
}
