# What `revokePersonalTokensIn` stops: a mint in flight and an approved, untraded login

2026-12-20 · `fix/revoke-in-inflight-mints` · safeinsights/sssb#1124

In 0.38.0, `revokePersonalTokensIn` was one `UPDATE` on the app's transaction. Under READ COMMITTED it could not see a
token a mint had stored and not yet committed, and it never touched an approved command-line code or device login, whose
trade or poll later minted a live token: the trade and the poll check only that the person is still a member of the
team, which an app's role does not change. Decided:

- **Where the line is.** Nothing made for the person before the app's change commits outlives it; anything the person
  starts after it is theirs, with the change in place. "Before" is fixed by one lock, not by a clock: the person's lock
  (`personalTokenLockKey`, `packages/kit/src/db/personal-token-lock.ts`), which every mint, every login approval and
  the revocation hold until their transactions end. A mint that has the lock when the revocation asks for it commits
  first, and its token is revoked; a mint or an approval that asks for the lock while the app's transaction holds it
  waits, and lands after the change, as one started a minute later would. Rejected: a revocation watermark (a table of
  when each person was last revoked, checked by every mint against when it began), which needs a new tenant table
  naming a person (an inventory entry, its erasure, its export) and compares instants from two clocks, to refuse
  only mints whose transactions had not yet reached the lock, which the person could repeat a second later.
- **The lock is the person's, not the team's.** The mint's lock was per person per team (`family.lockKey`, #1075). A
  revocation without `orgId` covers every team, so it would have to take a lock per team, in an order, or the mints'
  shared lock plus its own exclusive one, which the family has no call for. One key per person in the tenant replaces
  the per-team key: a person's mints in two teams now take turns too, which costs nothing a person can notice, and the
  caps, counted per team inside the lock, stay exact. The key's name changed with it, so while servers of the two
  releases serve side by side their mints do not exclude each other: accepted for a rolling upgrade's minutes, since
  the old releases leave #1124 open anyway, rather than taking both keys for a release.
- **The revocation takes the lock with `boundIdle: false`.** `family.lockKey` sets a ten-second
  `idle_in_transaction_session_timeout` with the lock, for SSSB's own short transactions; on the app's transaction that
  would cut off an app that idles between statements. The new option takes the lock alone.
- **Lock order.** The revocation's lock comes after whatever the app's transaction has locked, against `lockKey`'s
  "take it before anything else" rule. A cycle needs the app to hold a lock a mint of the person waits on after taking
  the person's lock: the team's or the tenant's row (`FOR UPDATE`, or a delete, which the token's foreign keys
  conflict with), or a second person's lock taken in the opposite order by another app transaction. Every such wait is
  in Postgres's lock manager, advisory locks included, so the detector finds the cycle and aborts one transaction with
  40P01 within `deadlock_timeout`: an error, not a hang between database transactions. The app never writes SSSB's
  token, code or login rows, which are the only others a mint touches. One wait Postgres cannot see: an app that mints
  for the person (`issuePersonalToken`, its own transaction) inside the transaction that revoked waits on itself; the
  guide says never to, and the simulated database throws on the nested transaction.
- **The wait is not bounded.** The person's mints and approvals wait on the lock for as long as the app's transaction
  holds it, where 0.38.0's mint lock was held only by mints, each cut off after ten idle seconds; and a person who
  floods mints delays the app's transaction by a few milliseconds a mint. A `lock_timeout` set with the lock would bound
  it, but answering its error (55P03) as `late` on every path, through both drivers, is more than this fix should
  carry: the guide says to call it last and keep the transaction short, and safeinsights/sssb#1143 tracks the bound.
- **It does not reach the app's own decisions.** A mint the app let through on a role of its own, already past that
  check and waiting on the lock, mints after the change; a login the app approves itself is the app's to cancel. So the
  guide keeps, narrowed, the 0.38.0 advice that a route a token may call checks the role when the token is used.
- **Approved logins are cancelled by deleting them.** A command-line code is deleted (its trade then answers
  `invalid-grant`, as for a used code). A device login's decision is final (0043's trigger, and a CHECK refuses both
  `approved_at` and `denied_at`), so the approved request is deleted rather than turned denied, and the CLI's next poll
  names no request (`invalid_grant`). Rejected: a migration to let a decided request become denied, for the nicer
  `access_denied`, which would weaken a trigger that keeps a decision from being rewritten. No audit row is written
  for a cancelled login: the person's approval row stands, and the token it would have made never existed.
- **A trade spends its approval in the token's own transaction.** A code taken, or a device approval claimed, in a
  transaction of its own before the mint left a window the lock cannot close: the approval was gone and the token not
  yet stored, so the revocation found neither. The mint (`insertPersonalToken`) now takes a `spend`, run under the
  person's lock before anything is stored: it deletes the code or the device request, and `'spent'` stores nothing
  when it was already gone. The command-line trade therefore reads its code first (`findCliLoginCode`), checks the
  verifier, the redirect and the person's standing, and deletes it on any failure (`spendCliLoginCode`), as before;
  only a passing trade takes it in the mint. Concurrent trades of one code with wrong verifiers can each be checked
  before the first deletes it, where the old take let only one be checked: with an `S256` challenge of a verifier of at
  least 256 bits, that is no guess worth having, and a code still mints at most once. A trade whose member check throws
  (the identity provider down) now leaves the code for another try, as a device poll always has.
- **`issuePersonalToken` is unchanged.** Its body moved to an internal module (`packages/kit/src/server-lib/personal-token-issue.ts`), with
  the label, the refusal error and the expiry bound, which `@sssb/kit/server-lib/personal-tokens` re-exports, so SSSB's
  own logins can pass a `spend` without publishing one. An app's own login keeps the 0.38.0 shape: its approvals are
  its own rows, which a revocation of SSSB's cannot find.
- **The 0.38.0 release notes are not edited.** They are the published record of that release, and no release's notes
  have been edited after it. The new changeset says the 0.38.0 limit is lifted, and the guide's topic narrows the caveat to what the app decides itself.
- **What is proved where.** The contract proofs (`personal-tokens-proofs.ts`, every driver and the owner pass) hold a
  mint open before and after its insert, and an app's transaction open after its revocation, and were seen to fail
  with each part taken out (the revocation's lock; the cancellations; the command-line and the device approvals'
  locks). The simulated database runs one transaction at a time, so those three races run only where `version()` is
  not PGlite's; the cancellations run everywhere, and the login suites prove them through the routes.
