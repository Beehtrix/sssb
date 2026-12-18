---
'@sssb/create': patch
---

### The generated `CLAUDE.md` lists SSSB's commands, and three new ones cover the first day, upgrades and routes

**Kind.** scaffold

**Action.** optional

**What changed.** An agent in a generated workspace had no way to know SSSB's plugin commands existed: neither
`CLAUDE.md` nor the guide named them. The generated `CLAUDE.md` now lists them, with the one-time install line. Three
commands are new: `/sssb:start` (take out the generated Items example, put in your own world, make the gates green),
`/sssb:upgrade` (move to a new release by its notes) and `/sssb:new-route` (a route or page on a record you have,
authorized as the conformance suite reads it). `/sssb:new-entity` and `/sssb:new-slice` now have the agent classify a new
table in `src/app-config/personal-data.ts`, which the `personal-data` check otherwise asks for one verify later.

**To adopt.** The commands arrive with the plugin's pin, which `pnpm exec sssb pin` raises after the packages are
upgraded; then each person runs `claude plugin marketplace update sssb` and `claude plugin update sssb@sssb --scope
project`, and restarts Claude Code. Your `CLAUDE.md` is yours, so the
list is not added to it: copy the "SSSB's commands" section from a newly generated workspace if you want it.
