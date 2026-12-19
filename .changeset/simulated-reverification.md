---
'@sssb/kit': minor
---

### The simulated world asks for a password before a set-up past the reverification window

**Kind.** seam

**Action.** optional

**What changed.** The simulated world now models the identity provider's reverification window as SSSB models Clerk's:
a person with no second factor whose session's last check (its sign-in, or a password or code since) is older than 10
minutes proves their password before setting up an authenticator app, on the server's simulated routes and in the
static demo alike. Each simulated person has a password for that step alone (sign-in asks none), which the demo fill
types. A removal and a renewal still ask one code every time. `SIMULATED_REVERIFICATION_MINUTES` on a simulated dev
server sets another window. The static demo's lockout is now the fake's own constants, from one module.

**To adopt.** An e2e spec that sets up an authenticator more than 10 minutes after its sign-in now meets the password
step: press the demo fill's password control (`demo-fill-password`), or start the dev server with a longer
`SIMULATED_REVERIFICATION_MINUTES`.
