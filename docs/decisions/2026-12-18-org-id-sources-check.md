# Org and tenant ids from the kit's lookups: a conformance scan and a fresh-instance helper

2026-12-18 · `feat/org-id-fresh-instance` · safeinsights/sssb#949

Since safeinsights/sssb#377, `authorize` accepts an org id only when a kit lookup read its row in the process. An app
that reads the id another way passes in development and answers 403 on a fresh instance. An adopter met that on
upgrade and kept two checks of its own. It reported that each catches what the other misses, so SSSB ships both.

- **A static check, `org-id-sources`, in the conformance suite.** It parses each script module of `src` and `config`
  with the TypeScript parser, as the authorization scan does. It flags:
    - a query of the app's own on `organizations` or `tenants`: a Kysely table argument, with an alias or schema;
      a chained `from` or `using`; `sql.table`, `sql.id`, `sql.ref` or `db.dynamic.table`; or any string or template
      that holds a SQL verb and names either table right after `FROM`, `JOIN`, `UPDATE` or `INTO`. The verb keeps an
      error message that says "from organizations" out, and a builder chain keeps `Buffer.from('tenants')` out (both
      found by the second review); a comma join's second table is not read;
    - `unstable_cache` and `'use cache'` anywhere;
    - module state (a top-level `let`, a collection, a memoiser's result, an object holding one, a static field of a
      top-level class, an assignment to a `globalThis` property) in a module beside a lookup: one that loads it (a
      type-only import does not count), queries the tables itself, or loads such a module through the app's own
      relative, `@/` or `@sssb/app-config/` imports. Names are matched by whole camel-case word (`LRUCache`,
      `pMemoize`), since a substring match named `Intl.PluralRules`, React's `memo` and `process.memoryUsage` (the
      second review). The
      first review found a memo kept in a route that reached `orgIdForSlug` through an app helper, the showcase's own
      shape, invisible to a module-by-module reading.

    Rejected: flagging caches only beside a lookup, as the first plan said. What a cache wraps may resolve an id through
    another module, which a one-module scan cannot see, and apps rarely use either. Rejected: following the data from
    a query to `authorize`, which a scan cannot do soundly. A join for another org's name is what the allowlist is for.

- **Left out of the scan**:
    - `src/app-config/db/`, whose migrations, RLS proofs and seed rows run under the migrator, the proofs and the
      seeder, never on a request (both apps' proofs insert `organizations` rows);
    - `src/demo-static/`, which runs in the browser;
    - tests, stories and declaration files.

    Workspace packages are not read; a query there is a later extension.

- **The allowlist is a `conformanceSuite` option, `orgIdSources`**, keyed by module path, then by the kind of finding it
  excuses, each with a reason. Rejected after the first review: one reason for a whole module, which let a memo added
  beside an excused join pass. It is not an
  app-root file like `authz-exemptions.mjs`: it excuses findings of one check of the suite, so it sits where the suite
  is called, beside `optOut`. A stale entry fails, as an authorization exemption's does, so the list cannot outlive
  what it excuses. The showcase names its escalations join, which reads both sides' org names; the starter needs none.
- **The runtime half is `forgetSessionOrgFacts()`** in `@sssb/kit/testing/session-org`, beside `noteSessionOrg`. It
  clears the three maps of `db/session-org.ts` through a new internal `forgetNotedRows`. Its doc and the guide state
  what it does not model:
    - the app's own module state, which is what makes a memo's second request fail;
    - the copy of the kit that `vi.resetModules()` loads, which a helper imported before the reset does not reach;
    - Next's caches;
    - routes the test does not request.

    It throws where no Vitest test file is running (`expect.getState().testPath`; outside Vitest `getState` throws
    first), and importing the module still works anywhere: on a server, forgetting would leave the slug
    branch without the rows that tell a slug from another org's id (safeinsights/sssb#797). Its test proves three route
    shapes over the simulated database: the kit's lookups, an own query, and a memo.
    Rejected: storing the facts on `globalThis` so that a reset could not split them. That would make a reset stop
    modelling a cold start.

- **The kit's fixture opts out** (it has no `src`), as it does for `theme-provider`, and the check's own test runs it on
  scratch apps. It was seen failing on the showcase with its entry removed.
- **Kind seam, Action required, minor**: a new conformance check can fail an existing app.
