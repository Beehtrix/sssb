---
'@sssb/kit': minor
---

### A service route can hold its callers' tokens to a shorter age

**Kind.** seam

**Action.** optional

**What changed.** `verifyServiceCaller`'s options take `maxTokenAge`, in seconds: a route's own limit on how old its
callers' tokens may be. It can only lower SSSB's limit (15 minutes, or 5 for a token with no audience), so the smaller of
the two applies and a larger value changes nothing. A token older than the route's limit gets the same 401 as any other
failure. A value that is not a finite number above zero throws, on every request, so a mistake is seen at once and is
never read as a missing limit.

**To adopt.** Where a counterparty's tokens live a short time and you want them held to it, pass the limit on the route,
through your `withServiceCaller`'s options (the entry on `allowNoAudience` shows the wrapper taking them):
`withServiceCaller(handler, { maxTokenAge: 120 })`.

**Now deletable.** A second decode of the service token, after the verifier, to read its `iat` and refuse an older one.
