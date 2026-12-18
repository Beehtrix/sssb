---
'@sssb/create': patch
'@sssb/tools': patch
---

### The generated app's glue calls its routes through the kit's client fetch

**Kind.** scaffold

**Action.** optional

**What changed.** The dashboard, profile and frame glue call their routes through `useKitFetch()`
(`@sssb/kit/components/kit-fetch`) in place of `fetch`, and the frame glue renders `WakingNotice`. The first page
after a paused database resumes now waits for it, saying so after 3 seconds, and a session refused while a page is open
is sent to sign in or to the security page.

**To adopt.** In `src/app/[locale]/(protected)/frame-glue.tsx`, `dashboard/dashboard-glue.tsx` and
`profile/profile-glue.tsx`, add `const fetchJson = useKitFetch()` and call `fetchJson` where they call `fetch`. In the
frame glue, also render `<WakingNotice />` after `{children}`.
