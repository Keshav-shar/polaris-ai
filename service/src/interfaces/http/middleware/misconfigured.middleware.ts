import type { RequestHandler } from "express";
import type { ApiError } from "../../../domain/schemas/api.schema";

// A deployment whose env cannot run the API (Phase 14, composition/serverless-app.ts) still answers every request:
// 503 `service_misconfigured`, with the message naming the variables - never their values (config/env.ts) - instead of
// a function that crashes on import and shows only FUNCTION_INVOCATION_FAILED.
export function misconfiguredHandler(message: string): RequestHandler {
  const body: ApiError = { error: { code: "service_misconfigured", message } };
  return (_req, res) => {
    res.status(503).json(body);
  };
}
