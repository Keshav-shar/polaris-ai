import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Router } from "express";
import { MethodNotAllowedError } from "../../domain/errors/method-not-allowed.error";
import { readCaller } from "../http/middleware/auth.middleware";
import { createPolarisMcpServer, type PolarisMcpDeps, type PolarisMcpOptions } from "./polaris-mcp.server";

// Mounted at /mcp (C157). Stateless Streamable HTTP: every POST gets its own server + transport, which is what lets it
// run as a serverless function (no session to keep between requests) and makes each call act as exactly the caller its
// own Authorization header names. JSON responses, no SSE stream: every tool answers at once (a build is kicked off,
// never awaited). Auth and the per-address bucket are mounted in front of this router (app.ts / http-app.ts).
export function createMcpRouter(deps: PolarisMcpDeps, options: PolarisMcpOptions): Router {
  const router = Router();

  router.post("/", async (req, res) => {
    const server = createPolarisMcpServer(deps, readCaller(res), options);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });

  // No event stream to open and no session to end.
  router.all("/", () => {
    throw new MethodNotAllowedError(["POST"]);
  });

  return router;
}
