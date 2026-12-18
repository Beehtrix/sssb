---
'@sssb/tools': patch
---

### `sssb check-gitleaks` takes a value that spans lines, and probes as the scan reads

**Kind.** scaffold

**Action.** optional

**What changed.** A rule that matches across lines (`private-key`) can flag a span that is no credential, such as test
source between two key markers that a merge commit's diff showed together. It can now be allowlisted by value:

- an anchored regex in `.gitleaks.toml` may write a line break as `\n`;
- a case's `allowed` in `.gitleaks-probe.json` may span lines, and may be a list of strings joined in order (cut the
  value between `-----` and `BEGIN`, so the cases file is not itself a match);
- the near-miss of such a value changes its middle line.

The probe's `gitleaks dir` runs now also pass `--ignore-gitleaks-allow`, as the `secret-scan` step does. A planted
line's `gitleaks:allow` comment no longer skips its near-miss.

**To adopt.** Nothing, unless your history holds such a span: then add the entry and its case as above.

**Now deletable.** Nothing.
