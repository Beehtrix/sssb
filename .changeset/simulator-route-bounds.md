---
'@sssb/kit': minor
---

### The simulated world is bounded on a dev server's host and on a hosted demo

**Kind.** operator

**Action.** required

**What changed.** A simulated world signs anyone in without a credential, and its Simulator answers signed out
(safeinsights/sssb#203). On every simulated server but a hosted demo (a developer's `next dev`, an e2e build),
`withAuthProxy` (`@sssb/kit/adapters/proxy`) and the Simulator's host now answer 403 `{ "error": "dev-host" }` to a
request addressed to a name other than `localhost`, a name under it (`<name>.app.localhost`) or an IP address, and the
server's log says why, once per name: a page on a DNS name its owner points at the developer's machine is same-origin to
the browser, so before this it could reset the world, read its mail and sign in as anyone. There, a Simulator POST whose
`Origin` names another host or port is refused with 403 `cross-origin`. A world keeps at most 20 snapshots: a save
under a new name past that is 409 `{ "error": "snapshot-limit", "limit": 20 }`, and the panel says so. A hosted demo
(`DEMO_MODE=1`) saves and deletes no snapshot (403 `hosted-demo`) and takes at most 200 inbound messages from the
Simulator's compose form (409 `inbound-limit`); it still resets, restores and loads presets, which its tours start
from. A new `addressedOrigin(request)` in `@sssb/kit/adapters/edge-headers` gives the origin a request was addressed to,
beside `addressedHost`.

**To adopt.** "A hosted demo" means a server with `DEMO_MODE=1`, nothing else: every other simulated server, wherever it
runs, now answers only `localhost`, a `.localhost` name or an IP address, every page and `/api` route included. So:

- A simulated build you serve under any other name (a preview or staging deployment, a container reached as
  `host.docker.internal`, a Codespaces or tunnel URL) sets `DEMO_MODE=1` before you upgrade, or it answers every
  request with 403 `dev-host` (the server's log names the host). A reverse proxy in front of it that rewrites `Host` to
  `localhost` also passes, but then the guard protects nothing behind that proxy.
- Reach your dev server, and run your e2e build, at `localhost`, a `.localhost` name or an IP address (a phone on your
  network by the machine's address), never a `.local` name or a tunnel's hostname. A simulated-only route of
  your own that hands out a secret every caller of a `webhooks/` route shares (a copy of a webhook-secret route) answers
  404 on a hosted demo, right after its simulated-mode 404:

```ts
import { isDemoMode, isSimulated } from '@sssb/kit/adapters/index'

if (!isSimulated) return new Response(null, { status: 404 })
if (isDemoMode) return new Response(null, { status: 404 })
```
