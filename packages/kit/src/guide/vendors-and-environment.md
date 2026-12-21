# SSSB app guide: Vendors, environment and parameters

Read this before adding a vendor SDK, reading configuration or the environment, building a URL, registering an outbound webhook target, or touching `src/proxy.ts` or the locale layout. It is one of the topics of SSSB's app guide, whose core (the `sssb-guide.md` your `CLAUDE.md` imports; `guide.md` in `@sssb/kit`) holds the rules every change keeps.

- Vendor SDKs (`@clerk/*`, `@aws-sdk/*`, `@anthropic-ai/*`, `@sentry/*`, `posthog-*`, `mailgun.js`, `pg`) are
  imported only in an app's real adapters, `adapters/real/` (and in what runs outside the request path: `next.config.*`
  for the Sentry build plugin, the contract tests in `tests/contract/`, the deployment in `infra/`). Everything else
  codes against a port: `@sssb/kit/ports/*`, or a port the app owns. SSSB's own real adapters
  (`@sssb/kit/adapters/real/*`) load their SDK too, so every module of the app outside `adapters/real/` (which may
  build on one) and the vendor carve-outs above, tests, stories and scripts included, reaches one only with `import()`
  when `!isSimulated`, never by an import declaration (re-exports included; a type-only `import type` or
  `export type`, which loads nothing, is allowed).
- A vendor SSSB has no port for gets a port the app owns, under `src`: the port module (`ports/<name>.ts`), a registry
  (`adapters/index.ts`) that takes the run mode from SSSB's `isSimulated` (`@sssb/kit/adapters/index`) and loads the
  real adapter only with `import()`, a fake, and the real adapter in `adapters/real/`, the one directory that imports
  the SDK. Nothing imports `adapters/real/` statically, and a fake never imports it at all. Add the SDK to the ban in
  the app's own `package.json`: `"sssb": { "vendors": ["stripe", "stripe/*"] }`.
- An LLM call (`llm.complete`, `llm.stream`, `llm.runToolLoop`) has a deadline of 25 s by default, under the 30 s
  CloudFront waits for the server's answer, and under the server's own limit, which is 30 s unless
  `params.server.timeoutSeconds` raises it (a raised limit does not raise the default). The deadline is per call: a
  route that makes two calls passes each a `timeoutMs` that keeps their sum under the function's limit and
  CloudFront's. A provider rate limit, an overloaded provider and a call past its deadline all arrive as
  `LlmUnavailableError` (`@sssb/kit/ports/errors`), which `withPortErrors` answers with a 503 and `Retry-After`: let it
  propagate. A job handler run by the CodeBuild runner, where no person waits and the process lives longer, passes a
  longer `timeoutMs` on the request; a route, and a job the in-process runner runs inside the server's function, never
  pass more than that function allows. `stream` throws it from the iteration, after the text it had already delivered, so a route that has begun its
  response cannot change the status: say the failure in the response's body, and test that path with a fixture entry that
  has a `failure` (`{ "failure": { "reason": "overloaded" } }`), which the fake adapter replays as the deployed adapter
  fails.
- Read `process.env` only in `adapters/real/` (and never the run mode there), in Next's instrumentation hooks, in
  tests and in the app-root tool configs (Playwright, Vite). Every other module imports the resolved value: deployment
  parameters from `config/params.ts`, the run mode from `isSimulated`.
- The fences hold in `src/` and `config/`, so a module there loads no code they do not lint
  (`sssb/no-unfenced-import`): nothing of the app's from beside them (a `lib/`, `infra/`, `tests/`, a script, a root
  tool config), whether by a path or an alias of the app's own, nothing by a path beside the app, and no test, story or
  instrumentation hook. A module chosen when the code runs is refused, but for a template of data files (the app's
  catalog for a locale, as `src/app-config/messages.ts` loads it by a template). Code a route uses lives
  under `src/`. Type-only imports, data files (a catalog's `.json`, a stylesheet, an image), packages, and a test's or a
  story's own helpers are fine.
- A package of your own in the workspace (a shared package an app imports by its name, `@acme/shared`) keeps the same fences in
  every file but its root's `dist/` and `coverage/`, which are build output (its tests spared as an app's are): no raw db
  handle, no `process.env`, no request origin, no vendor SDK, and no path out of it. The workspace root's
  `eslint.config.mjs` applies them, `configs.package({ root })` from `@sssb/eslint-plugin` over each directory of
  packages, and `pnpm exec sssb check-fences --packages` fails a package linted without them (naming the block that
  fences it), and one whose build output (`dist/`, `coverage/`) holds code that git tracks, or that no source of its
  own the fences read could have built: commit the source, build the output from it, and keep that out of git. A package owns no real adapters and takes no lint exceptions: an SDK is wrapped by an app's
  adapter, and what needs the raw db handle stays in an app. A package's own vendors go in its `package.json`
  (`sssb.vendors`), as an app's do. A workspace member no fence should hold (a documentation site no app imports) is
  named with its reason in the root `package.json`'s `sssb.unfencedPackages`, and nothing may load it.
- Deployment and service parameters exist only in `config/params.ts`. Secret values never enter the repository.
- A real-mode production build needs `CLERK_AUTHORIZED_PARTIES`, the origins the app is served from (cutover row
  `auth-dev`): unset, Clerk would accept a session token minted for any origin its instance serves. Without it the
  real-mode `next build` fails, and a server built without it answers every request with a 500. Set it wherever the
  real-mode build runs and on every deployment's server before you upgrade; `next dev` runs without it, with a notice.
- Build an absolute URL a visitor follows (a link in an email, a URL you store) on `publicOrigin(request)` from
  `@sssb/kit/adapters/edge-headers`, never on `request.url` or `nextUrl`: behind `SssbApp` their origin is the server's
  own bind address and port, never the visitor's host. Outside a request, in a job, it needs the server's `PUBLIC_ORIGIN`. Key what depends on
  the visitor's address (a rate limit, a lockout, an audit record's "from") on `clientAddress(request)`, and treat its
  `undefined` as unknown; never on `X-Forwarded-For`'s first entry, `X-Real-IP` or `CF-Connecting-IP`, which the visitor
  writes. `sssb/no-raw-request-origin` flags a direct read, its origin read anywhere, and, in a route handler, a
  redirect to the request's URL (`const u = request.nextUrl.clone(); u.pathname = '/x'; Response.redirect(u)`), which
  in the proxy Next keeps on the visitor's host.
- SSSB delivers an outbound webhook only to a public address: a host that is, or resolves to, a loopback, private,
  shared (`100.64.0.0/10`), link-local (the cloud metadata service's `169.254.169.254`), unique-local, multicast or
  reserved address, or an IPv6 form of one, is refused at every delivery, which connects only to the addresses it checked and
  follows no redirect. A route that registers an endpoint calls `checkWebhookTarget(url)` from
  `@sssb/kit/server-lib/webhook-dispatch` after it authorizes, and answers its refusal (`'invalid-url'`,
  `'no-public-address'`, which a name that does not resolve gets too) with a 400. Nothing allows a private target: a
  receiver inside your network is reached through a public address of its own. A delivery's recorded error, which the
  endpoint's admins read, names no address or socket error: `refused: no public address`, `connection failed`,
  `timed out`, an HTTP status.
- A team's managers register its outbound webhook endpoints and read their deliveries through SSSB's handlers, mounted
  one line each from `@sssb/kit/server-lib/webhook-endpoint-handlers` (its header lists the paths), which make that
  check, ask for a recent second factor where the deployment requires one, and audit each change; the team page renders `WebhookEndpointsCard` and
  `WebhookDeliveriesCard` through `useWebhookEndpoints` (`@sssb/kit/components/webhook-endpoints-card`). An app that
  offers endpoints (its webhooks seam does not export `webhookEndpoints = false`) mounts a route that registers one, and
  one that registers event kinds offers endpoints: the conformance suite's `webhook-endpoints` check. Under a fixed org source (`params.auth`) SSSB's `WebhookEndpoint` rule admits no one (everyone is `none` or `restricted`), so those handlers refuse everybody there: register endpoints through a route of your own that authorizes on a subject of your own and calls `createEndpoint` (`@sssb/kit/db/webhooks`) in the route, which the check counts, or opt the check out with its reason.
- Under `pnpm dev` a download link, `storage.getSignedDownloadUrl(key, expiresInSeconds?)`, behaves like S3's: a path
  into your own app that carries `expires` (Unix seconds) and `signature` (an HMAC over the key and that expiry) in its
  query. It lives `expiresInSeconds` (900 by default; a copy of a person's data gets 300) and needs no session, since the
  link is the authority. The generated app has no route that serves it. An app that keeps storage mounts SSSB's at
  `/api/storage/[...key]`, a `route.ts` of one line:
  `export { simulatedDownloadGET as GET } from '@sssb/kit/server-lib/simulated-storage-handlers'`. It answers 404
  outside simulated mode, and 403 to a link with no signature, a signature for another key or another expiry, or an
  expiry past, before it reads the object. A route of your own at that path fails the authorization scan, since a copy
  that skipped the check would serve any stored key to anyone who has its path, on a hosted demo too. Store the
  key, never a link, and mint a link when someone asks: a stored link fails after its lifetime in dev now, as it does in
  production.
- Declare which of SSSB's optional ports the app uses (`llm`, `email`, `inboundEmail`, `jobs`, `storage`) in
  `config/ports.ts`, which `config/params.ts` holds as `ports` and the identity seam exports as `ports`: the deployment
  reads the first, the simulated world (`pnpm dev`, the e2e builds, the static demo) the second, and the conformance
  suite's `simulated-ports` check holds them equal. A port the app does not use is `none`, never configured with
  placeholder values, and is absent in the simulated world too: with storage `none` no copy of a person's data is
  offered (the static demo included) and no erasure is logged, and in `pnpm dev` and the e2e builds mail, a model call
  or a job through a `none` port throws, as it will deployed.
- `pnpm dev` stays hermetic: no docker, no credentials, no network. Never add `next/font/google`, telemetry, or
  anything that phones home.
- Anything that needs real credentials, accounts or money is a row in the workspace's cutover checklist, never a
  blocker: the app boots, and is tested, without it.
- `src/proxy.ts` default-exports the app's proxy wrapped in `withAuthProxy` from `@sssb/kit/adapters/proxy`, and its
  `config.matcher` sends it every page and every `/api` route: in real mode SSSB's auth adapter needs its provider's
  middleware to have seen the request, and `withAuthProxy` runs that middleware around your proxy (loading none of it
  in simulated mode). Never import the provider's middleware yourself. A page path has no dot in it (the generated
  matcher leaves those out, as static files), and Next buffers at most `proxyClientMaxBodySize` (10MB by default) of a
  body the proxy sees, so an upload limit above it raises
  `experimental.proxyClientMaxBodySize` in `next.config.ts` too.
- The locale layout (`src/app/[locale]/layout.tsx`) mounts `RealAuthProviders` from
  `@sssb/kit/adapters/real/providers` in real mode, loaded with `import()` when `!isSimulated`: SSSB's real
  sign-in and invite forms call the auth provider's client hooks, which throw outside it. The conformance suite's
  `real-auth-provider` check fails a page that reaches one of those forms through its imports unless a layout or
  template wrapping it reaches the provider.
- A Content-Security-Policy is the app's to send, from its proxy; SSSB sends none. One that allows scripts by nonce
  needs the nonce on every script the layout renders: the locale layout reads it once with `cspNonce()`
  (`@sssb/kit/server-lib/csp-nonce`) and passes it to `RealAuthProviders`, to Mantine's `ColorSchemeScript` and to
  `SimulatorHost` (`nonce`), as the generated app's layout does. Pass it through these props, and never wrap Clerk's
  provider in one of your own that relies on Clerk's internals. Without a policy the nonce is `undefined`, which
  changes nothing. SSSB's recipe on a strict Content-Security-Policy, in its repository, gives the proxy, the policy and a production-build test.
- Three fakes are looser or stricter than the vendor they stand for. The fake model replays a recorded fixture keyed by
  model, system prompt and messages (and a tool loop's tools), so `maxTokens` never cuts an answer and `timeoutMs` is
  checked but never trips: test the deadline with a fixture entry whose `failure` is `timed-out`, and the cut with an
  entry whose recorded answer is cut short (a deployment cuts at 1,024 tokens when `maxTokens` is unset). A webhook
  target that is a host name is accepted in dev without being resolved, where a deployment refuses a private or
  unresolvable one. A fake storage key is a file path, so `a/../a` and `a//b` collapse and a key ending `.meta.json` or
  equal to `upload-secret` is refused: keep keys off those shapes.
