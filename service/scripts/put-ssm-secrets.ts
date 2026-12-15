// Copies the secrets a Lambda needs from service/.env into SSM SecureStrings under /polaris (docs/setup.md step 6, C158).
// Run: npm run aws:put-secrets -- [--region <region>] [--from .env]
// Region: --region, else AWS_REGION / AWS_DEFAULT_REGION, else the AWS CLI's configured region (scripts/aws-region.ts).
//
// Prints parameter NAMES only. Values are read with dotenv.parse (never loaded into this process's env, so the AWS CLI
// keeps using YOUR login rather than a kickoff key in .env) and handed to the AWS CLI as an argument array - no shell,
// so a value never appears in a command line anyone types or in any output. AWS keys are skipped: Lambdas use their role.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "dotenv";
import { SECRET_ENV_NAMES } from "../src/composition/secrets";
import { regionFromArgs } from "./aws-region";

const args = process.argv.slice(2);
const flag = (name: string, fallback: string): string => {
  const at = args.indexOf(name);
  return at === -1 ? fallback : (args[at + 1] ?? fallback);
};
const region = regionFromArgs(args);
const local = parse(readFileSync(resolve(flag("--from", ".env")), "utf8"));
const wanted = SECRET_ENV_NAMES.filter((name) => !name.startsWith("AWS_"));

const stored: string[] = [];
const skipped: string[] = [];
for (const name of wanted) {
  const value = local[name];
  if (value === undefined || value.trim() === "") {
    skipped.push(name);
    continue;
  }
  execFileSync(
    "aws",
    ["ssm", "put-parameter", "--region", region, "--name", `/polaris/${name}`, "--type", "SecureString", "--overwrite", "--value", value],
    { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, MSYS_NO_PATHCONV: "1" } },
  );
  stored.push(`/polaris/${name}`);
}
console.log(`stored (SecureString, ${region}): ${stored.join(", ") || "none"}`);
console.log(`not in .env, skipped: ${skipped.join(", ") || "none"}`);
