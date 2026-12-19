# Sentry keeps only allowlisted headers, on spans as on error events

2026-12-19 · `fix/span-credential-headers` · safeinsights/sssb#992

The question was whether a credential header reaches Sentry on a span, where `beforeSend` never runs. Read against
the installed `@sentry/nextjs` 11.20 and run through its own code (`credential-headers.test.ts`): every server path that
puts request or response headers on a span (the Node HTTP server span, the Next.js and edge root spans, `RequestData`
on the segment span) calls `@sentry/core`'s `httpHeadersToSpanAttributes`, which replaces the value of a header whose
name holds `auth`, `token`, `secret`, `key`, `cookie` or a few other snippets with `[Filtered]`, whatever the
`dataCollection` deny list says, and drops `cookie` when `cookies` is `false`. So every credential header SSSB itself
defines was already filtered, by the SDK's built-in list rather than by anything SSSB set. Two kinds were not: the header an
app's `PersonCredentialVerifier` names, which is any `x-` name (`x-acme-pat`, `x-fixture-credential`), and a
provider's webhook signature (`x-hub-signature-256`, `stripe-signature`). Both went onto spans verbatim, and onto
error events too, since `scrubEvent` removed only the names SSSB knew. The browser SDK records XHR request headers,
but only hands them to opt-in features (Replay, `HttpClient`, `onRequestSpanStart`) that SSSB does not enable, its
`HttpContext` puts no header but `referer` on a span, and no breadcrumb the SDK writes carries a header.

- **An allowlist, by exact name, not more deny snippets.** A deny list cannot name a header an app has not chosen
  yet. `COLLECTED_HEADERS` (`packages/kit/src/observability/scrub.ts`) keeps content negotiation, caching, fetch
  metadata, Next.js's navigation markers and the client; `scrubEvent` deletes every other request header from an
  error event, and the new `scrubSpan` every other `http.request.header.*` and `http.response.header.*` attribute
  from a span. The same reasoning made the baseline's integrations an allowlist. It also leaves out `referer`,
  `location` and `next-url`, which can carry a query string, the reason `scrubEvent` cuts the query off
  `request.url`. A query string elsewhere (a span's `url.full`, `url.query` and `http.target`, a breadcrumb's URL)
  is not handled here: safeinsights/sssb#1028.
- **What it costs.** An app's own harmless headers no longer reach Sentry, and neither do the correlation headers
  (`x-amz-cf-id`, `x-amzn-trace-id`, `x-request-id`, `traceparent`): allowlisting one, `x-amz-cf-id` say, to match a
  Sentry issue to CloudFront's logs, is a privacy decision taken in `scrub.ts` and its test. It also drops
  `x-sssb-viewer-address`, the viewer's IP that `SssbApp`'s CloudFront function writes, which no SDK snippet
  matched, so it reached Sentry before.
- **`scrubSpan` is a streamed-span callback, and the lifecycle is pinned.** 11.x's default `traceLifecycle` is
  `'stream'`, under which `beforeSendSpan` gets the span's `attributes` and a callback wrapped in `withStaticSpan` is
  ignored; under `'static'` the reverse holds. Left unset, the Node and edge SDKs read the lifecycle from
  `SENTRY_TRACE_LIFECYCLE`, so an environment could have turned the scrubber off: the baseline sets
  `traceLifecycle: 'stream'`, and `baseline.test.ts` pins both inits to it and to an unwrapped callback.
  `scrubSpan` also drops `user.email` and `user.ip_address`, which 11.x copies onto every streamed span from the
  scope's user, as `scrubEvent` drops them from an event.
- **The SDK's `dataCollection` is unchanged.** Adding snippets to its header deny list would have changed the pinned
  v10 literal and still missed an app's header; the scrubber is the guarantee, and the test asserts the SDK alone
  lets an app-named header through, so a later SDK that filters it too shows up there.
