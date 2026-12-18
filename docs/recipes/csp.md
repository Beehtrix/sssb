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

`withContentSecurityPolicy` and the policy are `apps/showcase/src/csp.ts`; copy them into your app's `apps/<app>/src/csp.ts`. The
request is rebuilt with the two headers added (`new NextRequest(request, { headers })`). next-intl's middleware copies
the request's headers into its rewrite, and Clerk's middleware (real mode, `withAuthProxy`) adds its own beside them,
so both reach the page.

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
  for styles would cover the tags, not the attributes.
- **Clerk's hosts.** Your Frontend API host is the domain your publishable key encodes: `<name>.clerk.accounts.dev` on
  a development instance, `clerk.<your domain>` on a production one. Clerk also needs `img.clerk.com` for avatars and
  `challenges.cloudflare.com` for its bot protection. Clerk's own guide, "Content Security Policy", lists them.
- **`frame-ancestors 'none'`** refuses every framing of the app. An app that frames its own pages sends `'self'`, as
  the showcase does for the Simulator's actor frames. One that another site frames names that site.
- What the policy does not cover: the static files under `/_next/` and `public/`, which the proxy's matcher leaves out,
  and API routes, whose JSON a browser does not render.

## The proof: a production-build spec

A nonce policy can pass on `next dev`, because of `'unsafe-eval'`, and still fail on the build you deploy. Prove it
the way `apps/showcase/tests/e2e/csp.spec.ts` does, in a spec that CI runs against a production build (`E2E_BUILD=1`).
The spec checks four things:

- the response's policy has `'strict-dynamic'`, has no `'unsafe-eval'`, and has a nonce that changes per request;
- every `<script>` of the page carries that nonce. Read `script.nonce`, since the browser hides the attribute;
- no `securitypolicyviolation` event fires, watched through `page.addInitScript`, which the page's policy does not
  govern;
- the page hydrates: a form round-trips through React.

Every other spec of your suite then runs under the policy too, so a page the policy breaks fails there.

## Real mode

Nothing in SSSB's tests runs Clerk under the policy. Before you rely on it, sign in, accept an invitation and use the
security page on your Clerk development instance with the policy on. Watch the browser console for refused scripts,
styles or connections, and add any host Clerk names to the directive it names (cutover row `auth-dev`).
