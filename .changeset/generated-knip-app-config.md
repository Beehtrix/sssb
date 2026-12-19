---
'@sssb/create': patch
---

### The generated `knip.json` no longer ignores `@sssb/app-config`

**Kind.** scaffold

**Action.** optional

**What changed.** Since v0.33.0 the starter's `src/demo-static/theme-functions.test.tsx` imports the seam, so knip
sees `@sssb/app-config` used in the app, and `pnpm knip` in a generated workspace prints `Configuration hints (1)`
asking you to remove it from the app's `ignoreDependencies` in `knip.json`. A workspace generated from this release
does not carry the entry.

**To adopt.** In a workspace whose app has that test (generated from v0.33.0 or later), delete `"@sssb/app-config"`
from `apps/<app>`'s `ignoreDependencies` in the root `knip.json`, keeping `@vitejs/plugin-react` and
`vite-plugin-singlefile`. Nothing fails until you do: knip exits 0 with the hint. A workspace generated earlier keeps
the entry, since nothing in its app imports the seam.

**Now deletable.** The `@sssb/app-config` entry in an app's `ignoreDependencies` in `knip.json`.
