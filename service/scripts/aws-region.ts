// The AWS region for the deploy scripts, never a literal in code (Q12): the region is the operator's choice.
// Order: an explicit `--region` flag, then AWS_REGION, then AWS_DEFAULT_REGION, then the AWS CLI's configured
// region (`aws configure get region`, i.e. the profile `aws login` set up). Nothing found = a clear error.
import { execFileSync } from "node:child_process";

const REGION_PATTERN = /^[a-z]{2}(-gov)?-[a-z]+-\d$/;

export interface RegionSources {
  flag?: string | undefined;
  env?: Readonly<Record<string, string | undefined>>;
  cliRegion?: () => string | undefined;
}

export function resolveRegion(sources: RegionSources): string {
  const env = sources.env ?? {};
  const candidates: Array<[string, () => string | undefined]> = [
    ["--region", () => sources.flag],
    ["AWS_REGION", () => env.AWS_REGION],
    ["AWS_DEFAULT_REGION", () => env.AWS_DEFAULT_REGION],
    ["aws configure get region", () => sources.cliRegion?.()],
  ];
  for (const [source, read] of candidates) {
    const value = read()?.trim();
    if (value === undefined || value === "") continue;
    if (!REGION_PATTERN.test(value)) throw new Error(`${source} gave "${value}", which is not an AWS region (e.g. us-east-1)`);
    return value;
  }
  throw new Error("no AWS region: pass --region, set AWS_REGION, or run `aws configure set region <region>`");
}

/** The region the AWS CLI is configured with, or undefined when it has none (or the CLI is missing). */
export function awsCliRegion(): string | undefined {
  try {
    return execFileSync("aws", ["configure", "get", "region"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || undefined;
  } catch {
    return undefined;
  }
}

/** Reads `--region <value>` from argv and resolves the region with the process env and the CLI as fallbacks. */
export function regionFromArgs(args: readonly string[], env: Readonly<Record<string, string | undefined>> = process.env): string {
  const at = args.indexOf("--region");
  const flag = at === -1 ? undefined : args[at + 1];
  return resolveRegion({ flag, env, cliRegion: awsCliRegion });
}
