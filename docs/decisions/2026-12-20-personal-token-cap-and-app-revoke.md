# A deployment cap on live personal tokens, and revoking them on the app's transaction

2026-12-20 · `feat/token-cap-and-revoke-in` · safeinsights/sssb#1075, #1076

An app that wanted fewer live tokens per person than SSSB's 25, or that took away a role of its own that a person's
tokens relied on, had to write its own SQL on `personal_tokens` and its own audit rows, tying it to the store's shape.
Decided:

- **Settled before the work (the maintainer):** "least recently used" is `last_used_at`, falling back to `created_at`
  for a token never used; the cap can only lower SSSB's own; a revocation records reason `cap` on its audit row; a
  refusal answers the error the caps use now (`too-many`, a 409 on every mint path).
- **Scope: per person per team**, as SSSB's own cap is (`PERSONAL_TOKENS_MAX_LIVE`, and the daily 50, are both counted
  in a team). A token acts in one team, and a person in two teams would otherwise lose a token of one to a mint in the
  other. The cap is per deployment, not per tenant: it is a deployment parameter.
- **Where the setting lives: the identity seam, as the theme and the ports do.** `params.auth.personalTokens` in
  `config/params.ts`, kept in `config/personal-tokens.ts` so the static demo's browser bundle can import it without the
  rest of the parameters, and exported from `src/app-config/identity.ts` as `personalTokens`. The kit reads the seam in
  every mode (`declaredPersonalTokenCap`, the internal `packages/kit/src/core/personal-token-cap-seam.ts`), so `pnpm dev`, a deployment and the
  static demo apply one value, with no environment variable and so no change to the required environment. Rejected: an
  environment variable set by `SssbApp` (as `AUTH_PEOPLE_DIRECTORY`), which `pnpm dev` never sees, and would have needed
  a second declaration for the simulated world as the audit retention does. `SssbApp` still checks the value at synth
  (it refuses unknown `params.auth` keys, so it had to learn this one) and a new conformance check, `personal-tokens`,
  holds the parameter and the seam equal, as `simulated-ports` and `theme-tokens` do theirs.
- **Under `revoke-least-recently-used` the mint is stored first, then the surplus revoked**, in the mint's own
  transaction: every live token of the person in the team past the cap, the new one counted, least recently used first.
  So a cap lowered below what someone holds leaves them exactly the cap at their next mint, rather than revoking one per
  mint. The daily cap of 50 still refuses under either policy: the policy makes room among live tokens, and a
  mint-and-revoke loop is what the daily cap bounds. Each revocation is audited under the minting actor and credential
  (the person, normally), since their mint caused it.
- **Mints of one person in one team take turns** (a transaction-scoped advisory lock, `family.lockKey`, taken by the
  transaction's first statement after the tenant scope's own, which also sets the ten-second idle timeout the mint
  already set). Without it, two
  mints at the same instant could each keep a token the other revoked, or both pass a `refuse` cap; the contract
  suites' race proofs fail on real Postgres with the lock taken out (4 live against a cap of 2), and pass with it. It
  also makes the existing live and daily caps exact, where they were documented as soft. The insert no longer follows the
  tenant scope directly; the guard it gave (nothing another request waits on is held before the idle timeout is
  set) holds, since the lock and the timeout come in one statement.
- **#1076's reason is a fixed `app`, with the app's code on the audit row**, not an app-extensible reason. An
  extensible one would need the CHECK on `revoked_reason` opened to any text (or a migration per app reason), a seam
  type, and a catalog label per reason in every locale for the token list. A fixed `app` keeps the CHECK closed, gives
  the person one label ("Revoked by the app", which an app may override through its catalog's `personalTokens`
  namespace), and keeps the why where the audit rule wants it: a code (`detail.code`, a lower-case slug of up to 32
  characters), never a name.
- **`revokePersonalTokensIn(db, trx, { personId, code, by, orgId? })`** follows `recordAuditEventIn`: it takes no
  tenant (the transaction's, through `family.scopedTenant()`; it throws if handed a `tenantId`, and outside a tenant's
  transaction, as `recordAuditEventIn`'s row is refused there), revokes every live
  token of the person in the tenant, or one team's with `orgId` (the issue's open question: both, by an optional
  field), and writes SSSB's audit rows in batches. Published from `@sssb/kit/server-lib/personal-tokens`, the token
  surface an app already imports, rather than by publishing the internal store module.
