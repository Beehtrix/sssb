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
- **Where.** `scrubSpan` deletes `url.query`, `url.fragment`, `http.query`, `http.fragment`, `query` and every
  `query.<key>`, and cuts at `?` or `#` every attribute that always holds a URL (`url.full`, `http.url`, `http.target`)
  and every other string attribute whose value is one (a scheme and `//`, or a path from `/`: `sentry.request.url`,
  `lcp.url`, a name Sentry adds later), and the query off any path in the span's name. `scrubEvent` does the same to
  each breadcrumb's `data` (its `url`, `from` and `to` whatever they hold) and the event's `transaction`. A value that
  is not a URL (`a ? b`) is left as written.
- **A secret in a path is not removed.** Nothing can tell a code from an id in a path segment. SSSB puts none there
  (its dynamic segments are row ids, storage keys and the Simulator's paths; the device login's code is typed, never in
  an address), and the app guide's callers-and-tokens topic now tells an app to keep a credential in the query.
- **The user's name, and sessions.** `scrubSpan` also drops `user.name` and `scrubEvent` `user.username`, beside the
  email and IP. A session envelope passes neither `beforeSend` nor `beforeSendSpan`; both inits register
  `scrubSession` on the client's `beforeSendSession` hook (`client.js`, @sentry/core, emitted just before every session
  envelope), which drops the session's IP and its distinct id, the user's id, email or username. Nothing in SSSB calls
  `Sentry.setUser`, so both were empty; this keeps them so if an app sets a user.
- **Proof.** `url-credentials.test.ts` runs the real server init against a local ingest server and finds no secret in
  any span, event or session it sends (it goes red with the URL scrubbing or the session hook removed); `scrub.test.ts`
  covers the browser's shapes as seen on the wire.
