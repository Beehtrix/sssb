---
description: Add a background job kind + handler, registered through the app-config seam
argument-hint: <job kind, and what it does>
---

Add a background job kind for: $ARGUMENTS

**The app** is the directory the workspace root `package.json` lists in `sssb.apps` (with more than one, the one
the request names, or ask). Paths below are relative to that directory; run `pnpm` scripts from the workspace root.
SSSB's reference app is cited by URL, where `<ref>` is the commit your project's Claude Code settings pin the `sssb`
marketplace to (in SSSB's own repository, read its local showcase app instead).

Jobs are the framework's async-execution seam (the port is `@sssb/kit/ports/jobs`; the state machine and statuses
are the framework's). You register the app side, and never edit a framework union:

1. **Handler**: create `src/jobs/<kind>.ts`, a `JobHandler` (`@sssb/kit/ports/jobs`): `(payload, ctx)`, where ctx
   carries the `db`/`storage`/`email`/`llm`/`auth` ports, `notify` and the tenant, org (or `null`) and job ids (no org
   slug and no requester: see the snippet below). Follow the reference app's
   `https://github.com/safeinsights/sssb/blob/<ref>/apps/showcase/src/jobs/export-tickets.ts`. A handler that stores
   a result keeps its key under `exportKeyPrefix(...)` (`@sssb/kit/core/jobs`), the storage-isolation contract (a
   generated app has storage `none`, so its handlers return no `resultKey` until it configures storage); validate payloads
   defensively (they arrive as `unknown`). A handler that tells someone when it is done notifies through `ctx.notify`,
   never by importing `@sssb/kit/server-lib/notify` (the seam that registers the handler reaches the static demo's
   bundle, and that module is the server's):

    ```ts
    // import { orgIdentityForId } from '@sssb/kit/db/org-lookup'
    if (ctx.orgId === null) return {} // a job with no team has no one to tell
    // the context has ids, not a slug: never query `organizations` yourself
    const org = await orgIdentityForId(ctx.db, ctx.tenantId, ctx.orgId)
    const { requestedBy } = (payload ?? {}) as { requestedBy?: unknown } // carried by your submit, below
    if (!org || typeof requestedBy !== 'string') return {}
    const members = await ctx.auth.listMembers(org.slug)
    await ctx.notify?.member({
        members,
        tenantId: ctx.tenantId,
        orgId: ctx.orgId,
        recipientUserId: requestedBy,
        kind: '<entity>.ready',
        payload: { ... },
    })
    ```

    (`ctx.notify?.admins(...)` tells every admin of the team; the kind is one the app registers, `/sssb:new-notification-kind`.)

2. **Register** in `src/app-config/jobs.ts`: add the kind to `appJobKinds` and the handler to `appJobHandlers`. The
   framework composes `framework ∪ app` for `isJobKind` and the handler map.
   Every kind notifies its team's admins when it ends, completed or failed. A routine or frequent kind says otherwise in
   the optional `jobNotify` export of the same file (`'failure'` or `'never'`; the guide's jobs rule has the shape).
3. **Submit path**: a route creates the job with `submitJob` (`@sssb/kit/db/jobs`) over the jobs port, after
   `authorize(user, orgId, 'create', { type: 'Job', orgId })`, passing `requestedBy: user.id` (and, for a handler
   that tells the person who asked, `payload: { requestedBy: user.id }`): when the team has no
   admin to tell, the job's end reaches the person who started it. Under a fixed org source (`params.auth.orgSource`)
   no one passes the `Job` rule, so authorize the submission on a subject of the app's own instead. A generated app has no jobs route: create
   `src/app/api/jobs/route.ts`, resolving the tenant and team the way `src/app/api/items/route.ts` does. The reference
   app's (`https://github.com/safeinsights/sssb/blob/<ref>/apps/showcase/src/app/api/jobs/route.ts`, with its
   dashboard glue for the submit and timeline pattern) is the fuller example; its `resolveOrgContext` is a helper of
   that app's own, which a generated app does not have. Job authorization rides the framework's `Job` subject, so no
   new ability rules unless your kind implies a new entity.
4. **Recurring?** A deployment has no seed, so a seed row alone never runs there. If every team runs the kind, name it
   in the seam's `teamSchedules` in `src/app-config/jobs.ts`
   (`export const teamSchedules: Partial<Record<AppJobKind, ScheduleSpec>> = { '<kind>': { type: 'daily', atUtcHour: 2, atUtcMinute: 0 } }`,
   `ScheduleSpec` from `@sssb/kit/core/schedules`): the scheduled tick and the seeder give every team its schedule.
   If a team opts in, the route that turns it on calls `ensureTeamSchedule` (`@sssb/kit/db/schedules`) inside its
   `withTenant`, after it authorizes. The conformance suite's `job-schedules` check fails an app kind only the seed's
   `jobSchedules` schedules. If the static demo shows the kind, pass the same map as `useDemoWorld`'s `teamSchedules`.
5. **Colocated test** beside the handler (fake ports; the reference app's
   `https://github.com/safeinsights/sssb/blob/<ref>/apps/showcase/src/app-config/jobs.test.ts`): it is what runs
   your handler. On `pnpm dev`, Simulator → Jobs lists the app's jobs and runs what is queued (or, with the world
   clock, what is due), so you can watch a real one there too. The static demo's panel has a Jobs tab, but its jobs are the in-memory world's: a job the
   composition root starts with `world.startJob('<kind>')` walks the status timeline (held while the `jobs-held` flag
   is on) without running your handler. Mirror a new demo surface there, in `src/demo-static/app.tsx`, if the slice
   has one.
6. Finish with `pnpm verify`.
