# Recipe: per-person cloud dev workspaces (Coder)

A product that hands each person their own hosted development environment — a browser-reachable IDE on a
sandboxed container or VM — needs a seam to provision, resume, stop and reach it. SSSB ships none. This
is the written-down plan for building that seam against [Coder](https://coder.com)'s REST API; per the
recipe doctrine (`docs/development-approach.md`), the plan is the deliverable and nothing here is built.

## 1. Why this is a recipe, not shipped code

Run it against the two tests that govern vendor code (`docs/development-approach.md`, "What
SSSB ships"):

- **Universality** — will every instance provision per-person cloud workspaces? No. Almost none will;
  it is infrastructure for a product that is itself a development environment.
- **New-class** — does it teach an integration mechanic SSSB lacks? No. It is an outbound
  authenticated REST call to a vendor, with a polled long-running operation behind it — the class the
  LLM, email and webhook-dispatch adapters already demonstrate.

Fails both → recipe, and the port is **your app's**, not SSSB's: only your app calls it, so it lives under
`apps/<app>/src/` (`docs/recipes/app-owned-adapter.md`, §1), where an adopter's workspace, which installs `@sssb/kit`
rather than holding its source, can put it. There is a second reason to write it down instead of lifting an existing
implementation: the one that exists chose its adapter from the backend's own env vars rather than from the run mode,
and let product vocabulary into the adapter registry. Both break doctrine here: an app's registry takes the run mode
from SSSB's `isSimulated` (`@sssb/kit/adapters/index`), and the port and its adapters name no product's domain. §5
says how to get the one legitimate use of that first choice without the damage.

## 2. The port

Scaffold it with `/sssb:new-port workspace` (the plugin's `plugins/sssb/commands/new-port.md`), which writes the
five files of `docs/recipes/app-owned-adapter.md`, §2: the port at `apps/<app>/src/ports/workspace.ts`, the fake and
the real adapter under `apps/<app>/src/adapters/fake/` and `apps/<app>/src/adapters/real/`, the real adapters' builder
`apps/<app>/src/adapters/real/index.ts`, and the registry `apps/<app>/src/adapters/index.ts`. Keep the port generic
even so: it names no backend and no product, the way SSSB's `llm` port names no model vendor, so the backend can be
swapped behind it; anything about _what your workspaces are for_ stays in `apps/<app>/src/domain`.

Size it to what the app needs, not to Coder's API. Ask `/sssb:new-port` for these four operations and no more:

```ts
// apps/<app>/src/ports/workspace.ts (SKETCH)
export interface WorkspaceOwner {
    username: string // the backend's identifier; URLs are built from it, not from email or display name
    email: string // the join key with your identity system
    name: string
}
export interface WorkspaceRef {
    owner: string // the username
    name: string // validate [a-z0-9-], <= 32 chars, in the port, before any call
}
export interface WorkspaceSpec {
    owner: WorkspaceOwner
    name: string
    template: string
    /** Fixed at creation. A later `ensure` never changes them. */
    parameters: Record<string, string>
    /** Re-run a workspace whose latest build failed. Off by default — see §6. */
    retryFailed?: boolean
}
export type WorkspacePhase = 'provisioning' | 'running' | 'stopped' | 'gone'
export interface WorkspaceState {
    ref: WorkspaceRef
    id: string
    phase: WorkspacePhase
    /** Non-null when the latest build failed; `phase` is then 'stopped'. */
    failure: string | null
    /** Which readiness gate is still closed — log it so a stuck workspace leaves a trail. */
    reason: string
    parameters: Record<string, string>
}
export interface WorkspacePort {
    /** Create the owner and the workspace if missing; start it if stopped. Idempotent. */
    ensure(spec: WorkspaceSpec): Promise<WorkspaceState>
    status(ref: WorkspaceRef): Promise<WorkspaceState> // an unknown workspace is phase 'gone', not a throw
    stop(ref: WorkspaceRef): Promise<void>
    /** A short-lived credential scoped to ONE workspace's owner — never the admin token. */
    mintAccess(ref: WorkspaceRef, lifetimeSeconds: number): Promise<{ token: string; expiresAt: string }>
}
```

Export a typed conflict error from the port module (§6, owner mismatch) so a route can map it to a 409 without importing
the adapter. If you also need account erasure, add a fifth operation, `deleteOwner(email)`, that deletes the owner and
everything they own ("Erasure" below says how it joins the erasure); §6 is the part of that which bites.

## 3. The fake

`apps/<app>/src/adapters/fake/workspace.ts`, fully offline. Keep its state where an app's fake may
(`docs/recipes/app-owned-adapter.md`, §4), and say which in the file header:

- **In memory, pinned on `globalThis`** (the natural choice): a workspace is a live resource, not a record, and
  `ensure` is idempotent, so a fake that forgets its workspaces on a dev-server restart only provisions them again on
  the next `ensure`. A Simulator reset does not clear it, and a snapshot does not capture it.
- **In your own tables**, through `db.withTenant`, if the app must see the same workspaces across a restart: a reset
  and a snapshot then cover them, because they cover the database.
- **Not under `.data/`**, the way SSSB's own fakes persist: `dataDir()` is not published, and Snapshots reset and
  restore only the directories SSSB lists, so a directory of yours would survive a reset the rest of the world does not
  (safeinsights/sssb#168 would add a way).

Whichever you pick, the fake must be _honest about the rules that bite_:

- Keyed by `owner/name`. `ensure` on an existing workspace returns it **without** touching its
  parameters; the fake proves the immutability rather than letting a test lean on an update that the
  real backend refuses.
- Phases advance deterministically, not by timer: a new workspace reports `provisioning` for its first
  N `status` calls, then `running` (N is a constant, `0` for a fast path). Tests that poll a real backend
  need the same loop to pass here without sleeping.
- `stop` → `stopped`; `ensure` on a stopped workspace resumes it; an unknown ref is `gone`.
- A failure switch the tests can flip (a failed build) so the `retryFailed` rule is exercised: an export of the fake
  that its unit test calls, and, if an e2e spec needs it, a Simulator-only route of your app's that imports the fake
  directly behind its simulated-mode 404 (`docs/recipes/app-owned-adapter.md`, §6).
- An email already bound to a different username throws the typed conflict, as §6 describes.
- `mintAccess` returns an obviously fake token and an `expiresAt` computed from the requested lifetime.

## 4. The real adapter (outline)

`apps/<app>/src/adapters/real/workspace.ts`. Coder's API is plain HTTPS, so no vendor SDK is involved
and nothing is added to your app's `sssb.vendors` — it is `fetch` plus a per-request timeout (15 s is a sane
default; a hung request otherwise pins a poller forever) and a `Coder-Session-Token` header. Wrap
non-2xx responses in a small error class carrying `status`, so callers special-case codes instead of
matching bodies. The endpoints you will use, all under `/api/v2`:

| Step                      | Call                                                                                                 |
| ------------------------- | ---------------------------------------------------------------------------------------------------- |
| Find the organization     | `GET /organizations` (take the default organization; tolerate a bare array or a wrapped one)         |
| Find the owner            | `GET /users?q=email:<exact email>`                                                                   |
| Create the owner          | `POST /users` (`login_type`, `organization_ids`)                                                     |
| Resolve the template      | `GET /organizations/{org}/templates`, matched by name (or pin an id/version in config)               |
| Read a workspace          | `GET /users/{owner}/workspace/{name}`                                                                |
| Create a workspace        | `POST /organizations/{org}/members/{owner}/workspaces` with `rich_parameter_values`                  |
| Start / stop / delete     | `POST /workspaces/{id}/builds` with `{ transition }` — answers 204 sometimes, so do not parse a body |
| Read a build's parameters | `GET /workspacebuilds/{id}/parameters`                                                               |
| Mint a scoped token       | `POST /users/{owner}/keys/tokens`                                                                    |

`ensure` is: org → owner (create if absent) → template → read the workspace → create if absent, or post a
`start` build if the latest build is `stopped` (or `failed` with `retryFailed`) → **re-read** and map.
`status` and `ensure` must share one mapping function from Coder's response to `WorkspaceState` so they
cannot disagree about readiness. Readiness is a conjunction — build `running` AND the agent connected or
lifecycle `ready` AND, if you gate on one, the specific app reporting `healthy` — and a terminal failure
(`failed`, `canceled`, a failed job) outranks an otherwise ready-looking snapshot. A template that
produces more than one agent is a template bug; throw rather than guess.

**Config and cutover.** The Coder deployment URL, the template name (and version, if pinned), and the
owner login type are non-secret parameters: they go in `apps/<app>/config/params.ts`, each carrying a
`// cutover: workspace-backend` comment. The admin token is a secret: params holds only its _name_
(`adminTokenName: 'PLACEHOLDER_CODER_TOKEN_NAME'`), the value comes from your secret store into the environment, and
`apps/<app>/src/adapters/real/` is the only directory that reads it. Put the variables in the `REQUIRED_ENV` map of
your `apps/<app>/src/adapters/real/index.ts` (`docs/recipes/app-owned-adapter.md`, §5) only if every deployment of
your app provisions workspaces; otherwise build the adapter lazily and throw `CutoverPendingError`
(`@sssb/kit/ports/errors`) on first use, so a deployment that never touches workspaces is not forced to configure
Coder. `pnpm dev:real`'s preflight checks SSSB's variables only, so either way a missing one of yours is found by
your own `real/index.ts`.

Also: Coder will refuse to create an `oidc` owner until OIDC is configured, so a deployment without it
(a local stack, a trial) needs `login_type: 'password'` with a random password generated in the adapter
and discarded unread. The owner never needs to sign in to Coder — access arrives via `mintAccess`.

## 5. Selection

Like every other port: SSSB's run mode decides. Your registry imports `isSimulated` from
`@sssb/kit/adapters/index`, loads `./real/index` with `import()` only when it is false, and exports the port
(`docs/recipes/app-owned-adapter.md`, §6):

```ts
// apps/<app>/src/adapters/index.ts (SKETCH)
export const workspace: WorkspacePort = real?.workspace ?? fakeWorkspace
```

Simulated mode serves the fake (but for the override below); that is what keeps `pnpm dev` and the e2e suite
hermetic. The static demo never runs the registry: its twin simulates workspaces in memory, and screens take workspace
state as props rather than importing `@/adapters` (`docs/recipes/app-owned-adapter.md`, §7, says what bundling it
costs). `process.env` is read only in
`apps/<app>/src/adapters/real/`, so config reaches the adapter there and nowhere else.

The temptation is a demo that is _simulated everywhere except workspaces_ — a real backend proving
itself inside an otherwise canned app. Doctrine allows it only as an **explicit, named override**, not
as the real adapter turning itself on whenever its env vars happen to be present: a single
`WORKSPACE_BACKEND=real` switch. The registry may not read `process.env`, so the switch lives in a module of its own
under `apps/<app>/src/adapters/real/` (an `override.ts` that reads that one variable and, when it is set, builds the
real adapter), which the registry loads with `import()` in simulated mode too and composes in place of the fake. Be
honest about what that costs: you now have a second run-mode axis, so "simulated" no longer means "no network", and
the registry loads code from `real/` in every mode. While it is set, the app breaks two of SSSB's rules on purpose:
the app guide's "`pnpm dev` stays hermetic", and the app-owned recipe's one answer to "is this simulated?"
(`docs/recipes/app-owned-adapter.md`, §6). For most proofs the real half of the contract test (§7) is the better
place; the override must fail closed (set but unconfigured →
`CutoverPendingError`, never a quiet fall back to the fake); tests and the static demo must never set it; and SSSB's
fail-closed production guard knows nothing about it. Reach for it only for a deliberately-run proof against a real
instance, never as a default, and write down in the file header why it exists.

## 6. Gotchas

Collected from running a real implementation against a live deployment. Where one was read from the
backend's source rather than observed, it says so — your first cutover run is what settles it.

1. **Tokens are owner-scoped.** A Coder token belongs to a _user_; it is minted at
   `/users/{owner}/keys/tokens`, with that owner's identity, and it can reach **all** of that user's
   workspaces, not just the one you meant. Never hand a caller the admin token: mint a per-owner token
   with the narrowest scope the backend offers (connect-to-workspace-apps only, so a leaked token
   cannot manage the account) and the shortest lifetime the use allows. The lifetime is a Go duration
   on the wire — **nanoseconds**, not seconds. Give each token a distinct name (a random suffix is
   enough). The backend scopes by user, not by workspace, so if one person holds several workspaces the
   port's "one workspace" promise is really "one owner": keep lifetimes short enough that the token is
   disposable, and mint per use rather than caching.
2. **A deleted workspace answers 410 Gone.** Once a delete finishes, `GET` on the workspace returns
   `410`, not `404` (read from its source), unless the request asks to include deleted ones. Map 404, 410 and (as observed
   for a missing lookup by owner/name) 400 to phase `gone`; do not retry and do not surface it as an
   error. Treating 410 as transient produces a poller that retries a finished delete forever.
3. **Deleting a user with workspaces fails.** Coder refuses to remove an account that still owns
   workspaces (HTTP 417, read from its source). A `delete` build transition only _queues_ the teardown;
   the workspace is gone when the build job finishes. So erasure is: list the owner's workspaces → post
   a `delete` transition for each → **poll each until it is gone** (404/410, or a latest build status of
   `deleted`) with a hard deadline that throws rather than being swallowed → only then delete the user.
   Skip the wait and the user delete races the job. This sequence was authored against the API's documented
   behaviour and flagged unverified until exercised live; confirm whether your Coder version cascades.
4. **Owner-account mismatch.** The owner is joined on **exact email** (`q=email:<address>`). A bare `q=`
   is a substring match across email, username and name and will hand `jo@x.org` the account of
   `ajo@x.org`. If an account exists for that email under a _different_ username (someone signed in
   through SSO first), refuse it with the typed conflict before any mutating call — if your parameters
   are signed for one username, a workspace built under another can never start.
5. **Parameters are immutable after create.** `ensure` on an existing workspace must not claim to update
   them. Surface the existing values in `WorkspaceState.parameters` so the caller can see the drift.
6. **A failed build is not auto-retried.** Re-running it on every poll hides a permanent failure behind an
   endless "provisioning". Report the failure with its reason; restart only when a person asks
   (`retryFailed`).
7. **Poll by build status, not by creation.** `create` returns before there is an agent; "no agent yet"
   is `provisioning`, not an error. Read the workspace again after any mutation.
8. **Names are constrained.** Lowercase alphanumerics and hyphens, 32 characters at most; validate in
   the port so a bad name fails identically on the fake and the real adapter.

## Erasure: `deleteOwner(email)`

A person's erasure (`docs/recipes/personal-data.md`, ADR-0016) has to tear down what this seam provisioned for them. Add
one operation to the port, `deleteOwner(email): Promise<'done' | 'pending'>`.

The `erase` hook cannot call it itself. `apps/<app>/src/app-config/personal-data.ts` is bundled into client code (the
policy is read in the browser, and the static demo imports it), and a hook is handed only SSSB's `db` and `storage`, so
an `import()` of your registry there would pull its server-only graph into the client bundle (safeinsights/sssb#884; the
same holds for a job handler, safeinsights/sssb#885). So the work is split, around a tenant table of your app's that
records who has an owner:

- **`ensure` records the owner.** The route that provisions a workspace writes a row to `workspace_owners` (tenant,
  user id, the address it joined on, `teardown_requested_at`, `torn_down_at`) inside its `withTenant`. A person with no
  row was never provisioned, which is every seed person.
- **The hook marks and waits.** Inside `context.db.withTenant(context.subject.tenantId, …)` it reads the person's rows.
  None: it answers `done` at once. Otherwise it sets `teardown_requested_at` where it is empty and answers `pending`
  until every row has `torn_down_at`. On the `first` pass it then answers `done` and keeps the rows; on the `settle`
  pass (`context.pass`) it deletes them and answers `done`, so the settle pass never finds the person unrecorded and
  queues them again. Classify the table in the inventory under `covers` (the hook takes care of it).
- **Your cron route works the queue.** SSSB's scheduler calls one route, `apps/<app>/src/app/api/webhooks/cron/route.ts`, and
  `pnpm tick` calls the same one, so that is where the teardown runs: keep the export a call to `withWebhookSecret`
  (`@sssb/kit/service-auth/webhook`), which is what passes SSSB's machine-route gate, and inside it, after
  `scheduledTickResponse()`, import the registry, read each tenant's requested rows (`allTenantIds` from
  `@sssb/kit/db/tenant-lookup`, then `withTenant`; the raw handle is banned), call `deleteOwner` outside the
  transaction, and set `torn_down_at` where it answers `done`. It shares the tick's 30 seconds, so do a few rows per
  tick. A route whose body you change is yours to keep (the app guide's "Personal data").

`deleteOwner` runs the steps of gotcha 3, but answers `pending` where gotcha 3 polls to a deadline, and is
**idempotent**, since every run calls it again: it finds the owner by exact email (gotcha 4), lists their workspaces,
posts a `delete` transition for each that is not already going, and answers `pending` while any is still there, or the
user delete has not yet gone through. It answers `done` only when the owner is gone (a lookup that finds no account is
`done`: a second run, or an account never made). It never polls to a deadline: the next call is the wait.

A Coder deployment's owners are deployment-wide and joined on the address (gotcha 4), while an erasure is a tenant's. On
a deployment shared by several of your tenants, a person in two of them is one owner, and erasing them in one tears down
their workspaces in both. Run a Coder deployment per tenant if that is not acceptable. Name the cutover row
`workspace-erasure` in §8's table.

## 7. Testing

Write the contract as one shared function over a `WorkspacePort`, the way SSSB's RLS proofs (`@sssb/kit/db/rls-proofs`)
are one proof set run by both the pglite suite and `pnpm test:contract`. Put it at
`apps/<app>/src/adapters/workspace-contract.ts`, imported by both suites and by nothing else, and cover: create then
`status` (phase advances to `running`); `ensure` twice is idempotent and leaves parameters alone; `stop` then `ensure`
resumes; a missing workspace is `gone`; an email-bound-to-another- username throws the typed conflict; `mintAccess`
returns a token whose `expiresAt` honours the lifetime.

- **Fake half** — a colocated unit test, `apps/<app>/src/adapters/fake/workspace.test.ts`, in your app's vitest
  project, no credentials, runs in `pnpm verify`.
- **Real half** — a test beside your app's contract suite in `apps/<app>/tests/contract/`, run by
  `pnpm test:contract`, which `pnpm verify` does not run. Skip it unless the config is present
  (`describe.skipIf(!process.env.<backend URL>)`) so CI stays green without credentials, and have it
  create and delete its own uniquely-named throwaway owner and clean up even on failure.
- A transport-level unit test of the real adapter with an injected `fetch` stub is cheap and worth having:
  it pins the request shapes in §4 and the 404/410/400 mapping without a backend.

## 8. Cutover rows

Add to `docs/cutover-checklist.md`, copying the existing rows' format; the `workspace-backend` comment in
`apps/<app>/config/params.ts` points here:

| Status | Item                | What it is                                                                                         | What unlocks it                                 | Deferred verification                                                                                                                                                                                                                       |
| ------ | ------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ⬜     | `workspace-backend` | Coder deployment URL, admin token (name in `apps/<app>/config/params.ts`), template name/version   | you provision a Coder deployment and a template | A real `ensure` → `running` with the readiness gates observed; `mintAccess` token accepted for its owner's workspace and rejected after expiry; the shared contract suite green against the real adapter                                    |
| ⬜     | `workspace-erasure` | Account deletion removes the owner and every workspace they own (only if you built that operation) | the row above, plus a throwaway owner to delete | Delete sequence run live: workspaces deleted and awaited (by `pending` and a later run of the queue's route, not a poll) before the user; 410 vs 404 observed on a finished delete; the user delete succeeds on the first try, not by retry |

Secret values never enter the repo — only the secret-store entry name does, as with `mailgun.apiKeyName`.
Until both rows close, the real adapter is authored but unverified and should carry the
`AUTHORED — CUTOVER` header comment like every other real adapter.
