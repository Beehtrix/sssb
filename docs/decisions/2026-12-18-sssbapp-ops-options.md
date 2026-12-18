# `SssbApp`'s tick schedule, domain, web ACL and server code as props; the server's timeout left out

2026-12-18 · `feat/sssbapp-ops-options` · safeinsights/sssb#950, #169

An adopter reaches these through escape hatches over the construct's ids. The maintainer accepted the plan: a prop for
each, a `serverCode` prop with the placeholder as the default (D3), and an extra tick rule as the answer to a long daily
job meanwhile (D4).

- **`scheduledTick.schedule`** takes an EventBridge `Schedule`, a rate or a cron, beside `every`, which stays (not
  both).
- **`retries` only on a cron, and with no extra rule on a rate:** Lambda's retries are the function's, so every rule's
  ticks take them.
    - A tick on a rate is covered by the next one, and a retry could overlap it: the default stays `retryAttempts: 0`.
    - A daily tick that fails loses a day, so a cron schedule may take 1 or 2. These are Lambda's own retries of the
      asynchronous invocation, a minute and then two after the failure. EventBridge's own retries stay 0: they retry
      delivery failures, not a failed tick.
    - Tying the knob to the cron answers the adopter's point that retries matter only for a time-of-day tick.
- **`extraSchedules`** add rules on the same function. Overlapping ticks both run every drain, and two overlapping
  schedule reconciles can create a kind's schedule twice (safeinsights/sssb#922). That is documented, not prevented:
  the adopter's follow-up tick runs minutes after the daily one, past its end.
- **`domain`.** Its certificate must be in us-east-1. One whose ARN, or stack, says otherwise is refused at synth
  rather than at deploy. With a domain, the distribution requires `TLSv1.2_2021` and SNI, which closes #169. DNS and
  `PUBLIC_ORIGIN` stay the adopter's.
    - Rejected: setting `PUBLIC_ORIGIN` from the first name. An app may serve several names, and its env is the
      adopter's.
- **`webAclArn`** is a pass-through. A non-token ARN must be WAFv2 with global scope, the only kind CloudFront takes. The
  construct makes no ACL: an adopter whose ACL also serves another distribution keeps its own, and an SSSB-made
  rate-limit ACL can come later.
- **`serverCode`.**
    - `code` is a Lambda `Code`; `staticAssets` are deployment sources copied into the assets bucket at their own keys,
      never pruned, so a page loaded before a deploy still finds its scripts.
    - One deploy then updates the Migrator and the server together, while the runbook runs the Migrator before the
      code update, which is the traffic shift. So with `serverCode` a custom resource of the construct's own
      (`packages/cdk/src/assets/migrate-before-server`) runs the Migrator before the server's update, whenever the
      Migrator's published version changed (its code: the migrations it carries), and a failed migration fails the
      deploy.
    - **The custom resource, rather than CDK's `triggers.Trigger`** (round 1 of the branch's review). A rollback is an
      update back to the old version, and the Trigger runs it. The older bundle then refuses the database it left ahead
      of it, and the stack sticks in UPDATE_ROLLBACK_FAILED. The construct's handler runs nothing while the stack's
      status (read from CloudFormation, on this stack only) is a rollback, nor on a delete. Where the status cannot be
      read, it runs nothing on an update to a lower version of the same function. A replaced Migrator's versions start
      again at 1, so versions of two functions are never compared (round 2).
    - **Its logs, the Provider's and the static-files copy's** go to log groups of the construct's own, with
      `logRetention`, like the other functions'. The Migrator's failure reaches the deploy as its error type and message
      only: a custom resource's response must fit CloudFormation's 4 KB.
    - **It waits for the whole cluster, writer included.** On a first deploy the cluster is complete before its
      writer exists.
    - **The server's function waits for it and for the static files.** The dependency is on the function alone: its
      security group is one the cluster admits, and a dependency there is a cycle.
    - Rejected: leaving migration order to the adopter, which would make the prop's default path ship code before its
      schema.
    - ADR-0001 has an addendum.
- **`server.timeout` is left out** (safeinsights/sssb#951).
    - Every window of the tick is reasoned against the server's 30 seconds (`packages/kit/src/db/drain-budget.ts`), and
      "a change to the server's timeout has to change these too".
    - A prop that sets the function's timeout and leaves the windows would claim a budget the kit does not keep.
    - Deriving the windows is a kit change with its own design, filed as #951. Meanwhile an app that raises the timeout
      passes `runScheduledTick` a budget of its own, as the adopter does.
