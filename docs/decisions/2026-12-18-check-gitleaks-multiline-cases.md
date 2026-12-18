# `sssb check-gitleaks` proves a value that spans lines, and checks its own cases file

2026-12-18 · `fix/check-gitleaks-multiline-cases` · safeinsights/sssb#943

An app upgrading to 0.32.0 could not keep its `secret-scan` check. `private-key` matches from one key header to the
next across lines, and its catalog names the header in a help text and starts a placeholder with it a few lines later.
#940 and #941 had already made such a value expressible: `\n` in an anchored literal, a case's `allowed` spanning lines
or given as a list of parts, a middle-line near-miss for a value of three lines or more, and the probe ignoring
`gitleaks:allow`. This entry covers what was left, point by point.

- **Escapes.** An anchored literal also reads `\r` and `\t`, so a value from a file with CRLF line ends or a tab is
  still one literal.
- **A case's `line`** may span lines, hold tabs, and be a list of parts, as `allowed` may. Neither field is ever printed;
  `file` and `rule`, which are, still refuse every control character.
- **The near-miss.** A change to the rule's own text (the `Y` of `KEY-----`, the last letter of a two-line value) makes a
  near-miss the rule cannot match, which proves nothing, and the check called that an allowlist that skips too much.
  The probe now tries candidates in order: `nearMiss`'s, then the value with its last, middle and first letter or
  digit changed, then each line's last. It plants the first that the case's rule reports with no allowlist at all.
  When none is reported, the check fails and says the case proves nothing and what its `line` needs. The issue's other
  proposed way, refusing a near-miss that stops meeting the rule, is that final failure, reached only when no
  candidate works.
- **The cases file is checked as committed** (`casesFileProblems`): the check scans it at its path with the workspace's
  config, and a finding fails it, naming the remedy (cut the value or line between `-----` and `BEGIN`). The issue
  offered a path entry for the file instead. That is the one shape the check refuses everywhere else, and it would
  skip whatever else a later edit put in the file. Splitting keeps the file read.
- **Done when, as a test** (`tests/tooling/gitleaks-allowlist.test.ts`, "a value that spans lines"): a workspace
  commits a catalog with that shape, its entry, and its split case. `sssb check-gitleaks --range HEAD` passes, and so
  does the scan of the whole history, for a value of five lines and for one of two, whose plain near-miss breaks the
  rule. A cases file holding the value whole fails, naming the remedy. Each was seen red: with only `nearMiss`'s
  candidate the two-line case fails, and without the cases-file scan the whole-value case passes.
