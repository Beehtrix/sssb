---
'@sssb/kit': minor
'@sssb/cdk': minor
---

### A deployment cap on a person's live personal API tokens, and revoking them on your own transaction

**Kind.** seam

**Action.** optional

**What changed.** Two additions to personal API tokens:

- A deployment may lower SSSB's cap of 25 live tokens a person in a team, and choose what a mint at it does:
  `params.auth.personalTokens: { maxLivePerPerson, onCap }`, with `onCap` `'refuse'` (the default: 409 `too-many`, as
  before) or `'revoke-least-recently-used'` (the token is made, and the person's least recently used live token in the
  team, by its last use or, never used, by when it was made, is revoked with the new reason `cap`, audited as
  `personal-token.revoked`). Every mint applies it in its own transaction, the profile's and both command-line logins'
  (`cliLoginTokenPOST`, `deviceLoginTokenPOST`), and so does the static demo's twin. The server and the static demo
  read it from the identity seam's new optional `personalTokens` export; `SssbApp` checks `params.auth.personalTokens` at
  synth and sets nothing from it; a new conformance check, `personal-tokens`, holds the two equal. Mints of one person
  in one team now take turns, so two at the same instant no longer pass the live or the daily cap.
- `revokePersonalTokensIn(db, trx, { personId, code, by, orgId? })`, from `@sssb/kit/server-lib/personal-tokens`,
  revokes a person's live tokens in the tenant of the transaction you pass it (one team's with `orgId`), with their
  audit rows (reason `app`, your `code` on each), so they commit or roll back with your own change. The person's list
  shows such a token as revoked by the app.

**To adopt.** For a cap, add `config/personal-tokens.ts` exporting
`const personalTokens: PersonalTokenCapSetting = { maxLivePerPerson: 5, onCap: 'revoke-least-recently-used' }` (the
type from `@sssb/kit/server-lib/personal-tokens`, imported with `import type`), hold it in `config/params.ts` as `auth: { …, personalTokens }`, and export it from `src/app-config/identity.ts`
(`export { personalTokens } from '../../config/personal-tokens'`), as the generated app does. To revoke with a change
of your own, inside its `db.withTenant(tenantId, async (trx) => …)` and after its `authorize(...)`:
`await revokePersonalTokensIn(db, trx, { personId, code: 'role-removed', by: { actorUserId: user.id, credential } })`.
A screen of yours that labels `revokedReason` gets two more values, `cap` and `app`. SSSB's guide, topic
`callers-and-tokens`, has both.

**Now deletable.** An app's own SQL on `personal_tokens`: a trim of a person's tokens past a cap of its own (on first
use, under an advisory lock), and a revocation with its hand-written `personal-token.revoked` audit row inside the
app's transaction.
