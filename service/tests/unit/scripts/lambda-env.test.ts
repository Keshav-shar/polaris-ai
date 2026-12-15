import { describe, expect, it } from "vitest";
import { lambdaEnvironment } from "../../../scripts/lambda-env";

const url = (name: string) => `https://sqs.eu-west-1.amazonaws.com/123456789012/${name}`;
const READY: Record<string, string> = {
  QUEUE_MODE: "sqs",
  SSM_PARAMETER_PREFIX: "/polaris",
  SUPABASE_URL: "https://abc.supabase.co",
  NODES_TABLE_NAME: "PolarisNodes",
  NODE_EXPAND_QUEUE_URL: url("polaris-node-expand"),
  ARTICLE_WRITE_QUEUE_URL: url("polaris-article-write"),
  ARTICLE_PRIORITY_QUEUE_URL: url("polaris-article-write-priority"),
  INSIGHT_QUEUE_URL: url("polaris-insight-refresh"),
  LLM_BASE_URL: "https://api.groq.com/openai/v1",
  LLM_MODEL: "openai/gpt-oss-120b",
  LLM_MODELS: "openai/gpt-oss-20b=1000",
};

describe("lambdaEnvironment (C148)", () => {
  it("passes a complete, secret-free env through as Lambda's Variables, dropping empty lines", () => {
    const out = lambdaEnvironment({ ...READY, LLM_TEMPERATURE: "" });
    expect(out.Variables).toEqual(READY);
  });

  it("refuses every secret by name and points at its SSM parameter", () => {
    expect(() => lambdaEnvironment({ ...READY, LLM_API_KEY: "gsk_x" })).toThrow("/polaris/LLM_API_KEY");
    expect(() => lambdaEnvironment({ ...READY, SUPABASE_SERVICE_ROLE_KEY: "eyJ" })).toThrow("secret");
  });

  it("allows a secret name left EMPTY (the example file lists it as a reminder)", () => {
    expect(() => lambdaEnvironment({ ...READY, LLM_API_KEY: "" })).not.toThrow();
  });

  it("refuses names Lambda reserves, unknown names and missing required ones", () => {
    expect(() => lambdaEnvironment({ ...READY, AWS_REGION: "eu-west-1" })).toThrow("reserved");
    expect(() => lambdaEnvironment({ ...READY, LLM_MODLES: "x" })).toThrow("LLM_MODLES is not a variable");
    const { INSIGHT_QUEUE_URL: _dropped, ...missing } = READY;
    expect(() => lambdaEnvironment(missing)).toThrow("INSIGHT_QUEUE_URL is required");
    expect(() => lambdaEnvironment({ ...READY, QUEUE_MODE: "memory" })).toThrow("must be sqs");
  });

  it("runs the service's own value checks, without echoing values", () => {
    let message = "";
    try {
      lambdaEnvironment({ ...READY, NODE_EXPAND_QUEUE_URL: "not a url" });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("NODE_EXPAND_QUEUE_URL");
    expect(message).not.toContain("not a url");
  });

  it("accepts a keyed search provider, whose key lives in SSM", () => {
    expect(() => lambdaEnvironment({ ...READY, SEARCH_PROVIDERS: "wikipedia,openalex" })).not.toThrow();
  });
});

describe("lambdaEnvFromDotenv (us-east-1 deploy)", () => {
  it("keeps only the non-secret Lambda variables of a local .env and computes the build path", async () => {
    const { lambdaEnvFromDotenv } = await import("../../../scripts/lambda-env");
    const local = {
      LLM_BASE_URL: "https://api.groq.com/openai/v1",
      LLM_MODEL: "openai/gpt-oss-120b",
      LLM_API_KEY: "gsk_secret",
      SUPABASE_URL: "https://abc.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "eyJ-secret",
      API_PORT: "4000",
      CORS_ORIGIN: "http://localhost:3000",
      QUEUE_MODE: "memory",
      AWS_ACCESS_KEY_ID: "AKIA",
    };
    const { Variables } = lambdaEnvFromDotenv(local, { region: "us-east-1", account: "123456789012" });
    expect(Variables).toMatchObject({
      QUEUE_MODE: "sqs",
      SSM_PARAMETER_PREFIX: "/polaris",
      NODES_TABLE_NAME: "PolarisNodes",
      NODE_EXPAND_QUEUE_URL: "https://sqs.us-east-1.amazonaws.com/123456789012/polaris-node-expand",
      INSIGHT_QUEUE_URL: "https://sqs.us-east-1.amazonaws.com/123456789012/polaris-insight-refresh",
      SUPABASE_URL: "https://abc.supabase.co",
    });
    expect(JSON.stringify(Variables)).not.toMatch(/secret|AKIA|4000|localhost/);
  });

  it("refuses a malformed region or account", async () => {
    const { lambdaEnvFromDotenv } = await import("../../../scripts/lambda-env");
    expect(() => lambdaEnvFromDotenv({}, { region: "useast1", account: "123456789012" })).toThrow("region");
    expect(() => lambdaEnvFromDotenv({}, { region: "us-east-1", account: "12" })).toThrow("12 digits");
  });
});
