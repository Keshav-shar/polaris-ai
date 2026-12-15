// npm run aws:lambda-env -- [path to the filled .env.lambda] [output json]
//   or: npm run aws:lambda-env -- --from .env --region us-east-1 --account 123456789012 [output json]
// Defaults: .env.lambda -> dist/aws-kit/lambda-env.json (both gitignored). Writes nothing on AWS; the JSON is what
// `aws lambda create-function|update-function-configuration --environment file://...` reads (docs/setup.md).
// Prints variable NAMES only, never values.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parse } from "dotenv";
import { lambdaEnvFromDotenv, lambdaEnvironment } from "./lambda-env";

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
};
const positional = args.filter((arg, i) => !arg.startsWith("--") && !args[i - 1]?.startsWith("--"));

try {
  const from = flag("--from");
  let environment: { Variables: Record<string, string> };
  let output: string;
  if (from !== undefined) {
    const region = flag("--region");
    const account = flag("--account");
    if (region === undefined || account === undefined) throw new Error("--from needs --region and --account");
    environment = lambdaEnvFromDotenv(parse(readFileSync(resolve(from), "utf8")), { region, account });
    output = resolve(positional[0] ?? "dist/aws-kit/lambda-env.json");
  } else {
    environment = lambdaEnvironment(parse(readFileSync(resolve(positional[0] ?? ".env.lambda"), "utf8")));
    output = resolve(positional[1] ?? "dist/aws-kit/lambda-env.json");
  }
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, `${JSON.stringify(environment, null, 2)}\n`);
  console.log(`wrote ${output}: ${Object.keys(environment.Variables).sort().join(", ")} (no secrets)`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
