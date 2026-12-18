# The decision log and the build notes are one file per entry, indexed when read

2026-12-18 · `docs/decisions-per-file` · safeinsights/sssb#932

Almost every pull request appended to `docs/decision-log.md` and `docs/build-notes.md`. `.gitattributes` gave both
git's union merge, but GitHub ignores merge drivers when it decides whether a pull request can merge, so each one that
landed turned every other open one `DIRTY`: a merge of the base, a Prettier pass over the log and a fresh CI run each
time. The maintainer decided the shape: one file per entry, a generated index, the old log frozen.

- **Entries are files**: `docs/decisions/<yyyy-mm-dd>-<slug>.md` and `docs/build-notes/<yyyy-mm-dd>-<slug>.md`, each
  opening with its `# Title`, then a line with its date, branch and issue. Two pull requests never edit the same file.
- **The index is generated when it is read, and never committed**: `pnpm decisions [term]` and `pnpm notes [term]`
  (`scripts/records.mjs`) list a record's files newest first, then the frozen log's sections, filtered by a term in a
  title or a text. Rejected: a committed generated index with a check that it is current, as first proposed. Every
  pull request that adds an entry would then edit the index at the same spot, its newest line, and two of them would
  conflict there as they did on the log; the check would only say so sooner. The file names sort by date, so a
  directory listing reads in order too.
- **The old files are frozen, not split**: each keeps every entry written before, unchanged, under a header naming the
  new home, and `tests/docs/records.test.ts` pins their content (line endings normalised). Citations of an old entry by
  its section title (`docs/decision-log.md`, "Licence scan") stay true. A branch cut before the freeze that appends
  to an old file merges without a conflict (the header is at the top, the entry at the end) and then fails that test,
  on the base it merged into where the base's ruleset does not require a branch to be current (the `int-*`
  branches): the next pull request there moves the entry into a file of its own. The test's message says so and how
  to find the entry. Rejected: splitting the old entries
  into files (hundreds of moved sections, every citation rewritten, for no gain the index does not give).
- **The build notes get the same treatment**, since they churned the same way and the mechanism is shared.
- **`.gitattributes` drops the union driver**: nothing appends to the old files any more, and the union merge's one
  risk (both sides of an edited line kept) no longer has a file to apply to.
- The instructions that sent an entry to the old files point to the new homes: CLAUDE.md, `docs/README.md`, the pull
  request template, and the `sssb:doc-steward` agent (which reads "a decision record" in whatever form a repository
  keeps it). The doc-path gate exempts the two directories as it exempted the two files, and the generator's test bans
  `docs/decisions` in a generated workspace as it banned `decision-log`.
