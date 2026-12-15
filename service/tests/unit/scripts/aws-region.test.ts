import { describe, expect, it } from "vitest";
import { resolveRegion } from "../../../scripts/aws-region";

describe("resolveRegion (no region literal in the deploy scripts, Q12)", () => {
  const cli = (region: string | undefined) => () => region;

  it("prefers --region, then AWS_REGION, then AWS_DEFAULT_REGION, then the AWS CLI's region", () => {
    const env = { AWS_REGION: "eu-west-1", AWS_DEFAULT_REGION: "ap-south-1" };
    expect(resolveRegion({ flag: "us-west-2", env, cliRegion: cli("ca-central-1") })).toBe("us-west-2");
    expect(resolveRegion({ env, cliRegion: cli("ca-central-1") })).toBe("eu-west-1");
    expect(resolveRegion({ env: { AWS_DEFAULT_REGION: "ap-south-1" }, cliRegion: cli("ca-central-1") })).toBe("ap-south-1");
    expect(resolveRegion({ env: {}, cliRegion: cli("us-east-1") })).toBe("us-east-1");
  });

  it("skips blank values (an empty AWS_REGION= line in .env) instead of using them", () => {
    expect(resolveRegion({ flag: " ", env: { AWS_REGION: "" }, cliRegion: cli("us-east-1") })).toBe("us-east-1");
  });

  it("does not ask the CLI when an earlier source answers", () => {
    let asked = false;
    resolveRegion({ env: { AWS_REGION: "us-east-1" }, cliRegion: () => ((asked = true), "eu-west-1") });
    expect(asked).toBe(false);
  });

  it("refuses when no source names a region, rather than guessing one", () => {
    expect(() => resolveRegion({ env: {}, cliRegion: cli(undefined) })).toThrow("no AWS region");
  });

  it("refuses a value that is not a region, naming where it came from", () => {
    expect(() => resolveRegion({ flag: "--account" })).toThrow("--region");
    expect(() => resolveRegion({ env: { AWS_REGION: "us east 1" } })).toThrow("AWS_REGION");
    expect(resolveRegion({ flag: "us-gov-west-1" })).toBe("us-gov-west-1");
  });
});
