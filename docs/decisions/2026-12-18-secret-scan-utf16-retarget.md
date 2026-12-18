# The secret scan reads text stored as UTF-16, and a pull request from the default branch

2026-12-18 · `fix/secret-scan-utf16-retarget` · safeinsights/sssb#902

safeinsights/sssb#902's next items, as the maintainer chose them on 2026-12-18: "Do UTF-16 and retarget next; document
the limits; accept the range script; trial the second pass."

- **UTF-16 (and UTF-32): read, not refused.** The brief named failing the job on an added blob with a byte-order mark
  or alternating NULs. That fails the push-to-main scan, which reads the whole history, for good once a legitimate
  UTF-16 file was ever committed (as the octopus refusal would have, on #914). So `sssb check-gitleaks <gitleaks>
--range <range>` (`packages/tools/src/gitleaks-utf16.js`) reads the diff the scan itself reads (the same log options
  over the same range), takes every added line that holds a NUL, pulls out each run of printable ASCII characters
  encoded as UTF-16 or UTF-32 (at least 8 of them on a line that is mostly binary) (either byte order, every alignment, as `strings -el` does), and runs one
  `gitleaks dir --ignore-gitleaks-allow` over them, one file per commit and path, with the workspace's config. A finding
  fails the job, naming the file and commit, never the value. A secret is ASCII, so stored wide it always holds a NUL,
  wherever it sits in the file and whatever `.gitattributes` says. A UTF-16 canary, made up for each run, goes through
  the same extraction and the same gitleaks run and must be reported, so CI sees the pass work in every run although
  SSSB's history holds no wide text. The first version decoded only the blobs git counts as binary and guessed the
  encoding from the first 1 KB; the Opus and Fable reviews got a secret past it seven ways (a `gitleaks:allow` comment,
  a `diff` attribute, a long CJK prefix, Cyrillic text without a byte-order mark, UTF-32, one blob also committed at a
  skipped path, and a file name holding `\x01`), each now a case in `tests/tooling/gitleaks-allowlist.test.ts`. A second Fable review then got four more past how `gitleaks dir` reads the scratch files, each now a case too: a
  first run that reads as a file type (`MZ`, `%PDF`), which makes it skip the file (every scratch file now opens with
  plain text longer than the 512 bytes it sniffs); a secret across the 100 KB at which it cuts a file (each scratch
  file is now under 90 KB, a longer run cut with an overlap); a decoy END line, which deduplicating runs across lines
  removed from a key (runs now keep their order); and a key wrapped in short lines, which the 8-character minimum
  dropped (a line that is mostly wide text now keeps every run). The whole diff is still read into memory before it is
  parsed (221 MB for SSSB's history), which a much larger history would outgrow; that is on safeinsights/sssb#902. SSSB's
  whole history takes the pass about 18 s. The range reaches the check through `$GITHUB_ENV` (`SCAN_RANGE`, which the
  range script prints as one token); `--range` takes only `HEAD` or `<commit id>..<commit id>`, so it can never carry a
  git option.
- **Retarget: the range is measured from the default branch.** A pull request's range was `base.sha..head.sha`.
  Opened into a branch that holds a secret (a collaborator's own) and retargeted at the default branch later, it runs
  no new scan (`on: pull_request` has no `edited` type), so the secret was never read before merging. The range script
  now prints `<default branch tip>..<head>` for every pull request, the tip read from the clone's
  `refs/remotes/origin/<DEFAULT_BRANCH>` (`github.event.repository.default_branch`, a full-depth checkout fetches every
  branch), so the first run already reads everything the default branch lacks. Rejected: adding `edited` to the
  trigger (every title or body edit would rerun the whole checks workflow). The cost: a pull request into an `int-*` branch now
  reads that branch's commits not yet on `main` too, again on every run; SSSB's history scans in about 24 s whole, so
  that is seconds.
- **Limits written down, not closed**: a compressed file (gzip; a stored zip or tar is read), and a value in a file
  name, a commit message or an author, which gitleaks does not read (`docs/adopting-reference.md`).
- **The range script stays a file: accepted** by the maintainer on 2026-12-18, as the previous entry argued (the
  workflow and the script both come from the pull request's head, so review of `.github/` is the guard).
