# The secret scan reads the paths gitleaks' defaults skip, with a second pass on vendored rules

2026-12-18 · `feat/gitleaks-defaults-free-pass` · safeinsights/sssb#902

The scan's config extends gitleaks' default rules (`useDefault = true`), and they bring a global path allowlist: every
file under `node_modules/` at any depth, every lockfile (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `go.sum`,
`poetry.lock`), images, fonts, `.pdf`, `.bin`, `.gem`, and any path holding `gitleaks.toml` or
`verification-metadata.xml`, several of the patterns unanchored. A secret committed there passed the scan, and the
shape `sssb check-gitleaks` holds a config to cannot turn the list off. The trial (numbers on #902) read SSSB's whole
history without the list: no finding, about 11% longer. The maintainer chose to ship it on 2026-12-18 ("Ship it").

- **gitleaks' default config is vendored into `@sssb/tools`**, as `packages/tools/src/defaults.gitleaks.toml`, minus
  its global `paths` list. Its global `regexes` and `stopwords` and every rule's own allowlist are kept, and its
  `[allowlist]` becomes `[[allowlists]]`, which gitleaks needs beside a workspace's entries. gitleaks is MIT-licensed:
  its notice and copyright head the file, as the licence asks of a copy. The licence scan reads installed packages, not
  vendored text, so `.github/licence-policy.json` needs no entry.
- **Written from the binary, never by hand**: `scripts/gitleaks-defaults.mjs <gitleaks>` reads the default config gitleaks
  compiles into itself, so the binary the workflow already digest-checks is the source and nothing is downloaded. The
  file's header names the version. `tests/tooling/gitleaks-defaults.test.ts` fails a header that names another version
  than `checks.yml` pins, and, where that binary is on the PATH, a file that differs from what the script writes from
  it. When the pin moves, rerun the script.
- **The second pass is `sssb check-gitleaks --range`'s**, which both workflows already run. It runs the same
  `gitleaks git` with the same log options over the same range, with the vendored rules, then the workspace's own
  `[[allowlists]]` entries (its `[extend]` dropped), and one entry of its own: the root `.gitleaks.toml`, exactly
  (`^\.gitleaks\.toml$`). That file's regexes are the values it allows, written out, which `private-key` matched
  again in SSSB's history (#940's entry). The default list skipped that file, and any path holding `gitleaks.toml`, so
  nothing the scan read before goes unread now. A finding fails the job, naming the rule, file and commit, never the
  value.
- **Its canary** is a value made up for each run, planted in one path of each kind the default list skips
  (`pnpm-lock.yaml`, `node_modules/pkg/index.js`, `logo.png`, `go.sum`, `data.bin`), each of which the config must
  report. A config that still skips any of them fails the pass: a vendored file that kept the list, a list appended at
  its end, or an `[extend]` that came back. The Fable review's appended list, which the static check of the global
  tables missed, is a test case now, and SSSB's `secret-scan` job runs `scripts/gitleaks-defaults.mjs ./gitleaks
--check` after the probe, so the shipped rules are held to the very binary CI runs, Linux's, not only where a test
  finds one on the PATH.
- **Limits, unchanged by this pass:** a value in a comment or a `description` of the root `.gitleaks.toml` (which both
  passes skip, and the shape check allows), a value gitleaks' global `regexes` or `stopwords` exclude (one of them,
  `(?i)^true|false|null$`, is unanchored, so a value holding `null` is excluded), and paths a rule's own allowlist
  names. On safeinsights/sssb#902.
- **The wide-text pass reads under the same config**, so text stored as UTF-16 in a skipped path is read too.
- **The generated workspace needs no workflow change.** Its `secret-scan` job already runs `check-gitleaks --range`
  from the `@sssb/tools` it fetches, so it takes the pass with the release that ships it, and the vendored rules move
  with that release. A workspace that pins a newer gitleaks than its `@sssb/tools` was built for scans with the older
  rules in this pass, and with its own binary's in the first.
- **The file is named `defaults.gitleaks.toml`**, so the first scan skips it by gitleaks' own pattern (`gitleaks\.toml`).
  Some rules' patterns are matched by the rules themselves: `aws-amazon-bedrock-api-key-short-lived` is a fixed key
  prefix, so its regex line is a finding. Allowlisting that value would allowlist every real short-lived Bedrock key,
  since the rule reports exactly the prefix. The second pass reads the file where it is committed (SSSB's own
  checkout), and drops a finding there only when what it matched is text of the shipped file, which CI holds byte for
  byte to what the pinned binary embeds (`--check`). A first version skipped the file's path outright; the second Fable
  review got a value past it by adding it there and removing it in the next commit (the tip, which `--check` reads, was
  unchanged), and in a workspace that commits a copy under `node_modules/`. Both are read now. To compare, that run keeps
  the values in its report (no `--redact`), which is deleted with the scratch directory; none is printed. In a workspace
  the file sits outside the checkout, under the runner's temp directory, so nothing is dropped.
- `@sssb/tools` now ships one data file more; `toolsShippedFileProblems` names it.
