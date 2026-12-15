# infra/aws/

**Purpose:** The JSON documents the AWS CLI reads when YOU create Polaris's AWS resources (C148). These are not IaC:
nothing here runs or creates anything. The commands that use them, in order, are in `docs/setup.md` → "AWS setup".
Claude never provisions AWS.

**May depend on:** Nothing.

**Must not depend on:** `service/src` imports.

**Contents** (placeholders `<REGION>`, `<ACCOUNT_ID>`, `<ALERT_EMAIL>`; setup step 0 fills them into
`service/dist/aws-kit/`, which is gitignored):
- `lambda-role-trust.json` - lets Lambda assume `polaris-lambda-role`.
- `lambda-role-policy.json` - the role's inline policy, least privilege: consume the 4 work queues + 2 DLQs, send to
  the 4 work queues, Get/Put/UpdateItem on `PolarisNodes`, `ssm:GetParametersByPath` on `/polaris` (aws-retrofit.md §IAM).
  These are exactly the SDK commands the code issues (`GetCommand`, `PutCommand`, `UpdateCommand`, `SendMessage(Batch)`,
  `GetParametersByPath`).
- `kickoff-user-policy.json` - IAM user `polaris-kickoff` (Express): send to the expand + priority queues,
  UpdateItem for `markBoosted` (A20, A24).
- `budget.json`, `budget-notifications.json` - $1/month cost budget; email on the first cent and on a forecast over $1.
- `queue-dlq.json` - DLQs: 14-day retention, 180 s visibility (>= the dead-letter handler's 30 s timeout).
- `queue-<name>.json` - work queues: visibility 6 x the consuming Lambda's timeout, redrive to the matching DLQ after
  3 receives (`QUEUE.MAX_RECEIVES`).

**Design notes:** a change to an IAM action list must match a change in the code's SDK calls; a new queue needs its
own file here, a step in `docs/setup.md`, and `scripts/local-aws.ts` (`QUEUES`) for local parity.
