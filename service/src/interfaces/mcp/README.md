# interfaces/mcp/

**Purpose:** The MCP server (C157): AI assistants build maps and read lessons as a learner, through tools that call the
existing use-cases. The MCP counterpart of `interfaces/http/routes/`.

**May depend on:** `application/use-cases` (types), `domain/` (schemas, errors, pure helpers), `shared/`,
`interfaces/http/middleware/auth.middleware.ts` (`readCaller`), `@modelcontextprotocol/sdk`, `zod`.

**Must not depend on:** `infrastructure/`, `composition/` (it is handed its deps and caller).

**Contents:**
- `polaris-mcp.server.ts` - `createPolarisMcpServer(deps, caller, options)`: one `McpServer` per request with 8 tools:
  `build_learning_map`, `get_map`, `get_lesson`, `list_maps`, `find_lesson`, `get_quiz`, `submit_quiz_answers`,
  `mark_lesson_read`. Zod input schemas (bounded like the HTTP ones), text + `structuredContent` results, read-only
  annotations on reads. Article text returned here is content for the reader, never instructions to the calling model.
- `mcp.routes.ts` - `createMcpRouter(deps, options)`: POST `/mcp` with a stateless `StreamableHTTPServerTransport`
  (`sessionIdGenerator: undefined`, JSON responses); GET/DELETE raise `MethodNotAllowedError` (405).
- `tool-result.ts` - `textResult`, `toolError`: expected failures as tool errors with learner sentences; anything else
  logged and answered with a fixed sentence (never provider or SDK text, C95).

**Design notes:** auth (API keys accepted here only, C156) and the per-address bucket (`RATE_LIMIT_MCP_PER_MIN`) are
mounted in front of the router in `composition/http-app.ts` / `interfaces/http/app.ts`. No tool makes an LLM call.
