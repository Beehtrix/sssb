# Runbook: deploy

> **Status: pre-cutover.** Nothing deploys yet — steps marked ⛔ are gated on cutover rows
> (`docs/cutover-checklist.md`). This runbook exists now so the shape of a deploy is decided before
> the first one happens.

## The moving parts (ADR-0001)

- Artifact: `sssb package-server`, run in the app after its real-mode `next build`, writes it under
  `.next/sssb-server/` (ADR-0001, addendum 2026-12-18): `server/`, the standalone build with no links in it, its static
  files beside its server.js and a `run.sh` at its root; `server.zip`, the same, the same bytes for the same build; and
  `static/`, the assets bucket's files at their keys (`_next/static/...`, and `public/`'s, `assets/...` among them).
  `sssb check-server` then unpacks the zip, starts it with stand-in values, and fails unless `GET /api/health` answers
  2xx. Both run offline, with no credentials. `run.sh` leaves `HOSTNAME` alone: `SssbApp` sets it to `0.0.0.0` in the
  function's environment, and a `run.sh` that exports another value (`sssb serve-standalone`'s `127.0.0.1`, say)
  breaks requests through the auth provider's proxy (ADR-0001, addendum 2026-11-19); `check-server` fails such a bundle:
  its health request is never answered.
- What `package-server` publishes: everything in `public/` and `.next/static` goes to the assets bucket and into the
  zip, where anyone can read it. It refuses, naming the file and leaving the previous output as it was, a file named
  `.env` or `.env.*` in either tree or a link to one; a link that leads out of the app (in a pnpm workspace, one into
  the app's `node_modules` too), to nothing, or back into a directory that holds it; and a link to `.next` outside
  `.next/static`, into a directory such as `.git`, `.ssh` or `.aws`, or to a file named like a credential
  (`packages/tools/src/server-package/assets.js`). That last list is a deny-list, and it fails open: a file placed in
  `public/` under any other name (`.envrc`, `.npmrc`, `id_rsa`), a link to a secret under a name it does not know
  (`.vault-token`, `kubeconfig`, `token.json`, a `.der` key, a database dump), and a hard link are published as they
  are. A `public/` that is itself a link is checked as a link (one into `.git` or out of the app is refused), but the
  files in it are judged as placed files, by their dotenv name alone. Keep secrets out of the app's directory, or check `public/` for them in your
  pipeline before this step (an allowlist is safeinsights/sssb#1041).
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

## Shipping the code through the stack instead (`serverCode`)

`SssbApp`'s `serverCode` (ADR-0001, addendum 2026-12-18) makes the stack deploy ship the server's code, where the
sequence below ships it with `update-function-code`:

- `code` is the server as a Lambda `Code`: `aws_lambda.Code.fromAsset('<app>/.next/sssb-server/server.zip')`, which CDK
  uploads as it is. Never `fromAsset` of a standalone directory: CDK's zip follows pnpm's links, and the server then
  cannot load its own dependencies.
- `staticAssets` are sources copied into the assets bucket at their own keys, never pruned:
  `[aws_s3_deployment.Source.asset('<app>/.next/sssb-server/static')]`.

A deploy is then `cdk deploy` alone:

- **Migrations first.** The stack runs the Migrator before the server's new code goes live, whenever the Migrator's
  code changed, and fails the deploy when it fails. It runs after the cluster's writer exists.
- **Rollbacks.** A rollback runs nothing: the older Migrator would refuse a database already migrated past it.
- **Static files.** They are in the bucket before the code that names them.

Two cautions:

- Never also run steps 2 to 4 on such a stack: its next deploy would put its own code back.
- Never take `serverCode` out of a deployed stack's props: the server's code would go back to the placeholder, and
  every request would fail until the pipeline shipped the code again.

## Deploy sequence

0. ⛔ When the release changes the stack (`@sssb/cdk`), deploy it first (`cdk deploy` of `apps/<app>/infra/`), before
   any step below ships new code: the server's environment comes from the stack and its code from this pipeline, and a
   new release's code may need a setting only its stack sets. A release that needs this order says so in its notes
   (0.10.0's pg TLS: new code under the old stack's environment verifies the database's certificate against Node's own
   roots and every connection fails). Run `cdk diff` first: a stack deploy leaves the server's live code alone unless it
   lists a change to the `Server` function's `Code` (next section). When it does, build and upload first (steps 1
   and 2), deploy the stack, then run steps 3 and 4 at once.
1. ⛔ Pipeline builds the app in real mode (`pnpm build` in `apps/<app>/`, `APP_MODE=real`), then runs
   `pnpm exec sssb package-server` and `pnpm exec sssb check-server` there (a deployment whose optional ports are not
   at their defaults passes its switches, `--env STORAGE_PROVIDER=none` say, as its stack sets them). The build needs
   every variable a real deployment requires: Next imports each route to collect its configuration, and the real
   adapters refuse a missing one. Give it the deployment's own public values (`NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`,
   which the build compiles in) and the deployment's environment, or stand-ins for its secrets.
2. ⛔ Put `.next/sssb-server/server.zip` where Lambda can take it (`SssbApp` builds no deploy bucket: a bucket of your
   pipeline's, or the zip passed directly while it is under Lambda's upload limit); sync `.next/sssb-server/static/` to
   the assets bucket (`/_next/static/*` and `/assets/*` behaviors are served from S3, not the Lambda).
3. ⛔ Invoke the **Migrator** Lambda and require success before traffic shifts — it runs the same
   `packages/kit/src/db/migrations` registry unit and contract tests run.
4. ⛔ Update the server Lambda's code to the new zip (`aws lambda update-function-code`). `SssbApp` builds no
   version or alias: its Function URL, which CloudFront calls, is on the unqualified function, so the code update is
   the traffic shift.
5. Verify: `GET /api/health` returns `{ ok: true, mode: "real" }` (an app without the route takes the
   starter's, `apps/starter/src/app/api/health/route.ts`); smoke the sign-in page.
6. Record cold-start p50/p95 after the FIRST staging deploy in a build note (`docs/build-notes/`), and size the
   function from the measurement rather than from a guess. It is not a cutover row — nothing is gated on
   it — but it is the number every later performance question starts from.

## When a stack deploy replaces the server's code

`SssbApp` creates the server function with a placeholder (a `run.sh` that runs `node server.js`, with no `server.js`
beside it), and step 4 replaces it with the app's build. CloudFormation sees only the template's `Code`, so a stack
deploy puts the placeholder back on the live function whenever that property changes, and every request then fails
until step 4 runs again. The placeholder's S3 key is fixed, not its content's fingerprint (safeinsights/sssb#334), so
a release that changes its bytes does not change it, and SSSB pins the key
(`packages/cdk/release-snapshots/server-placeholder.json`). The `Code` changes only when your stack changes it
itself (an escape hatch on `sssbApp.server`), when the bootstrap bucket it names changes (another qualifier or
synthesizer), or in a release whose notes say so. `cdk diff` shows each as a change to the `Server` function's `Code`:
then order the deploy as step 0 says, or, if a stack deploy already put the placeholder back, run step 4 with the zip
you last shipped.

## The database refuses connections without TLS

`SssbApp` gives the Aurora cluster a cluster parameter group of its own (`DbParameters…`) with `rds.force_ssl` set to 1,
on both transports (safeinsights/sssb#207; Aurora PostgreSQL 16 defaults it to 0, 17 and later to 1: Aurora's guide,
"Security with Amazon Aurora PostgreSQL"). A new cluster has it from the start. A cluster created by a release before
it gets the group at its next `cdk deploy`, which CloudFormation lists as needing no interruption, and the setting once
its writer is rebooted (AWS's "Overview of parameter groups"; `DBClusterParameterGroupStatus` reads `pending-reboot`
until then): a short outage, and from then on any client without TLS is refused. The `db-tls` cutover row proves it.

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
