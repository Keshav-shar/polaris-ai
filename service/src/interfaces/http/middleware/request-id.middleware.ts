import { randomUUID } from "node:crypto";
import type { RequestHandler, Response } from "express";

// A caller-supplied id is kept only if it is short and plain, so a header cannot inject text into a log line.
const INBOUND = /^[A-Za-z0-9-]{8,64}$/;
const KEY = "requestId";

// Phase 11S: every response carries `x-request-id`, and every error log line names it, so a user's report can be
// matched to the log. Kept on res.locals for the error handler.
export function createRequestId(generate: () => string = randomUUID): RequestHandler {
  return (req, res, next) => {
    const inbound = req.get("x-request-id");
    const id = inbound !== undefined && INBOUND.test(inbound) ? inbound : generate();
    (res.locals as Record<string, unknown>)[KEY] = id;
    res.set("x-request-id", id);
    next();
  };
}

export function readRequestId(res: Response): string | undefined {
  const id = (res.locals as Record<string, unknown> | undefined)?.[KEY];
  return typeof id === "string" ? id : undefined;
}
