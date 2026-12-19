---
'@sssb/kit': patch
---

### Sentry no longer receives credential headers an app or provider names

**Kind.** operator

**Action.** optional

**What changed.** The framework's Sentry setup now keeps only a fixed allowlist of request and response headers
(content type, caching, fetch metadata, the user agent and a few more), on error events and, through a new
`beforeSendSpan`, on tracing spans. Before, a person credential sent in the header your own `PersonCredentialVerifier`
names, or a provider's webhook signature header, could reach Sentry on a span or an error event. Other custom headers
your app sends no longer appear in Sentry either. The setup now sets Sentry's `traceLifecycle` to `'stream'`, its
default, so a `SENTRY_TRACE_LIFECYCLE` environment variable no longer changes it.

**To adopt.** Remove `SENTRY_TRACE_LIFECYCLE` from a deployment's environment if you set it: it no longer changes
anything, and spans are streamed and scrubbed whatever it says. Where your team relied on a custom header appearing on a
Sentry event, it no longer does: record what you need of it another way, never a credential.
