import type { ErrorRequestHandler, RequestHandler, Response } from "express";
import { RequestTimeoutError } from "../../../domain/errors/request-timeout.error";

const KEY = "timedOut";

// Phase 11S: a request still open after `timeoutMs` is answered through `onTimeout` - the app's own error handler, so
// the status stays mapped in one place - instead of holding a connection (and a serverless instance) open. The route
// keeps running; when it then tries to answer, the error handler sees `hasTimedOut` and drops that second reply.
export function createRequestTimeout({
  timeoutMs,
  onTimeout,
}: {
  timeoutMs: number;
  onTimeout: ErrorRequestHandler;
}): RequestHandler {
  return (req, res, next) => {
    const timer = setTimeout(() => {
      if (res.headersSent) return;
      (res.locals as Record<string, unknown>)[KEY] = true;
      void onTimeout(new RequestTimeoutError(timeoutMs), req, res, () => undefined);
    }, timeoutMs);
    timer.unref();
    const clear = (): void => clearTimeout(timer);
    res.once("finish", clear);
    res.once("close", clear);
    next();
  };
}

export function hasTimedOut(res: Response): boolean {
  return (res.locals as Record<string, unknown> | undefined)?.[KEY] === true;
}
