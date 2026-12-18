---
'@sssb/create': minor
'@sssb/tools': minor
---

### The secret scan proves its allowlist: `sssb check-gitleaks`

**Kind.** scaffold

**Action.** optional

**What changed.** A scan that reports "no leaks found" cannot tell a narrow allowlist from a hole: under gitleaks
8.30.1 an entry with `paths` skips every finding in those files, a `[[rules]]` table or `disabledRules` turns rules
off, and a committed `.gitleaksignore` skips findings whatever `.gitleaks.toml` says, each without a word. `@sssb/tools` now ships
`sssb check-gitleaks <gitleaks binary>`. It fails a `.gitleaks.toml` that holds anything but `[extend]` with
`useDefault = true` and entries of `targetRules` and anchored `regexes` alone. It fails a `.gitleaksignore` at the
workspace's root. Then it plants findings for gitleaks to read back. A canary made up for each run must be reported.
For each allowlisted value, the value must be skipped and a near-miss of it reported, in the file it came from. Each
pair of a rule and a value needs a case in `.gitleaks-probe.json`, the file and a line like the one flagged, with
`{value}` where it stands. A workspace with no entries needs no file. `--no-scan` checks the shapes alone, for a
machine with no gitleaks. A generated workspace's `secret-scan` job runs it after the scan, fetched from the registry rather than installed.

**To adopt.** In `.github/workflows/checks.yml`, add these steps to the end of the `secret-scan` job, after the
gitleaks step, with the pinned `actions/setup-node` your `workspace-checks` job uses. Run no pnpm command after the
scan: an install runs lifecycle scripts, `pnpm exec` installs first, and every pnpm command (setup-node's pnpm cache
included) loads a `.pnpmfile`, any of which a pull request could change to rewrite `.gitleaks.toml` after the scan read
it. The step fetches `@sssb/tools` into the runner's temp directory instead, at the registry version your root
`package.json` names, and runs its command from there:

```yaml
- uses: actions/setup-node@<the pin your workspace-checks job uses>
  with:
      node-version-file: .nvmrc
      package-manager-cache: false
- name: gitleaks allowlist check (sssb check-gitleaks)
  run: |
      spec=$(node -p "JSON.parse(require('node:fs').readFileSync('package.json', 'utf8')).devDependencies?.['@sssb/tools'] ?? ''")
      if ! [[ "$spec" =~ ^[~^]?[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
          echo "package.json's @sssb/tools is not a registry version (^x.y.z, ~x.y.z or x.y.z): $spec" >&2
          exit 1
      fi
      tarball=$(cd "$RUNNER_TEMP" && npm pack "@sssb/tools@$spec" --silent)
      tar -xzf "$RUNNER_TEMP/$tarball" -C "$RUNNER_TEMP"
      node "$RUNNER_TEMP/package/bin/sssb.js" check-gitleaks ./gitleaks --root "$GITHUB_WORKSPACE"
```

Then run `pnpm exec sssb check-gitleaks --no-scan` (or with a gitleaks 8.30.1 binary) and fix what it names. Rewrite
an entry with `paths` as `targetRules` and an anchored `regexes` alone, as the earlier release note "A gitleaks
allowlist entry names the value and the rule, never a path" shows. For each entry, add a case to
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
