---
'@sssb/kit': minor
---

### Outbound webhooks are delivered only to public addresses

**Kind.** operator

**Action.** required

**What changed.** On the default `pg` transport the server runs inside the deployment's VPC, and a delivery went to
whatever URL a team's admin registered, private and link-local addresses included (safeinsights/sssb#330). Now a
delivery whose host is, or resolves to, a loopback, private, shared (`100.64.0.0/10`), link-local (the metadata
service's `169.254.169.254`), unique-local, multicast or reserved address, or an IPv6 form of one, is refused and
recorded as `refused: no public address`, as is a host that does not resolve (the two are one answer, so the
server's resolver cannot be asked which internal names exist). The name is resolved once and the connection goes only to the addresses
that were checked, so a name that rebinds cannot move it. A URL with a user name or password, or on a port `fetch` refuses (25, 22 and the rest of the Fetch standard's bad
ports), is refused, as before, and is now recorded as `invalid url` (it was the exception's message). A redirect is no longer followed: a 3xx is a failed delivery, recorded
as `redirect not followed (HTTP <status>)`. A delivery's recorded error, which the endpoint's admins read, no longer
carries the socket's message: a connect error is `connection failed`, a timeout `timed out`. A new export, `checkWebhookTarget(url)` from `@sssb/kit/server-lib/webhook-dispatch`, judges a URL
at registration. A new cutover row, `webhook-egress`, holds the proof on a deployed server.

**To adopt.** A receiver inside your network (an endpoint registered at a private address, or one that redirects)
stops receiving deliveries: give it a public address before you upgrade. In a route that registers an endpoint, after
`authorize(...)`:

```ts
import { checkWebhookTarget } from '@sssb/kit/server-lib/webhook-dispatch'

const refused = await checkWebhookTarget(url) // null, 'invalid-url' or 'no-public-address'
if (refused) return Response.json({ error: refused }, { status: 400 })
```

Add the `webhook-egress` row to your `docs/cutover-checklist.md` (`sssb doctor` names it until you do).

**Now deletable.** A hand-written private-address or metadata-address filter on webhook URLs, and an egress proxy
put in front of SSSB's deliveries only to keep them off private addresses.
