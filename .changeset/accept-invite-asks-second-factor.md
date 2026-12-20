---
'@sssb/kit': minor
---

### Accepting an invitation in the simulated world asks an existing account for its second factor

**Kind.** seam

**Action.** required

**What changed.** In simulated mode, an invitation to an address an account already holds signed that account in at
once, with no second step, though signing it in from the picker asks for a code once it has an authenticator. It now
follows the real ticket form: `acceptInvite` (`@sssb/kit/adapters/fake/auth`) answers
`{ status: 'needs-second-factor', factors, personId }` for such an account (the id is the demo fill's, to type
that person's code), takes a third argument, the proof
(`SecondFactorProof` from `@sssb/kit/ports/second-factor`, here `{ code, kind? }`), and answers `{ status: 'complete', id, tenantSlug }` or `{ status: 'refused', reason }`; nothing
is joined or recorded, and the invitation stays pending, until it completes. `acceptInvitePOST` (`@sssb/kit/server-lib/simulated-session-handlers`) answers 401 with the
factors, 401 for a refused code and 429 for too many, and the accept page opens the sign-in's code step after the
invitation, as the real ticket form does. The account is found by its address in every tenant, as the identity
provider keeps one account per address: an account of another tenant gains the membership and keeps its own tenant,
rather than a second account being made, is signed in to its own team, and answers `tenantSlug: null`, so no
agreement of the inviting tenant is recorded for it.

**To adopt.** An app that mounts `acceptInvitePOST` (`@sssb/kit/server-lib/simulated-session-handlers`, one line, as the generated app does) changes nothing. A route of
the app's own that calls `acceptInvite` reads its `status`: `const accepted = await acceptInvite(id, profile, proof)`,
then records agreements only on `accepted.status === 'complete'` with a `tenantSlug`, and answers the other two as
`acceptInvitePOST` does.
