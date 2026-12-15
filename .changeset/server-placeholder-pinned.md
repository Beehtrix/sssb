---
'@sssb/cdk': patch
---

### A stack deploy leaves the server's live code alone unless the release says otherwise

**Kind.** operator

**Action.** optional

**What changed.** `SssbApp` creates the server function with a placeholder that the deploy pipeline replaces with
the app's build. A `cdk deploy` puts that placeholder back on the live function whenever the template's `Server`
`Code` changes, and every request then fails until the pipeline ships the code again. SSSB now pins the placeholder's
fingerprint, which is that `Code`'s S3 key, in a release snapshot. A release that changes it says so as an operator
action that is required. It last changed in 0.3.0, and this release leaves it unchanged.

**To adopt.** Run `cdk diff` before each stack deploy. If it lists a change to the `Server` function's `Code` (your own
override, another bootstrap qualifier, or an `aws-cdk-lib` upgrade that fingerprints assets differently), build and
upload the app's zip first, deploy the stack, then run the Migrator and update the function's code at once. SSSB's
deploy runbook (`docs/runbooks/deploy.md`) gives the order.
