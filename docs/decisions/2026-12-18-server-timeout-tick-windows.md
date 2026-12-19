# The tick's windows are derived from a server limit the deployment declares

2026-12-18 · `feat/server-timeout` · safeinsights/sssb#951

The scheduled tick's windows were written for the server's 30 seconds (`packages/kit/src/db/drain-budget.ts`). An app
that ran a longer server timeout, to give a long in-process job room inside the tick, raised the function's timeout
through an escape hatch and passed `runScheduledTick` a budget of its own, every window re-derived by hand. A timeout
prop on `SssbApp` alone would have lied about the windows, so the windows come first.

## What was decided

- **One value, in `config/params.ts`.** `params.server.timeoutSeconds`, a whole number of seconds, 30 when left out.
  `SssbApp` already reads `params` and turns each group into the server's settings, so it sets the function's timeout
  from it and passes it as `SERVER_TIMEOUT_SECONDS`, the way `params.ui.timeZone` becomes `DISPLAY_TIME_ZONE`. The
  server cannot read its own function's timeout behind the Lambda Web Adapter, so only the deployment can say it. It is
  a params key, not a separate `server` prop of the construct, so the value is written once and is beside the other
  deployment parameters both apps keep in step.
- **Every window but the sweep's moves by the extra time.** Under a limit of T, each window and deadline is the
  30-second one plus T less 30 (`tickWindowsFor`): schedules until T less 24 after the wake, retries T less 20,
  deliveries T less 14 from the tick's start, the personal-data windows T less 12, 10 and 9, the erasures' deadline T
  less 11, an export's copy deadline T less 3, the second-factor sweep T less 6. Each keeps its distance from the end,
  which is what has to hold what follows its last start, and each gap between two drains stays what it is at 30
  seconds, so no drain can take more of another's time than it can today. The sweep keeps its 2 seconds after the
  wake: it is the small first slice of the schedules' window, and a longer limit gives it nothing more to do. The
  lengths (`START_LEEWAY_MS`, `PERSONAL_DATA_MAX_SHIFT_MS`, `PERSONAL_DATA_EXPORT_MIN_START_MS`) do not move.
- **Rejected: keeping the front windows where they are** (the issue's first sketch, which moved only the windows that
  bound what must finish inside the request). A longer limit is raised for a job a schedule or a retry runs inline;
  with the schedules' and the retries' windows fixed at 6 and 10 seconds, such a job still starves the retries on
  every tick it runs (safeinsights/sssb#475), which is the case the limit is raised for. Moving them too gives the extra
  time to that job and keeps each later drain's own share.
- **The item bounds do not scale.** A drain's 100 rows are one tick's share of the work, not of its time; an app that
  wants more per tick passes a budget, which still wins field by field over the derived defaults.
- **Bounds: 30 to 180 seconds.** Below 30 the windows do not fit (a delivery's tail alone is 14 seconds after a window
  that opens after the schedules' and the retries'). Above 180, a job the in-process runner runs inside the tick could
  still be running when a later tick's sweep takes it for lost (`IN_PROCESS_LOST_AFTER_MS`, five minutes), with less than
  two minutes' room for the server's and the database's clocks to differ; work that long belongs on the CodeBuild
  runner, the guide's rule. `@sssb/cdk` holds the same bounds (`packages/cdk/src/server-timeout.js`), and its test checks
  them against the kit's (`packages/kit/src/core/server-timeout.ts`).
- **Inbound mail's in-flight window follows the limit.** A claimed handler run was taken for lost after two minutes,
  90 seconds past the 30-second limit. Under a longer limit it is the limit plus the same 90 seconds
  (`inboundRunInFlightMs`), so a run a longer invocation is still making is never failed `outcome-unknown` under it.
- **Claims outlast a longer tick.** A personal-data run's claim and a webhook delivery's were held until the backoff
  of one more failure, measured from the tick's `now`: a minute on a first attempt, which no run of a 30-second server
  outlives. Under a longer limit an erasure's steps run until T less 11 seconds and a delivery is claimed until T less
  14, so a tick that overlaps (the tick function's second attempt, an extra rule, a short rate) could claim the same
  request or send the same delivery again. Both are now held for that backoff plus T less 30 seconds (`leaseExtraMs`),
  none at 30 seconds, and an ended export's cleanup run is put off by as much. The tick passes the extension; a
  personal-data run a route starts after its response, which passes none, takes it from `SERVER_TIMEOUT_SECONDS`. The
  delivery drain's other caller is the Simulator, which runs under no limit, so it takes none there (the `db/` layer
  reads no adapter). A job retry's claim clears `run_after` and holds no lease, so it needs none.
- **A hold's announcement is waited for past the limit.** A run repairs a missing `-held` (or `-requested`) event only
  once the call announcing it cannot still be running: a minute, 30 seconds past a 30-second limit. Under a longer
  limit it is the limit plus the same 30 seconds (`announceGraceMs`).
- **The tick's function** gets two of the server's invocations and the wait between them with a minute's room,
  `max(2 minutes, 2T + 60 s)`: two minutes at 30 seconds, as before.
- **The LLM port's 25-second default stays.** Requests reach the server through the distribution, and CloudFront waits
  30 seconds for the server's answer whatever the function's limit (the origin's read timeout, which `SssbApp` leaves at
  its default), so a default derived from a raised limit would only let a call outlive the viewer's request. A job
  handler, where no person waits, still passes a longer `timeoutMs`.

## Consequences

- At 30 seconds, said or not, every window is the constant it always was (`tick-windows.test.ts` pins it). A
  deployment whose params leave `server` out gets no new environment variable; one that says 30, as the generated app
  does, gets `SERVER_TIMEOUT_SECONDS=30`, which the kit reads as it reads none.
- A route a viewer calls still has 30 seconds through the distribution; the longer limit serves the tick, which
  invokes the server directly, and a job a route runs inline, which then outlives the viewer's request.
- safeinsights/sssb#475 (a long in-process job starves the tick's later drains) is answered by the guide's rule that
  long jobs go on the CodeBuild runner, by `SssbApp`'s extra tick rules for a follow-up tick, and now by a raised limit
  for a job shorter than the extra time.
