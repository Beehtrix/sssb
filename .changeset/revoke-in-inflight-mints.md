---
'@sssb/kit': minor
---

### `revokePersonalTokensIn` no longer leaves a mint in flight or an approved login to make a token after it

**Kind.** seam

**Action.** required

**What changed.** In 0.38.0, `revokePersonalTokensIn` revoked only the tokens that existed when it ran: a mint not yet
committed, or a command-line or device login the person had approved and not yet traded, could still make a live
token after your change committed. Now no token SSSB was making for the person before your change outlives it. It
takes a lock that each of the person's mints and login approvals holds until it commits: it waits for a mint already
under way and revokes its token, and it cancels the person's command-line and device logins approved and not yet
traded in its scope (a command-line trade then answers `invalid-grant`, a device poll `invalid_grant`). A login's trade
now takes its code, or its device approval, in the same transaction that makes its token. A mint or an approval of the
person's that starts after the call waits for your transaction to end, with nothing to bound the wait. A mint you let through on a role of your own, or a login
you approve yourself, is still yours to stop, so a route a token may call still checks your role when the token is
used. The guide's topic `callers-and-tokens` says so in place of the 0.38.0 caveat.

**To adopt.** If you call `revokePersonalTokensIn`, make it the last call in its transaction, and never mint a token for
the same person inside that transaction: the mint would wait on your transaction, and your transaction on the mint,
with nothing to end the wait. In 0.38.0 that order worked.
