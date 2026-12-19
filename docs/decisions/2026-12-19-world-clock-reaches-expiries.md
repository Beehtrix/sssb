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
  the verifier computes from its own clock (`service-auth/standard-webhooks.ts:279`), so judging them on the world clock would let a replayed
  webhook through after an advance. In a deployment its SQL is what it was.
- **Column defaults and SQL functions stay real.** Moving them would mean shadowing `now()` on pglite's `search_path`, which
  is not worth what it would cost. The guide's dev-loop topic says which is which.
- **Device-login rate windows are unchanged**, and issue #1046 stays open: its windows are stamped from the server's clock and
  swept by the database's `now()`, both real, so the world clock neither helps nor hurts, and the skew it names is between
  two real clocks.
- The inbound-email "run in flight" window and the token `last_used_at` write-saving window compare an instant stamped by
  `currentTime()` with the server's clock, so they read `currentInstant()` too.
- The mint route (`mintPersonalTokenPOST`) takes its starting instant from `currentInstant()` too; the first review found it
  on `Date.now()`, which refused a 7-day token after a 10-day advance. Every caller of `issuePersonalToken` in the kit is now
  on the one clock (the mint route, the CLI login, the device login), and every table with an `expires_at` that
  `currentTime()` judges (`personal_tokens`, `device_logins`, `cli_login_codes`) is written by a module that takes the same
  instant; `webhook_replay_claims` is judged on `realTime()`.
- The registry installs the clock in a simulated world as it chooses the fake database (`adapters/index.ts`), so an expiry
  set before the first query is on the world clock, and `instance()` installs it again on use.
- Known and accepted, simulated world only: the Simulator's clock reset without a data reset leaves stamps ahead of real time
  (a claimed inbound run answers `InboundRunInFlightError` until real time reaches it); rows created after an advance linger
  until the login sweep's real `now()` passes their world-based expiry; a hand-edited negative clock offset makes a CLI or
  device login's token fail its table's CHECK (`advanceClockMs` never writes one); and a Vitest worker that does not isolate
  files keeps the clock installed for the files after one that used the fake database.
