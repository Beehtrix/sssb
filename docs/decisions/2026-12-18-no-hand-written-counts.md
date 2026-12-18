# The kit's surface is counted, never written down

2026-12-18 · `fix/no-hand-written-module-counts` · safeinsights/sssb#967

The number of `@sssb/kit`'s published subpaths was written by hand in `CLAUDE.md` and `docs/adopting-reference.md`, and
its internal modules in `docs/adopting-reference.md`. `packages/kit/src/public-surface.test.ts` held each against the
number it computed. Two branches that each added a module both edited the same number from N to N+1. Git merged the two
edits cleanly into N+1, which was wrong, and only CI saw it, after the merge. It broke integration merges repeatedly on
2026-12-17 and 18. The maintainer asked for it to stop.

- **No doc states the count.** `CLAUDE.md` names the `exports` map as the list and gives the command that counts it.
  `docs/adopting-reference.md` points an adopter at `dist/api-index.md`, which the package generates when it is packed
  and which says how many subpaths there are.
- **The three tests that compared counts with prose are gone.** What they really guarded was a tripwire: a change to
  the map had to touch a doc. The map is the deliberate list already, because a key is what publishes, `sssb/public-surface`
  reads the map, and a changeset is required for what ships.
- **The test that replaces them computes: every key publishes the file it names.** `./x/y` publishes `src/x/y.ts(x)`, or
  `src/x/y/index.ts(x)` for a directory, and a data file's key is the file itself. With the catch-all test beside it,
  no module the map does not name by its own path is reachable, and an internal module cannot be published under
  another module's name. The test was seen to fail with `./ports/db` pointed at `src/ports/errors.ts`.
    - Rejected: a committed list of the published keys, which would merge correctly but would only copy the map.
    - Rejected: a count written by a generator and checked in. Two branches would still both rewrite it.
- **Other remembered figures.** `docs/adr/README.md` said how many ADRs are Accepted, and `CLAUDE.md` copied the list
  of Accepted ADRs. The README now names only its exceptions, and `CLAUDE.md` points at the README.
- **Left as they are:** the dated records (the decision log, build notes, ADR bodies), whose counts were true on their
  dates, and constants that are not counts (an upload's limit of 50,000 files, a port's default).
