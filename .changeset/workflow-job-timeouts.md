---
'@sssb/create': patch
---

### The generated `workspace-checks` job times out after 20 minutes

**Kind.** scaffold

**Action.** optional

**What changed.** A CI job with no `timeout-minutes` runs until GitHub's default of six hours, so a hung step (a cache
restore that never returns, an install that stalls) held the runner and the pull request's checks that long. The
generated workflow's `workspace-checks` job now sets `timeout-minutes: 20`, as its `secret-scan` job already set 30. Its
`sssb` job calls SSSB's reusable workflow, whose own jobs each carry a timeout.

**To adopt.** In `.github/workflows/checks.yml`, under the `workspace-checks` job's `runs-on`, add:

```yaml
timeout-minutes: 20
```

and give any job of your own a timeout of its own. SSSB's own workflows now set one on every job.

**Now deletable.** Nothing.
