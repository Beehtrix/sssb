---
'@sssb/kit': patch
---

### The guide says where simulated mode differs from a deployment

**Kind.** none

**Action.** none

**What changed.** The app guide's `tests-and-dev-loop` topic has a table, "Where simulated mode differs", of what the fakes do differently from a deployment (jobs that finish inline and are never swept, a recipient's locale and zone read only in dev, a session that sign-out does not revoke, device-login rates that do not apply, a model that ignores `maxTokens`, storage keys that are file paths, races that cannot show), and the jobs, notifications, data, callers-and-tokens, teams-and-audit and vendors-and-environment topics each carry the line for their part. The core's topic table names it. The demo's token twin's cap on listed ended tokens is now held equal to the server's by the twin's test, as its other mirrored numbers are.
