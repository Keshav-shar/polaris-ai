import { DomainError } from "./domain-error";

// A route that exists, called with a method it does not serve. Used by /mcp, which is stateless and answers POST only:
// the MCP spec asks for 405 on a GET (no server-sent event stream) and a DELETE (no session to end). HTTP 405 with
// `Allow`.
export class MethodNotAllowedError extends DomainError {
  readonly code = "METHOD_NOT_ALLOWED";

  constructor(readonly allow: readonly string[]) {
    super(`This endpoint accepts ${allow.join(", ")} only.`);
  }
}
