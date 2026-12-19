# Personal API tokens hold revocations across a restore, and are judged by membership, tenant and second factor

2026-12-19 · `fix/token-hardening` · safeinsights/sssb#991, #1009, #987, #1011, #985

Five holes in the personal API tokens of safeinsights/sssb#108, each closed where the token is judged, with one
migration for the state they need. It is 0044, after the device login's 0043, so that it can add the device row's
second-factor mark too; it does not replace `sssb_erase_person`.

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
    the backup was noted by a later tick, which moved the counter in storage past the restored row's. What it misses
    is a revocation no tick noted before the restore: a backup, a revocation and a restore before the guard next
    stepped the tenant. A storage read that is out of date only makes storage look behind, which never triggers a
    revocation. A write that fails leaves the database ahead, and the next tick writes it. Two overlapping ticks can
    still leave storage one counter behind until the next tick (safeinsights/sssb#1032). With storage `none` nothing
    is kept, as with the erasure log, and the guide says so.

    A missing counter row reads as 0, whatever storage holds. That fails safe: a restore to before 0044, or anything
    that loses the rows while the bucket keeps its objects (0044 rolled back and run again, a database rebuilt beside
    a kept bucket), revokes every live token. Taking storage's counter for a missing row was tried in review and
    dropped, because it let a restore to before a tenant's first step go unseen. The restore's revocations and their
    audit rows go in one transaction, the audit rows inserted a thousand to a statement.

    The guard is the personal-data tick's last step, after the exports, in a budget of its own that the scheduled
    tick sets to the audit purge's window, so it never takes the erasures' time. It steps eight tenants at a time, in
    a new random order each tick, for at most two seconds and never more than half of what is left of its window.
    Its first round of eight always starts, so exports that ran long cannot leave it nothing. Once it detects a
    restore it takes the whole window, since every tenant was restored. Coverage on deployments with more tenants
    than one tick steps is safeinsights/sssb#1032.

- **A token minted before the person's current membership began is refused (#1009).** `MemberStanding` gains
  `memberSince`, the time the membership began, which Clerk's adapter takes from the membership. The fake's simulated
  memberships record no time, so it gives none, and a credential is then judged by membership alone. `VerifiedPersonCredential` gains `issuedAt`.
  `abilityActorFromCredential` gives no standing to a credential issued more than five minutes before `memberSince`,
  which allows for skew between the provider's clock and the database's. SSSB's `standingLost` then revokes the
  token (`standing`) once `getMember` confirms the later membership, so the owner's list says why it stopped.
  Revoking on first sight was rejected: a token never used while its owner was out is never seen at all. The
  five-minute slack, and adapters that give no `memberSince`, are safeinsights/sssb#1034.

- **A credential has no standing in a tenant its account does not claim (#987).** Under a multi tenancy, the
  configured port's `getMember` now also reads the account (`source.account`, as a single tenancy already did) and
  requires its tenant claim to name the tenant of the team's row (`OrgBinding.tenantSlug`). This judges every
  credential, an app's tokens and inbound mail included, so the guide's "revoke a person's tokens when they leave a
  tenant" goes. Under a multi tenancy it costs one more call to the provider per credential use, which a single
  tenancy already made.

- **Listing and revoking tokens take a session (#1011).** The `PersonalToken` rule now asks for a session for `read`
  and `delete`, as it does for `create`. No route lets a token revoke itself, so no exception for "the token
  presenting itself" was built. A command-line logout that revokes its own token would be a new feature
  (safeinsights/sssb#1035), and the exception goes in then.

- **A token minted without a second factor is revoked once the deployment requires one of its person (#985).**
  `personal_tokens.second_factor` (0044) records whether the minting session had passed a second factor. For a
  command-line login, the approving session's answer is kept on the code (`cli_login_codes.second_factor`) until
  the trade, and for a device login on the request (`device_logins.second_factor`) until the poll issues the token.
  Every token minted before 0044 reads `false`. The mark is set only where the session passed a second factor of a
  person who has one set up (`sessionPassedOwnSecondFactor`), the same test the sign-in gate uses. Clerk counts its
  emailed code for a new device as a session's second factor, and a token marked on that would keep acting once a
  factor became required. On use, SSSB's verifier asks the port's new `secondFactorCoversAccount` whether the
  deployment requires a factor of an unmarked token's person. The port answers at once under `off` (no) and `all`
  (yes); under `some` it judges them as it judges a session, over every bound team of theirs in the tenant with their
  role in each. "Yes" refuses the token and revokes it (reason `second-factor`), so the profile shows why. A token
  minted with the factor is never asked about. A "no" is remembered for five minutes per process. When the provider
  cannot answer, a "no" given within the last fifteen minutes stands and the provider is asked again at most once a
  minute; with none, the call is refused and nothing is revoked. Revoking was chosen over refusing for ever: a
  refused token that looks live in the owner's list is worse than one that says why it stopped. The provider calls
  this costs are safeinsights/sssb#1033.
