---
'@sssb/kit': patch
---

### The contract runner's embedded Postgres keeps its server log out of the test output

**Kind.** none

**Action.** none

**What changed.** Run locally, `pnpm test:contract` starts its own Postgres with `embedded-postgres`, which printed
the server's whole log under each test's name. That includes every ERROR a proof provokes on purpose, with its
statement, so a run of a handful of tests printed thousands of lines and buried a real failure. The log now stays
out of the output. Its last 200 lines are reported only when something goes wrong: in the error, when the server
fails to start, and on stderr, when it dies before the suite stops it. `SSSB_CONTRACT_PG_LOG=1` prints all of it as
before. A run against `CONTRACT_DATABASE_URL` is unchanged.
