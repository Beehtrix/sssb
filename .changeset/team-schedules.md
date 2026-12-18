---
'@sssb/kit': minor
'@sssb/create': minor
---

### A recurring app job is declared in `teamSchedules`, and runs for every team in a deployment

**Kind.** seam

**Action.** required

**What changed.** A schedule seeded in `jobSchedules` exists only in the simulated world: a deployment has no seed, so
an app job scheduled there alone never ran for a real team. The jobs seam's new optional `teamSchedules` export names
the app job kinds every team runs, with their timing. The scheduled tick gives every team that lacks one its schedule
of each named kind (a team created later included), and the seeder does the same at boot. `ensureTeamSchedule`
(`@sssb/kit/db/schedules`) gives one team a schedule of a kind it opts into. The conformance suite's new
`job-schedules` check fails an app kind that only the seed schedules, and a `teamSchedules` entry that is not an app
kind or whose schedule SSSB does not take. The `/sssb:new-job` command says which to use.

**To adopt.** Of your app kinds, the check fails only one the seed schedules and `teamSchedules` does not name. If it fails, for a kind
every team runs, add to `src/app-config/jobs.ts`:

```ts
import type { ScheduleSpec } from '@sssb/kit/core/schedules'

export const teamSchedules: Partial<Record<AppJobKind, ScheduleSpec>> = {
    'sweep-items': { type: 'daily', atUtcHour: 2, atUtcMinute: 0 },
}
```

and take the kind's rows out of the seed's `jobSchedules`. For a kind a team turns on, call
`ensureTeamSchedule(trx, { tenantId, orgId, kind, spec, createdBy: user.id, now: new Date() })` inside the
`withTenant` of the route that turns it on, after it authorizes, and take the kind out of the seed's `jobSchedules`
too. Opt out of `job-schedules` in
`src/sssb.conformance.test.ts`, with your reason, only if the seed must still schedule it: the opt-out also drops the
check's validation of your `teamSchedules`. If your static demo shows the kind, pass the same map to `useDemoWorld` as
`teamSchedules`. Turn a team's schedule off with `enabled = false` rather than deleting it: the tick gives a declared
kind back.

**Now deletable.** A cutover step, script or operator SQL that inserts `job_schedules` rows for each team by hand.
