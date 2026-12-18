---
'@sssb/kit': patch
'@sssb/tools': patch
'@sssb/eslint-plugin': patch
'@sssb/cdk': patch
'@sssb/create': patch
---

### An API index of `@sssb/kit`, and a README in each package

**Kind.** none

**Action.** none

**What changed.** `@sssb/kit` ships `dist/api-index.md`, generated from its `exports` map and JSDoc when it is packed: every published
subpath with the names it exports and the first sentence of each one's comment, so an agent reads one file instead of
grepping the sources. The app guide names it. Each `@sssb/*` package now carries a short README saying what it is and
where the guide, the index and SSSB's docs are. Run `pnpm exec sssb guide` after upgrading to refresh your copy of the
guide.
