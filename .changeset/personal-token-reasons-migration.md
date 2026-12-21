---
'@sssb/kit': patch
---

### Framework migration 0046 lets a personal token be revoked for the cap or by the app

**Kind.** migration

**Action.** none

**What changed.** Framework migration 0046 widens the check on `personal_tokens.revoked_reason` with two values, `cap`
and `app` (the entry "A deployment cap on a person's live personal API tokens, and revoking them on your own
transaction", under Seam changes). It creates nothing new and grants nothing new; its `down` reads both as `owner`.
Nothing to do: it runs with your next migrate, and no existing row changes.
