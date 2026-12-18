---
'@sssb/create': minor
'@sssb/tools': minor
---

### The secret scan proves its allowlist: `sssb check-gitleaks`

**Kind.** scaffold

**Action.** optional

**What changed.** A scan that reports "no leaks found" cannot tell a narrow allowlist from a hole: under gitleaks
8.30.1 an entry with `paths` skips every finding in those files, and a `[[rules]]` table, `disabledRules` or a
committed `.gitleaksignore` skips findings past `.gitleaks.toml` without a word. `@sssb/tools` now ships
`sssb check-gitleaks <gitleaks binary>`. It fails a `.gitleaks.toml` that holds anything but `[extend]` with
`useDefault = true` and entries of `targetRules` and anchored `regexes` alone. It fails a `.gitleaksignore` at the
workspace's root. Then it plants findings for gitleaks to read back. A canary made up for each run must be reported.
For each allowlisted value, the value must be skipped and a near-miss of it reported, in the file it came from. Each
pair of a rule and a value needs a case in `.gitleaks-probe.json`, the file and a line like the one flagged, with
`{value}` where it stands. A workspace with no entries needs no file. `--no-scan` checks the shapes alone, for a
machine with no gitleaks. A generated workspace's `secret-scan` job runs it after the scan.

**To adopt.** In `.github/workflows/checks.yml`, add these steps to the end of the `secret-scan` job, after the
gitleaks step, with the same pinned `pnpm/action-setup` and `actions/setup-node` your `workspace-checks` job uses. The
install must run none of the repository's code (`--ignore-scripts --ignore-pnpmfile`): a lifecycle script could
rewrite `.gitleaks.toml` after the scan read it and before the check does.

```yaml
- uses: pnpm/action-setup@<the pin your workspace-checks job uses>
- uses: actions/setup-node@<the pin your workspace-checks job uses>
  with:
      node-version-file: .nvmrc
      cache: pnpm
- run: pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile
- name: gitleaks allowlist check
  run: pnpm exec sssb check-gitleaks ./gitleaks
```

Then run `pnpm exec sssb check-gitleaks --no-scan` (or with a gitleaks 8.30.1 binary) and fix what it names. Rewrite
an entry with `paths` as the earlier `gitleaks:allow` release note shows. For each entry, add a case to
`.gitleaks-probe.json`:

```json
{
    "cases": [
        {
            "file": "src/x.test.ts",
            "rule": "generic-api-key",
            "allowed": "the-whole-flagged-value",
            "line": "const token = '{value}'"
        }
    ]
}
```

Move a `.gitleaksignore` fingerprint's value into `.gitleaks.toml` as an entry with its case, and delete the file.

**Now deletable.** A hand-written script or test that checks `.gitleaks.toml` for `paths` entries, or plants a value
to see whether gitleaks still reports it.
