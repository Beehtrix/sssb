---
'@sssb/create': minor
'@sssb/tools': minor
---

### The secret scan reads text stored as UTF-16, and a pull request from the default branch

**Kind.** scaffold

**Action.** optional

**What changed.** Two ways a secret still reached the default branch with the `secret-scan` job green.

- **Text stored as UTF-16 (or UTF-32).** gitleaks reads `git log -p --text`, where such text shows a NUL between its
  characters, so no rule matches a secret in it, with a byte-order mark or without. `sssb check-gitleaks <gitleaks>
--range <range>` now reads the same diff, pulls the wide text out of every added line, and runs gitleaks over it with
  your config: a secret fails the job, and wide text with none passes. A canary planted the same way must be reported in
  every run.
- **A retargeted pull request.** The range was the pull request's `base..head`. A pull request opened into another
  branch (one that already holds a secret) and retargeted at the default branch later runs no new scan, so the
  secret was never read. `.github/scripts/secret-scan-range.sh` now reads a pull request from the default branch's
  tip, `<default branch>..<head>`, whatever its base.

**To adopt.**

1. Copy `.github/scripts/secret-scan-range.sh` from SSSB at this release over yours.
2. In the `secret-scan` job of `.github/workflows/checks.yml`, in the gitleaks step's `env`, replace `BASE_SHA` with:

    ```yaml
    DEFAULT_BRANCH: ${{ github.event.repository.default_branch }}
    ```

3. Under `range=$(bash .github/scripts/secret-scan-range.sh)`, add:

    ```sh
    echo "SCAN_RANGE=${range}" >> "$GITHUB_ENV"
    ```

4. In the allowlist check step, end the `check-gitleaks` line with `--range "$SCAN_RANGE"`:

    ```sh
    node "$RUNNER_TEMP/package/bin/sssb.js" check-gitleaks ./gitleaks --root "$GITHUB_WORKSPACE" --range "$SCAN_RANGE"
    ```

A pull request into a branch other than the default is now read against the default branch, so it reads more commits
than before: those its base holds that the default branch does not.

**Now deletable.** Nothing.
