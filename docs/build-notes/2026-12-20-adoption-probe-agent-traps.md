# Starting an adoption probe's agents, and counting what they did

2026-12-20 · `feat/adoption-probe-per-release` · safeinsights/sssb#863

Lessons from the first probe run on a release, each of which cost time before it was understood:

- **A signed-out CLI looks like a failed agent.** A desktop app's sessions are signed in by the app, not by the CLI's
  own login. On a machine where `claude auth status` says `"loggedIn": false`, every headless `claude -p` ends within
  seconds, before any work, with "OAuth session expired" in its stream. Check sign-in before reading anything into a run.
- **A session cannot start another on a turn another session began.** The desktop app refuses `start_session` there,
  so a manager's child cannot start the probe's agents. Its manager can, on a turn of the maintainer's.
- **A friction log at the workspace's root fails the workspace's own lint.** Prettier checks the repository's files,
  and `.git/info/exclude` does not stop it; every agent lost a verify run to it. The log now lives in `.git`, which
  neither Prettier nor ESLint reads.
- **A subagent of a maintainer session is not an adopter's agent.** It starts with SSSB's whole guide loaded, so it
  reads no topic and reads the kit under `node_modules` where a clean session reads the guide's topics in full and the
  kit's sources in SSSB's repository. Its counts are a comparison, never the measurement.
- **Reading shell commands for file reads has no last edge case.** Two review rounds of `scripts/probe-tally.mjs`
  found as many defects in the first round's quote-aware tokenizer as in the regex it replaced. The tally's lists are
  therefore checked by eye against each agent's log before a number is recorded; a new shape that fools the script gets
  a test, not another round.

**Renamed, 2026-12-21.** The command is now `/agent-trial` (`.claude/commands/agent-trial.md`), its script
`scripts/trial-tally.mjs` and its records `docs/agent-trials/`, so that "adoption probe" is the name of CI's
`adoption-probe` job alone, which runs a generated workspace's gates with no LLM.
