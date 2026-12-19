# The Simulator's world clock reaches the expiries the kit judges

2026-12-19 · `fix/sim-clock-expiries` · plan slice 6b (finding 11: the world clock did not reach token and login expiries)

The kit judges every expiry (personal tokens, device logins, command-line login codes, a person-data request's stamps) with
`family.currentTime()`, which was Postgres's `now()`, so advancing the Simulator's world clock expired nothing in
`pnpm dev`, while the static demo's twin did. Decisions:

- **`currentTime()` binds the world clock in the simulated database only.** `family.ts` holds an optional clock
  (`setWorldClock`); `adapters/fake/db.ts` sets it in `instance()`, i.e. when the fake database is used, and not when the
  module loads, because the registry (`adapters/index.ts`) imports that module in a deployment too. With none set,
  `currentTime()` compiles to `now()`, byte for byte as before (`db/family.test.ts` pins both, and the load).
- **An expiry a module sets takes its starting instant from the same clock** (`currentInstant()`): device logins, CLI codes,
  the tokens those two logins issue, and `issuePersonalToken`'s own check that an expiry is ahead. Otherwise a world
  advanced by a day would mint a login that is born expired. An adopter's own `Date.now() + n` has the same problem, which
  the dev-loop guide topic says, with `db.now?.()` as the instant to use.
- **`writeTime()` (`clock_timestamp()`) stays on real time.** It is compared with instants from the server's own clock: a
  write's deadline (`db/sign-ins.ts`, `db/cli-login-codes.ts`, `db/personal-tokens.ts`), which a world advanced by a day
  would put behind every write. Audit rows already take the world clock on their own (`db.now`).
- **The webhook replay store gets `family.realTime()`, a new helper that is `now()` always.** Its claims expire at an epoch
  taken from the verifier's real clock (a signature's timestamp), so judging them on the world clock would let a replayed
  webhook through after an advance. In a deployment its SQL is what it was.
- **Column defaults and SQL functions stay real.** Moving them would mean shadowing `now()` on pglite's `search_path`, which
  is not worth what it would cost. The guide's dev-loop topic says which is which.
- **Device-login rate windows are unchanged**, and issue #1046 stays open: its windows are stamped from the server's clock and
  swept by the database's `now()`, both real, so the world clock neither helps nor hurts, and the skew it names is between
  two real clocks.
- The inbound-email "run in flight" window and the token `last_used_at` write-saving window compare an instant stamped by
  `currentTime()` with the server's clock, so they read `currentInstant()` too.
