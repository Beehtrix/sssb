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
trigger refuses a second, and the CHECK ties an approval's person, team and label together); a poll after a denial or an
expiry deletes the row, and an approval is claimed once (below), so a device code collects once.

**Rate.** By network: the CLI's IPv4 address or IPv6 /64 (`clientAddress` warns that one visitor holds a /64). A
request's polls are held by its own interval, five seconds, five more after each `slow_down` (to sixty), judged under a
row lock so two polls at once are judged in turn. Polls of codes that name no request: 120 a minute per network in the
tenant, charged only for such misses, so a neighbour on the same network cannot use up a real CLI's polls (they add
load rather than shed it; a 256-bit device code needs no guessing bound). Requests asked for: 30 a minute per network
and 120 per IPv6 /48 (a site that may split into many /64s), answered 429 with `Retry-After`. Waiting requests: a
backstop of 300 per network (the start rate's most over a request's life), so a fleet of agents behind one gateway is
held by the rate, and locking a network out takes sustained traffic rather than a few requests; those behind one NAT
or in one /48 do share its rates. The page's lookups and decisions: 20 a minute per person, which bounds guessing user
codes. Counters are fixed windows in `device_login_rates`, keyed `start:`, `poll:` (network hashes) or `lookup:` (a
hash of the person's id, deleted with them). The caps are soft under concurrency, as phase 1's are. Whether a tenant
slug exists can be learned from the start's answer: slugs are not secret (inbound addresses carry them).

**An unknown address has no network.** `clientAddress` is `undefined` off `SssbApp`'s distribution (its doc suggests
one shared bucket for such callers). Such a request's polls are held by its own interval; such requests share one
ceiling, 1,000 waiting per tenant, which requests from known networks never count against, so no known network can
fill a pool everyone needs. Behind `SssbApp` every request has an address.

**Collecting.** A poll answers an approval without taking it; the service re-checks the person's standing in the team
and only then claims the request (`DELETE … RETURNING`), so a provider failure in between leaves the approval for the
next poll, and of two polls that saw it one claims it. A decision is refused while an erasure of the person runs. The
`device-login.approved` and `.denied` rows name the request (`detail.request`), so a token can be traced to its
approval; the CLI's label is not recorded there, since the trail keeps what it holds.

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
copy lists none (a request lives minutes and becomes the token, which is listed). `device_login_rates` holds hashes
of networks and, for the page's lookups, of a person's id, whose window the eraser deletes too.

**Second-factor mark.** The token-hardening slice of the same wave adds `issuePersonalToken`'s `secondFactor` and a
column for it on phase 2's codes; whichever of the two merges second wires it through the device request's approval.

**Migration 0043.** 0042 was held for the token-hardening slice, which landed after this one as 0044; 0042 is unused.
If it also replaces `sssb_erase_person`, whichever of the two merges second rebuilds its eraser from the other's body,
so neither step is dropped. Expired requests and rate windows
are swept by the scheduled tick in the next change (safeinsights/sssb#1003).
