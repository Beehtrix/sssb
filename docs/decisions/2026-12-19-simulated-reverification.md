# The simulated world models Clerk's reverification window, with a password for that step alone

2026-12-19 · `fix/fake-reverification` · the fake-vs-real parity plan's slice 4 (findings R1 to R3)

Since 0.34.0 SSSB leans on Clerk's reverification: Clerk asks a session for a recent check before it adds or removes
a second factor, once the session's last check is older than its window (10 minutes by default). The simulated world
never asked: a set-up took no proof, so nobody saw the password step in `pnpm dev`, the e2e runs or the static demo,
and nothing could show the protection SSSB relies on. The maintainer chose the full version: the window and a simulated
password.

**Decided:**

- **The window, as SSSB models Clerk.** The fake's `second-factor/start` asks a person with no second factor for their
  password when the session last proved their first factor (its sign-in, or a password since) longer ago than the
  window, as Clerk measures a person with no second factor from the first factor's half of `fva`. A code does not count:
  a person who removes their app with a code and sets one up again past the window is asked for the password (the
  independent review found the first cut counted the code, and the table gained that row). A removal and a renewal ask one code every time, inside the window or past it, because SSSB's real screen
  asks a code itself before either, and that check refreshes the session, so Clerk's window never adds a second one
  there. So the window changes only a set-up. A person who has an app is offered no second set-up, by the screen or the
  fake's store, so no row asks a code before one.
- **A passed check refreshes the session**, as Clerk refreshes `fva`: a password writes a new `ff` claim on the fake's
  session cookie, which counts for the window and never as a second factor (`sf`, which a step-up reads, stays as it
  was); a code taken by a removal or a renewal sets `sf` now, on the server and in the static demo's twin, whose
  removal used to clear it.
- **The window is 10 minutes, set by `SIMULATED_REVERIFICATION_MINUTES` on a simulated server.** A simulated-only
  switch rather than a parameter of `params.auth`: the deployment's window is the Clerk instance's setting, which SSSB
  never sets. The static demo keeps the default (`DEFAULT_REVERIFICATION_MINUTES`, `packages/kit/src/core/simulated-identity.ts`).
- **Each simulated person has a password, used for this step alone** (`simulatedPassword`, `<person id>-password`).
  Sign-in still asks none: the Simulator's doctrine is that every credential is one click away, and the password guards
  nothing a click does not already open. It exists so the reverification step can be walked, and the demo fill types it
  (a `password` source on the server host, from the Simulator's `second-factor/code?kind=password`, and in the static
  demo's world). `DemoSecret.person` did not need widening: reverification runs inside a session, so the password is
  always the session's own person's.
- **A wrong password is refused as a wrong code is (`invalid-code`), and not counted towards the lockout.** Clerk's
  lockout is an instance setting whose counts are not recorded in the repository, so the fake keeps its own, for codes
  only, rather than invent one for passwords.
- **The static demo holds a person pending as the server does**: unless their session passed a second factor AND they
  still hold one (the configured auth port's rule); it used to read the session's check alone, which a removal's code
  now refreshes. The Simulator's stand-in is a new session in the twin, as the fake's world sign-in writes one: it
  carries nothing the last one passed. Accepting an invitation as an existing account starts a session too, so in a
  demo that requires a factor such a person lands pending and gives their code on the security page, where the server
  asks it at accept (the twin's missing code step there is safeinsights/sssb#1066).
- **The lockout and the window live in one module**, `packages/kit/src/core/simulated-identity.ts`, which the fake's
  store and the static demo's twin both import, where the twin used to mirror them by hand (R3); a test holds them.
- **One table of scenarios** (`packages/kit/src/adapters/reverification.test.table.ts`) is walked by the simulated
  client over the fake's routes, by the real client over a Clerk whose window is modelled, and by the static demo's
  twin: a set-up, a removal and a renewal, inside the window and past it, for a person with an app and one with none.
  Its expectations are SSSB's model of Clerk; cutover row `auth-second-factor` asks for the levels a live instance
  uses, and the table follows what is recorded.

Not modelled, and said so in the guide's `second-factor` topic: a phone, an emailed device code, a passkey, Clerk's
two-step `multi_factor` check, and Clerk's own lockout.
