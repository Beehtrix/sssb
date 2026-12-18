---
'@sssb/eslint-plugin': minor
'@sssb/tools': minor
---

### `sssb check-fences --packages` fails a package that ships only built code, and says how to fence a member

**Kind.** seam

**Action.** required

**What changed.** The package preset lints a workspace package's files but its root's `dist/` and `coverage/` (build
output). A package whose `main` or `exports` lands in its `dist/`, and that holds no source of its own the fences read
(a committed build, say), was loaded by an app with no fence over any of it. `checkPackageFences`, and so
`sssb check-fences --package` and `--packages`, now fail such a package, naming each entry. A package built into `dist/`
from source the preset fences still passes. When no fence holds anywhere in a member (one outside the root's
`configs.package` glob, `tools/scripts` say), `--packages` now prints one line naming the block to add, with the
member's own directory as its `root`, or `sssb.unfencedPackages` if no app imports it, in place of a line for every
file and fence. `checkFences` and `checkPackageFences` also return `unfenced` and `notComposed`.

**To adopt.** Run `pnpm exec sssb check-fences --packages`. For a package it fails on its entry: commit the package's
source and build its `dist/` from it (gitignored), or, if no app imports the package, name it in the root
`package.json`'s `sssb.unfencedPackages` with that reason. For a member it names as unfenced: add the block it prints
to the root's `eslint.config.mjs`.

**Now deletable.** A root `configs.package` glob written to catch a member the check could not name.
