# The server's artifact: no links in the zip, a health route in the starter, and no check-server in the generated CI

2026-12-18 · `feat/package-server` · safeinsights/sssb#107

The maintainer accepted `sssb package-server` and `sssb check-server` (ADR-0001, addendum 2026-12-18). These are the
choices made building them.

- **The bundle has no links.** pnpm's links are resolved by placing each package where Node's walk up the directories
  finds it (`packages/tools/src/server-package/materialize.js`), not kept in the zip and not followed. Keeping them
  would be exact, but AWS documents nothing about links in a deployment package, so `check-server` could not prove what
  Lambda would run; following them breaks the server (the build note of the same date). A package reached under two
  names becomes two copies: accepted, since no tree without links can do otherwise.
- **The zip is SSSB's own writer**, not a dependency: regular files in byte order, dated 1980-01-01, mode 0755 or 0644
  by the execute bit, deflated with Node's zlib. The same build makes the same bytes under the same Node. `serverCode`
  takes it as `Code.fromAsset(<zip>)`, which CDK uploads as it is; CDK's own zip of a directory follows the links.
- **The check boots the zip, not the tree it was made from,** in a directory of its own, as Lambda unpacks it, with
  `run.sh` started directly (so a `run.sh` that is not executable fails), and the environment built from stand-ins
  alone: PATH is the only variable passed through, so no credential of the machine running it reaches the server.
- **It listens on 0.0.0.0, as the function does.** Under `HOSTNAME=127.0.0.1` every request through Clerk's
  middleware hung (the 2026-11-19 addendum's finding, seen again here), so the check would fail a healthy bundle; and
  with the function's own value it fails a `run.sh` that exports the wrong one.
- **The probe is `GET /api/health`, answered 2xx.** The showcase had the route and the runbook's step 5 named it; the
  starter now has it too, reading the run mode from `@sssb/kit/adapters/index`, which builds the real adapters on
  import, so the check exercises them. `--path` names another.
- **The stand-ins cover the kit's `pg` list with every optional port at its default** (its `required-env.json`
  snapshot), held to it by `tests/tooling/server-package.test.ts`; a deployment with other switches passes them as
  `--env`. The check does not read the app's `params.ts`: what reaches the server is the stack's environment, which the
  check cannot see either.
- **The generated CI does not run `check-server`.** The artifact a deploy ships is a real-mode build with the
  deployment's own public values compiled in, which only the deploy pipeline builds; CI's production build is the
  simulated e2e build, and a second, real-mode build per app per pull request would add a minute or more to every
  run to check an artifact nobody ships. The pipeline runs both commands before it uploads (the runbook's step 1).
- **Pack and consume runs them** (its generated shape, unless `--skip-build-and-e2e`): a real-mode build of the
  generated app with the stand-ins, then the packed `package-server` and `check-server`. That is the one place the
  bundle is made from a pnpm install of the tarballs, as an adopter's is.
- **No invoke or provisioning command.** Each needs an account; provisioning a fixed org source's rows goes in the
  Migrator.
