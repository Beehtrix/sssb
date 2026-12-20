---
'@sssb/kit': minor
---

### The static demo's twins follow the server's rules, read from one place

**Kind.** seam

**Action.** required

**What changed.** The static demo now:

- builds a person's copy of their data with the server's columns and nothing else: no notice's `payload`, no audit row's
  `subject_id`;
- refuses a webhook endpoint URL where the server's route answers 400;
- sends `job.status_changed` at the hop into `running` too, as the server does;
- records `job.submitted`, `schedule.fired`, `webhook.delivered` and `webhook.dead` on its activity list;
- in its erasure, clears the person's address from another account's directory row, and unlinks them in a webhook
  delivery's payload.

Each rule is now one pure module the server reads too. An inbound mail's sender reaches a demo handler by the server's
rule: `DemoInboundContext` gains `claimedFrom` and `senderAuthenticated`, and its `fromEmail` is `string | null`, null
unless the sender is authenticated. The Simulator's compose form has a switch that sends mail whose sender is not
authenticated, in `pnpm dev` and in the static demo.

**To adopt.** Make a demo inbound handler (`DemoInboundHandler`, `@sssb/kit/demo-static/contracts`) match a person only
by `ctx.fromEmail`, and file the mail `unmatched` when it is null, as its server half does with `InboundContext`:
`if (fromEmail === null) return { status: 'unmatched', reason: 'sender not authenticated' }`. If your
static-demo tests count webhook deliveries per job, expect one more, for `running`.

**Now deletable.** A demo inbound handler's own normalizing of the `From` header, or its own check of who may be the
sender.
