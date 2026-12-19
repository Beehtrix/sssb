# The device login is tenant-scoped from its first request, and the person always types the code

2026-12-19 · `feat/cli-device-login` · safeinsights/sssb#108

Phase 3 of personal API tokens: OAuth's device authorization grant (RFC 8628) for a CLI the person's browser cannot
reach, over SSH or in an agent's cloud sandbox, which cannot complete phase 2's loopback login. An adopter runs one in
production for exactly that, with a per-network cap on the poll. The CLI asks `startDeviceLoginPOST` for a device code
(its secret) and a user code, shows the person the device page's address and the user code, and polls
`deviceLoginTokenPOST`; the person opens the page anywhere, types the code, sees what asked, and approves or denies
from their session; the next poll collects a token (`issuePersonalToken`, `via: 'device-login'`).

**Tenant-scoped from the start.** A device request comes from nobody, before any person or tenant is known, so the
obvious store is a table with no tenant. That would need either a cross-tenant exemption from row-level security
(`SECURITY.md`'s short list, and app_user could then read every tenant's waiting requests) or SECURITY DEFINER
functions as the only way in. Instead the CLI names its tenant (`tenant`, its slug) and the server, when it does not,
takes the deployment's fixed tenancy's tenant or its only one, as inbound email does; with several tenants and none
named the request is refused (`unknown-tenant`). Every row then sits under the standard forced policy, the device code
names its tenant for the poll as phase 1's tokens do, and the page looks the user code up in the session's tenant
alone, so a code made for one tenant is found by no session of another. The cost: a CLI for a multi-tenant deployment
must be told its tenant's slug once.

**The person types the code (RFC 8628 5.4).** The threat is remote phishing: someone starts a request and sends a
person its user code, or a link. SSSB hands out no `verification_uri_complete`, and the page reads no code from its
address (an e2e test sends one and sees an empty field), so every approval starts with the person typing a code their
own terminal showed them. The page tells them to do that only for a sign-in they started, shows the CLI's label, when
it asked and which team the token acts in, and an approval asks for a recent second factor where the deployment
requires one of the person (a denial does not).

**Codes.** The device code is `sssb_dvc_<tenant>_<64 hex>`. The user code is eight of RFC 8628's consonants
(`BCDF-GHJK`), 20^8 of them, typed in any case with or without the hyphen; its hash is of the tenant and the code. Both
are stored as SHA-256s only. A request lives ten minutes (the CHECK allows fifteen); its decision is written once (a
trigger refuses a second, and the CHECK ties an approval's person, team and label together); a poll after an approval,
a denial or an expiry deletes the row, so a device code collects once.

**Rate.** Polls: each request's own interval, five seconds, five more after each `slow_down` (to sixty), judged under a
row lock so two polls at once are judged in turn; and per network, 120 a minute in the tenant, where the network is
the CLI's IPv4 address or IPv6 /64 (`clientAddress` warns that one visitor holds a /64). Waiting requests: 10 per
network, 1,000 per tenant. The page's lookups and decisions: 20 a minute per person, which bounds guessing user codes.
Counters are fixed windows in `device_login_rates`, keyed `poll:<network hash>` or `lookup:<hash of the person's id>`.

**An unknown address shares no bucket.** `clientAddress` is `undefined` off `SssbApp`'s distribution (its doc suggests
one shared bucket for such callers). A shared bucket here would let anyone exhaust it for everyone else whose address
is unknown, so such a request has no network bucket at all: its polls are held by its own interval and its requests by
the tenant's ceiling of 1,000. Behind `SssbApp` every request has an address.

**The poll's errors** are RFC 8628's, as 400s: `authorization_pending`, `slow_down` (also past the network's cap),
`expired_token`, `access_denied` (a denial, or a person no longer in the team when the CLI collects), and
`invalid_grant` for any device code that names no request (malformed, another tenant's, already collected). A refused
poll writes no `sign-in.failed` row: that verb records a refused token in its team, and a device code names none until
a person approves.

**Routes and the scan.** The CLI's two act as nobody: framework exemptions for `cli-login/device/route.ts` and
`cli-login/device/token/route.ts` with `calls` gates on `startDeviceLogin` and `pollDeviceLogin`, in phase 2's shape,
each backed by a fixture route. The page's two authorize the person's `PersonalToken` create in their session's team,
inline, and have fixture routes too, so the kit's own scan holds them to it.

**Personal data.** `device_logins` names a person only after they approve, until the CLI collects; the eraser deletes
their rows (0043 replaces `sssb_erase_person` from 0040's body plus that step), the replay knows `user_id`, and the
copy lists none (a request lives minutes and becomes the token, which is listed). `device_login_rates` names nobody.

**Second-factor mark.** The token-hardening slice of the same wave adds `issuePersonalToken`'s `secondFactor` and a
column for it on phase 2's codes; whichever of the two merges second wires it through the device request's approval.

**Migration 0043.** 0042 is the token-hardening slice's.
