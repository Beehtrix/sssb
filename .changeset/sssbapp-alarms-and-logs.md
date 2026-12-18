---
'@sssb/cdk': minor
---

### `SssbApp` alarms on the kit's warning lines, alerts where `alerts` says, and keeps its logs for `logRetention`

**Kind.** operator

**Action.** required

**What changed.**

- **Logs.** `SssbApp` makes a log group for each of its functions: the server, the migrator and, with `scheduledTick`,
  the tick. Each is kept for `logRetention` (one of `aws_logs.RetentionDays`, three months when left out) and exposed
  as `sssbApp.logGroups`. Their logical ids are new stateful ids in the release snapshot (`ServerLogs…`,
  `MigratorLogs…`, `ScheduledTickLogs…`), hence the minor.
- **Alarms on warning lines.** A metric filter on the server's group and an alarm watch each of the kit's warning lines
  (`@sssb/kit/core/log-terms`), read from your app's own kit at synth:
    - an erasure that keeps failing;
    - personal-data requests due for a day or more;
    - the tick finding the database unavailable: on a rate, when two ticks in a row meet it; on a cron
      (`scheduledTick.schedule`), when a run fails every time it tries (two lines for each of its invocations, the
      first and `scheduledTick.retries` more, in an hour), since a cron tick that fails is a missed run;
    - where the app takes inbound email, an inbound email whose outcome was never recorded.
- **Where they alert.** `alerts` (`{ emails: [...] }`, for which the construct makes a topic, or `{ topic }`, yours) is
  the action of every alarm: these, the server's errors and throttles, and the tick's errors. It is also where the
  budget alerts. All alarms are `sssbApp.alarms`.
- **The budget** no longer subscribes the placeholder address. It alerts nobody without `alerts`, and is named per
  region, stack and construct path, so the upgrade replaces it under its new name.

**To adopt.**

- **An override of the budget's subscriber, required.** 0.32.0 subscribed a placeholder address to the budget, so a
  stack whose budget alert works overrides it (`addPropertyOverride('NotificationsWithSubscribers.0.Subscribers.0.Address', …)`).
  The budget now has no notification at all without `alerts`, and an SNS subscriber with them, so that override makes
  a template CloudFormation rejects (`cdk synth` only warns, `is not of type 'array'`). Remove it, and pass `alerts`
  with the address it set: `alerts: { emails: ['ops@example.com'] }`.
- **Alerts.** Pass `alerts: { emails: ['ops@example.com'] }` (at most 10; each address confirms its subscription by
  email), or a topic: `alerts: { topic }`.
    - The construct leaves your topic's policy as it is, and warns at synth: let `budgets.amazonaws.com` publish in it,
      and, since a topic policy replaces SNS's default, `cloudwatch.amazonaws.com` too.
    - Left out, nothing alerts anyone, as before.
- **Retention.** Pass `logRetention` to keep logs other than three months.
- **The old log groups.** After the first deploy, the groups Lambda made (`/aws/lambda/<function name>`) receive
  nothing more and keep what they hold forever; delete them once those logs no longer matter.
- **An escape hatch that set a function's log group.** Remove it, or the construct's group goes unused beside yours.

**Now deletable.**

- An escape hatch (`node.findChild`, `addPropertyOverride`) that sets the server's, the migrator's or the tick's log
  group or retention, or adds an action to `ServerErrorsAlarm`, `ServerThrottlesAlarm` or `ScheduledTickErrorsAlarm`.
- CloudWatch metric filters and alarms of your own on SSSB's warning lines.
- An override of the budget's subscriber (which To adopt says you must remove).
