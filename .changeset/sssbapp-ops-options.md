---
'@sssb/cdk': patch
---

### `SssbApp` takes a cron tick with retries, extra tick rules, a domain, a web ACL and the server's code as props

**Kind.** operator

**Action.** optional

**What changed.** Options an app reached through escape hatches over the construct's ids are props:

- **`scheduledTick.schedule`.** An EventBridge `Schedule`, a rate or a cron (a time of day, in UTC), in place of
  `every`.
- **`scheduledTick.retries`.** 1 or 2: Lambda retries a failed tick a minute and then two later. Only with a cron,
  and with no extra schedule on a rate (the retries are every rule's).
- **`scheduledTick.extraSchedules`.** More rules that tick the same function, such as a follow-up a few minutes after
  a long daily job.
- **`domain: { names, certificate }`.** The distribution serves your names with your ACM certificate (us-east-1). It
  requires TLS 1.2 or later (`TLSv1.2_2021`), by SNI. A certificate known to be in another region fails synth.
- **`webAclArn`.** A WAFv2 web ACL of CloudFront scope on the distribution.
- **`serverCode: { code, staticAssets? }`.** The stack ships the server's code in place of the placeholder, and copies
  the static files into the assets bucket, never pruning. With it, the stack runs the Migrator in the deploy before
  the server's new code goes live, whenever the Migrator's code changed. It fails the deploy when migrating fails,
  and runs nothing on a rollback. Left out, the placeholder stays, and the pipeline ships the code with
  `update-function-code` as before. Never take it out of a deployed stack: the placeholder would replace the live
  code.
- **Not a prop: the server's timeout.** The tick's windows are written for 30 seconds and do not yet follow another
  (safeinsights/sssb#951).

**To adopt.** Pass the props in place of the escape hatches:

- A daily tick: `scheduledTick: { webhookSecret, schedule: Schedule.cron({ hour: '3', minute: '0' }), retries: 2 }`.
- A follow-up tick: `extraSchedules: [Schedule.cron({ hour: '3', minute: '3' })]`. Space overlapping ticks apart: two
  at once both run every drain (safeinsights/sssb#922).
- A domain: `domain: { names: ['app.example.com'], certificate }`, and point DNS at the distribution yourself. Name
  the new origin in the server's `PUBLIC_ORIGIN` and `CLERK_AUTHORIZED_PARTIES` too: they are yours to set, and a
  session minted for an origin `CLERK_AUTHORIZED_PARTIES` leaves out is refused.
- Shipping code through the stack: `serverCode: { code: Code.fromAsset(bundleDir), staticAssets: [Source.asset(staticDir)] }`.
  Then stop running `update-function-code` against that stack.

**Now deletable.** Escape hatches (`node.findChild`, `addPropertyOverride`, `addOverride`) that do any of these:

- set the tick rule's `ScheduleExpression`, add a second tick rule, or set the tick's `MaximumRetryAttempts`;
- set the distribution's aliases, viewer certificate or `WebACLId`;
- replace the server's `Code`, plus a `BucketDeployment` of your own for `/_next/static`.
