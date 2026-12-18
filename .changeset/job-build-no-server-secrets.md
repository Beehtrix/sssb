---
'@sssb/kit': patch
---

### A CodeBuild job build boots without the erasure log's key and `WEBHOOK_SECRET`

**Kind.** operator

**Action.** optional

**What changed.** Where jobs run on CodeBuild (`JOBS_RUNNER` unset or `codebuild`), a process whose environment
carries `JOB_COMPLETION_TOKEN`, the token the runner hands every build it starts, is a job build, and SSSB's real
registry now boots there without the server's own secrets: the erasure log's key (`ERASURE_LOG_KEY` or
`ERASURE_LOG_KEY_SECRET_ARN`) and `WEBHOOK_SECRET`. A job handler never reads or writes the erasure log (only the
server's scheduled tick and routes do), and a build starts no build. The server, which never holds a token, still needs
both at boot. In a build, reaching the log fails with an error that says why, and submitting a job does too, marking
the job's row refused, as a build CodeBuild refuses is. This corrects the advice in the release that introduced the erasure log, which said a CodeBuild
runner booting the registry needs the key too.

**To adopt.** If your CodeBuild build project was given the erasure log's key or the right to read its secret, or
`WEBHOOK_SECRET`, take them away: the build needs neither (it reports its end with its own `JOB_COMPLETION_TOKEN`,
which the runner hands it), and `@sssb/tools`' deployment check (`secretGrantProblems` from
`@sssb/tools/assembly-checks`, run over your synthesized template) refuses a stack whose build project's role may read
the key. Nothing else changes for the server.

**Now deletable.** A grant of the erasure log's secret, or the key itself, on a job runner's build project, kept only so
the registry would boot there.
