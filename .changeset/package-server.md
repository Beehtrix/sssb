---
'@sssb/tools': minor
'@sssb/create': minor
---

### `sssb package-server` and `sssb check-server` build and check the server's deployable zip

**Kind.** scaffold

**Action.** optional

**What changed.** `sssb package-server`, run in an app after its real-mode `next build`, writes the server's artifact
under `.next/sssb-server/`: `server/` (the standalone build with no links in it, its static files beside its server.js,
a `run.sh` at its root), `server.zip` (the same, the same bytes for the same build under the same Node) and `static/` (the assets bucket's
files at their keys). `sssb check-server` unpacks the zip, starts it under `APP_MODE=real` with stand-in values and no
credentials, and fails unless `GET /api/health` answers 2xx. Neither uploads or deploys anything. The starter gains
that health route, `src/app/api/health/route.ts`.

**To adopt.** Copy the starter's `src/app/api/health/route.ts` into your app if it has none. In your deploy pipeline,
after a real-mode build of the app (`APP_MODE=real pnpm build`, with the deployment's environment or stand-ins for its
secrets, since the real adapters refuse a missing variable while Next collects each route), run `pnpm exec sssb
package-server` and `pnpm exec sssb check-server` (passing your optional ports' switches as `--env
STORAGE_PROVIDER=none` and the like, where they are not the defaults), then upload `.next/sssb-server/server.zip` and
sync `.next/sssb-server/static/` to the assets bucket. Under `SssbApp`'s `serverCode`, pass `{ code:
aws_lambda.Code.fromAsset('<app>/.next/sssb-server/server.zip'), staticAssets:
[aws_s3_deployment.Source.asset('<app>/.next/sssb-server/static')] }`, never `fromAsset` of a standalone directory,
whose zip follows pnpm's links and leaves the server unable to load its dependencies.

**Now deletable.** A hand-written packaging script that zips the standalone build, rewrites pnpm's links as real
directories and writes `run.sh`; and a script that boots the packaged server with stand-in values in CI.
