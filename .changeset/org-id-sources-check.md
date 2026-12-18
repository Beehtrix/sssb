---
'@sssb/kit': minor
---

### The conformance suite checks where your org and tenant ids come from, and a route test can model a fresh instance

**Kind.** seam

**Action.** required

**What changed.** `authorize(user, orgId, …)` accepts an org id only when one of the kit's lookups read its row in the same
process. An id read any other way passes in development, because another request has read the row, and answers 403 on
a fresh server instance. Two checks now catch that, and each catches what the other misses.

- **The conformance suite's new `org-id-sources` check** reads each script module of the app's `src` and `config`.
  It leaves out tests, stories, declaration files, `src/app-config/db/` and `src/demo-static/`. It fails:
    - a query of the app's own on `organizations` or `tenants`: a Kysely table argument (a chained `from` or `using`
      too), `sql.table`, `sql.id`, `sql.ref` or `db.dynamic.table`, or SQL text in a `sql` template or a driver's
      query that holds a SQL verb and names the table right after `FROM`, `JOIN`, `UPDATE` or `INTO`;
    - a cache that outlives a request (`unstable_cache`, a `'use cache'` directive), in any module;
    - module state beside a kit lookup: a top-level `let` or `var`; a `Map`, `Set`, cache, memoiser's result, empty
      object or array, or an object holding one, as a top-level `const` or a static field of a top-level class; an
      assignment to a property of `globalThis`. That counts in a module that loads `@sssb/kit/db/org-lookup` or `@sssb/kit/db/tenant-lookup` (not a
      type-only import), queries those tables itself, or loads such a module through the app's own modules (a
      relative path, `@/` or `@sssb/app-config/`).

    A module you know is safe is named in `conformanceSuite`'s new `orgIdSources` option, by the kind of finding it
    excuses (`own-query`, `cross-request-cache` or `module-state`, as the failure names it), with its reason. Another kind of finding in that module still fails, and so does an entry with no reason
    or for a kind the check finds none of there.

- **`forgetSessionOrgFacts()`** (`@sssb/kit/testing/session-org`) forgets every row the kit's lookups noted, as a
  fresh instance starts. A route test makes a request, forgets, and makes it again: a route that leaned on an
  earlier request's facts answers 403 the second time. It throws where no Vitest test file is running.

**To adopt.** Run the conformance suite. For each module `org-id-sources` names:

- Resolve the session's org and tenant with `tenantIdForSlug` and `orgIdForSlug` (or `orgIdentityForSlug`) on each
  request, outside any cache, and drop the query, cache or memo that gave the id.
- Or, where the module hands `authorize` no such id (a join that reads another org's name, a cache of something
  else), name it with the reason:

```ts
conformanceSuite({
    appDir: path.resolve(import.meta.dirname, '..'),
    optOut: {},
    orgIdSources: {
        'src/domain/db/reports.ts': {
            'own-query': "joins organizations for the other side's name only; the org id comes from orgIdForSlug",
        },
    },
})
```

Then, in a route test over the simulated database, make each kind of caller's request, call `forgetSessionOrgFacts()`,
and make it again. It forgets the kit's facts, not your modules' state. After `vi.resetModules()`, import it again to
reach the kit's new copy. It models none of Next's caches. SSSB's guide, topic `authorization`, says more.

**Now deletable.** A test of your own that scans your source for queries on `organizations` or `tenants`, or that
resets the kit's modules only to clear what its lookups noted.
