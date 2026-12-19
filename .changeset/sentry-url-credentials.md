---
'@sssb/kit': patch
---

### Sentry no longer receives query strings, fragments, user names or session identities

**Kind.** none

**Action.** none

**What changed.** The framework's Sentry setup now drops every URL's query string and fragment from what it sends:
spans (`url.full`, `url.query`, Next.js's `http.target`, the browser's pageload spans), breadcrumbs (navigation,
fetch, XHR and HTTP) and error events. Before, a credential in a link, such as an invitation's ticket or the
command-line login's `state`, reached Sentry. It also drops the user's name and, through a session hook, a session's
IP and distinct id. Query parameters your app uses for paging or filters no longer appear in Sentry either. The app
guide's callers-and-tokens topic now says to keep a credential in a URL's query, never in a path segment, which Sentry
keeps.
