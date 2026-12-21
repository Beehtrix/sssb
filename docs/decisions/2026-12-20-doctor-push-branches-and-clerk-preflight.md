# Doctor reads the secret scan's two branch lists, and `check-real-env --network` asks Clerk

2026-12-20 · `feat/doctor-push-branches-and-clerk-preflight` · safeinsights/sssb#1128, safeinsights/sssb#1141

## `sssb doctor` and `PUSH_BRANCHES` (#1128)

- **Report, not fail**, as the issue proposes and as doctor does for pins: the workflow is the workspace's own file. A
  doctor failure would also stop an upgrade's CI on a workflow that splits its triggers in a way doctor cannot judge.
- **The workflow cannot derive the list.** The event payload does not carry the workflow's own triggers, and reading the
  YAML from the range script would need a parser in bash, in a file a generated workspace owns and never regenerates.
  A doctor check reaches existing workspaces on upgrade.
- **`ok` only where both lists were read and nothing doctor knows to skip a push was found.** An expression,
  `branches-ignore`, a `!` exclusion, a `paths` filter, an `if:` on a job or step that sets the variable or runs the range
  script, a script that names it, a called workflow and a file that is not YAML are each reported as not checked. Review
  found the first cut said `ok` under a path filter.
- **`@sssb/tools` takes `yaml`.** `parseWorkspaceYaml` reads a subset by hand to avoid the dependency, and fails on what
  it does not understand. A workflow uses far more of YAML than `pnpm-workspace.yaml`, and a misread here would call a
  gap closed.
- **Every workflow is read**, not only `checks.yml`, so a renamed or split workflow is still held.
- **Not covered:** an `if:` on a later step or on a job the scan `needs:`, and a script that sets the variable without
  naming it.

## `sssb check-real-env --network` (#1141)

- **The framework derives the host and reads reverification**, from the module the real auth adapter uses
  (`adapters/real/clerk-reverification.ts`), bundled by path since no `exports` entry names it. A test runs it through
  the real framework, so a move shows.
- **Required means either source:** `AUTH_SECOND_FACTOR`, which the server reads, or `params.auth.secondFactor`, which
  `SssbApp` sets it from and a local run has when the variable is unset.
- **What was not checked is said.** Where neither source requires a second factor, the command prints that, and what it
  read, since a `config/params` of another shape reads as none.
- **A required second factor that could not be checked fails.** A preflight that was asked to look and could not has not
  passed. Where none is required, an unread instance is a notice. `reverification: false` is a notice: the issue asks for
  it to be reported, and the cutover row holds the go-live gate.
- **No development-browser handshake.** The read is the adapter's plain `GET`. A development instance may refuse it, and
  the failure says so.
- **The answer's shape is Clerk's published types** (`@clerk/shared`'s `EnvironmentJSON`:
  `user_settings.attributes.authenticator_app`), not an answer recorded from a live instance. The cutover row is where it
  first meets one.
- **Backup codes are not checked.** The issue asks for TOTP, without which nobody can enrol.
