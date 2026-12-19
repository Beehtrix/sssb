---
'@sssb/kit': patch
---

### Sentry no longer receives a URL's user name and password, nor the SDK's internal error events unscrubbed

**Kind.** none

**Action.** none

**What changed.** The framework's Sentry scrubbing now removes a URL's user name and password (`scheme://user:password@host`, any scheme, and `//user:password@host`, up to the last `@` before the host's first `/`, `?` or `#`; and one written with no `//`, `user:password@host` as a Redis or MySQL client takes it, or `https:user:password@host`) wherever it cuts a URL's query: a driver's error text that carried a connection string such as `postgres://app:<password>@db/app` reached Sentry with the password. It also scrubs every event the client sends, the SDK's own "internal exception" event included, which skips `beforeSend` and went out with the scope's breadcrumbs (their queries) and the user's email. And a query with no path before it whose first parameter has no `=` (`invite?flag&token=…`) is now cut at its `?`, as `invite?token=…` already was. An `@` in a URL's query or path, an empty user name (`webpack://@scope/…`), an address (`ann@example.org`) and `mailto:` are left as they are. A password holding a raw `/`, `?` or `#`, which no valid URL does, is cut only up to it.
