---
'@sssb/kit': minor
---

### A demo fill on secret fields in simulated worlds

**Kind.** seam

**Action.** optional

**What changed.** In a simulated world (`pnpm dev`, a hosted demo, the static demo), SSSB's secret fields (the
sign-in's code step, the confirm-identity step and the security screen's set-up) show a button labelled as the demo's
that types what the simulated person would type: their authenticator's current code, a backup code they wrote down
(as the backup-codes panel showed it), or the code their app shows while they set it up. A visitor no longer has to
open the Simulator to walk a second factor. A real build renders nothing and ships none of it: the control loads
beside the Simulator, behind `isSimulated`. The Simulator's `second-factor/code` route takes `kind`
(`authenticator`, `backup`, `setup`) and, without `person`, answers for the session's own person. The new published
subpath `@sssb/kit/components/demo-fill` is the slot an app's own secret field renders.

**To adopt.** Nothing, for SSSB's own fields. For a secret field of your own, render the slot beside its input:
`<DemoFill secret={{ kind: 'authenticator-code' }} onFill={(value) => setCode(value)} />`, with `DemoFill` from
`@sssb/kit/components/demo-fill`. It renders nothing outside a simulated world, and nothing for a kind the world has no
source for.

**Now deletable.** A demo-only control of your own that reads the current code out of the Simulator, or a note telling
demo visitors to open the panel for it.
