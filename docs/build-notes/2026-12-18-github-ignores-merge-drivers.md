# GitHub ignores `merge=union` when it decides whether a pull request can merge

2026-12-18 · `docs/decisions-per-file` · safeinsights/sssb#932

- **A merge driver in `.gitattributes` helps only the merges git runs locally.** The union driver kept a local
  `git merge` of two branches that both appended to `docs/decision-log.md` from stopping, but GitHub computes a pull
  request's mergeability with its own merge, which reads no driver: the pull request showed `DIRTY` all the same, and
  its CI never ran until its author merged the base in. The frozen log's "Union merge for the two append-only records"
  (2026-11-17) left open whether GitHub honoured it; it does not. The records are now one file per entry (`docs/decisions/`, `docs/build-notes/`), which
  needs no driver.
- **A union merge also breaks Prettier on the log**: it drops the blank line between the two sides' last entries, so a
  merged log failed `prettier --check` until someone ran Prettier on it. One file per entry ends that too.
