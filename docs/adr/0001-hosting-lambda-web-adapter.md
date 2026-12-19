# ADR-0001 — Hosting: Next.js standalone on Lambda via Web Adapter

- Status: Accepted
- Approver: JP Slavinsky
- Date: 2026-08-01

## Context

The scaffold targets AWS-native serverless hosting with cheap per-PR preview environments. Two shapes
were considered.

**Next `output: 'standalone'` behind the AWS Lambda Web Adapter.** The standalone build is an ordinary
Node HTTP server; the Web Adapter layer translates a Lambda invocation into a request to it. The
deployed process is the same server `pnpm start` runs locally, so hosting changes nothing about how the
app behaves.

**OpenNext.** It buys distributed ISR and split functions, and costs SQS/DynamoDB machinery, more moving
parts, and a structural dependency on Next.js internals that has to chase every Next release — its
compatibility with a given Next version is a project you neither control nor can fix quickly.

The deciding consideration is this repo's central discipline (`docs/development-approach.md`): dev, demo
and production run identical code paths. An adapter that re-implements the Next runtime breaks that
guarantee at the one point where it is hardest to debug, and makes every Next upgrade wait on a third
party.

## Decision

**Next standalone in one Lambda behind the AWS Lambda Web Adapter layer.** The stack is authored as a
CDK draft in `infra/` (`infra/stack.ts`):

- One `Server` function (`nodejs22.x`) carrying the Web Adapter layer, exposed by a Function URL and
  fronted by CloudFront.
- `/_next/static/*` and `/assets/*` served from an S3 assets bucket through origin access control, never
  from the Lambda.
- A separate small **migrator** Lambda bundling the same migration registry the unit and contract tests
  run (`packages/keel/src/db/migrations`), invoked and required to succeed before traffic shifts.
- Aurora PostgreSQL Serverless v2, reached directly — no RDS Proxy. `serverlessV2MinCapacity` is 0
  outside production, so a dormant preview environment costs nothing.
- CloudWatch alarms on server errors and throttles, plus a budget alarm.

`infra/` is a **draft an adopter takes over**, not a finished deployment. `pnpm --filter infra synth` is
its verification bar: green, offline, zero credentials. Nothing deploys until the `cloud-accounts` and
`recurring-cost` rows of `docs/cutover-checklist.md` close. Deploys run through the adopter's own
pipeline — `.github/workflows/checks.yml` runs checks and never deploys, because the deploy pipeline is
the piece most tightly bound to an organisation's accounts and approval gates. Moving the stack out into
a dedicated infrastructure repo is a supported end state: `infra/` imports exactly one thing from the app
(`apps/showcase/config/app`), so the seam is one line wide.

## Consequences

- The deployed artifact is the same server you run locally — dev, demo and production run identical code
  paths, which is the property the rest of the scaffold is built on.
- Next version upgrades don't wait on an adapter project.
- Known trade: **no cross-instance ISR.** ISR writes land on per-instance ephemeral disk, so the app
  relies on explicit caching and dynamic rendering. A real ISR requirement is the trigger to revisit
  OpenNext, and it is the only one.
- Image optimization runs in the same Lambda; revisit only if it becomes a measured problem.
- One NAT gateway carries the in-VPC Lambda's egress to hosted auth/email/LLM services. That is a
  standing cost, named in the stack and gated by `recurring-cost`.
- The deploy shape is rehearsable before any account exists: `pnpm build:demo && pnpm start:demo` runs
  the identical standalone artifact locally against fake adapters (`docs/runbooks/deploy.md`).

## Addendum (2026-11-16): the Lambdas outside the VPC, as a deployment choice

The Decision's network shape stays the default: both Lambdas inside the VPC, and one NAT gateway for their
egress. The app's `params.database.transport` now chooses between two shapes (`infra/stack.ts`):

- **`pg` (default):** unchanged. The cluster synthesizes exactly as before, and both Lambdas now say
  `DATABASE_TRANSPORT=pg` explicitly.
- **`data-api` (opt-in):** the RDS Data API transport, from ADR-0002's addendum of the same date.
    - Only the Aurora cluster lives in the VPC, in isolated subnets with no NAT gateway and no internet
      gateway.
    - The server and migrator Lambdas run outside any VPC and reach Aurora through the RDS Data API, which
      the cluster enables.
    - IAM is the whole boundary. Each function gets the Data API actions on this one cluster's ARN and read
      on its secret (CDK's `grantDataApiAccess`), and nothing else database-related.

**What it buys:**

- no NAT gateway, the standing cost the Consequences named;
- no VPC attachment for the Lambdas;
- no database credential in the function's configuration, because the Data API reads the secret itself.
  The `db-credential-not-in-env` cutover row therefore does not arise on this shape.

**What it costs:**

- Every SQL statement is an HTTPS round trip. A `withTenant` is at least BeginTransaction, one setup
  statement, the queries, and Commit.
- The Data API's limits apply to the app and to its migrations: 1 MiB responses, 45 seconds per call,
  one hour per transaction (AWS's `BeginTransaction` API reference; the doc comment in the installed
  `@aws-sdk/client-rds-data` 3.1169.0 still says 24 hours).
- Anyone holding both the IAM grant and the secret can run SQL as the database user, so the grant is
  scoped to the one cluster. That user is the cluster's master user, as on `pg` today. Closing
  `db-role-not-superuser` on this shape means a second, non-superuser secret, and a hand-written grant
  on that secret instead of CDK's.

**Why the VPC path stays the default:**

- The Data API transport is proven only through an emulator until the `data-api` cutover row closes.
- A socket has lower latency per statement.
- A migration or query that cannot fit the Data API's limits needs the socket.

**Decide before the first deploy.** On an existing stack a switch does not replace anything: the new
subnets' CIDRs overlap the old ones, so the update fails and rolls back. Changing shape means a new
stack and a restore from a snapshot.

`pnpm --filter infra synth` now runs `infra/check-shapes.ts` after `cdk synth`. It builds BOTH shapes and
checks each against the runtime's own list of required variables, so the opt-in shape is built by a gate
even though the app's params choose `pg`. It was also run offline by hand for both shapes. The `data-api` shape has:

- no NAT gateway, no internet gateway, and two isolated subnets;
- the cluster's HTTP endpoint enabled;
- both Lambdas without VPC configuration;
- the `rds-data` and secret-read grants scoped as above.

The `pg` shape keeps its NAT gateway, its subnets, its in-VPC Lambdas and its secret-read grants. It now
sets `DATABASE_TRANSPORT=pg` explicitly on both Lambdas, and its cluster is unchanged. The cutover row
`data-api-access` proves the deployed shape.

The Decision's "`infra/` imports exactly one thing from the app" no longer holds: it imports two,
`config/app` and, for `params.database.transport`, `config/params` (`infra/app.ts`).

## Addendum (2026-11-19): request bodies reach the Function URL through a Lambda@Edge hash

The Decision's "exposed by a Function URL and fronted by CloudFront" holds, with the Function URL on `AWS_IAM` and
CloudFront's origin access control as its only signer. That pairing refused every request with a body. Lambda takes
no unsigned payload on a Function URL behind an origin access control: a `POST`, `PUT` or `PATCH` must carry the
body's SHA-256 in `x-amz-content-sha256`, and CloudFront does not compute it (CloudFront's guide, "Restrict access to
an AWS Lambda function URL origin"). So every form post, server action and webhook of a deployed app would have been a 403. Pages, SSSB's first adopter, found it before its first deploy and worked around it with its own Lambda@Edge.

**Decision.** `SssbApp` keeps the origin access control and adds an origin-request Lambda@Edge function to the
default behavior, given the body (`includeBody`). It sets `x-amz-content-sha256` to the hash of the body CloudFront
hands it, replacing any value the viewer sent, and CloudFront then signs the request, that header included. The body
is read-only to the function, so what is hashed is what Lambda receives, and Lambda checks the two against each other.
CloudFront hands an origin-request function at most 1 MB of body; past that the function answers 413, because a hash
of part of the body would be refused anyway, with a less useful 403.

**Rejected:**

- **A CloudFront Function.** It is cheaper and has no cold start, but it cannot read the request body.
- **No origin access control: a Function URL open to the internet** (`AuthType` `NONE`), protected by a secret header
  CloudFront adds and the app checks. The URL would answer anyone who has it, and every invocation is billed before
  the app can refuse it. A WAF, rate limit or geo restriction on the distribution would be bypassable by calling the
  origin, which the `origin-not-publicly-reachable` cutover row exists to prevent. The check would also
  live in each app's request path, where a route that skips the proxy skips it, and the secret would sit in the
  distribution's configuration and the template.
- **A load balancer (an ALB behind a CloudFront VPC origin).** It is private by construction, but it costs an hourly
  charge per deployment (against the dormant previews this ADR's Decision makes cost nothing), needs an internet
  gateway in the VPC, which the `data-api` shape's has none of, and limits a Lambda target's request and response
  bodies to 1 MB each, so a large SSR page would fail too.
- **API Gateway in front of the function.** It cannot be made reachable only from CloudFront without the same secret
  header, and it adds a charge per request of its own.
- **Hashing in the browser**, as CloudFront's guide puts it ("your users must compute the SHA256"). A Next form post
  or server action is sent by the framework, not by code the app writes.

**Costs, accepted.** Lambda@Edge runs on every request to the server (not on `/_next/static/*` or `/assets/*`, which
S3 serves): a request charge and a few milliseconds at 128 MB, and a cold start of its own when a regional edge cache
has no warm instance. A request body is capped at 1 MB. Lambda@Edge exists only in us-east-1: a stack whose region is
us-east-1, or unknown until deploy, keeps the function in the stack, so an environment-agnostic stack, as the
starter's is until cutover, deploys to us-east-1 only (elsewhere CloudFront refuses the association, after the
database is created); a stack with an explicit region elsewhere gets CDK's `EdgeFunction`, which puts the function in
a us-east-1 stack of its own (that region must be bootstrapped), one per `SssbApp` and region, carrying the app's
tags. A replicated function cannot be deleted until CloudFront drops its
replicas, up to a few hours after the distribution goes, so a teardown can fail and must be retried
(`deploy-pipeline`). The live proof is still owed: the `origin-not-publicly-reachable` cutover row, open.

**`HOSTNAME`, in the same change.** The server's environment sets `HOSTNAME=0.0.0.0`, which Next's standalone server
reads as the address to listen on. With `127.0.0.1`, Next names itself `localhost` to the proxy but `127.0.0.1` when
it routes, so a rewrite Clerk's proxy makes on every request looked external and Next fetched it over the network
(pages, locally); any other inherited value leaves the Web Adapter, which calls `127.0.0.1`, nothing to call.
`0.0.0.0` is what Next uses when `HOSTNAME` is unset, and no wider here: on `pg` the server's security group admits
nothing, and on `data-api` it is in no VPC. A packaged `run.sh` that sets `HOSTNAME` overrides it.

## Addendum (2026-12-12): a Bearer token reaches the server by way of another header

The origin access control (addendum 2026-11-19) signs every request to the Function URL, and the signature is the
`Authorization` header, so a credential a caller sends there never arrives. SSSB's machine callers send
`x-sssb-service-token` instead. A caller whose system cannot be changed sends `Authorization: Bearer` and nothing else
(safeinsights/sssb#611). `SssbApp`'s `serviceTokenFromBearer` has the distribution's viewer-request function, which runs
before CloudFront signs, copy such a token into that header. It is off by default, and a deployment without it has the
function it had.

**Rejected.** The signing behavior `no-override`, which passes the header through and then leaves the request unsigned,
so Lambda refuses it. An API Gateway beside the distribution: a second public way in, with its own firewall, logs and
limits, and one the server could not tell from the distribution, whose `x-forwarded-host` and `x-sssb-viewer-address` it
believes (`SSSB_EDGE`), so a gateway's callers would write their own. And a list of the paths to copy on, which would
protect nothing, since any caller may send the header to any path, and would add a 401 for each path written wrong.

Not run against CloudFront: the cutover row `service-token-from-bearer`.

## Addendum (2026-12-18): the stack may ship the server's code

Until now `SssbApp` deployed a placeholder as the server's code, under a fixed asset key, and the deploy pipeline
shipped the real code with `update-function-code` (safeinsights/sssb#334). An adopter ships the code through its stack
instead: an S3 asset for the server and a copy of `/_next/static` into the assets bucket, reached through escape
hatches over the construct's ids. The maintainer accepted an optional prop for it (safeinsights/sssb#950).

- `serverCode: { code, staticAssets? }` makes the stack deploy the server's code and copy its static files, never
  pruning them. The placeholder stays the default, so a deployment that ships the code with its pipeline sees no
  change.
- With it, one deploy updates the Migrator and the server together, and the server's update is the traffic shift. So
  the construct runs the Migrator in the deploy, with a custom resource, before the server's code changes, whenever
  the Migrator's code changed (which is when it carries migrations not yet run), and fails the deploy when migrating
  fails. A rollback runs nothing, since the older Migrator would refuse a database already past it.
  The runbook's order, migrations before traffic, holds on both paths.
- A stack that ships its code must not also have it shipped with `update-function-code`: its next deploy puts its own
  code back (`docs/runbooks/deploy.md`).

## Addendum (2026-12-18): the server's artifact and its check are SSSB's; uploading and deploying stay the pipeline's

Until now the runbook was all an adopter had for the server's code (`docs/runbooks/deploy.md`, steps 1 and 2): zip the
standalone build, put the static files beside its server.js, write a `run.sh`. An adopter wrote that, a check that
loads the result with stand-in values, and scripts that invoke the Migrator and provision rows, and found on the way
that a zip of a pnpm install cannot simply follow its links. Packaging is not bound to an account, as the pipeline is,
so the maintainer accepted two commands for it (safeinsights/sssb#107 is the related issue), and declined the rest.

**Decision.** `@sssb/tools` ships `sssb package-server` and `sssb check-server`:

- `package-server` turns the app's `next build` (`output: 'standalone'`) into the artifact: a bundle with `run.sh` at
  its root, the same bundle as a zip whose bytes the same build always makes, and the assets bucket's files at their
  keys. The zip is what `update-function-code` takes, and what `serverCode` takes as `Code.fromAsset` of the zip
  (addendum 2026-12-18 above): CDK uploads a `.zip` asset as it is.
- `check-server` unpacks that zip into a directory of its own, starts its `run.sh` under `APP_MODE=real` with stand-in values for
  every variable a real deployment requires (pointing at nothing, no credential of the machine running it), and fails
  unless the server answers a GET of `/api/health` with a 2xx. The starter now has that route, as the showcase did.
- Neither uploads, invokes or deploys anything. The pipeline, its accounts and its approval gates stay the adopter's,
  as the Decision says. Invoking the Migrator stays a pipeline step (or the stack's, under `serverCode`); provisioning
  a fixed org source's rows belongs in the Migrator, not in a command.

**The bundle has no links in it.** Under pnpm's isolated linker a package's dependencies are links beside its real
directory, and Node resolves from the real directory. Following the links, as `cp -RL` or CDK's zip of a directory
does, moves each package away from its dependencies: the starter's server died on its first `require`
(`@swc/helpers` from `next`), and the bundle grew from 85 to 222 MB, near Lambda's 250 MB. `package-server` instead
copies each package with everything it resolved where it was, to the top-level `node_modules` where nothing else answers
for its name and beside its user where another version does (`packages/tools/src/server-package/materialize.js`), and
`check-server` runs the result. The starter's bundle is 73 MB, zipped 25 MB.

**Rejected.**

- **Keeping the links in the zip.** The bundle would be exactly the build, but AWS documents nothing about links in a
  deployment package, and `check-server` could not prove what Lambda would do with them.
- **Bundling the server with esbuild into one file.** A bundle of Next's standalone server is a project of its own,
  against the Decision's "Next upgrades don't wait on an adapter".
- **`sssb invoke` and provisioning commands.** Each needs credentials and an account, which is the pipeline's.

**Costs, accepted.** A package Next's build reaches under a second name (its hashed alias for a server-external
package, `pg-<hash>`, beside the name another package requires it by) is two copies in the bundle, so two instances
where the links made one (a stub that forwarded to one copy would serve the alias's root, not the subpaths Next's
chunks also require, `prettier-<hash>/standalone`). A name a package resolved to nothing may now find a package placed at
the top for another, so an optional `require` that found nothing can find something; and a name a package uses without
declaring it may now resolve to another version (the top-level entry where pnpm's hoisting directory held another, or
the one its new neighbours depend on). `check-server` proves that the server boots and answers, not the deployment's own values,
nor the network: the deployed `/api/health` and the sign-in page still do (the runbook's step 5). Building in real mode
needs every required variable at build time (Next imports each route to collect its configuration, and the real
registry refuses a missing one), so a pipeline builds with the deployment's environment or with stand-ins for its
secrets, and with its own public values (`NEXT_PUBLIC_*`), which the build compiles in.
