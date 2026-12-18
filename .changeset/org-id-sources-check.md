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
    - a query of the app's own on `organizations` or `tenants`: a Kysely table argument, `sql.table`, or SQL text in a
      `sql` template or a driver's query;
    - a cache that outlives a request (`unstable_cache`, a `'use cache'` directive), in any module;
    - module state beside a kit lookup: a top-level `let` or `var`, a `Map`, `Set` or cache, or an empty object or
      array, in a module that imports `@sssb/kit/db/org-lookup` or `@sssb/kit/db/tenant-lookup` or queries those
      tables.

    A module you know is safe is named in `conformanceSuite`'s new `orgIdSources` option, with its reason. An entry
    with no reason, or one naming a module the check finds nothing in, fails.

- **`forgetSessionOrgFacts()`** (`@sssb/kit/testing/session-org`) forgets every row the kit's lookups noted, as a
  fresh instance starts. A route test makes a request, forgets, and makes it again: a route that leaned on an
  earlier request's facts answers 403 the second time.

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
        'src/domain/db/reports.ts':
            "joins organizations for the other side's name only; the org id comes from orgIdForSlug",
    },
})
```

Then, in a route test over the simulated database, make each kind of caller's request, call `forgetSessionOrgFacts()`,
and make it again. It forgets the kit's facts, not your modules' state. After `vi.resetModules()`, import it again to
reach the kit's new copy. It models none of Next's caches. SSSB's guide, topic `authorization`, says more.

**Now deletable.** A test of your own that scans your source for queries on `organizations` or `tenants`, or that
resets the kit's modules only to clear what its lookups noted.
