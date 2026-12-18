---
'@sssb/kit': minor
'@sssb/eslint-plugin': minor
'@sssb/tools': minor
'@sssb/create': minor
---

### A workspace's own packages keep an app's fences: `configs.package` and `sssb check-fences --packages`

**Kind.** seam

**Action.** required

**What changed.** A package of your own in the workspace (a `packages/shared` an app imports by its name) was linted
with no SSSB fence, so it could read `process.env`, take the raw db handle or import a vendor SDK for a route. Now:

- `@sssb/eslint-plugin` has a second preset, `configs.package({ root })`. It holds the raw-db-handle, `process.env`,
  request-origin, vendor, `next/font/google`, SSSB-real-adapter and kit-path fences in every file of a package (its
  tests spared the db handle, `process.env` and the origin, as an app's are), and refuses a path out of the package (`sssb/no-unfenced-import`, which now takes
  `{ scope: 'package' }`). A package owns no real adapters (the vendor ban holds under its `src/adapters/real/` too)
  and takes no `lint-exceptions.mjs` (the preset refuses one). A tool config at its root (`vitest.config.ts`) may read
  `process.env`. What it loads is judged where it lands: another workspace package passes; anywhere in an app, the
  workspace root's own files, its own `dist/` or `coverage/`, another package's `coverage/` or tool config, and an
  `@/` its tsconfig does not map are refused. Its own vendors go in its
  `package.json`'s `sssb.vendors`, as an app's do.
- `sssb check-fences --packages` holds every workspace package that is not an app or inside one to that preset,
  through the config that lints it, and `sssb ci lint-typecheck-unit` runs it after each app's check. In a workspace
  with no packages of its own it passes, saying so. A member no fence should hold (a documentation site no app imports)
  is named with its reason in the root `package.json`, `"sssb": { "unfencedPackages": { "apps/docs": "..." } }`: the
  check leaves it out, and `sssb/no-unfenced-import` refuses to load it. An app that takes `@sssb/kit` and has a
  `src/app-config` but is missing from the root's `sssb.apps` fails the check, since nothing else checks its fences.
- A new workspace's root `eslint.config.mjs` composes the preset over `packages/*`, its root `package.json` takes
  `@sssb/eslint-plugin`, and its `check:fences` runs `sssb check-fences --packages` too.

**To adopt.** If your workspace has packages beside its apps, SSSB's reusable workflow fails `lint-typecheck-unit` on
this release until your root config fences them. Add the plugin to the root's devDependencies, at the version your apps
take (every `@sssb` package shares one version, so `<version>` is your apps' `@sssb/kit`'s):

```sh
pnpm add -D -w @sssb/eslint-plugin@<version>
```

Then compose the preset in the root's `eslint.config.mjs`, over each directory that holds packages, and put your own
blocks after it (`sssb check-fences --packages` fails one that switches a fence off):

```js
import { join } from 'node:path'
import sssb from '@sssb/eslint-plugin'

export default [
    // ...your root's own configs (ignores, recommended sets)
    ...(await sssb.configs.package({ root: join(import.meta.dirname, 'packages/*') })),
    // ...your own blocks for packages/*
]
```

Add `&& sssb check-fences --packages` to the root's `check:fences` script, so `pnpm verify` runs what CI runs. Then
run `pnpm lint` and `pnpm exec sssb check-fences --packages`: a package that reads `process.env`, takes the raw db
handle or imports a vendor SDK moves that code into an app (behind the app's own adapter, or named in its
`lint-exceptions.mjs`), and hands the package the value instead. A member that is not a package of shared code (a
documentation site, a scripts package no app imports) goes in `sssb.unfencedPackages` with its reason. A workspace with no packages beside its apps needs
none of this to stay green, and the root config is still the place a package added later is fenced.

**Now deletable.** A hand-written `no-restricted-imports` or `no-restricted-syntax` block over `packages/*` in the
root config that copied SSSB's bans for a shared package.
