# The adoption probe runs before every minor release, and its tally is counted from transcripts

2026-12-20 · `feat/adoption-probe-per-release` · safeinsights/sssb#863

`/adoption-probe` (`.claude/commands/adoption-probe.md`) and the release step that runs it (`.changeset/README.md`,
"Before a release") landed on 2026-12-18 with the first probe's record (2026-12-17); #863 stayed open until a probe ran on a release. Decisions:

- **The probe runs before every minor release, never a patch** (the maintainer, 2026-12-21, narrowing "at every
  release", chosen over "on demand" when this wave was planned). A run costs up to about two agent-hours of Opus,
  releases have come about daily, and a minor is the release that changes what adopters see: on 0.x a breaking change
  is a minor, and a patch must be compatible. `pnpm release:check` on the integration branch's head prints each
  package's move with its bump (`0.37.0 -> 0.38.0 (minor)`), so the step keys on that.

- **The tallies stay in `docs/adoption-probes/`, not `docs/releases/`.** `docs/releases/v<version>.md` is written by
  `release.mjs prepare` in the release commit, and `verify-release` accepts exactly that file there; a probe record is
  written by hand before the release merges, so beside the notes it would be a file the release tooling does not
  expect, in a directory whose files are generated. A probe record names the commit and version it measured instead.
- **The measured rows are counted, not reported.** `scripts/probe-tally.mjs` reads an agent's transcript and counts the
  files it read in SSSB's repository and in the installed kit, its gate runs with their wall time and outcome, the
  plugin commands it used, and a headless run's turns, minutes and cost. The first probe's numbers were each agent's
  own count, which nobody could check. What stays a judgement (whether a failure's message named the fix, what would
  ship, whose red it was) still comes from the friction log, read against the transcript.
- **The agents run headless from a shell where the CLI is signed in, or as sessions a person starts.** The desktop
  app lets a session start another only on a turn its person began, and its sessions are signed in by the app, not by
  the CLI's own login, so a manager's child can start neither on a machine whose `claude` CLI is signed out; its
  manager can start the sessions on a turn of the maintainer's, as it did for this probe. The command says to check
  `claude auth status` first.
- **The friction log lives in the workspace's `.git`** (`.git/probe-friction.md`), so an agent never writes outside its
  folder, which its permission mode may refuse, and no gate of the workspace reads it. The first try, a log at the
  workspace's root listed in `.git/info/exclude`, failed the workspace's Prettier check, which does not read that file.
- **SSSB's repository is given to the agents as a read-only copy of the probed commit** (`git archive`), not the
  maintainer's checkout, which moves while the agents work and whose reads would mix with the maintainer's.

**Renamed, 2026-12-21.** The command is now `/agent-trial` (`.claude/commands/agent-trial.md`), its script
`scripts/trial-tally.mjs` and its records `docs/agent-trials/`, so that "adoption probe" is the name of CI's
`adoption-probe` job alone, which runs a generated workspace's gates with no LLM.
