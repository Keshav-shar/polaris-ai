# infra/

**Purpose:** Infrastructure notes. There is no IaC: you create the AWS resources by hand (`docs/setup.md` → "AWS setup"), as the design doc intends. `aws/` holds the JSON documents those CLI commands read (C148). Local Docker parity (not hosting) lives in `local/` from Phase 13 (C109).

**May depend on:** Nothing.

**Must not depend on:** service/src imports.

**Planned contents:**
- `local/compose.yaml` + `local/README.md` (Phase 13, C109): ElasticMQ (SQS API, 2 queues + 2 DLQs, redrive = `QUEUE.MAX_RECEIVES`), DynamoDB Local + an init job creating `PolarisNodes`, and `api` + `worker` built from `service/Dockerfile`. Postgres/Auth come from `npx supabase start`, never duplicated here.
- AWS resource list and settings: `docs/aws-retrofit.md`.

**Design notes:**
- If IaC is ever added (CDK), it must reproduce exactly the manual resources, and stay free-tier.
- Accounts created after 2025-07-15 get a credit-based Free Plan. Confirm each service before deploy; set the $1 budget alarm first.

**Built (Phase 13, 2026-11-07):** `local/compose.yaml` - ElasticMQ 1.6.11 + DynamoDB Local 2.6.1 by default, `api` +
`worker` under the `app` profile; the table and queues are created by `npm --prefix service run aws:local`, not an
init container. See `docs/setup.md` "Local AWS parity".

**Added 2026-11-10 (C148):** `aws/` - IAM policies, budget and queue attributes as CLI input files, with placeholders. These are
documents, not a provisioning script.
