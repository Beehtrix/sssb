---
'@sssb/kit': patch
---

### An invitation finishes for an existing account that has a second factor

**Kind.** none

**Action.** none

**What changed.** In real mode, an invitee who already has an account with a second factor (or who opens the invitation
in a browser Clerk does not know) is now asked for a code after the invitation's ticket, on the same step the sign-in
form shows, and the invitation then finishes (safeinsights/sssb#194). Before, the form ended with its error and the
ticket spent. The step's back button goes to the sign-in page. `RealAcceptInviteForm` takes an optional `signInHref`
(`AcceptInvitationPage` passes `/<locale>/signin`), and SSSB's catalog gains `auth.secondFactorLeadInvitation` and
`auth.secondFactorBackInvitation`.
