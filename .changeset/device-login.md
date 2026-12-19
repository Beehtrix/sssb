---
'@sssb/kit': minor
---

### A device login: a CLI with no browser gets a personal API token from the person's own session

**Kind.** migration

**Action.** optional

**What changed.** Framework migration 0043 adds `device_logins` and `device_login_rates`, the store of OAuth's device
authorization grant (RFC 8628) for a CLI the person's browser cannot reach (over SSH, an agent in a sandbox): a request
holds SHA-256s of its device code and its user code (never the codes), the CLI's label, a hash of its network, its
poll interval and, once the person decides, the approval (person, team, token label and life) or the denial, written
once (a trigger refuses a second). Both tables are tenant-scoped under the standard forced policy; `app_user` may
insert, read and delete, and update only a poll's columns, the decision's, and a rate window's count.
`sssb_erase_person` is replaced to delete a person's requests when they are erased. `@sssb/kit/server-lib/device-login-handlers`
holds the four routes: `startDeviceLoginPOST` and `deviceLoginTokenPOST`, the CLI's, which act as nobody and pass the
authorization check by SSSB's new exemptions for `cli-login/device/route.ts` and `cli-login/device/token/route.ts`
(gates: their calls to `startDeviceLogin` and `pollDeviceLogin`), and `deviceLoginLookupPOST` and
`deviceLoginDecidePOST`, the page's, which authorize the person and step up an approval where the deployment requires a
second factor. The poll answers RFC 8628's `authorization_pending`, `slow_down`, `expired_token`, `access_denied` and
`invalid_grant`. A request names its tenant by slug unless the deployment has one; it lives ten minutes; a request's polls are
held by its interval, polls of codes that name no request are capped per network (IPv4 address or IPv6 /64), requests
asked for per network and per IPv6 /48 (429 with `Retry-After`), requests from unknown addresses per tenant, and the
page's lookups and decisions per person. The person types the user code: SSSB hands out no link carrying it.
`@sssb/kit/components/cli-login/device-approval` is the page's screen. New audit verbs `device-login.approved` and
`device-login.denied`; the token's row says `via: 'device-login'`. The migration names only the objects it creates or
replaces, so it runs the same before or after your own migrations. Also fixed: the personal tokens section's Revoke and confirm buttons, which drew a red the
theme's contrast rules do not cover (`red.8` on a light button), now meet WCAG AA.

**To adopt.** To offer it, mount the four handlers, one line each, under `src/app/api/cli-login/device/`
(`route.ts`: `export { startDeviceLoginPOST as POST } from '@sssb/kit/server-lib/device-login-handlers'`, and likewise
`token/route.ts` with `deviceLoginTokenPOST`, `lookup/route.ts` with `deviceLoginLookupPOST`, `decide/route.ts` with
`deviceLoginDecidePOST`), and add a page at `src/app/[locale]/…/device/page.tsx` that renders `DeviceApproval` with the
session's team, reads no code from its address, and sits outside any layout that drops the page's address on sign-in
(the guide's `callers-and-tokens` topic). Copy the device mode of SSSB's reference client into your CLI (SSSB's recipe
`docs/recipes/cli-login.md`).

**Now deletable.** An app-built device login: its code table and migration, its device page and routes, its
per-network poll limit.
