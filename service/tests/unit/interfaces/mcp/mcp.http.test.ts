import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Router } from "express";
import { afterEach, describe, expect, it } from "vitest";
import type { AuthVerifierPort } from "../../../../src/application/ports/auth-verifier.port";
import { createManageApiKeys, createResolveApiKey } from "../../../../src/application/use-cases/api-keys.use-case";
import { createEstimateBuild } from "../../../../src/application/use-cases/estimate-build.use-case";
import { ApiError } from "../../../../src/domain/schemas/api.schema";
import { ApiKeysResponse, CreatedApiKey } from "../../../../src/domain/schemas/api-key.schema";
import { createMemoryApiKeyStore } from "../../../../src/infrastructure/memory/memory-api-key.store";
import { createApp } from "../../../../src/interfaces/http/app";
import { createAuthMiddleware } from "../../../../src/interfaces/http/middleware/auth.middleware";
import { createKeysRouter } from "../../../../src/interfaces/http/routes/keys.routes";
import { createMcpRouter } from "../../../../src/interfaces/mcp/mcp.routes";
import type { PolarisMcpDeps } from "../../../../src/interfaces/mcp/polaris-mcp.server";
import { createLogger } from "../../../../src/shared/logger";

const alice = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const runId = "11111111-1111-4111-8111-111111111111";
let server: Server | undefined;

afterEach(async () => {
  const s = server;
  server = undefined;
  if (s !== undefined) await new Promise<void>((resolve) => s.close(() => resolve()));
});

// The real app, auth middleware, keys router and /mcp router; a fake Supabase verifier ("jwt-alice" is Alice) and a
// memory key store. The MCP deps record who each call ran as.
async function start() {
  const store = createMemoryApiKeyStore();
  let seq = 0;
  const manage = createManageApiKeys({
    apiKeys: store,
    ids: { next: () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}` },
    randomBytes: (size) => new Uint8Array(size).fill(seq + 7),
  });
  const verifier: AuthVerifierPort = { verify: async (token) => (token === "jwt-alice" ? { userId: alice } : undefined) };
  const callers: unknown[] = [];
  const deps = {
    startTreeBuild: () => ({ execute: async (_p: string, options?: { caller?: unknown }) => (callers.push(options?.caller), { runId }) }),
    listRuns: () => ({ execute: async (_l: number, q?: { caller?: unknown }) => (callers.push(q?.caller), { runs: [] }) }),
    estimateBuild: () => createEstimateBuild({ maxNodesPerRun: 500 }),
  } as unknown as PolarisMcpDeps;

  const api = Router();
  api.use(createAuthMiddleware(verifier));
  api.use("/keys", createKeysRouter({ manageApiKeys: () => manage }));
  api.get("/whoami", (_req, res) => {
    res.json({ ok: true });
  });
  const mcp = Router();
  mcp.use(createAuthMiddleware(verifier, { apiKeys: createResolveApiKey({ apiKeys: store }) }));
  mcp.use(createMcpRouter(deps, { uiOrigin: "https://p.example", version: "1", logger: { error: () => {} } }));
  const app = createApp({ corsOrigin: "http://x", version: "1", llmConfigured: true, logger: createLogger({ write: () => {} }), api, mcp });
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, callers };
}

async function mcpClient(base: string, token?: string) {
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: token === undefined ? {} : { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: "t", version: "1" });
  await client.connect(transport);
  return client;
}

const json = { "content-type": "application/json" };

describe("/api/keys + /mcp over HTTP (C156, C157)", () => {
  it("a signed-in learner creates a key (shown once), lists it without the key, and the key works on /mcp as them", async () => {
    const { base, callers } = await start();
    const created = await fetch(`${base}/api/keys`, { method: "POST", headers: { ...json, Authorization: "Bearer jwt-alice" }, body: JSON.stringify({ name: "Claude Desktop" }) });
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const { key, prefix } = CreatedApiKey.parse(await created.json());
    expect(key.startsWith(prefix)).toBe(true);

    const listed = ApiKeysResponse.parse(await (await fetch(`${base}/api/keys`, { headers: { Authorization: "Bearer jwt-alice" } })).json());
    expect(listed.keys).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain(key);

    const client = await mcpClient(base, key);
    const result = await client.callTool({ name: "build_learning_map", arguments: { prompt: "teach me photosynthesis" } });
    expect(result.isError).toBeFalsy();
    expect(callers).toEqual([{ userId: alice }]);
    await client.close();
  });

  it("a key is refused on the web API, so it cannot manage keys or act there", async () => {
    const { base } = await start();
    const created = CreatedApiKey.parse(
      await (await fetch(`${base}/api/keys`, { method: "POST", headers: { ...json, Authorization: "Bearer jwt-alice" }, body: JSON.stringify({ name: "k" }) })).json(),
    );
    for (const [method, path] of [["GET", "/api/whoami"], ["GET", "/api/keys"], ["POST", "/api/keys"]] as const) {
      const res = await fetch(`${base}${path}`, { method, headers: { ...json, Authorization: `Bearer ${created.key}` }, ...(method === "POST" ? { body: '{"name":"x"}' } : {}) });
      expect(res.status).toBe(401);
      expect(ApiError.parse(await res.json()).error.message).toContain("/mcp");
    }
  });

  it("a revoked or unknown key is a 401 on /mcp; no key at all is an anonymous caller", async () => {
    const { base, callers } = await start();
    const auth = { ...json, Authorization: "Bearer jwt-alice" };
    const created = CreatedApiKey.parse(await (await fetch(`${base}/api/keys`, { method: "POST", headers: auth, body: '{"name":"k"}' })).json());
    expect((await fetch(`${base}/api/keys/${created.id}`, { method: "DELETE", headers: auth })).status).toBe(204);
    expect((await fetch(`${base}/api/keys/${created.id}`, { method: "DELETE", headers: auth })).status).toBe(404);

    await expect(mcpClient(base, created.key)).rejects.toThrow();
    await expect(mcpClient(base, `pk_${"A".repeat(43)}`)).rejects.toThrow();

    const anonymous = await mcpClient(base);
    await anonymous.callTool({ name: "list_maps", arguments: { scope: "public" } });
    expect(callers).toEqual([undefined]);
    await anonymous.close();
  });

  it("key management needs a signed-in learner, a name, and stops at the cap", async () => {
    const { base } = await start();
    expect((await fetch(`${base}/api/keys`)).status).toBe(401);
    const auth = { ...json, Authorization: "Bearer jwt-alice" };
    expect((await fetch(`${base}/api/keys`, { method: "POST", headers: auth, body: '{"name":""}' })).status).toBe(400);
    expect((await fetch(`${base}/api/keys`, { method: "POST", headers: auth, body: '{"name":"k","extra":1}' })).status).toBe(400);
    for (let i = 0; i < 5; i += 1) {
      expect((await fetch(`${base}/api/keys`, { method: "POST", headers: auth, body: `{"name":"k${i}"}` })).status).toBe(201);
    }
    const sixth = await fetch(`${base}/api/keys`, { method: "POST", headers: auth, body: '{"name":"k6"}' });
    expect(sixth.status).toBe(409);
    expect(ApiError.parse(await sixth.json()).error.code).toBe("api_key_limit");
  });

  it("GET and DELETE on /mcp answer 405 with Allow: POST (stateless, no stream, no session)", async () => {
    const { base } = await start();
    for (const method of ["GET", "DELETE"]) {
      const res = await fetch(`${base}/mcp`, { method });
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("POST");
    }
  });
});
