---
'@sssb/kit': patch
---

### The simulated database returns `int8` as a string, as production does

**Kind.** none

**Action.** none

**What changed.** The simulated world and every unit test run on pglite, which handed back `count(*)` and every `bigint` column as a number (a BigInt past 2^53), where `pg` and the RDS Data API return a string. Code that read a count as a number passed `pnpm dev` and its tests and broke in production (`row.n === 0` never true, `total + 1` a concatenation, a JSON field whose type changed). Your dev counts now come back as strings, as they always did in production: wrap one in `Number(...)` where you read it, as the kit does, and type it `string` (`eb.fn.countAll<string>()`). The same pass matches `pg` on `numeric[]` (an array of numbers) and `bytea` (a `Buffer`), and a new proof in the RLS suite (`value-type-proofs`, run by every app's conformance and contract suites) reads one row of int8, numeric, timestamptz, date, bool, json, arrays and bytea on every engine, so a driver that drifts again fails a test. `personal_token_restore_guard.beat` is typed `string`, as it arrives.
