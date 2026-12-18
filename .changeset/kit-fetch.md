---
'@sssb/kit': patch
'@sssb/tools': patch
---

### A client fetch that rides out a waking database and sends a refused session on

**Kind.** seam

**Action.** optional

**What changed.** `@sssb/kit/components/kit-fetch` exports `useKitFetch()` (and `kitFetch`), a client `fetch` for an
app's glue, and `WakingNotice`.

- On a 503 `database-unavailable` (a paused database resuming) it asks again after `Retry-After`, for up to 70 seconds,
  and shows the notice once a call has waited 3 seconds. It repeats a GET or HEAD by itself, and a write only when the
  call passes `{ repeatable: true }` as its third argument, `fetchJson(path, init, { repeatable: true })` (in `init`
  it does nothing).
- On a 401 `second-factor-required` it sends the browser to the security page, and on any other 401 to sign in, each
  with `returnTo`.

**To adopt.** In a `'use client'` glue, `const fetchJson = useKitFetch()`, then call `fetchJson(path, init)` where it
called `fetch(path, init)`. Render `<WakingNotice />` once, in the frame glue.

**Now deletable.** A client of your own that retries a 503 from a waking database, its waking notice, and code that
sends a person to sign in or to the security page after a 401.
