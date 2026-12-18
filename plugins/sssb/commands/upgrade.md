---
description: Move the workspace to a new release of SSSB's packages, by its release notes
argument-hint: <the version to move to, e.g. 0.32.0>
---

Upgrade this workspace's SSSB packages to: $ARGUMENTS

SSSB's packages (`@sssb/kit`, `@sssb/tools`, `@sssb/eslint-plugin`, `@sssb/cdk`, `@sssb/create`) are released together,
at one version. Work from the workspace root, on a branch of its own, and commit at each step so the diff shows what
each one changed.

1. **Read the release notes of every release after yours**, oldest first: SSSB's GitHub releases carry them, one per
   version. Each entry says what changed, whether you must act (its
   Action), what to do (To adopt) and what becomes deletable. List the entries whose Action is `required`: they are the
   work. A release's notes open with "Upgrading to this release", the steps below as commands with its version.
2. **Apply first any "Scaffold changes to apply by hand" entry that touches how packages install**, or the install keeps
   the old release.
3. **Move every one of SSSB's packages to the new version together**, in the root's `package.json`, each app's
   `package.json` and each app's `infra/package.json`, then `pnpm install` and commit the lockfile. `pnpm exec sssb
doctor` fails while the packages are out of step.
4. **Refresh the app guide**: `pnpm exec sssb guide` rewrites `.claude/sssb-guide.md` and its topic files beside it.
   Read the diff: it is what the rules your agents follow changed to, and a new rule may ask something of code you
   already have.
5. **Raise the pins**: `pnpm exec sssb pin` moves the CI workflow's pin and the plugin marketplace's to the release's
   commit. Each person then runs `claude plugin marketplace update sssb` and `claude plugin update sssb@sssb --scope
project`, and restarts Claude Code; until then the old commands run.
6. **Apply each entry's To adopt**, in the order the notes give, and delete what its Now deletable names. Then
   `pnpm knip`, which finds what the upgrade left unused.
7. **`pnpm exec sssb doctor`, then `pnpm verify`.** A red that no entry explains is a bug in the release's notes: report
   it in SSSB's repository, with the gate and its message, rather than patching around it.
