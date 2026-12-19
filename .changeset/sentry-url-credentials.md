---
'@sssb/kit': patch
---

### Sentry no longer receives query strings, fragments, user names or session identities

**Kind.** none

**Action.** none

**What changed.** The framework's Sentry setup now drops every URL's query string and fragment from what it sends:
spans (`url.full`, `url.query`, Next.js's `http.target`, the browser's pageload spans), breadcrumbs (navigation,
fetch, XHR and HTTP), error events (their text and stack frames included), the trace context in envelope headers, and
the `baggage` header your app's outgoing requests carry, and feedback events, logs and metrics, which Sentry 11 sends
with the user's email and name unless something drops them. Before, a credential in a link, such as an invitation's ticket
or the command-line login's `state`, reached Sentry. It also drops the user's name, and a session's IP and distinct
id. Query parameters your app uses for paging or filters no longer appear in Sentry either. The app
guide's callers-and-tokens topic now says to keep a credential in a URL's query, never in a path segment, which Sentry
keeps.
