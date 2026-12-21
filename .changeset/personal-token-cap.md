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
  before) or `'revoke-least-recently-used'` (the token is made, and the person's live tokens in the team past the cap,
  the new one counted, are revoked least recently used first, by last use or, for one never used, by when it was made:
  one token normally, more where the cap was lowered below what they hold; each with the new reason `cap`, audited as
  `personal-token.revoked`). `maxLivePerPerson` is a whole number from 1 to 25; left out, 25. Every mint applies it in its own transaction, the profile's and both command-line logins'
  (`cliLoginTokenPOST`, `deviceLoginTokenPOST`), and so does the static demo's twin. The server and the static demo
  read it from the identity seam's new optional `personalTokens` export; `SssbApp` checks `params.auth.personalTokens` at
  synth and sets nothing from it; a new conformance check, `personal-tokens`, holds the two equal. Mints of one person
  in one team now take turns, so two at the same instant no longer pass the live or the daily cap.
- `revokePersonalTokensIn(db, trx, { personId, code, by, orgId? })`, from `@sssb/kit/server-lib/personal-tokens`,
  revokes a person's live tokens in the tenant of the transaction you pass it (one team's with `orgId`), with their
  audit rows (reason `app`, your `code` on each), so they commit or roll back with your own change. The person's list
  shows such a token as revoked by the app. It revokes the tokens that exist when it runs: a mint not yet committed, or
  a command-line or device login already approved and not yet traded, still makes a live token after it
  (safeinsights/sssb#1124), so a route a token may call checks your role when the token is used, too. Its input types,
  `RevokePersonalTokensIn` and `RevokedBy`, are exported beside it.

**To adopt.** Nothing, to keep SSSB's own cap of 25, a mint past it refused: with neither declaration the
`personal-tokens` check passes. For a cap, declare it once and use it in both places (one without the other fails the
`personal-tokens` check, naming the fix): add `config/personal-tokens.ts` with
`export const personalTokens = { maxLivePerPerson: 5 as number | undefined, onCap: 'revoke-least-recently-used' as 'refuse' | 'revoke-least-recently-used' }`;
in `config/params.ts`, `import { personalTokens } from './personal-tokens'` and add it to `auth: { …, personalTokens }`;
and in `src/app-config/identity.ts`, `export { personalTokens } from '../../config/personal-tokens'`, as the generated
app does. To revoke with a change of your own, inside its `db.withTenant(tenantId, async (trx) => …)` and after its
`authorize(...)`: `await revokePersonalTokensIn(db, trx, { personId, code: 'role-removed', by: { actorUserId: user.id } })`.
`code` is a lower-case slug of up to 32 characters; `by.credential` (optional) is the caller's credential, as your
audit rows record it; it answers how many it revoked, and throws outside a tenant's transaction.
`PersonalTokenRow['revokedReason']` gains `cap` and `app`: a screen of yours that labels it shows them, and an
exhaustive map or `switch` over it fails to typecheck until it names them. The seam's `personalTokens` shares its name
with the token verifier `@sssb/kit/server-lib/personal-tokens` exports: alias one where a module imports both. SSSB's
guide, topic `callers-and-tokens`, has both.

**Now deletable.** An app's own SQL on `personal_tokens`: a cap of its own on a person's live tokens (a count, a
refusal or a trim, wherever it runs), and a revocation that writes its own `personal-token.revoked` audit row inside
the app's transaction.
