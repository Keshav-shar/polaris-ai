import type { AddressInfo } from "node:net";
import type { Express } from "express";
import { describe, expect, it } from "vitest";
import { createServerlessApp } from "../../../src/composition/serverless-app";
import { createLogger } from "../../../src/shared/logger";

const quiet = createLogger({ write: () => {} });
const queue = (name: string) => `https://sqs.eu-west-1.amazonaws.com/123456789012/${name}`;
const PRODUCTION = {
  QUEUE_MODE: "sqs",
  AWS_REGION: "eu-west-1",
  AWS_ACCESS_KEY_ID: "AKIAEXAMPLE",
  AWS_SECRET_ACCESS_KEY: "secret-example",
  NODES_TABLE_NAME: "PolarisNodes",
  NODE_EXPAND_QUEUE_URL: queue("polaris-node-expand"),
  ARTICLE_WRITE_QUEUE_URL: queue("polaris-article-write"),
  ARTICLE_PRIORITY_QUEUE_URL: queue("polaris-article-write-priority"),
  SUPABASE_URL: "https://abc.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-example",
  CORS_ORIGIN: "https://polaris-ui.vercel.app",
  TRUST_PROXY: "1",
};

async function get(app: Express, path: string): Promise<{ status: number; body: unknown; headers: Headers }> {
  const server = await new Promise<import("node:http").Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`);
    return { status: res.status, body: await res.json(), headers: res.headers };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("serverless app (Phase 14, Vercel)", () => {
  it("serves the API under the production shape: sqs + Supabase, HSTS behind Vercel's proxy", async () => {
    const app = createServerlessApp(PRODUCTION, "1.2.3", { logger: quiet, startup: false });
    const res = await get(app, "/health");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "ok", version: "1.2.3", authRequired: true });
    expect(res.headers.get("strict-transport-security")).toContain("max-age=");
  });

  it("refuses the in-memory build path: 503 service_misconfigured on every route, naming the variable", async () => {
    const app = createServerlessApp({ ...PRODUCTION, QUEUE_MODE: "memory" }, "1", { logger: quiet, startup: false });
    for (const path of ["/health", "/api/trees/x"]) {
      const res = await get(app, path);
      expect(res.status).toBe(503);
      expect(JSON.stringify(res.body)).toContain("QUEUE_MODE");
    }
  });

  it("refuses sqs without Supabase (the Lambdas write the tree to Postgres)", async () => {
    const { SUPABASE_URL: _u, SUPABASE_SERVICE_ROLE_KEY: _k, ...noDb } = PRODUCTION;
    const res = await get(createServerlessApp(noDb, "1", { logger: quiet, startup: false }), "/health");
    expect(res.status).toBe(503);
    expect(JSON.stringify(res.body)).toContain("SUPABASE_URL");
  });

  it("an invalid env answers 503 with the variable names and never their values", async () => {
    const res = await get(
      createServerlessApp({ ...PRODUCTION, NODE_EXPAND_QUEUE_URL: "not-a-url-secretish" }, "1", { logger: quiet, startup: false }),
      "/health",
    );
    expect(res.status).toBe(503);
    expect(JSON.stringify(res.body)).toContain("NODE_EXPAND_QUEUE_URL");
    expect(JSON.stringify(res.body)).not.toContain("secretish");
  });

  it("the real entry (api/index.ts) imports and answers - here 503, because the test env is not production", async () => {
    const entry = (await import("../../../api/index")).default as Express;
    const res = await get(entry, "/health");
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ error: { code: "service_misconfigured" } });
  });
});
