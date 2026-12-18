---
'@sssb/cdk': minor
'@sssb/create': minor
---

### A stack deploy no longer puts the server's placeholder back over its live code

**Kind.** operator

**Action.** required

**What changed.** `SssbApp` deploys the server with a placeholder that the deploy pipeline replaces with the app's
build. Its S3 key was the placeholder's content fingerprint, so a release that changed a byte of it made the next
`cdk deploy` put it back on the live function, and every request failed until the pipeline shipped the code again. The
key is now fixed (a custom asset hash), so the placeholder's bytes no longer move it, and SSSB pins it in a release
snapshot.

**To adopt.** The key changes once, in this release: on a deployed stack, deploy the stack, then at once update the
server function's code with the zip you last shipped (`aws lambda update-function-code`). Run `cdk diff` before each
later stack deploy; a change to the `Server` function's `Code` (your own override, or another bootstrap qualifier)
needs the same order. SSSB's deploy runbook (`docs/runbooks/deploy.md`) gives it.
