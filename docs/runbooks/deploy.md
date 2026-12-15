# Runbook: deploy

> **Status: pre-cutover.** Nothing deploys yet — steps marked ⛔ are gated on cutover rows
> (`docs/cutover-checklist.md`). This runbook exists now so the shape of a deploy is decided before
> the first one happens.

## The moving parts (ADR-0001)

- Artifact: the `output: 'standalone'` build zipped with `run.sh` at its root (the exact thing
  `pnpm start:demo` runs locally via `sssb serve-standalone`). `run.sh` leaves `HOSTNAME` alone: `SssbApp` sets it to
  `0.0.0.0` in the function's environment, and a `run.sh` that exports another value (`sssb serve-standalone`'s
  `127.0.0.1`, say) breaks requests through the auth provider's proxy (ADR-0001, addendum 2026-11-19).
- Stack: `apps/<app>/infra/`, one stack holding SSSB's `SssbApp` construct
  (`packages/cdk`) — server Lambda + Web Adapter layer, CloudFront, S3 assets, migrator Lambda, Aurora
  Serverless v2, in one of two network shapes (`apps/showcase/infra/README.md`: the Lambdas in the VPC with a
  NAT gateway, or outside it on the RDS Data API). It is a draft you take over, and it can move into your own
  infrastructure repo: it reads two things from the app, `apps/<app>/config/app.ts` and
  `apps/<app>/config/params.ts` (for `params.database.transport`), and hands the construct the app's
  directory, from which it resolves the framework's migrator.
- Pipeline: yours (cutover `deploy-pipeline`). `.github/workflows/checks.yml` runs checks and **never
  deploys**, deliberately — the deploy pipeline is the piece most tied to an organisation's accounts and
  approval gates, so SSSB declines to guess it.

## Deploy sequence

0. ⛔ When the release changes the stack (`@sssb/cdk`), deploy it first (`cdk deploy` of `apps/<app>/infra/`), before
   any step below ships new code: the server's environment comes from the stack and its code from this pipeline, and a
   new release's code may need a setting only its stack sets. A release that needs this order says so in its notes
   (0.10.0's pg TLS: new code under the old stack's environment verifies the database's certificate against Node's own
   roots and every connection fails). Run `cdk diff` first: a stack deploy leaves the server's live code alone unless it
   lists a change to the `Server` function's `Code` (next section). When it does, build and upload first (steps 1
   and 2), deploy the stack, then run steps 3 and 4 at once.
1. ⛔ Pipeline builds `pnpm build` (real mode env), zips the app's `.next/standalone` + static assets
   (build outputs live under the app — `apps/showcase/` today). Monorepo caveat: Next nests the
   standalone output under the app's path relative to the workspace root, so `server.js` is NOT at the
   zip root — `packages/tools/src/commands/serve-standalone.js` shows where to find it and where the static assets have
   to land beside it.
2. ⛔ Put the zip where Lambda can take it (`SssbApp` builds no deploy bucket: a bucket of your pipeline's, or the
   zip passed directly while it is under Lambda's upload limit); sync the app's `.next/static` + `public/` to the assets bucket
   (`/_next/static/*` and `/assets/*` behaviors are served from S3, not the Lambda).
3. ⛔ Invoke the **Migrator** Lambda and require success before traffic shifts — it runs the same
   `packages/kit/src/db/migrations` registry unit and contract tests run.
4. ⛔ Update the server Lambda's code to the new zip (`aws lambda update-function-code`). `SssbApp` builds no
   version or alias: its Function URL, which CloudFront calls, is on the unqualified function, so the code update is
   the traffic shift.
5. Verify: `GET /api/health` returns `{ ok: true, mode: "real" }`; smoke the sign-in page.
6. Record cold-start p50/p95 after the FIRST staging deploy in `docs/build-notes.md`, and size the
   function from the measurement rather than from a guess. It is not a cutover row — nothing is gated on
   it — but it is the number every later performance question starts from.

## When a stack deploy replaces the server's code

`SssbApp` creates the server function with a placeholder (a `run.sh` that runs `node server.js`, with no `server.js`
beside it), and step 4 replaces it with the app's build. CloudFormation sees only the template's `Code`, so a stack
deploy puts the placeholder back on the live function whenever that property changes, and every request then fails
until step 4 runs again. The property is the placeholder's S3 location: the CDK bootstrap bucket, and a key that is the
fingerprint of the placeholder's files. So it changes when:

- a release changes the placeholder. SSSB pins its fingerprint (`packages/cdk/release-snapshots/server-placeholder.json`),
  so that release says so in its notes, as an operator action;
- your stack changes the server's `Code` itself (an escape hatch on `sssbApp.server`), or the bootstrap bucket it
  names (another qualifier or synthesizer);
- an `aws-cdk-lib` upgrade fingerprints assets differently.

`cdk diff` shows each case as a change to the `Server` function's `Code`. Order the deploy as step 0 says, or, if a stack
deploy already put the placeholder back, run step 4 with the zip you last shipped.

## Upgrading a deployed stack: the database refuses connections without TLS

From the release that added it (safeinsights/sssb#207), `SssbApp` gives the Aurora cluster a cluster parameter group of
its own (`DbParameters…`) with `rds.force_ssl` set to 1, on both transports. A new cluster refuses a connection without
TLS from the start. On a cluster that already exists:

1. `cdk deploy` attaches the group. CloudFormation lists the change as "No interruption", and the cluster keeps serving.
2. The setting applies once the instances are rebooted: AWS's guide says to reboot the cluster's instances after its
   cluster parameter group changes ("Overview of parameter groups", Aurora User Guide), and CloudFormation warns that
   the instances might need a reboot, with an outage while they restart (`AWS::RDS::DBCluster`,
   `DBClusterParameterGroupName`). `aws rds describe-db-clusters` shows `DBClusterParameterGroupStatus` as
   `pending-reboot` on the writer until then. Reboot the writer in a quiet window (`aws rds reboot-db-instance`): the
   database is unavailable while it restarts. A deployment that skips this gets the setting at the instance's next
   restart (maintenance or a patch), so do it deliberately rather than leave it to that.
3. Before the reboot, move every other client of the cluster (a `psql` from a bastion, a tool, another service) to
   TLS: after it, a client without TLS is refused. SSSB's own Lambdas already connect with TLS on `pg`.
4. Prove it with the `db-tls` row of the cutover checklist.

Aurora PostgreSQL 16, the engine `SssbApp` deploys, defaults `rds.force_ssl` to 0; versions 17 and later default it
to 1 (Aurora's guide, "Security with Amazon Aurora PostgreSQL").

## Teardown

Deleting a stack can fail on `SssbApp`'s Lambda@Edge function (the origin request's body hash): a function CloudFront
has replicated cannot be deleted until CloudFront drops the replicas, up to a few hours after the distribution goes.
Delete the stack again then. A stack with an explicit region outside us-east-1 keeps that function in a us-east-1
stack of its own (`edge-<region>-…`): delete that one after the app's stack, which depends on it. Deploying such a
stack, name it (`cdk deploy <stack>` deploys the us-east-1 one first) or pass `--all`; `--exclusively` skips the
us-east-1 stack, and a first deploy then fails reading its function's ARN.

## Rollback

Update the server Lambda's code back to the previous zip, so keep it (with no alias there is no earlier version to
point at; assets are content-hashed, no rollback needed). Migrations
are expand-only by convention — never destructive in the same release as the code that stops using a
column.

## Local rehearsal (works today)

```sh
pnpm build:demo && pnpm start:demo   # the same standalone artifact, fake adapters, demo badge
curl "localhost:$(pnpm exec sssb port showcase)/api/health"
```
