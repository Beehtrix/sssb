---
'@sssb/kit': patch
'@sssb/create': patch
---

### The generated app's locale layout passes the request's CSP nonce on

**Kind.** scaffold

**Action.** optional

**What changed.** The generated app's `src/app/[locale]/layout.tsx` reads `cspNonce()` once and passes it as `nonce` to
Mantine's `ColorSchemeScript`, to `RealAuthProviders` (real mode) and to `SimulatorHost` (simulated mode). It sends
no policy, so the nonce is `undefined` and nothing changes until the app's proxy sends one (SSSB's recipe
`docs/recipes/csp.md`).

**To adopt.** Make the same change in your locale layout if your app sends, or will send, a policy that allows scripts
by nonce: import `cspNonce` from `@sssb/kit/server-lib/csp-nonce`, call it after `getTenantTheme`, and add
`nonce={nonce}` to the three.
