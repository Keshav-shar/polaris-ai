import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { EnvError } from "../../config/env";
import { DependencyUnavailableError } from "../../domain/errors/dependency-unavailable.error";
import { DomainError } from "../../domain/errors/domain-error";
import { NodeNotFoundError } from "../../domain/errors/node-not-found.error";
import { QuizNotFoundError } from "../../domain/errors/quiz-not-found.error";
import { RunInProgressError } from "../../domain/errors/run-in-progress.error";
import { RunNotFoundError } from "../../domain/errors/run-not-found.error";
import { StorageNotReadyError } from "../../domain/errors/storage-not-ready.error";
import { TransportUnavailableError } from "../../domain/errors/transport-unavailable.error";
import { UnauthenticatedError } from "../../domain/errors/unauthenticated.error";
import { UserQuotaExhaustedError } from "../../domain/errors/user-quota-exhausted.error";
import type { Logger } from "../../shared/logger";

export function textResult(text: string, structured?: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: "text", text }],
    ...(structured === undefined ? {} : { structuredContent: structured }),
  };
}

// The MCP counterpart of error-handler.middleware.ts (C157): an expected failure becomes a tool error the calling
// model can act on; anything else is logged and answered with a fixed sentence. Never provider or SDK text (C95).
export function toolError(error: unknown, context: { tool: string; keysUrl: string; logger: Pick<Logger, "error"> }): CallToolResult {
  const fail = (text: string): CallToolResult => ({ isError: true, content: [{ type: "text", text }] });
  if (error instanceof UnauthenticatedError) {
    return fail(`${error.message} Create a personal API key at ${context.keysUrl} and send it as "Authorization: Bearer pk_...".`);
  }
  if (error instanceof RunNotFoundError) return fail("No map with that runId is visible to you.");
  if (error instanceof NodeNotFoundError) return fail("No lesson with that nodeId is visible to you.");
  if (error instanceof QuizNotFoundError) return fail("This lesson has no quick check (it had no source to cite).");
  if (error instanceof RunInProgressError || error instanceof UserQuotaExhaustedError) return fail(error.message);
  if (error instanceof StorageNotReadyError || error instanceof DependencyUnavailableError || error instanceof TransportUnavailableError) {
    context.logger.error("mcp tool dependency unavailable", { tool: context.tool, err: error });
    return fail("Polaris is temporarily unavailable. Try again shortly.");
  }
  if (error instanceof EnvError) return fail("Polaris is not fully configured on this server.");
  // Our own expected failures carry messages written for learners.
  if (error instanceof DomainError) return fail(error.message);
  context.logger.error("mcp tool failed", { tool: context.tool, err: error });
  return fail("Something went wrong in Polaris. Try again shortly.");
}
