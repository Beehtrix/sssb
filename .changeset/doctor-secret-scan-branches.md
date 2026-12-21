---
'@sssb/tools': patch
---

### `sssb doctor` reports a secret scan whose `PUSH_BRANCHES` is not its push trigger

**Kind.** operator

**Action.** optional

**What changed.** The secret scan's `PUSH_BRANCHES` is a hand-kept copy of the workflow's `on.push.branches`, and a
branch named only in the copy goes unscanned on push while every pull request passes. `sssb doctor` now reads the
workflows under `.github/workflows` and reports, without failing, the two differing, or that it could not compare
them. `@sssb/tools` takes `yaml` as a dependency to read them.

**To adopt.** Run `pnpm exec sssb doctor`. If it reports the lists, make `on.push.branches` and `PUSH_BRANCHES` name the
same branches.
