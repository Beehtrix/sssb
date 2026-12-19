# Sentry drops every query string and fragment, and the user's name and session identity

2026-12-19 · `fix/sentry-url-credentials` · safeinsights/sssb#1028

After safeinsights/sssb#992 kept credential headers off Sentry, a credential in a URL still reached it. Run on the
installed `@sentry/nextjs` 11.20 (Node, the edge build, and the browser in Chromium, against a local ingest server),
an invitation link's `__clerk_ticket` went out in a span's `url.full` and `url.query`, in Next.js's raw `http.target`,
and on the browser's pageload and timing spans with the fragment; and on error events in navigation breadcrumbs
(`data.from`, `data.to`), fetch and XHR breadcrumbs (`data.url`), and Node's HTTP breadcrumbs (`data["url.query"]`).
Sentry filters a query parameter only by its built-in name snippets (`token`, `secret`, `key` and others) and the
baseline's v10 deny list, which match none of `__clerk_ticket`, `__clerk_handshake`, `state` or `code_challenge`, and
it never filters `http.target`. `scrubEvent` already cut the query off `request.url`; nothing else did.

- **Drop the whole query and fragment; filter no parameter by name.** An allowlist of parameter names would need
  each app's own (a cursor, a filter), which the kit cannot know, and a denylist (`*token*`, `*ticket*`, `*code*`,
  `*secret*`, `state`) cannot name a parameter an app has not chosen yet, which is the reason the headers became an
  allowlist (`2026-12-19-sentry-header-allowlist.md`). `scrubEvent` already dropped the whole query from
  `request.url`, so this applies its rule everywhere: no parameter name is a debugging aid worth a credential.
- **Every string, not a list of fields.** Three review rounds in a row each found one more field that held a URL:
  Next.js's `next.span_name` (`fetch GET <url>`), the segment's name and the trace context's `transaction`, then a
  browser stack frame's `filename` (the page itself, for an inline script). So `scrubEvent` walks every string in
  the event, and `scrubSpan` every attribute, its name and its links. Under a key that always holds a URL (`url.full`,
  `http.url`, `http.target`, `url`, `from`, `to`, `filename`, `abs_path`) the whole value is cut at `?` or `#`;
  anywhere else the query is cut off every path or URL in the text, to the next whitespace (a query can hold a raw
  `"` or backtick, so stopping there would leave the rest); the query keys (`url.query`, `http.query`, `query.<key>`
  and their fragments) are dropped. A `?` or `#` with no `/` before it is cut where it opens a `name=` pair (`?t=…`,
  `invite?t=…`), so a bare query string under any key goes too, while `a ? b` and `C#` stay. What is lost is the rest of
  a JSON or markup word that holds a URL. What stays: a percent-encoded query (`%3Ft%3D…`), pairs with no `?` at all under a key an app names (`t=…`), a
  query with no `name=`
  (`host?secret`), and one after whitespace in a URL's last segment (`/a b?q`), which no SDK producer writes. The cut is one pass over each word, so a long string costs time in its length: a regex that rescanned from
  each `/` took a second of a browser's main thread on 400 KB of base64, and ten seconds in Node on 1 MB, on every
  string of every event. What the walk cannot read
  (deeper than it goes, or not plain data, which the SDK's normalizing leaves none of) is replaced, never passed.
- **Every channel, not only `beforeSend` and `beforeSendSpan`.** An independent review found three more that one public
  call reaches: a feedback event (`Sentry.captureFeedback`), which `beforeSend` never sees though it carries the
  request, the breadcrumbs and the user; and logs and metrics (`Sentry.logger.*`, `Sentry.metrics.*`), which 11.20 sends
  with no switch to turn them on and with the user's id, email and name copied on whatever `dataCollection` says. So
  both inits set `beforeSendLog` and `beforeSendMetric` (`scrubTelemetry`), and a `beforeSendEvent` hook runs
  `scrubEvent` on every event that is not an error. `url-credentials.test.ts` fails on an item type it does not know,
  so a new channel is seen before it ships.
- **Client hooks, for what no callback reaches** (`packages/kit/src/adapters/sentry/hooks.ts`, registered after
  `init`). `createDsc`: the trace context's `transaction`, the root span's name, goes in every envelope's header
  and in the `baggage` of every request the app makes. `spanEnd`: the span buffer writes a segment's live name into its
  children's `sentry.segment.name` after `beforeSendSpan` (`refreshSegmentName`), and `@sentry/nextjs` renames a root
  it rendered `/_error` for to the raw request target, so a root's name is cut as it ends, after the SDK's own hooks.
  `beforeSendSession`: a session's IP and its distinct id, the user's id, email or username.
- **A secret in a path is not removed.** Nothing can tell a code from an id in a path segment. SSSB puts none there
  (its dynamic segments are row ids, storage keys and the Simulator's paths; the device login's code is typed, never in
  an address), and the app guide's callers-and-tokens topic now tells an app to keep a credential in the query.
- **The user's name.** `scrubSpan` also drops `user.name` and `scrubEvent` `user.username`, beside the email and IP.
  Nothing in SSSB calls `Sentry.setUser`, so these and the session's identity were empty; this keeps them so.
- **Left as they are.** A trace context continued from an incoming `baggage` or trace state is not rebuilt, so it skips
  `createDsc`; its source is SSSB's own browser or server, whose hooks cut it. In a browser tab that is hidden at load,
  the SDK may send its first session during `init`, before the hooks are registered (`BrowserSession`'s `setupOnce`
  calls back at once when hidden: `whenIdleOrHidden`, `@sentry/browser-utils`); it carries no identity while nothing
  sets a user.
- **Proof.** `url-credentials.test.ts` runs the real server init (Node) against a local ingest server and finds no
  secret in any span, event, feedback, log, metric, session, envelope header or outgoing `baggage` it sends; removing
  the URL scrubbing, the walk, a hook or a log callback turns it red. The edge build and the browser (Chromium) were run
  the same way by hand during review, with nothing found; in CI, `scrub.test.ts` covers the browser's shapes as seen on
  the wire.
