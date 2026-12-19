---
'@sssb/kit': patch
---

### Sentry no longer receives a URL's user name and password, nor the SDK's internal error events unscrubbed

**Kind.** none

**Action.** none

**What changed.** The framework's Sentry scrubbing now removes a URL's user name and password (`scheme://user:password@host`, any scheme, and `//user:password@host`) wherever it cuts a URL's query: a driver's error text that carried a connection string such as `postgres://app:<password>@db/app` reached Sentry with the password. It also scrubs every event the client sends, the SDK's own "internal exception" event included, which skips `beforeSend` and went out with the scope's breadcrumbs (their queries) and the user's email. And a query with no path before it whose first parameter has no `=` (`invite?flag&token=…`) is now cut at its `?`, as `invite?token=…` already was.
