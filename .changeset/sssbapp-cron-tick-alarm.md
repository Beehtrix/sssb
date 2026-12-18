---
'@sssb/cdk': minor
---

### A cron tick's database alarm fires on a failed tick, and the stateful snapshot covers `serverCode`

**Kind.** none

**Action.** none

**What changed.** On a tick that runs on a cron (`scheduledTick.schedule`), `TickDatabaseUnavailableAlarm` counted as
on the default rate, three lines in 15 minutes, which one tick, saying it at most twice, never reached without Lambda's
retries. It now fires on a run that failed every time it tried: two lines for each of the run's invocations, the first and
`scheduledTick.retries` more, in an hour. A database waking from a pause slowly enough to fail one invocation, which a
retry then gets through, does not set it off. A tick on a rate counts as before. The release snapshot of `SssbApp`'s stateful
logical ids gains a production stack with `serverCode`, whose deploy step and static files add log groups of their own
(`MigrateBeforeServerLogs…`, `MigrateBeforeServerProviderLogs…`, `StaticAssetsLogs…`); no id changes, hence the minor
only by the snapshot's rule.
