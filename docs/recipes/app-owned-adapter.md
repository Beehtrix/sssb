# Recipe: an adapter your app owns

Your app needs a vendor that SSSB has no port for: a CDN's key-value store signed with SigV4A, an e-sign
provider, a domain-specific API. The port, its fake and its real adapter belong to **your app**, under
`apps/<app>/src/`. This page says how to build them. The lint fence that makes it legal lives in
`@sssb/eslint-plugin`'s app preset (`packages/eslint-plugin/src/app-config.js`), and
`tests/lint/app-owned-adapters.test.ts` pins it. Nothing here is built in this
repo, for the reason given in §9.

## 1. Whose port is it?

Run the vendor through the two tests that govern vendor code (`docs/development-approach.md`, "What
SSSB ships"):

- **It passes one of them** (every instance needs it, or it teaches an integration mechanic SSSB lacks),
  or **SSSB's own code calls it.** Then it is SSSB's port, under `packages/kit/src/ports/` in SSSB's repository.
  Propose it there (a capability request, then a PR built with `/new-kit-port`); it reaches your app in a release.
  Do not patch it into your installed `@sssb/kit`.
- **It fails both, and only your app calls it.** Then it is yours, and this page applies.

Why not put it in `@sssb/kit` anyway: your app installs the framework as a package (ADR-0014), and you never edit
it. A port SSSB would never accept cannot be sent there, so it would live as a local patch to an installed package,
redone on every upgrade.

Some vendors plug into a swap point SSSB already owns, such as the SMS notification channel. Their own
recipes (`docs/recipes/sms-twilio.md`, `docs/recipes/web-push.md`) say where that code goes.

## 2. Layout, and what the lint enforces

```
apps/<app>/src/ports/<name>.ts           the port: a narrow interface, sized to your app
apps/<app>/src/adapters/index.ts         the registry: picks fake or real by SSSB's run mode
apps/<app>/src/adapters/fake/<name>.ts   the fake: offline, honest
apps/<app>/src/adapters/real/index.ts    builds the real adapters, fails fast on missing config
apps/<app>/src/adapters/real/<name>.ts   the real adapter: the only place the vendor SDK is imported
```

| Where                                                                                 | Vendor SDK import         | `process.env`                                    | Import a real adapter   |
| ------------------------------------------------------------------------------------- | ------------------------- | ------------------------------------------------ | ----------------------- |
| `apps/<app>/src/adapters/real/`                                                       | yes, static or `import()` | yes, except `APP_MODE`, `DEMO_MODE`, `E2E_BUILD` | yes                     |
| `apps/<app>/src/adapters/index.ts` (the registry)                                     | no                        | no                                               | only by `import()` (§6) |
| `apps/<app>/src/adapters/fake/`, and anything else beside the registry                | no                        | no                                               | no                      |
| everything else in `apps/<app>/src/`                                                  | no                        | no                                               | not statically (see §6) |
| `packages/kit` outside `packages/kit/src/adapters/`, and `packages/kit/test-fixture/` | no                        | no, bar SSSB's two per-file secret readers       | —                       |

Unit tests (`*.test.ts`) may read `process.env`, as they already may everywhere in the app. The
`process.env` ban also covers `apps/<app>/config/`, so `params.ts` records values and names and never
reads the environment. The vendor ban also covers the rest of `apps/<app>/` (`apps/<app>/config/`,
`apps/<app>/tests/`, `apps/<app>/scripts/`), minus the three carve-outs the preset names:
`apps/<app>/next.config.*` (the `.ts`, `.mts`, `.js` and `.mjs` names Next loads it from),
`apps/<app>/tests/contract/`, and `apps/<app>/infra/`, the app's deployment. SSSB's own published real adapters
(`@sssb/kit/adapters/real/*`) load their SDK as well: outside `apps/<app>/src/adapters/real/`, which may build on one
(an app-owned storage adapter on `createS3Storage`), and the same three carve-outs as the vendor ban, no module of the
app (tests, stories and `scripts/` included) imports one by a declaration, re-exports included. A type-only
`import type` or `export type` loads nothing and is allowed; an inline `import { type X }` is not. A page reaches one
with `import()` when `!isSimulated`, as the sign-in page loads SSSB's sign-in form (`sssb/no-kit-real-adapter-import`).

Every row holds whatever the file's extension: `.mjs`, `.cjs`, `.js`, `.jsx`, `.mts` and `.cts` are fenced
the same as `.ts` and `.tsx`. The registry is `index.ts` by name, so an `index.mjs` beside it is one more
module that may not load `real/`.

The split inside `adapters/` is the point. The registry and the fake are what keep `pnpm dev` hermetic,
so they get the same bans as the rest of your app, and a stricter one: the registry reaches `real/` only
by `import()`, and a fake may not reach it at all. With no `process.env` of its own, the registry takes
the run mode from SSSB's `isSimulated`,
and the fake has nothing to configure. Lint cannot follow a value to where it came from, so "the registry
uses `isSimulated`" is the recipe's rule, not the lint's; the lint only removes the obvious alternatives.

## 3. The port

Types only, sized to what the app does and never to the vendor's API (ADR-0003's rule for `auth` holds
for every port):

```ts
// apps/<app>/src/ports/edge-kv.ts (SKETCH)
export interface EdgeKvPort {
    put(key: string, value: string): Promise<void>
    delete(key: string): Promise<void>
    get(key: string): Promise<string | null>
}
```

The rest of the app codes against this interface, as SSSB's code codes against `@sssb/kit/ports/*`.
`packages/kit/src/ports/email.ts` is a good shape to copy.

## 4. The fake

Offline and honest: it behaves like the real thing at the port surface, including the errors the app has
to handle. It may not import the vendor SDK, read `process.env` or import `real/` (statically or with
`import()`), and the lint holds it to all three. Choose where its state lives, and say which in the file
header:

- **In memory, pinned on `globalThis`**, so a dev-server reload keeps it. A Simulator reset does not
  clear it and a snapshot does not capture it. That is fine for state the app can rebuild, such as a
  key-value store it republishes from its own tables.
- **In your own tables**, through `db.withTenant`. A Simulator reset and snapshots then cover it, because
  they cover the database. When the real store is not Postgres, the RLS proofs report the fake's tables isolated,
  though SSSB proves nothing about the real store;
  [Where your data lives](../adopting-reference.md#where-your-data-lives-and-what-sssb-guarantees-for-it) says what to
  do.
- **Not under `.data/`.** SSSB's fakes persist there through `dataDir()`, which SSSB does not publish.
  Snapshots also reset and capture only the directories SSSB lists, so a directory of yours would survive
  a reset that the rest of the world does not.

Colocate its unit test (`apps/<app>/src/adapters/fake/<name>.test.ts`). It runs in your app's vitest
project.

## 5. The real adapter

- **The SDK goes in your app's `package.json`** (`pnpm --filter <app> add <sdk>`), never in SSSB's.
- **The fence has to know it is a vendor SDK.** If the package is not already matched by
  SSSB's list (`vendorSdkPattern` in `packages/eslint-plugin/src/patterns.js`), name it in your app's
  `package.json`, `"sssb": { "vendors": ["<sdk>", "<sdk>/*"] }`, which the preset reads; otherwise the rest of your
  app could import it with a green lint. The list only adds to SSSB's (a leading `!` is refused). (`@aws-sdk/*` already covers `@aws-sdk/client-cloudfront-keyvaluestore` and its
  SigV4A signer, `@aws-sdk/signature-v4a`.) An adapter that is plain `fetch` needs no entry;
  `docs/recipes/workspace-coder.md` §4 is that case.
- **Configuration comes from `process.env`, read in `real/` only**, which is the channel SSSB's own real
  adapters use. Record each non-secret value (a store ARN, a region) in `apps/<app>/config/params.ts`
  with a `// cutover: <row>` comment. A secret gets a `*Name` field holding its name only, never its value.
  The deployment sets the environment, and the adapter reads it at runtime.
- **Fail fast, the way SSSB's real adapters do** (`REQUIRED_ENV` and `assertRealEnv` in
  `packages/kit/src/adapters/real/index.ts`). Your `real/index.ts` keeps an env-var-to-cutover-row map
  and throws SSSB's `CutoverPendingError` with every missing name at once:

```ts
// apps/<app>/src/adapters/real/index.ts (SKETCH)
import { CutoverPendingError } from '@sssb/kit/ports/errors'
import type { EdgeKvPort } from '@/ports/edge-kv'
import { createRealEdgeKv } from './edge-kv'

const REQUIRED_ENV: Record<string, string> = { EDGE_KV_ARN: 'edge-kv', AWS_REGION: 'cloud-accounts' }

export function createRealAppPorts(): { edgeKv: EdgeKvPort } {
    const missing = Object.keys(REQUIRED_ENV).filter((name) => !process.env[name])
    if (missing.length > 0) {
        const rows = [...new Set(missing.map((name) => REQUIRED_ENV[name]))]
        throw new CutoverPendingError(rows, `Missing env: ${missing.join(', ')}. See docs/cutover-checklist.md.`)
    }
    return { edgeKv: createRealEdgeKv(process.env.EDGE_KV_ARN as string, process.env.AWS_REGION as string) }
}
```

- **Never read the run mode here.** `APP_MODE`, `DEMO_MODE` and `E2E_BUILD` are SSSB's, and the lint
  refuses them in `real/` (§6 says why).
- Mark the file `AUTHORED — CUTOVER (<row>)` until someone has watched it talk to the real service, and
  add the row to `docs/cutover-checklist.md`, naming the proof rather than the task.
- `pnpm dev:real`'s preflight (`sssb check-real-env`) checks SSSB's variables only. Yours fail at
  the registry's first load, with the same error type and your rows named.

## 6. The registry

```ts
// apps/<app>/src/adapters/index.ts (SKETCH)
import { isSimulated } from '@sssb/kit/adapters/index'
import type { EdgeKvPort } from '@/ports/edge-kv'
import { fakeEdgeKv } from './fake/edge-kv'

const real = isSimulated ? null : (await import('./real/index')).createRealAppPorts()

export const edgeKv: EdgeKvPort = real?.edgeKv ?? fakeEdgeKv
```

Three properties come from importing SSSB's run mode instead of reading your own:

- **One answer to "is this simulated?"** SSSB treats a legacy `APP_MODE=fake` as simulated. A second
  reader of `APP_MODE` could decide otherwise and serve your real adapter in a world where everything
  else is fake.
- **SSSB's fail-closed guard runs.** Importing `@sssb/kit/adapters/index` runs the check that refuses fake
  adapters in a production build. A registry that never imported it would skip that check.
- **The registry is server-only.** `@sssb/kit/adapters/index` imports `server-only`, so your registry
  inherits it and needs no `server-only` dependency of its own.

The dynamic `import()` means the vendor SDK is never loaded in simulated mode, and the registry is the
only module in the directory allowed to use it: a static import of `real/` from the registry fails lint,
and so does any import of `real/`, static or dynamic, from a fake. Everything else imports the
registry (`@/adapters`). A static import of `@/adapters/real/…` from anywhere else fails lint too, because
it would load the vendor in every mode and let the caller skip the fake. Two exceptions are deliberate:

- **A real-mode-only component** (a vendor's sign-in or payment widget) is loaded with `import()` inside
  an `!isSimulated` branch, the way the sign-in page loads SSSB's real form
  (`apps/starter/src/app/[locale]/signin/page.tsx`).
- **The fake may be imported directly** by a simulated-only surface, such as a Simulator tab's route
  behind its `isSimulated` 404, as apps import SSSB's fakes today.

A personal-data hook and a job handler cannot import the registry at all, not even with `import()`: their seam modules
(`apps/<app>/src/app-config/personal-data.ts`, `apps/<app>/src/app-config/jobs.ts`) are in the browser's graph too, so Next refuses the build (for the jobs seam, where a client component imports
`@sssb/kit/core/jobs`) and the static demo inlines the whole server graph (safeinsights/sssb#885 measured both). They
are handed the registry instead, as `context.app`: export what they need from the server-only seam,
`apps/<app>/src/app-config/server.ts`, as `appContext` (`export const appContext = { edgeKv }`), and SSSB's runners pass
it on (under the `codebuild` jobs runner, your build harness does).

## 7. The static demo

The `file://` demo never runs your registry. Your static twin (`apps/<app>/src/demo-static/app.tsx`)
simulates the feature in memory, like every other slice.

If a screen the demo bundles imports the registry, `pnpm build:demo-static` still succeeds. It bundles
SSSB's adapter registry, pglite and your real adapter (single-file builds inline every dynamic import),
along with `server-only`'s throw. What fails is `pnpm check:demo-size`, which `pnpm verify` runs right
after the build, and then the static-demo e2e. Measured once by wiring a registry into the starter's
twin: the bundle grew to 54 MB against the starter's budget (880,000 bytes then), and the starter's static e2e failed with
`element(s) not found`. No lint rule catches this earlier, because the import usually arrives
transitively, through a domain module. So keep the rule screens already follow: they take data as props
and never import `@/adapters`.

## 8. Tests, cutover, verify

- Unit-test the fake. If the real adapter has a test, skip it without credentials
  (`describe.skipIf(!process.env.<var>)`) so CI stays green before cutover.
- One `docs/cutover-checklist.md` row per real adapter.
- `pnpm verify`. No knip, jscpd or tsconfig change is needed: `apps/<app>/src/**` is already in all three.

## 9. Why there is no worked example in this repo

The starter is the minimum an adopter keeps, and a port nobody calls is dead code each adopter would
have to delete. A real adapter would also need a vendor dependency added to one of SSSB's apps purely
for demonstration. The shape is not new: SSSB's own seven ports are the worked example of port, fake,
real adapter and registry (`packages/kit/src/adapters/index.ts`). What is new is the directory and its
fence, and `tests/lint/app-owned-adapters.test.ts` proves the fence (`tests/lint/extensions.test.ts` for
the extensions other than `.ts` and `.tsx`).

## Limits

- The lint sees static imports, and `import()`, `require()`, vitest/jest's `importActual`-style
  loaders and a type-position `import('…')`, with a literal specifier. A computed specifier is out of its reach, as for every rule in the
  file.
- It reads a specifier as written, not as resolved: an unnormalized path such as
  `@/adapters/fake/../real/kv` gets past the static real-adapter fences (the dynamic one, inside the
  adapters directory, still catches it).
- `process.env` reached through an alias is out of reach too: `const env = process.env`,
  `const { env } = process`, `globalThis.process.env`, or `env` re-exported from `node:process`. The same
  name spelled as a key is caught: `process['env']`, ``process[`env`]``, and `import { env }` or
  `import { 'env' as e }` from `node:process`.
- So is a key or object wrapped in a TypeScript assertion: `process.env['APP_MODE' as const]`, or
  `(process.env as Record<string, string>).APP_MODE`. The getDb ban differs here: it also matches the name as
  a string, so `db['getDb' as const]`, `Reflect.get(db, 'getDb')` and a key held in a variable are caught. A
  name built at runtime (`'get' + 'Db'`) is not.
- A hand-written `.js` file in `apps/<app>/src/styles/generated/` is not linted at all: the `.js` and
  `.d.ts` files there are Panda's output, and ignored. Anything else in that directory is fenced.
- To the fence, a vendor SDK is whatever `vendorSdkPattern` lists, plus the app's own `sssb.vendors`. A package
  missing from both is ordinary code to it.
