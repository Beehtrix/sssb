---
'@sssb/kit': patch
'@sssb/create': patch
---

### The Simulator has an LLM tab: which fixture answered each model call

**Kind.** none

**Action.** none

**What changed.** In an app that has LLM fixtures (`fixtures/llm/<purpose>.json`) or has made a model call in its
simulated world, the Simulator shows an LLM tab (safeinsights/sssb#116). It lists the recent calls, newest first, each
with the fixture file and entry that answered it, whether the entry matched its recorded request or is the purpose's
default, the failure it replays, and its recorded turns, a tool call with the tool's name and input; or the error that
no entry answered. Beneath them it lists every fixture file with its entries, and names `pnpm llm:record` where the
app's `package.json` has that script. The fake llm adapter writes each caught request in `.data/llm-requests/` again
once its lookup has run, with an `answer` field and the way it was called (`call`). An app with no fixture and no call
has no LLM tab. The static demo has no LLM tab.
