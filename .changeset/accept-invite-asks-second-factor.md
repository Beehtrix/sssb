---
'@sssb/kit': minor
---

### Accepting an invitation in the simulated world asks an existing account for its second factor

**Kind.** seam

**Action.** required

**What changed.** In simulated mode, an invitation to an address an account already holds signed that account in at
once, with no second step, though signing it in from the picker asks for a code once it has an authenticator. It now
follows the identity provider's ticket sign-in: `acceptInvite` (`@sssb/kit/adapters/fake/auth`) answers
`{ status: 'needs-second-factor', factors }` for such an account, takes a third argument, the code
(`{ code, kind? }`), and answers `{ status: 'complete', id, tenantSlug }` or `{ status: 'refused', reason }`; nothing
is joined or recorded, and the invitation stays pending, until it completes. `acceptInvitePOST` answers 401 with the
factors, 401 for a refused code and 429 for too many, and the accept page opens the sign-in's code step after the
invitation, as the real ticket form does. The account is found by its address in every tenant, as the identity
provider keeps one account per address: an account of another tenant gains the membership and keeps its own tenant,
rather than a second account being made.

**To adopt.** An app that mounts `acceptInvitePOST` (one line, as the generated app does) changes nothing. A route of
the app's own that calls `acceptInvite` reads its `status`: `const accepted = await acceptInvite(id, profile, proof)`,
then joins only on `accepted.status === 'complete'`, and answers the other two as `acceptInvitePOST` does.

**Now deletable.** A simulated accept route of the app's own that reads `acceptInvite`'s answer as the person: mount
`acceptInvitePOST` instead.
