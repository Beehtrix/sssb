---
'@sssb/kit': minor
'@sssb/tools': minor
'@sssb/create': minor
'@sssb/cdk': minor
---

### The app guide is a short core your agents always load, with topic files they read on demand

**Kind.** scaffold

**Action.** required

**What changed.** SSSB's app guide had grown to about 92 KB, loaded into every agent session and every subagent. It is
now a core of about 10 KB (the rules every change keeps, and a table saying which topic to read before touching what)
and eleven topic files holding the rest, word for word: vendors and environment, jobs, data, personal data,
authorization, callers and tokens, teams and audit, second factor, UI, notifications, tests and the dev loop.
`pnpm exec sssb guide` writes the core to `.claude/sssb-guide.md`, as before, and the topics beside it in
`.claude/sssb-guide/`, all under one stamp; `sssb guide --check` and `sssb doctor` fail while any of them is missing
or stale. A generated workspace carries them from the start.

**To adopt.** After upgrading, run `pnpm exec sssb guide` from the workspace root and commit `.claude/sssb-guide.md`
and the new `.claude/sssb-guide/` directory. Keep `CLAUDE.md` importing only the core (`@.claude/sssb-guide.md`): the
topics are read when the core's table says so. If you had copied a rule of the old guide into your own `CLAUDE.md`
because it was hard to find, it is now in one topic file and can go.

**Now deletable.** Rules an app's own `CLAUDE.md` repeated from SSSB's guide to keep them in view.
