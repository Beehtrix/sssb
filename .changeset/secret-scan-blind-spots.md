---
'@sssb/create': patch
---

### The secret scan reads files marked `-diff`, renamed files, and merge commits

**Kind.** scaffold

**Action.** optional

**What changed.** gitleaks reads `git log -p`, which showed a file that `.gitattributes` marks `-diff` (or `binary`) as
"Binary files differ", showed a rename as no content, and showed a merge commit's changes not at all. A pull request
could add a secret in such a file, rename one into source from a path gitleaks skips (a lockfile), add one while
resolving a merge, or let a merge move one out of such a path, and the `secret-scan` job passed it with "no leaks
found", on the pull request and again on `main`. The generated `secret-scan` step now passes git
`--text --no-textconv --no-ext-diff --no-renames --diff-merges=first-parent` ahead of the range: every changed file's
bytes are read as lines, a rename is read as a delete and an add, and each merge is read against its first parent. A
secret stored in a file as UTF-16 or compressed (gzip, zip) is still not readable text to the scan, so it is still
not found. The job also gets a
30-minute `timeout-minutes`, since `--text` reads a large binary file slowly.

**To adopt.** In `.github/workflows/checks.yml`, change the `./gitleaks git` line of the `secret-scan` step to:

```sh
./gitleaks git --ignore-gitleaks-allow --redact --config .gitleaks.toml --log-opts="--text --no-textconv --no-ext-diff --no-renames --diff-merges=first-parent ${range:?}"
```

and add `timeout-minutes: 30` to the job. The next push to `main` rescans its whole history with the new options. A
finding there is a secret the scan could not see before: rotate it. A value that is not a credential (a binary file's
bytes that happen to match a rule) is allowlisted like any other, with its case in `.gitleaks-probe.json`.

**Now deletable.** Nothing.
