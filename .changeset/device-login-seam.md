---
'@sssb/kit': minor
---

### A device login: a CLI with no browser gets a personal API token from the person's own session

**Kind.** seam

**Action.** required

**What changed.** SSSB ships a device login (OAuth's device authorization grant, RFC 8628), its requests kept in the
tables framework migration 0043 adds. `@sssb/kit/server-lib/device-login-handlers` holds the four routes:
`startDeviceLoginPOST` and `deviceLoginTokenPOST`, the CLI's, which act as nobody and pass the authorization check by
SSSB's new exemptions for `cli-login/device/route.ts` and `cli-login/device/token/route.ts` (gates: their calls to the
kit's `startDeviceLogin` and `pollDeviceLogin`), and `deviceLoginLookupPOST` and `deviceLoginDecidePOST`, the page's,
which authorize the person and step up an approval where the deployment requires a second factor. The poll answers
RFC 8628's `authorization_pending`, `slow_down`, `expired_token`, `access_denied` and `invalid_grant`. A request names
its tenant by slug unless the deployment has one; it lives ten minutes; a request's polls are held by its interval,
polls of codes that name no request are capped per network (IPv4 address or IPv6 /64), requests asked for per network
and per IPv6 /48 (429 with `Retry-After`), requests from unknown addresses per tenant, and the page's lookups and
decisions per person. The start answers with the page's address, `<origin>/<locale>/device`, and the person types the
user code there: SSSB hands out no link carrying it. `@sssb/kit/components/cli-login/device-approval` is the page's
screen. New audit verbs `device-login.approved` and `device-login.denied`; the token's `personal-token.created` audit
row says `via: 'device-login'`. Also fixed: the personal tokens section's Revoke and confirm buttons, which drew a red
the theme's contrast rules do not cover (`red.8` on a light button), now meet WCAG AA.

**To adopt.** Required only of an app that already has something at SSSB's path or name. An entry for
`cli-login/device/route.ts` or `cli-login/device/token/route.ts` in your `authz-exemptions.mjs`, or a prefix over
either (`cli-login/device/`), now overlaps SSSB's own entry and fails the conformance suite's `authz-mutations` check;
and a route of your own at either path is judged by SSSB's entry, not yours. Remove the entry, and either mount SSSB's
handler there in place of your own or move your own route, with its entry, to another path. An audit verb of your own
named `device-login.approved` or `device-login.denied` is labelled and grouped as SSSB's: rename yours.

To offer the login, mount the four handlers, one line each, under `src/app/api/cli-login/device/` (`route.ts`:
`export { startDeviceLoginPOST as POST } from '@sssb/kit/server-lib/device-login-handlers'`, and likewise
`token/route.ts` with `deviceLoginTokenPOST`, `lookup/route.ts` with `deviceLoginLookupPOST`, `decide/route.ts` with
`deviceLoginDecidePOST`), and add the page at `/<locale>/device`, as SSSB's demonstration app does at
`src/app/[locale]/(account)/device/page.tsx`. It renders `DeviceApproval` with the session's team, reads no code from
its address, and sits outside any layout that drops the page's address on sign-in (the guide's `callers-and-tokens`
topic). Copy the device mode of SSSB's reference client into your CLI (SSSB's recipe `docs/recipes/cli-login.md`).

**Now deletable.** An app-built device login: its device page and routes, its per-network poll limit, and its
exemptions for the CLI's two routes.
