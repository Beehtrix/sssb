# Correction: gitleaks ignores `condition = "AND"` for paths only in `gitleaks dir`, not in CI's `gitleaks git`

2026-12-18 · `docs/gitleaks-and-correction` · safeinsights/sssb#817

The decision log's entry "The gitleaks allowlist names values and rules, never paths, and CI probes it" (2026-12-17,
`fix/gitleaks-allowlist`) said that under gitleaks 8.30.1 the three entries pairing `paths` with `regexes` under
`condition = "AND"` skipped every finding in their files, so a real secret pasted into one of them would not be caught.
That holds for `gitleaks dir` only.

- **Upstream, the cause:** `shouldSkipPath` in gitleaks' `sources/common.go` (v8.30.1) skips a file on its path alone,
  ignoring the allowlist's `MatchCondition`. The directory scan applies that filter; the git scan, which CI runs, applied AND correctly (below). Reported as gitleaks/gitleaks#2438, with the fix
  already open as gitleaks/gitleaks#2227.
- **Reproduced here** with the old config (the three AND entries): a commit holding a Stripe-shaped value that is not
  the allowlisted one, in `packages/kit/src/db/audit.test.ts`, is reported by `gitleaks git` ("leaks found: 1") and
  not by `gitleaks dir` ("no leaks found"). The investigation that found the hole, and the allowlist probe, used
  `gitleaks dir`.
- **So CI's secret scan, which runs `gitleaks git`, did catch** a non-allowlisted value in those files. The hole was
  real for a directory scan, and for anyone who reads a config by its `paths`, but not for what CI enforced.
- **The change stands.** Entries scoped to the exact value and rule allow less under either mode, and need no reading
  of `condition` at all. The allowlist probe (now `sssb check-gitleaks`, `packages/tools/src/gitleaks-check.js`)
  plants its near-misses with `gitleaks dir`, where a `paths` entry is the broader allowlist, so its shape check
  refusing `paths` is still what keeps an entry narrow in both modes. Once gitleaks releases the fix, `paths` with
  AND would be honoured by both scans; the shape rule stays, since an exact value is the narrower allowlist either way.
