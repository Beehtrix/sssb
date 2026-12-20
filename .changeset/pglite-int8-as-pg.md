---
'@sssb/kit': minor
---

### The simulated database returns `int8` as a string, as production does

**Kind.** seam

**Action.** required

**What changed.** The simulated world and every unit test run on pglite, which handed back `count(*)` and every `bigint` column as a number (a BigInt past 2^53), where `pg` and the RDS Data API return a string. Code that read a count as a number passed `pnpm dev` and its tests and broke in production (`row.n === 0` never true, `total + 1` a concatenation, a JSON field whose type changed). Dev and unit-test counts now come back as strings, as they always did in production, so the same code now fails in dev and in your unit tests too: an assertion such as `expect(row.n).toBe(3)`, or a comparison such as `row.n === 0`, that passed before fails now. The same pass matches `pg` on `numeric[]` (an array of numbers) and `bytea` (a `Buffer`), and a new proof in the RLS suite (`value-type-proofs`, run by every app's conformance and contract suites) reads one row of int8, numeric, timestamptz, date, bool, json, arrays and bytea on every engine, so a driver that drifts again fails a test. `personal_token_restore_guard.beat` is typed `string`, as it arrives.

**To adopt.** Wherever your code or tests read a `count(*)` or a `bigint` column, convert it where you read it, as the kit does: `Number(row.n)` (or `BigInt(row.n)` for a value that may pass 2^53), and type the query's result as the string it is (`eb.fn.countAll<string>()`, a `bigint` column's `ColumnType<string, …>`), so TypeScript finds the reads left to convert. A test that compared a count to a number compares the converted value.

**Now deletable.** A `typeof x === 'number'` branch that took dev's number beside production's string.
