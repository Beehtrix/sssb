---
'@sssb/kit': minor
---

### The simulated world asks for a password before a set-up past the reverification window

**Kind.** seam

**Action.** optional

**What changed.** The simulated world now models the identity provider's reverification window as SSSB models Clerk's:
a person with no second factor whose session last proved their first factor (its sign-in, or a password since) more
than 10 minutes ago proves their password before setting up an authenticator app, on the server's simulated routes and
in the static demo alike; a code, even one taken by a removal, does not restart that window. Each simulated person has a
password for that step alone (sign-in asks none), which the demo fill types. A removal and a renewal still ask one code
every time, and that code counts as the session's fresh second factor. `SIMULATED_REVERIFICATION_MINUTES` on a
simulated dev server sets another window. The static demo now holds a person pending, where the deployment requires a
second factor, unless their session passed one and they still have one, as the server does; its lockout is the fake's
own constants, from one module.

**To adopt.** An e2e spec that sets up an authenticator more than 10 minutes after its sign-in now meets the password
step: press the demo fill's password control (`demo-fill-password`), or start the dev server with a longer
`SIMULATED_REVERIFICATION_MINUTES`.
