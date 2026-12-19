# Recipe: a command-line login for your app's CLI

SSSB ships the server half of a command-line login (safeinsights/sssb#108, phase 2): the approval route, the trade
route, the approval screen and the one-time codes (`@sssb/kit/server-lib/cli-login-handlers`,
`@sssb/kit/components/cli-login/cli-login-approval`; the guide's `callers-and-tokens` topic says where to mount them).
The client half is your CLI's, and this recipe is it: SSSB's reference client,
`apps/showcase/scripts/cli-login.ts`, which uses Node's built-ins alone. Copy it into your CLI rather than depending on
an SSSB package for it: `@sssb/tools` carries build tooling (esbuild among it) no CLI should install.

The showcase's e2e spec, `apps/showcase/tests/e2e/cli-login.spec.ts`, runs the client against the running app, signed
in and signed out, approving and denying, so the copy you take is one that works.

## What the client does

1. Listens on `127.0.0.1`, on a port the system picks, for `GET /callback`.
2. Makes a PKCE verifier (32 random bytes, base64url) and its `S256` challenge, and a random `state`.
3. Opens the app's approval page, `/<locale>/cli-login`, with `redirect_uri` (`http://127.0.0.1:<port>/callback`),
   `code_challenge`, `code_challenge_method=S256`, `state` and a `label` the person may change.
4. On the redirect: answers one whose `state` is not its own with a 400 and keeps listening; a redirect with `error` (`access_denied` when the person
   denied, `invalid_request` when the app could not read the request) ends the login; otherwise it POSTs
   `{ code, codeVerifier, redirectUri }` as JSON to `/api/cli-login/token` and takes `token` from the answer.

```ts
import { startLoopbackLogin } from './cli-login'

const login = await startLoopbackLogin({ origin: 'https://app.example.org', label: 'acme-cli on laptop' })
console.error(`Approve this sign-in in your browser:\n${login.approvalUrl}`)
const token = await login.token // then store it where only the user can read it
```

The token goes in `x-sssb-token` on every call, to routes that resolve their caller with
`requirePersonCaller(request, personalTokens)`.

## What to keep when you adapt it

- **The loopback address is an IP literal and the path is `/callback`.** The approval route refuses `localhost` (a
  hosts file or resolver can point it anywhere) and anything but `http://127.0.0.1:<port>/callback` or
  `http://[::1]:<port>/callback`.
- **Check `state` before trading.** Another page on the machine can send the browser to your port; the state is how
  the client knows the redirect answers its own request.
- **The verifier never leaves the CLI** until the trade, and the code is useless without it.
- **Follow no redirect on the trade**, and use `https` to any origin not on this machine: the code and the verifier
  cross that connection.
- **One code, one trade.** A trade whose verifier or redirect does not match spends the code; start again.
- **Store the token like a password.** The CLI cannot revoke it (the revoke route takes a session): tell the person to
  revoke it from their profile's list when they are done with it.

## A machine with no browser: the device login

Over SSH, or in an agent's sandbox, the person's browser cannot reach the CLI's loopback port. The same script's
`startDeviceLogin` uses SSSB's device login (RFC 8628) instead: it asks `/api/cli-login/device` for a device code and a
user code (naming its tenant where the deployment has several), shows the person the page's address and the code to
type there, and polls `/api/cli-login/device/token` every `interval` seconds, five more after each `slow_down`, until
the token comes back or the login ends (`access_denied`, `expired_token`). `pnpm exec tsx scripts/cli-login.ts <origin>
--device` runs it; the showcase's `apps/showcase/tests/e2e/device-login.spec.ts` drives it.

Keep, when you adapt it: show the address and the code, never a link with the code in it (the app's page reads none,
so that a code someone sends a person cannot arrive pre-filled); keep the device code secret, since it alone collects
the token; and honour `slow_down`.
