import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { Router } from "express";
import { afterEach, describe, expect, it } from "vitest";
import { ApiError } from "../../../../src/domain/schemas/api.schema";
import { type EdgeOptions, createApp } from "../../../../src/interfaces/http/app";
import { createTokenBuckets } from "../../../../src/interfaces/http/middleware/rate-limit.middleware";
import { createLogger } from "../../../../src/shared/logger";

const ORIGIN = "http://localhost:3000";
let server: Server | undefined;

async function stop(): Promise<void> {
  const s = server;
  server = undefined;
  if (s !== undefined) await new Promise<void>((resolve) => s.close(() => resolve()));
}

afterEach(stop);

async function start(edge: Partial<EdgeOptions> = {}, logs: string[] = []): Promise<string> {
  const api = Router();
  api.post("/trees", (_req, res) => {
    res.status(202).json({ runId: "r" });
  });
  api.put("/nodes/:id/progress", (_req, res) => {
    res.json({ ok: true });
  });
  api.get("/trees/:id", (_req, res) => {
    res.json({ ok: true });
  });
  api.get("/boom", () => {
    throw new Error("unexpected");
  });
  api.get("/slow", async (_req, res) => {
    await new Promise((resolve) => setTimeout(resolve, 150));
    res.json({ late: true });
  });
  const app = createApp({
    corsOrigin: ORIGIN,
    version: "1",
    llmConfigured: true,
    logger: createLogger({ write: (_level, line) => logs.push(line) }),
    api,
    edge,
  });
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("token buckets (11S)", () => {
  it("admits a burst of perMinute, refuses the next with the ms until a token returns, refills over time", () => {
    let now = 0;
    const buckets = createTokenBuckets({ perMinute: 5, maxKeys: 100, now: () => now });
    expect([1, 2, 3, 4, 5].map(() => buckets.take("a"))).toEqual([0, 0, 0, 0, 0]);
    expect(buckets.take("a")).toBe(12_000);
    expect(buckets.take("b")).toBe(0);
    now = 6_000;
    expect(buckets.take("a")).toBe(6_000);
    now = 12_000;
    expect(buckets.take("a")).toBe(0);
    expect(buckets.take("a")).toBe(12_000);
  });

  it("a refused request spends nothing, so waiting the stated time always succeeds", () => {
    let now = 0;
    const buckets = createTokenBuckets({ perMinute: 1, maxKeys: 10, now: () => now });
    buckets.take("a");
    const wait = buckets.take("a");
    buckets.take("a");
    now += wait;
    expect(buckets.take("a")).toBe(0);
  });

  it("forgets the least recently seen address past maxKeys", () => {
    const buckets = createTokenBuckets({ perMinute: 1, maxKeys: 2, now: () => 0 });
    buckets.take("a");
    buckets.take("b");
    buckets.take("a");
    buckets.take("c");
    expect(buckets.size()).toBe(2);
    // "b" was the least recently seen, so it was forgotten and comes back with a full bucket; "a" was kept.
    expect(buckets.take("b")).toBe(0);
    expect(buckets.take("c")).toBeGreaterThan(0);
  });
});

describe("rate limits through the app (11S)", () => {
  it("answers the 6th rapid POST /api/trees with 429 rate_limited + Retry-After, readable cross-origin", async () => {
    const base = await start({ treesPerMinute: 5, now: () => 0 });
    const post = () => fetch(`${base}/api/trees`, { method: "POST", headers: { Origin: ORIGIN } });
    for (let i = 0; i < 5; i += 1) expect((await post()).status).toBe(202);
    const refused = await post();
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("12");
    expect(refused.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    expect(refused.headers.get("access-control-expose-headers")).toContain("Retry-After");
    expect(ApiError.parse(await refused.json()).error.code).toBe("rate_limited");
  });

  it("limits other writes on their own bucket and never limits reads", async () => {
    const base = await start({ treesPerMinute: 1, writesPerMinute: 2, now: () => 0 });
    expect((await fetch(`${base}/api/trees`, { method: "POST" })).status).toBe(202);
    const put = () => fetch(`${base}/api/nodes/n/progress`, { method: "PUT" });
    expect((await put()).status).toBe(200);
    expect((await put()).status).toBe(200);
    expect((await put()).status).toBe(429);
    for (let i = 0; i < 10; i += 1) expect((await fetch(`${base}/api/trees/x`)).status).toBe(200);
  });

  it("keys by X-Forwarded-For only when TRUST_PROXY says a proxy sets it", async () => {
    const trusted = await start({ trustProxy: 1, treesPerMinute: 1, now: () => 0 });
    const from = (ip: string) => fetch(`${trusted}/api/trees`, { method: "POST", headers: { "X-Forwarded-For": ip } });
    expect((await from("203.0.113.1")).status).toBe(202);
    expect((await from("203.0.113.2")).status).toBe(202);
    expect((await from("203.0.113.1")).status).toBe(429);
    await stop();

    // Untrusted: a client cannot dodge its bucket by inventing the header.
    const plain = await start({ treesPerMinute: 1, now: () => 0 });
    const spoof = (ip: string) => fetch(`${plain}/api/trees`, { method: "POST", headers: { "X-Forwarded-For": ip } });
    expect((await spoof("198.51.100.1")).status).toBe(202);
    expect((await spoof("198.51.100.2")).status).toBe(429);
  });
});

describe("security headers + request id (11S)", () => {
  it("sends the headers on 200, 404 and 500 alike, and HSTS only behind a trusted proxy", async () => {
    const base = await start();
    for (const path of ["/health", "/nope", "/api/boom"]) {
      const res = await fetch(`${base}${path}`);
      expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; frame-ancestors 'none'");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("x-frame-options")).toBe("DENY");
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
      expect(res.headers.get("strict-transport-security")).toBeNull();
      expect(res.headers.get("x-powered-by")).toBeNull();
    }
    await stop();
    const proxied = await start({ trustProxy: 1 });
    expect((await fetch(`${proxied}/health`)).headers.get("strict-transport-security")).toContain("max-age=");
  });

  it("keeps a plain inbound x-request-id, replaces a hostile one, and logs it with the error", async () => {
    const logs: string[] = [];
    const base = await start({}, logs);
    const kept = await fetch(`${base}/health`, { headers: { "x-request-id": "abc-12345678" } });
    expect(kept.headers.get("x-request-id")).toBe("abc-12345678");
    const replaced = await fetch(`${base}/health`, { headers: { "x-request-id": 'evil" injected=1' } });
    expect(replaced.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
    const failed = await fetch(`${base}/api/boom`);
    expect(failed.status).toBe(500);
    const id = failed.headers.get("x-request-id");
    expect(logs.some((line) => JSON.parse(line).requestId === id)).toBe(true);
  });
});

describe("request timeout (11S)", () => {
  it("answers 503 request_timeout once, then drops the route's late reply without crashing", async () => {
    const logs: string[] = [];
    const base = await start({ requestTimeoutMs: 40 }, logs);
    const res = await fetch(`${base}/api/slow`);
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).not.toBeNull();
    expect(ApiError.parse(await res.json()).error.code).toBe("request_timeout");
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(logs.some((line) => JSON.parse(line).msg === "request finished after it timed out")).toBe(true);
    expect((await fetch(`${base}/health`)).status).toBe(200);
  });
});
