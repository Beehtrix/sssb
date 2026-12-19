# Personal API tokens hold revocations across a restore, and are judged by membership, tenant and second factor

2026-12-19 · `fix/token-hardening` · safeinsights/sssb#991, #1009, #987, #1011, #985

Five holes in the personal API tokens of safeinsights/sssb#108, each closed where the token is judged, with one
migration (0044) for the state they need.

- **A restore revokes every live token in the tenant once it is detected (#991), rather than replaying a log of
  revocations.** A restore brings back each token revoked since the backup, and only a record kept outside the
  database can say so. Three designs were weighed. A revocation log in storage, one object per revoked token and
  replayed like the erasure log, revokes exactly what was lost, but its listing grows with every revocation ever
  made (revocations are far more frequent than erasures) and has to be read on every tick, since nothing says when a
  restore happened. A per-tenant "tokens minted before this instant are void" setting that an operator moves after a
  restore depends on someone remembering to. The third is what was built: SSSB detects the restore and then revokes
  every live token in the tenant (reason `restore`), so every person mints again. That costs little extra, since
  every token minted after the backup is already gone with its row, and it needs no listing.

    Detection is a counter held in two places: a row per tenant (`personal_token_restore_guard.beat`, 0044) and an
    object in storage (`personal-data-log/personal-tokens/<tenant id>.json`, MAC'd under `ERASURE_LOG_KEY` like an
    erasure entry). On each tick, `runPersonalTokenRestoreGuard` locks the tenant's row. It notes every revocation not
    yet noted (`personal_tokens.revocation_noted`). If any were noted, it moves the counter on by one and commits, and
    only then writes the counter to storage. Storage therefore never holds a value the database had not committed, and
    the counter in the database only grows, so storage ahead of the database means a restore. A revocation made after
    the backup was noted by a later tick, which moved the counter in storage past the restored row's. The one miss is
    a revocation no tick noted before the restore: a backup, a revocation and a restore inside one tick's interval.
    A storage read that is out of date only makes storage look behind, which never triggers a revocation. A write that
    fails leaves the database ahead, and the next tick writes it. With storage `none` nothing is kept, as with the
    erasure log, and the guide says so.

- **A token minted before the person's current membership began is refused (#1009).** `MemberStanding` gains
  `memberSince`, the time the membership began, which Clerk's adapter takes from the membership. The fake's simulated
  memberships record no time, so it gives none, and a credential is then judged by membership alone. `VerifiedPersonCredential` gains `issuedAt`.
  `abilityActorFromCredential` gives no standing to a credential issued more than five minutes before `memberSince`,
  which allows for skew between the provider's clock and the database's. SSSB's `standingLost` then revokes the
  token (`standing`) once `getMember` confirms the later membership, so the owner's list says why it stopped.
  Revoking on first sight was rejected: a token never used while its owner was out is never seen at all.

- **A credential has no standing in a tenant its account does not claim (#987).** Under a multi tenancy, the
  configured port's `getMember` now also reads the account (`source.account`, as a single tenancy already did) and
  requires its tenant claim to name the tenant of the team's row (`OrgBinding.tenantSlug`). This judges every
  credential, an app's tokens and inbound mail included, so the guide's "revoke a person's tokens when they leave a
  tenant" goes. Under a multi tenancy it costs one more call to the provider per credential use, which a single
  tenancy already made.

- **Listing and revoking tokens take a session (#1011).** The `PersonalToken` rule now asks for a session for `read`
  and `delete`, as it does for `create`. No route lets a token revoke itself, so no exception for "the token
  presenting itself" was built. A command-line logout that revokes its own token would be a new feature, and the
  exception goes in then.

- **A token minted without a second factor is revoked once the deployment requires one of its person (#985).**
  `personal_tokens.second_factor` (0044) records whether the minting session had passed a second factor. For a
  command-line login, the approving session's answer is kept on the code (`cli_login_codes.second_factor`) until
  the trade. Every token minted before 0044 reads `false`. On use, SSSB's verifier asks the port's new
  `secondFactorCoversMember` whether the deployment requires a factor of the token's person. The port judges them
  the way it judges a session: the token's team and their role there, plus each of their other bound teams in the
  tenant. An answer of "yes" for an unmarked token refuses it and revokes it (reason `second-factor`), so the
  profile shows why. A token minted with the factor is never asked about, and neither is any token while
  `AUTH_SECOND_FACTOR=off`. "No" answers are remembered for five minutes per process. A coverage read that fails
  refuses the call and revokes nothing. Revoking was chosen over refusing for ever: a refused token that looks live
  in the owner's list is worse than one that says why it stopped.
