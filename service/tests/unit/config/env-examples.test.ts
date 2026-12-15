import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "dotenv";
import { describe, expect, it } from "vitest";
import { lambdaEnvironment, LAMBDA_REQUIRED } from "../../../scripts/lambda-env";
import { SECRET_ENV_NAMES } from "../../../src/composition/secrets";
import { ENV_NAMES, parseEnv } from "../../../src/config/env";

// C149: the example files are the user's checklist, so they must name every variable the service reads and nothing it
// does not. A new variable added to the schema without its example line fails here.
const root = join(__dirname, "..", "..", "..");
const read = (name: string) => readFileSync(join(root, name), "utf8");
const local = parse(read(".env.example"));
const vercel = parse(read(".env.vercel.example"));
const lambda = parse(read(".env.lambda.example"));
// Read by the schema but deliberately not a line in the local file.
const NOT_LOCAL = new Set(["SSM_PARAMETER_PREFIX", "SEARCH_PROVIDER"]);

describe("env example files (C149)", () => {
  it("the local example lists every variable the service reads, and nothing else", () => {
    const expected = ENV_NAMES.filter((name) => !NOT_LOCAL.has(name)).sort();
    expect(Object.keys(local).sort()).toEqual(expected);
  });

  it("every name in every example is one the service reads", () => {
    for (const file of [vercel, lambda]) {
      for (const name of Object.keys(file)) expect(ENV_NAMES).toContain(name);
    }
  });

  it("the local example starts as it is (memory mode, nothing required)", () => {
    expect(() => parseEnv(local)).not.toThrow();
  });

  it("no example carries a secret value", () => {
    for (const file of [local, vercel, lambda]) {
      for (const name of SECRET_ENV_NAMES) expect(file[name] ?? "").toBe("");
    }
  });

  it("the Lambda example names no secret at all, has every required name, and converts once filled", () => {
    for (const name of SECRET_ENV_NAMES) expect(Object.keys(lambda)).not.toContain(name);
    for (const name of LAMBDA_REQUIRED) expect(Object.keys(lambda)).toContain(name);
    const url = (queue: string) => `https://sqs.eu-west-1.amazonaws.com/123456789012/${queue}`;
    const filled = {
      ...lambda,
      NODE_EXPAND_QUEUE_URL: url("polaris-node-expand"),
      ARTICLE_WRITE_QUEUE_URL: url("polaris-article-write"),
      ARTICLE_PRIORITY_QUEUE_URL: url("polaris-article-write-priority"),
      INSIGHT_QUEUE_URL: url("polaris-insight-refresh"),
      SUPABASE_URL: "https://abc.supabase.co",
    };
    expect(lambdaEnvironment(filled).Variables.QUEUE_MODE).toBe("sqs");
  });

  it("the Vercel example is the sqs kickoff shape: no LLM key, a trusted proxy hop", () => {
    expect(vercel.QUEUE_MODE).toBe("sqs");
    expect(vercel.TRUST_PROXY).toBe("1");
    expect(Object.keys(vercel)).not.toContain("LLM_API_KEY");
    for (const name of ["AWS_REGION", "NODES_TABLE_NAME", "NODE_EXPAND_QUEUE_URL", "ARTICLE_WRITE_QUEUE_URL", "SUPABASE_URL", "CORS_ORIGIN"]) {
      expect(Object.keys(vercel)).toContain(name);
    }
  });
});
