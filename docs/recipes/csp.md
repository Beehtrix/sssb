# Recipe: a strict Content-Security-Policy

SSSB sends no Content-Security-Policy of its own: one that fit every app would allow everything (`docs/decision-log.md`,
"`SssbApp` sends HSTS and safe security headers", 2026-11-19). An app that wants one sends it from its proxy. This page is the policy that
works with SSSB's pages and Clerk's sign-in, with scripts allowed by a per-request nonce, and the way to prove it on a
production build. SSSB's showcase applies it (`apps/showcase/src/csp.ts`, `apps/showcase/src/proxy.ts`), and its
production-build spec is the proof (`apps/showcase/tests/e2e/csp.spec.ts`). safeinsights/sssb#453 has the history.

## What SSSB does for you

A nonce policy blocks every script that does not carry the request's nonce. The generated app's locale layout
(`apps/<app>/src/app/[locale]/layout.tsx`) reads the nonce once and hands it to what renders a script:

```tsx
import { cspNonce } from '@sssb/kit/server-lib/csp-nonce'

const nonce = await cspNonce()
// <ColorSchemeScript nonce={nonce} />                    Mantine's inline color-scheme script
// <RealAuthProviders nonce={nonce}>                      Clerk's script tag and its preload, in real mode
// <SimulatorHost locale={locale} nonce={nonce}>          the Simulator's mail viewer, in simulated mode
```

- `cspNonce()` reads the `x-nonce` request header, else the `'nonce-…'` source of the request's
  `Content-Security-Policy`. It answers only a base64 or base64url value, and `undefined` when there is none, which
  changes nothing. A page or layout may call it without authorizing: it reads one request header, and the
  authorization scan's page allow-list names it.
- `RealAuthProviders` passes the nonce to Clerk's provider through its public `nonce` prop. Do not wrap the provider
  in one of your own. A wrapper that reaches into Clerk's internals breaks when Clerk changes them, or when two copies
  of `@clerk/nextjs` are installed.
- Next puts the nonce on its own scripts itself, reading it from the request's `Content-Security-Policy`. That needs
  the page to be rendered per request, which SSSB's pages already are, since the locale layout reads the session.

An app generated before this recipe existed adds those three props to its layout.

## The proxy

Make a nonce for each page request. Set it, and the policy, on the request, so Next and the layout can read them. Then
send the policy on the response. In `apps/<app>/src/proxy.ts`, around the locale routing (API routes need no page policy):

```ts
import { isDevServer, withAuthProxy } from '@sssb/kit/adapters/proxy'
import { withContentSecurityPolicy } from './csp'

export default withAuthProxy((request) =>
    isApiRoute(request.nextUrl.pathname)
        ? NextResponse.next()
        : withContentSecurityPolicy(request, locales, { devServer: isDevServer }),
)
```

`withContentSecurityPolicy` and the policy are `apps/showcase/src/csp.ts`; copy them into your app's
`apps/<app>/src/csp.ts`. It sets the two headers on the incoming request itself. next-intl's middleware copies the
request's headers into what it hands the page, and Clerk's middleware (real mode, `withAuthProxy`) adds its own beside
them, so both reach the page. Do not rebuild the request (`new NextRequest(request, { headers })`): that drops the
request's Next settings (`basePath`, `trailingSlash`), which only Next passes in.

A client could send `x-nonce` or a `Content-Security-Policy` request header itself. `withAuthProxy` deletes both before
your proxy runs, so your pages see only the values your proxy sets. A page request your proxy answers with a bare
`NextResponse.next()`, rather than through next-intl, still reaches the page with what the client sent, which only that
client's own response reads.

## The policy

```text
default-src 'self'
script-src 'self' 'nonce-<nonce>' 'strict-dynamic'      + 'unsafe-eval' on next dev only
style-src 'self' 'unsafe-inline'
img-src 'self' data: blob: https://img.clerk.com
font-src 'self' data:
connect-src 'self' https://<your Clerk Frontend API host>
frame-src 'self' https://challenges.cloudflare.com
worker-src 'self' blob:
object-src 'none'
base-uri 'self'
form-action 'self'
frame-ancestors 'none'
```

- **`'strict-dynamic'`** lets a script the nonce allowed load others (Next's chunks, Clerk's UI bundle), and makes
  browsers ignore host lists and `'unsafe-inline'` in `script-src`. No inline script runs without the nonce.
- **`'unsafe-eval'` on `next dev` only.** React's development build needs it. `isDevServer`
  (`@sssb/kit/adapters/proxy`) is true there and false in every `next build`, so a production build never sends it.
- **Styles are `'unsafe-inline'`.** Mantine and Clerk write style attributes and `<style>` tags at run time. A nonce
  for styles would cover the tags, not the attributes. The cost is that injected markup can still style the page, and
  read attribute values through CSS selectors, but it can only send what it reads to the hosts `img-src` names.
- **Clerk's hosts.** Your Frontend API host is the domain your publishable key encodes: `<name>.clerk.accounts.dev` on
  a development instance, `clerk.<your domain>` on a production one. Name that one host: a wildcard such as
  `*.clerk.accounts.dev` would let a script that got in send data to anyone's Clerk instance. Clerk also needs `img.clerk.com` for avatars and
  `challenges.cloudflare.com` for its bot protection. Clerk's guide to CSP headers lists them (`clerk.com/docs/guides/secure/best-practices/csp-headers`, which
  `@clerk/shared`'s documentation of the provider's `nonce` prop links to).
- **`frame-ancestors 'none'`** refuses every framing of the app. An app that frames its own pages sends `'self'`, as
  the showcase does for the Simulator's actor frames. One that another site frames names that site.
- **What the policy does not cover.** The proxy sets it on page requests only:
    - the static files under `/_next/` and `public/`, and any path with a dot in it, which the proxy's matcher leaves out;
    - API routes. A route that serves a stored file, HTML or SVG a browser renders sends its own restrictive policy on
      that response (`default-src 'none'; sandbox`);
    - Next's built-in not-found page. It is rendered at build time, so its scripts carry no nonce. Under the policy it
      shows but does not hydrate, and the console reports its scripts refused. An app whose 404 must be interactive renders
      its own under the locale layout: a `[locale]/[...rest]/page.tsx` that calls `notFound()`, and a
      `[locale]/not-found.tsx`.
    - SSSB's own answers that do not reach your proxy, such as the refusal of a host the dev-host guard does not know.

## The proof: a production-build spec

A nonce policy can pass on `next dev`, because of `'unsafe-eval'`, and still fail on the build you deploy. Prove it
the way `apps/showcase/tests/e2e/csp.spec.ts` does, in a spec that CI runs against a production build (`E2E_BUILD=1`).
The spec checks four things:

- the response's policy has `'strict-dynamic'`, has no `'unsafe-eval'`, and has a nonce that changes per request;
- every `<script>` of the page carries that nonce. Read `script.nonce`, since the browser hides the attribute;
- no `securitypolicyviolation` event fires, watched through `page.addInitScript`, which the page's policy does not
  govern;
- the page hydrates: a form round-trips through React.

Run the second check on the production build only: under `next dev` the dev client inserts scripts without the nonce
(Turbopack's HMR client, which a nonced script loads and `'strict-dynamic'` allows, and an empty inline script, which
runs nothing), and a production build has neither, so under `next dev` that check fails while the policy is sound. The other three hold under both, but for
`'unsafe-eval'`, which React's development build needs and only `next dev` is given.

Every other spec of your suite then runs under the policy too, so a page the policy breaks fails there.

## Real mode

Nothing in SSSB's tests runs Clerk under the policy. Before you rely on it, sign in, accept an invitation and use the
security page on your Clerk development instance with the policy on. Watch the browser console for refused scripts,
styles or connections, and add any host Clerk names to the directive it names (cutover row `auth-dev`).
