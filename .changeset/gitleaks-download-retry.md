---
'@sssb/create': patch
---

### The generated secret scan survives a slow github.com

**Kind.** scaffold

**Action.** optional

**What changed.** The generated `secret-scan` job downloaded the pinned gitleaks binary with a bare `curl`, which waits
five minutes to connect and never retries, so a briefly unreachable github.com failed the job. It now caches the tarball
with `actions/cache` (keyed on the gitleaks version and its sha256), and downloads with a 20 second connect timeout, a
120 second limit and five retries. The sha256 check still gates every run, on a cached tarball as on a downloaded one,
and a cached file that fails it is fetched again. The version and digest are stated once, in the job's `env`
(`GITLEAKS_VERSION`, `GITLEAKS_SHA256`).

**To adopt.** Nothing is required. To take it in a workspace generated earlier, copy the `secret-scan` job's `env`, its
`cache the gitleaks download` step and the new download lines from a freshly generated `.github/workflows/checks.yml`.

**Now deletable.** Nothing.
