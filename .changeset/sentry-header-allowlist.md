---
'@sssb/kit': patch
---

### Sentry no longer receives credential headers an app or provider names

**Kind.** none

**Action.** none

**What changed.** The framework's Sentry setup now keeps only a fixed allowlist of request and response headers
(content type, caching, fetch metadata, the user agent and a few more), on error events and, through a new
`beforeSendSpan`, on tracing spans. Before, a person credential sent in the header your own `PersonCredentialVerifier`
names, or a provider's webhook signature header, could reach Sentry on a span or an error event. Other custom headers
your app sends no longer appear in Sentry either. The setup now sets Sentry's `traceLifecycle` to `'stream'`, its
default, so a `SENTRY_TRACE_LIFECYCLE` environment variable no longer changes it.
