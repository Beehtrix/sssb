---
'@sssb/kit': patch
'@sssb/create': patch
---

### The app guide and the commands say what an agent trial tripped on

**Kind.** none

**Action.** none

**What changed.** The jobs topic and `/sssb:new-job` show how a handler gets its team's slug
(`orgIdentityForId`, from `@sssb/kit/db/org-lookup`) and the person who asked (carried in the job's payload): a job's
context has neither. The guide says the API index path is relative to the app's directory, that a subject's `orgId` is the
same token as the org passed to `authorize`, and where an operator team goes. `/sssb:new-slice` no longer offers a role
check, `/sssb:new-job` says a result key needs storage, `/sssb:new-notification-kind` names `makeNotifyDeps()`, and a new
workspace's `CLAUDE.md` says where the commands' files are without the plugin. The Simulator and simulated mode are now
the guide's `simulator` topic, leaving `tests-and-dev-loop` to tests and the dev loop: `sssb guide` copies the new file
when you refresh.
