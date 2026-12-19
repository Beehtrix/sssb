# Personal API tokens become framework code, phase 1: store, issue, revoke, erasure

2026-12-18 · `feat/personal-api-tokens` · safeinsights/sssb#108

The maintainer decided that personal API tokens are framework code, built in phases: first the store, minting, listing,
revoking, erasure and a public function an app's own login can issue through; then a loopback command-line login; then
a device login. An adopter built all three in its own app, several thousand lines of security code any app with a
command-line tool repeats, and `requirePersonCaller` already shipped for exactly this. This record is phase 1's design.

**Not a recipe, and no per-token scopes.** Framework, per the maintainer. A token carries no scopes: narrowing by
credential kind already works in an app's rules (`actor.credential.kind === 'api-token'`), and nothing yet needs one
token to hold less than its owner. `defineAbilitiesFor` keeps its marked place for a ceiling.

**The token names its tenant by id.** `sssb_pat_<tenant id, 32 hex digits>_<64 hex digits of secret>`. The tenant is
needed to look the row up under row-level security before the caller is known; its uuid, not its slug, so a renamed
slug does not kill every token, and no lookup by slug runs on the token path. The tenant's id is not secret. The store
keeps a SHA-256 of the whole text as hex text, not `bytea`, which the `pg`, pglite and RDS Data API drivers each read
differently. The lookup is an equality on a unique index of the hash of a 256-bit secret, so its timing tells nothing.

**Bound to the team the session was acting in.** A token acts as its owner in one team, as the adopter's did, and is
judged by their standing there on every use (`abilityActorFromCredential`). Revocation when that standing is lost is
twofold: SSSB's team handler revokes a removed member's tokens in the team at once (`member-removed`), and a removal
SSSB does not see (at the identity provider, or by an app's own route) is refused when the token is next used:
`requirePersonCaller` tells the verifier's new optional `standingLost`, and SSSB's revokes the person's tokens in that
team (`standing`, recorded by `system:personal-tokens`) only when the team's member list, read without error and
naming someone, lacks them. The member read alone also answers null for states that end without the person leaving
(a team row not yet bound to its provider organization, a lifted ban), and a revocation cannot be undone; a token kept
that way is not asked about again for five minutes in that process. Under a fixed org source the teams list no one,
so nothing is revoked for standing there. No sweep lists the provider's members: SSSB never lists an instance's users,
and the next use is when it matters. Which tenant a person's account names is still not re-read
(safeinsights/sssb#987).

**`PersonalToken` is its owner's alone, decided before `manageAll`.** Create takes a stated session (a token never
mints its successor, and no `nonSessionAdministration` widening reaches it); read and delete are the owner's. It is
decided before the operator superpower, as a copy's download is, so no operator mints a token that acts as someone
else. A token's actor never wields `manageAll` anyway (`requirePersonCaller`), so minting from the operator org is not
refused, unlike the adopter's: there is nothing more to refuse. `api-token` joins the framework's person credential
kinds; an app's kind may not name it (a compile-time check), and only SSSB's verifier may claim it (checked by
identity in `requirePersonCaller`).

**Limits.** An optional expiry, at most 366 days ahead; the profile offers 30, 90 (the default), 365 days or none. At
most 25 live tokens per person per team, so a forgotten script's tokens do not pile up unseen, and at most 50 minted
there in a day, revoked ones included, so a mint-and-revoke loop cannot grow the table and the team's audit trail
without bound. Both are soft: two mints at the same instant may each pass one by one, which is better than holding
row locks across a mint. A label of 1 to 100 printable characters. A mint while an erasure of the person runs is
refused, as a people-directory sighting is, and the erasure's settle pass reruns the eraser, which deletes a mint that
raced it; a mint that runs past a two-minute deadline stores nothing and answers 503 `late`. The person's list shows
every live token, then their newest 100 revoked or expired ones. Minting asks for a recent second
factor (ten minutes) where the deployment requires one of the person, as an invitation does.

**The public issue function.** `issuePersonalToken` takes the person, tenant, team, label and expiry, and authorizes
nothing. The guide says when to call it: in an app's login approval, from the person's own session, after
`authorize(user, orgId, 'create', { type: 'PersonalToken', … })` and the step-up, or in the route that trades the
code that approval recorded, with what the approval recorded. That is the call an adopter's device login ends in.

**A restore.** A token is live by its row alone, so restoring a backup taken before a revocation brings the token
back: safeinsights/sssb#991, with the guide telling operators to have people mint again after one. Whether a
credential header can reach the error tracker on spans, which `beforeSend` never sees, is safeinsights/sssb#992; error
events have `x-sssb-token` scrubbed.

**Deferred, not built.** `sign-in.failed` audit rows for refused tokens wait for safeinsights/sssb#557 and #959, which
decide those rows for browser sign-ins too; no such verb is added here. A second-factor mark per token (refusing
tokens minted before a deployment began requiring a factor) is safeinsights/sssb#985: the guide already says turning
the setting on revokes no token. The loopback and device logins are phases 2 and 3 of safeinsights/sssb#108.

**The showcase only.** The showcase mounts the routes and shows the section on its profile. The starter does not:
it is the minimum an adopter keeps, and tokens are an offer an app chooses, which the guide's
`callers-and-tokens` topic says how to mount in three lines. The static demo shows no token section (a server
capability, with no twin yet: safeinsights/sssb#986), and its copy of a person's data has an empty `personalTokens`
section.

**Migration 0038.** 0037 is taken by a hotfix headed for `main` (0.34.0). The audit-retention slice of the same wave adds a framework
migration too; whichever of the two merges second takes the next number when it merges the base in.
