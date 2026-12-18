---
'@sssb/tools': minor
'@sssb/create': minor
---

### The secret scan reads the paths gitleaks' default rules skip

**Kind.** scaffold

**Action.** optional

**What changed.** Your `.gitleaks.toml` extends gitleaks' default rules, which skip every file under `node_modules/`,
every lockfile (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `go.sum`), images, fonts, `.pdf` and `.bin`
files, and more, so a secret committed there passed the scan. `sssb check-gitleaks --range` now reads the range a second
time with the same rules, shipped in `@sssb/tools` without that path list, and your own allowlist entries. A secret
there fails the job. Its canary, a value in `pnpm-lock.yaml`, must be reported in every run. Text stored as UTF-16 is
now read under the same rules too.

**To adopt.** Nothing, if your `secret-scan` job already runs `check-gitleaks ... --range "$SCAN_RANGE"` (this
release's note on the secret scan reading UTF-16 text): it fetches this `@sssb/tools` and takes the pass. A finding on its first run is a secret the scan
could not see before: rotate it. A value that is not a credential is allowlisted like any other, with its case.

**Now deletable.** Nothing.
