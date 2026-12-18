# A one-time sweep records second factors outside any session

2026-12-18 · `fix/step-up-first-record` · safeinsights/sssb#956

On a deployment that requires a second factor, a person who had had an authenticator app for weeks signed in afresh
after the upgrade to 0.32.0, and their first step-up was refused ("sign out and sign in again"). #806's guard
(`sessionPredatesSecondFactor`, `packages/kit/src/adapters/real/second-factors-seen.ts`) recorded an account's factors
the first time it read them, with the moment it read them. It read them only from the person's own requests, so the first
record was always written inside a session, which was then refused however fresh. #806's record
(`docs/decision-log.md`, "A step-up refuses a session older than a second factor on the account") had accepted that as a
one-time cost, but the cost did not end with one sign-in: a person whose first request after signing in again was the
first read was refused again. The maintainer's session asked for it fixed as a P1 security bug.

- **The fix: a sweep that records factors outside any session, once.** The scheduled tick walks the identity
  provider's users (`AuthPort.sweepSecondFactorsSeen`, Clerk's `getUserListWithoutCount` oldest first). For each account
  that has factors and no record, it writes `{ at, factors }`, `at` being the sweep's own moment
  (`recordUnseenSecondFactors`). #806's guarantee holds:
    - every factor recorded was on the account when the sweep read it, so a session that began before any of them began
      before `at`, and is refused;
    - a factor added after the sweep is not in the record, so the first request that sees it stamps it anew, and a
      session from before that is refused;
    - what passes is a session begun after the sweep with no factor added since, which is a sign-in;
    - an account the sweep has not reached, or missed, keeps the old behaviour, which fails safe.
- **Rejected: stamping an account with no record at a moment no later than the deploy**, the other option the issue
  raised. A thief whose stolen session began after the deploy adds their own factor before SSSB first reads the
  account. The first read would then give the factor a moment earlier than the thief's session, which would pass. The
  sweep's moment is never earlier than the factors it saw.
- **Where it runs: the scheduled tick, last, on the time the rest leaves** (`SECOND_FACTOR_SWEEP_WINDOW_MS`, 24
  seconds from the tick's start; no account is started after it, inside the server's 30). The tick is already packed:
  an export's copy may run to 27 seconds. So the sweep takes no window of its own from the drains: on a quiet tick it
  gets most of the 24 seconds, on a busy one nothing, and it goes on at a later tick. A failure is a warning, never the
  tick's failure (`ScheduledTickIncompleteError`), since until the sweep reaches an account that account behaves as
  before it existed. Rejected: a cutover command an operator runs. It would need the provider's secret on a laptop, and
  until someone ran it the bug would stay.
- **The tick reads the registry's auth port defensively** (`authForSweep`): an app's own test that mocks the registry
  for its cron route, as the generated app's does, names what the tick read before the sweep existed, and a mocked
  module throws on an export it does not name. Read plainly, the upgrade would have broken every such test in an
  adopter's tree; read inside a `try`, such a registry has no sweep, as the simulated one has none.
- **Progress: a singleton framework table, `second_factor_sweep` (migration 0036), with an offset, never a person's
  id.** Clerk's cursor (`startingAfter`) is a user id: kept in a framework table, it would be personal data, for the
  erasure machinery to find. With an offset in creation order, a user created mid-sweep lands after the offset and is
  read. A user deleted mid-sweep moves the later ones back, so one may be skipped, and a skipped account falls back to
  the old, safe behaviour. The table follows `webhook_replay_claims` (0035): not tenant-scoped, not `app_user`'s,
  written through the raw handle, row-level security on with no policy, PUBLIC revoked. Its proofs
  (`packages/kit/src/db/second-factor-sweep-proofs.ts`) run in the contract suite and roll back what they write, since a
  contract run may reuse a live database. Once `done_at` is set, no tick reads the provider again. The progress is saved
  after every page, so a call that hangs into the server's limit loses one page at most, and the save never moves the
  offset back nor clears `done_at`, so a stale tick overlapping a later one (a timed-out tick and its retry) cannot undo
  it. Its two framework lists name it as they name every framework table (`FRAMEWORK_PERSON_TABLES`,
  `FRAMEWORK_RELATIONS`).
- **Its rate: one account at a time, each a fresh read and a write, as fast as the identity provider answers**, inside
  the tick's leftover time. A provider's rate limit is shared with people's own requests, so a sweep of many accounts
  with factors on a small development instance could use up its budget for the minutes the sweep runs; a 429 stops the
  page until the next tick. Not paced further, since a production instance's limit is far above what one tick's leftover
  seconds can spend.
- **The sweep writes every user of the instance**, another product's on a shared Clerk instance included, under SSSB's
  namespaced key. Scoping it to the app's members would need a membership read per user, and a person of that product
  who comes to this app later is then already recorded. A call that fails for a while (a rate limit, a timeout, Clerk's
  own error, no answer) stops the page there: the next tick lists the same page, skips the accounts already recorded,
  and tries that account again, so a run of rate-limit refusals skips nobody. One Clerk refuses for good, about that
  account (400, 413, 422, or 404 and 410 for a user gone), is skipped with a warning; the key's or the instance's
  refusals (401, 402, 403) stop the page like a rate limit, since they say nothing about the account and skipping on
  them would pass over a page of people (raised by the second round, on Opus). So one account, say another product's
  user whose metadata is full, cannot hold the sweep forever (the security review, on Fable, raised the stall); a
  skipped account is recorded when first read, as before.
- **A factor removed between the list and the write is not recorded**: an account the list says needs a record is read
  again, fresh, just before its write. Recorded from the list's copy, a factor removed meanwhile would stand in the
  record as seen, and a session begun after the sweep could later add its own of that kind and pass, unless a read with
  no factor cleared the record first (raised by the security review). The cost is one more read per account recorded,
  none per account skipped.
- **Concurrent with a request's first read**: the request may write a record between the sweep's list and its write,
  and the sweep then overwrites it. Both records name factors the account had when each was read, with a moment after
  that read, so either keeps the guarantee, but for the same kind swapped inside that gap (below). A factor the request
  saw and the sweep's list did not is missing from the sweep's record, so the next read stamps it anew: refused again,
  never passed.
- **The dialog's "Sign out and sign in again"**, which #806's record had rejected because the hook knew neither way to
  sign out. `useStepUp` (`@sssb/kit/components/auth/step-up`) now passes `signInAgain` to `useSecondFactorStepUp`: - in
  real mode it signs out through Clerk's client, this session only (`useRealSignOut`,
  `packages/kit/src/adapters/real/sign-out.ts`, factored out of `RealUserMenu`, safeinsights/sssb#180), handed over by
  `RealSecondFactorClientBridge`'s new `onSignOut`; - in simulated mode through the sign-out route, though the simulated
  adapter never makes the refusal; - either way it lands on `/<locale>/signin?returnTo=<the screen>`, so the sign-in
  page sends the person back.

    A host that calls `useSecondFactorStepUp` directly and passes no `signInAgain` gets the dialog as before.

- **The release note is corrected in this release's changeset**, not by editing `docs/releases/v0.32.0.md`, which the
  release workflow wrote from that release's changesets.
- **Never run against a real Clerk instance**, as with the rest of #806's guard: the cutover row `auth-second-factor`
  now walks the sweep, a fresh sign-in after it, and the dialog's action.
- **Left, and accepted:**
  the sweep's write is not a compare-and-set (Clerk offers none). If, inside the sub-second gap between the fresh read
  and the write, an app is removed, another added, and a request reads and stamps the account, the sweep's write can
  replace that stamp with its earlier moment. It needs a session begun inside that gap and a swap inside it too: the
  class #806's record already leaves open (a factor removed and the same kind added again with no read between),
  narrowed here to well under a second; - an error from no Clerk answer at all on one account (a malformed response)
  stops the sweep at that account, with a warning every tick, and each later account keeps the old behaviour: fail-safe,
  and visible; - no pacing beyond one call at a time (above).
