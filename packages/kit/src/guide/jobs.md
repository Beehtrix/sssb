# SSSB app guide: Jobs

Read this before adding or changing a job kind, its handler, its schedule, its retries or who its end notifies. It is one of the topics of SSSB's app guide, whose core (the `sssb-guide.md` your `CLAUDE.md` imports; `guide.md` in `@sssb/kit`) holds the rules every change keeps.

- A job handler never reads the seed (`@sssb/app-config/seed`), which a deployment does not have: it finds people with
  `ctx.auth.listMembers(org.slug)`, and a person's locale with `ctx.resolveLocale`, where the runner provides one.
- A job's context carries the `tenantId` and `orgId` (or `null`) and job ids: no org slug and no requester. Get the
  slug from the ids, never from a query of your own on `organizations` (the `org-id-sources` check fails one), and
  carry who asked in the job's payload:

    ```ts
    // import { orgIdentityForId } from '@sssb/kit/db/org-lookup'
    if (ctx.orgId === null) return {} // a job with no team has no one to tell
    const org = await orgIdentityForId(ctx.db, ctx.tenantId, ctx.orgId)
    const { requestedBy } = (payload ?? {}) as { requestedBy?: unknown } // `submitJob(..., { payload: { requestedBy: user.id } })`
    if (!org || typeof requestedBy !== 'string') return {}
    const members = await ctx.auth.listMembers(org.slug)
    ```

- A job handler tells people through `ctx.notify`, SSSB's `notifyMember` and `notifyAdmins` bound to the runner's
  deps: `await ctx.notify?.member({ members, tenantId: ctx.tenantId, orgId, recipientUserId, kind, payload })` (or
  `.admins`, without `recipientUserId`), `members` from `ctx.auth.listMembers(org.slug)`. Never import
  `@sssb/kit/server-lib/notify` or `notify-deps` in a handler: the jobs seam that registers it is bundled into the
  static demo too, and those modules are the server's. SSSB's runners (simulated and `in-process`) always set
  `ctx.notify`, and it never throws: a notice it could not deliver answers `false` (or `0`). Under the `codebuild` runner
  your build harness builds the handler's context, so it sets `notify` itself, over `makeNotifyDeps()`
  (`@sssb/kit/server-lib/notify-deps`) with `notifyMember` and `notifyAdmins`, or the handler tells nobody. A test that
  calls a handler directly passes its own, or none.
- A job handler, like an inbound-email handler, invites no one: the identity provider invites only from a signed-in
  person's session, and a handler has none. `ctx.auth.createInvite` is refused (`ForbiddenError`) in every mode, and
  `sendOrgInvite` (`@sssb/kit/server-lib/invite`) called from a handler fails deployed, though under a multi tenancy it
  works in `pnpm dev`. Invite from a route the person calls, as the kit's `inviteToTeamPOST` (the teams-and-audit
  topic).
- A job handler reaches the app's own ports, or an outside tool's client, through `ctx.app`: what the server-only seam,
  `src/app-config/server.ts`, exports as `appContext`. Never import them in a handler, not even with `await import()`:
  the jobs seam that registers it is in the browser's graph too (a client component that imports
  `@sssb/kit/core/jobs` brings it in), so Next refuses the build, and the static demo inlines the whole server graph.
  SSSB's runners (simulated and `in-process`) set `ctx.app` whenever the seam exports one and loads (one that fails to
  load leaves it absent, with a warning in the server's log); under the `codebuild` runner your build harness sets it,
  from the seam's `appContext`, as it sets `notify`. A test that calls a handler directly passes its own `app`.
- A recurring app job runs on a schedule that a deployment must have too, and a deployment has no seed. A kind every
  team runs is named in the seam's optional `teamSchedules` export in `src/app-config/jobs.ts`, with its timing:
  `export const teamSchedules: Partial<Record<AppJobKind, ScheduleSpec>> = { 'sweep-items': { type: 'daily', atUtcHour: 2, atUtcMinute: 0 } }`,
  with `ScheduleSpec` from `@sssb/kit/core/schedules` (`interval` in minutes, `daily` or `weekly`, all UTC). The
  scheduled tick gives every team that has none of that kind its schedule, a team created later included, first due at
  the next slot after that tick, and the seeder does the same at boot. A kind a team opts into gets its schedule from
  `ensureTeamSchedule` (`@sssb/kit/db/schedules`), inside the `withTenant` of the route that turns it on, after it
  authorizes. A team's schedule is turned off by setting `enabled` to false, never by deleting it, which the tick would
  undo for a kind `teamSchedules` names. The seed's `jobSchedules` are for the simulated world only: the conformance
  suite's `job-schedules` check fails an app kind the seed alone schedules. If the static demo shows the kind, pass the
  same map as `useDemoWorld`'s `teamSchedules`.
- A job kind's completion notifies its team's admins, whoever runs it and whatever it ends as. A routine kind, one a
  schedule runs every hour, says otherwise in the seam's optional `jobNotify` export in `src/app-config/jobs.ts`:
  `export const jobNotify: Partial<Record<AppJobKind, JobNotify>> = { 'sweep-items': 'failure' }`, with `JobNotify` from
  `@sssb/kit/core/jobs`. `'failure'` notifies only a failed job (one the in-process runner's sweep fails as lost included) and `'never'` nothing; a kind not
  named, and an app with no export, is `'always'`, and the framework's own kinds never notify. A refused run makes no
  `listMembers` call. If the static demo starts the kind, pass the same map as `useDemoWorld`'s `jobNotify`.
- A job kind is tried once unless the seam's optional `jobRetry` export in `src/app-config/jobs.ts` lets it retry:
  `export const jobRetry: Partial<Record<AppJobKind, JobRetry>> = { 'sweep-items': { attempts: 3, delaysMs: [60_000, 600_000] } }`,
  with `JobRetry` from `@sssb/kit/core/jobs` (at most 10 attempts and delays of at most 30 days, or the entry is ignored
  and the kind runs once; with no `delaysMs`, the webhook deliveries' backoff).
  Each attempt is a job row of its own, queued until its delay has passed (a service caller's job list leaves it out
  until then), and the scheduled tick starts it, so the tick's period (five minutes by default) is the floor under every delay. A retried handler runs again over whatever
  the failed attempt left behind: a kind that retries must be idempotent, and keys its side effects on
  `ctx.firstJobId`, the same on every attempt (`ctx.attempt` says which one it is). Only the last attempt's outcome
  notifies, so `jobNotify`'s `'failure'` means a failure with no attempts left. A job whose run was lost (the
  in-process runner's invocation ended, or a CodeBuild build ended without posting its webhook) is failed by the
  runner's sweep on the scheduled tick, and retried like any failure. If the static demo starts the kind,
  pass the same map as `useDemoWorld`'s `jobRetry`.
- Under the in-process jobs runner (`ports.jobs` `'in-process'`), a job that a schedule spawns or a retry starts runs
  inside the scheduled tick, in the server's function, before the tick's later work. The tick's windows are set by the
  server's time limit, `params.server.timeoutSeconds` (30 by default; call it T): schedules start until T less 24
  seconds after the database answers, retries until T less 20, deliveries until T less 14 after the tick's start. A
  long job starves that work: it leaves the tick's job retries and webhook deliveries no time once it runs past their
  windows, and one that ends after about T less 10 seconds leaves the tick's personal-data work less than its windows
  (after about T less 9 it starts no copy of a person's data, after T less 8 no erasure), so they wait for a later tick,
  for as long as that recurs: where every tick that would run them also runs such a job, they are never carried out.
  Only a copy the tick reached with too little time left to make it leaves a warning in the server's log
  (`export.deadline`); one it never reached leaves none. One that reaches T is cut off, and a later tick's sweep fails
  it as lost once it has been running five minutes. Keep such a kind to a few seconds, or run the app's jobs on the
  CodeBuild runner (`'codebuild'`, cutover row `job-runner`). A raised limit (up to 180 seconds; `SssbApp` sets the
  function's timeout from it) moves every window but the sweep's later by as much, which a job shorter than the extra
  time leaves to the drains after it; a follow-up tick a few minutes after a long daily job's
  (`scheduledTick.extraSchedules`) runs what its tick had no time for.
- A route that submits a job for a person passes `requestedBy: user.id` to `submitJob` (`@sssb/kit/db/jobs`): when the
  team has no admin to tell (a fixed org source, `params.auth`, has none), the job's end reaches the person who started
  it, and a job submitted without one reaches no one. Under a fixed org source SSSB's `Job` rule admits no one (its
  roles are `none` and `restricted`), so authorize such a submission on a subject of your own.
- Under `pnpm dev` a job runs to its end inside the request that submitted it, where the CodeBuild runner leaves it
  queued until its build reports. The `jobs-held` flag (the Simulator's Snapshots tab) leaves it queued for the Jobs
  tab's Run pending to step forward, and the simulated world has no sweep: nothing fails a job as lost, and the path
  that does, retries it as `jobRetry` allows and notifies on `jobNotify: 'failure'` cannot be walked in dev. Test it
  against the runner's own functions, as the kit's tests do. The table "Where simulated mode differs" (the
  simulator topic) lists the rest.
