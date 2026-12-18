# A merge's first-parent diff assembled a key-shaped hunk no commit had: allowlisted by value, fixture rebuilt

2026-12-18 · `fix/secret-scan-pem-fixture` · safeinsights/sssb#902

After #935 merged, `int-p2-followups` failed `secret-scan`, and so did every pull request into it, whose range is
`main..head`. gitleaks' `private-key` matched 23 lines of `tests/tooling/gitleaks-allowlist.test.ts`: from the PEM
fixture template's `-----BEGIN RSA PRIVATE KEY-----` to the `-----END RSA PRIVATE KEY-----` of the decoy line below it.
The match is in #935's merge commit (7c537774) only. Read against its first parent (`--diff-merges=first-parent`, #914),
the merge shows the whole file as one hunk. The branch's own commits added those lines in separate hunks, and none of
them matched. A merge can assemble a secret-shaped span out of lines no single commit held together. The scan is right
to read it, since what lands on the base is the merged file.

- **The value is allowlisted, by value and rule.** The scan reads history, which keeps the merge, so the history needs an
  entry: `private-key` and the exact 23-line value, anchored. Two changes to `sssb check-gitleaks`'s shape make that
  expressible, and each still names one literal:
    - an anchored regex may write a line break as `\n`;
    - a case's `allowed` may span lines, and may be given as a list of strings joined in order.

    A near-miss of a value that spans lines changes its middle line. Its first and last lines are the rule's markers,
    which a change there would break rather than vary.

- **The cases file stores the value cut between `-----` and `BEGIN`/`END`.** Written whole in JSON, the cases file is
  itself a match. gitleaks decodes `-` escapes before matching, so escaping the dashes did not help. A list of parts
  is never rejoined by a decoder.
- **The probe now passes `--ignore-gitleaks-allow`, as the scan does.** The 23 lines include the test's own
  `// gitleaks:allow` fixture line. The probe's `gitleaks dir` honoured that comment and skipped the near-miss, though
  CI's scan ignores it. A case whose value holds such a comment would otherwise always fail its near-miss.
- **The fixture builds its markers from parts** (`marker('BEGIN')`, `marker('END')`), so no later diff of the file,
  whether a branch's sync merge or the base's merge into `main`, shows the markers whole.
- **Checked:** the workflow's own line over `origin/main..HEAD` reports no leaks, and so does the range of #939's head.
  Before this change it reported the one finding.
