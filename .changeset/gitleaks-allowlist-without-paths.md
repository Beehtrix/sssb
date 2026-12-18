---
'@sssb/create': patch
---

### A gitleaks allowlist entry names the value and the rule, never a path, and `gitleaks:allow` skips nothing

**Kind.** scaffold

**Action.** optional

**What changed.** Under gitleaks 8.30.1, the version the generated `secret-scan` job pins, an `[[allowlists]]` entry
that sets `paths` skips every finding in those files, whatever its `regexes` say, with `condition = "AND"` or without
it. The generated `.gitleaks.toml`'s comment advised exactly that shape (one file AND one string); it now shows an
entry scoped to the one value it allows and the rule that flags it. An earlier release's notes also asked a workspace
forked from keel to keep such an entry for keel's `webhook.test.ts`: that entry skips every secret in that file's
history. The generated `secret-scan` step also passes `--ignore-gitleaks-allow`, so a `gitleaks:allow` comment on a
line no longer skips its finding: a value is allowed only in `.gitleaks.toml`.

**To adopt.** Rewrite each entry of your `.gitleaks.toml` that sets `paths` (with or without `condition = "AND"` and
`regexTarget`) as `targetRules` and `regexes` alone, each regex anchored to the whole flagged value. Run
`gitleaks git --report-format json --report-path report.json` without the entry to read the rule (`RuleID`) and the
value (`Secret`) it must allow. For keel's webhook fixture:

```toml
[[allowlists]]
description = "keel's webhook.test.ts WEBHOOK_SECRET fixture, in history only"
targetRules = ["generic-api-key"]
regexes = ['''^env-secret-abcdef0123456789$''']
```

To check an entry, put a value one character away from the allowed one on the same line of the same file, and run
`gitleaks dir` over it: gitleaks must report it.

Add `--ignore-gitleaks-allow` to the `./gitleaks git` line of your `checks.yml`'s `secret-scan` step. If a line of
yours relies on a `gitleaks:allow` comment, allowlist its value first.

**Now deletable.** An allowlist entry's `paths`, `condition = "AND"` and `regexTarget = "line"`, written to scope an
entry to one file and one string; a `gitleaks:allow` comment.
