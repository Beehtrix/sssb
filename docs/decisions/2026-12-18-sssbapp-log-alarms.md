# `SssbApp` alarms on the kit's warning lines from terms the kit exports, and owns its functions' log groups

2026-12-18 · `feat/sssbapp-log-alarms` · safeinsights/sssb#948, #348

An adopter alarms on SSSB's warning lines by text copied into its own constants, and reaches `SssbApp`'s alarms, its
budget's subscriber and its log groups through escape hatches over internal ids. These are the choices made.

- **The terms are JSON the kit publishes, read by `@sssb/cdk` from the app's kit.**
    - `@sssb/kit/core/log-terms.json` holds them, and `@sssb/kit/core/log-terms` exports them typed, with a matcher and
      a CloudWatch filter pattern.
    - `@sssb/cdk` is plain JavaScript and depends on no other SSSB package (rule 4). It resolves the JSON from the app's
      own kit at synth, as it resolves the Migrator, and its version check already ties the two releases together.
    - Rejected: a copy of the terms in `@sssb/cdk`, held equal by a test in this repository. Only SSSB's repository
      would know when the two drifted.
- **A rewording fails the line's own test.** Each test that captures one of the lines (the stuck erasure's two runs
  and its no-time path, the overdue tick, the route's 503, the inbound redelivery) asserts it with `logLineMatches`.
  Rejected: building each line from the constants. That is less readable, and a sentence could still drop a term
  around them.
- **Four lines, not three.** The adopter alarms on three. The guide also tells an app to alert on an inbound email
  whose outcome was never recorded, so that line is alarmed on too, only where the app takes inbound email
  (`params.ports.inboundEmail` not `none`).
- **Thresholds**, over 15 minutes:
    - one line for a stuck erasure, an overdue request or a lost inbound outcome, since each needs a person;
    - for the database unavailable, two ticks failing. A database waking from a pause says it once or twice (the
      tick's two attempts); one that stays down says it on every tick. For a tick every 7.5 minutes or more often that
      is three lines in 15 minutes. A slower tick's alarm wants a line in each of two periods in a row, a period being
      the tick's interval (15 minutes at least, a day at most), and a tick slower than a day alarms on any line
      (round 2 of the branch's review: three lines in a period could never be reached by a slow tick).
- **The metric namespace** is `SSSB/<stack name>/<slug>`: unique per stack in a region, readable in the console.
- **`alerts` is a topic or addresses, never both.**
    - With addresses, the construct makes a topic and subscribes each, and the budget mails them directly, with no
      topic policy to get right.
    - With a topic, the budget publishes to it, and the construct never touches the topic's policy. A topic policy in
      the template replaces SNS's default, the one that lets the account's CloudWatch alarms publish, so a Budgets grant
      added by the construct would silence every alarm on the adopter's topic (round 1 of the branch's review). The
      adopter's policy lets Budgets and CloudWatch publish, which a synth warning says.
    - Addresses are at most 10, AWS Budgets' limit on one notification's email subscribers.
    - Without `alerts`, nothing alerts. Rejected: refusing `production: true` without it, as #348 proposed. That would
      fail every existing production synth on upgrade, for a setting that changes nothing until it is set.
- **The budget is named like the CloudFront names** (region, slug, a hash of stack name and construct path), which
  #348 asked for. The upgrade replaces the budget, which holds no state. Its cost filter (#348's third item) needs a
  cost-allocation tag the account activates, so it stays open there.
- **The construct makes a log group per function and points the function at it** (Lambda's logging config), rather than
  adopting `/aws/lambda/<name>`, which Lambda has already created for any deployed function that has run, so a group of
  that name in the template would fail to deploy there. The old groups are left for the adopter to delete. Retention is three months by
  default: SSSB's lines carry ids of people and requests, and a deployment that wants more says so. The groups take the
  stack's removal policy. The server's and the migrator's are in the stateful snapshot, hence the minor.
