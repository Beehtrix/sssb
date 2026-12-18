---
'@sssb/kit': minor
'@sssb/create': minor
---

### `@electric-sql/pglite` is a peer, 0.5 or 0.6

**Kind.** seam

**Action.** required

**What changed.** `@sssb/kit` no longer installs pglite, the simulated world's database, for you: it takes
`@electric-sql/pglite` `^0.5.11 || ^0.6.0` as a peer, so your app picks the version and moves when it chooses. pglite
0.5 runs PostgreSQL 18 and 0.6 runs PostgreSQL 19, and neither opens a world the other wrote: the dev server now says
so, naming the directory, both PostgreSQL versions and the fix, where pglite said only "failed to initialize
properly", and the Simulator refuses to restore a snapshot taken under the other. A newly generated app starts on 0.6.

**To adopt.** Add pglite to your app's `dependencies`, then install. To stay where you are:

```sh
pnpm --filter <app> add @electric-sql/pglite@^0.5.11
```

To move to 0.6 (PostgreSQL 19), add `@electric-sql/pglite@^0.6.3` instead, then delete the app's simulated world
before the next `pnpm dev`: `rm -rf apps/<app>/.data/pglite` (or all of `apps/<app>/.data`), or reset the world from
the Simulator once the dev server is up. Snapshots saved under 0.5 cannot be restored under 0.6. Your deployment's
database is unchanged; run the contract tests on real Postgres as before.
