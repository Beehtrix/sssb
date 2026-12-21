# Test pglites load a template made once per run, rebuilt every run

2026-12-20 · `perf/pglite-template-copy` · safeinsights/sssb#1111

Every unit test file that opens the simulated database ran pglite's `initdb`: about 0.6 s alone, 4 s under coverage on
a loaded laptop, paid by the file's first test (`docs/build-notes/2026-12-20-slow-tests-under-coverage.md`). A pglite
that loads a dump of a directory `initdb` already wrote (its `loadDataDir`) starts in 70 to 180 ms, measured on both
majors, in memory and on disk, the dump 40 MB uncompressed. This repository's Vitest projects now make one such dump per
run and project, and every pglite a test opens on nothing loads it.

- **Rebuilt every run, never cached between runs.** The template is made by each project's global setup
  (`tests/pglite-template.global.ts`) and removed by its teardown, so no template outlives the pglite version, the
  pglite major or the engine options that made it. A cache keyed on the pglite version would save one `initdb` per
  project per run (under a second alone) and add a key that must name everything a data directory depends on; a key
  that missed one would hand a test a stale engine without a word. The cost kept is one `initdb` per project per run,
  before its first file.
- **None for a listing, and none held on the heap.** `vitest list`, which `sssb doctor` runs for every app, runs a
  project's global setup too and opens no pglite, so the setup makes no template for it (nor a directory a killed
  listing would leave behind). Each test file holds the template as a Blob backed by its file (`openAsBlob`), read only
  when a pglite loads it, not 40 MB per file per worker.
- **Each project's own major.** A project's global setup resolves its imports through that project's aliases
  (measured: the `kit-pglite-0.5` project's opened PostgreSQL 18, the others' 19), so one file builds the right template
  for each, and `packages/kit/src/adapters/fake/pglite-template.test.ts` holds the template to the major the project
  names, in both projects.
- **Only an initialised directory, not a migrated one.** The template holds `initdb`'s output alone. Migrating and
  seeding (under a second together) stay each test's, so the template cannot go stale against the migrations, and
  what a test proves about migrating a fresh database it still proves.
- **The hook is a registered global symbol, set only by this repository's setup file.** `openPglite` loads the template
  only where it would run `initdb` (in memory, or on a missing or empty directory) and only when one is set; a caller's
  own `loadDataDir` wins, and a directory with anything in it is opened as it is, so the engine mismatch message still
  fires. Shipped code reads no environment for it, and a dev server, a deployment and an adopter's tests never set it:
  `pnpm dev`'s first boot is unchanged, since a template would cost it the same `initdb` it saves. The setup file sets
  the symbol itself because a file outside `packages/kit` may not import a kit internal (`sssb/no-path-into-kit`,
  `sssb/public-surface`); the template test fails if the kit finds nothing there.
- **`pglite-engine.test.ts` clears it**, so what it proves about a pglite that runs its own `initdb` (the installed
  major, a new world's `PG_VERSION`) is still proved of one that does.
- **The apps' projects in this repository take it too**, through `vitest.config.ts`: their conformance suites open many
  pglites. The app preset (`@sssb/tools/vitest`) does not: an adopter's projects would need a published subpath of the
  kit for the setup, which is a decision of its own (safeinsights/sssb#1111's open question; follow-up safeinsights/sssb#1149).
