---
'@sssb/kit': patch
---

### `revokePersonalTokensIn` no longer leaves a mint in flight or an approved login to make a token after it

**Kind.** none

**Action.** none

**What changed.** In 0.38.0, `revokePersonalTokensIn` revoked only the tokens that existed when it ran: a mint not yet
committed, or a command-line or device login the person had approved and not yet traded, could still make a live
token after your change committed. Now nothing made for the person before your change outlives it. It takes a lock
that each of the person's mints and login approvals holds until it commits: it waits for a mint already under way and
revokes its token, and it cancels the person's command-line and device logins approved and not yet traded in its
scope: a command-line trade then answers `invalid-grant`, and a device poll `invalid_grant`. A mint or an approval of the person's that starts while your transaction is
open waits for it to end, so keep the rest of that transaction short. A login's trade now takes its code, or its
device approval, in the same transaction that makes its token. The guide's topic `callers-and-tokens` says so in place
of the 0.38.0 caveat.
