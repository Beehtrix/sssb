---
'@sssb/kit': patch
---

### The request's Content-Security-Policy nonce reaches Clerk's provider and the layout's scripts

**Kind.** seam

**Action.** optional

**What changed.** An app that sends a Content-Security-Policy allowing scripts by nonce can now hand the nonce to
everything SSSB renders a script with (safeinsights/sssb#453):

- `cspNonce()` (`@sssb/kit/server-lib/csp-nonce`, a new published subpath) reads the request's nonce (`x-nonce`, else
  the policy's `'nonce-…'` source), and a page or layout may call it without authorizing;
- `RealAuthProviders` takes `nonce` and passes it to Clerk's provider through Clerk's public prop, which puts it on
  Clerk's script and preload;
- `SimulatorHost` takes `nonce` for its mail viewer, whose frame inherits the page's policy;
- `isDevServer` (`@sssb/kit/adapters/proxy`) tells a proxy it runs on `next dev`.
- `withAuthProxy` now deletes a client's `x-nonce` and `Content-Security-Policy` request headers before your proxy
  runs, so a page reads only the nonce your proxy sets where the proxy passes the request to next-intl, as the generated
  app's does. One that answers a page request with a bare `NextResponse.next()` passes the headers the client sent
  on, which only that client's own response reads.

SSSB still sends no policy of its own; its recipe `docs/recipes/csp.md` gives one, with a production-build test.

**To adopt.** If your app sends such a policy, read the nonce once in your locale layout
(`const nonce = await cspNonce()`) and pass it as `nonce` to `RealAuthProviders`, to Mantine's `ColorSchemeScript` and
to `SimulatorHost`. Then delete any provider of your own that wrapped `RealAuthProviders` to give Clerk the nonce.

**Now deletable.** A provider of your own around `RealAuthProviders` or `ClerkProvider` that passes Clerk a nonce,
especially one that relies on an internal of Clerk's provider.
