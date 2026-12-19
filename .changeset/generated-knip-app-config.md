---
'@sssb/create': patch
---

### The generated `knip.json` no longer ignores `@sssb/app-config`

**Kind.** scaffold

**Action.** optional

**What changed.** The app's workspace in a generated `knip.json` listed `@sssb/app-config` under `ignoreDependencies`.
The app's own files now import the seam (the starter's `src/demo-static/theme-functions.test.tsx` does), so knip sees
it used and `pnpm knip` printed `Configuration hints (1)` asking you to remove the entry. A workspace generated from
this release does not carry it.

**To adopt.** In a workspace generated before this release, delete `"@sssb/app-config"` from the app's
`ignoreDependencies` in the root `knip.json` (`apps/<app>`), keeping `@vitejs/plugin-react` and
`vite-plugin-singlefile`. Nothing fails until you do; knip only hints.

**Now deletable.** The `@sssb/app-config` entry in an app's `ignoreDependencies` in `knip.json`.
