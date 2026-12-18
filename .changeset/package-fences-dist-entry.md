---
'@sssb/eslint-plugin': minor
'@sssb/tools': minor
'@sssb/kit': minor
---

### `sssb check-fences --packages` fails a package that ships only built code, and says how to fence a member

**Kind.** seam

**Action.** required

**What changed.** The package preset lints a workspace package's files but its root's `dist/` and `coverage/` (build
output), so code in a package's `dist/` that an app loads (by its `main`, its `exports` or a path under its name) was
read by no fence. `checkPackageFences`, and so `sssb check-fences --package` and `--packages`, now fail a package whose
`dist/` or `coverage/` holds code that git tracks (a committed build), or code that no source of its own the fences
read could have built, or is a symbolic link. A `dist/` built, out of git, from source the preset fences still passes.
Where git cannot say what it tracks (other than outside a repository), the check fails rather than pass a committed
build unseen. When no fence holds anywhere in a member (one outside the root's
`configs.package` glob, `tools/scripts` say), `--packages` now prints one line naming the block to add, with the
member's own directory as its `root`, or `sssb.unfencedPackages` if no app imports it, in place of a line for every
file and fence. `checkFences` and `checkPackageFences` also return `unfenced` and `notComposed`.

**To adopt.** Run `pnpm exec sssb check-fences --packages`. For a package it fails on its `dist/`: commit the package's
source, build `dist/` from it, and keep `dist/` out of git (`.gitignore`); or, if no app imports the package, name it
in the root `package.json`'s `sssb.unfencedPackages` with that reason. For a member it names as unfenced: add the block it prints
to the root's `eslint.config.mjs`.

**Now deletable.** A root `configs.package` glob written to catch a member the check could not name.
