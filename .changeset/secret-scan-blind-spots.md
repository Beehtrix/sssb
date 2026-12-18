---
'@sssb/create': patch
---

### The secret scan reads files marked `-diff` and a merge commit's own changes

**Kind.** scaffold

**Action.** optional

**What changed.** gitleaks reads `git log -p`, which showed a file that `.gitattributes` marks `-diff` (or `binary`)
as "Binary files differ", and did not show a merge commit's own changes at all. A pull request could add a secret in
such a file, or add one while resolving a merge, and the `secret-scan` job passed it with "no leaks found", on the pull
request and again on `main`. The generated `secret-scan` step now passes git `--text --no-textconv --no-ext-diff
--diff-merges=remerge` ahead of the range, so every changed line is read, and so is whatever a merge changed beyond
git's own merge of its parents. git skips that for a merge of three or more parents (an octopus), so a second pass
reads those merges alone, against each parent. `git` 2.36 or later is needed, which GitHub's hosted runners have.

**To adopt.** In `.github/workflows/checks.yml`, replace the `./gitleaks git` line of the `secret-scan` step with these
two:

```sh
./gitleaks git --ignore-gitleaks-allow --redact --config .gitleaks.toml --log-opts="--text --no-textconv --no-ext-diff --diff-merges=remerge ${range:?}"
./gitleaks git --ignore-gitleaks-allow --redact --config .gitleaks.toml --log-opts="--text --no-textconv --no-ext-diff --diff-merges=separate --min-parents=3 ${range:?}"
```

The next push to `main` rescans its whole history with the new options. A finding there is a secret the scan could not
see before: rotate it. A value that is not a credential (a binary file's bytes that happen to match a rule) is
allowlisted like any other, with its case in `.gitleaks-probe.json`.

**Now deletable.** Nothing.
