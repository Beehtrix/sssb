# The simulated database returns the values `pg` does

2026-12-19 · `fix/pglite-int8-parity` · no issue

pglite handed back `count(*)` and every `bigint` column as a number (a BigInt past 2^53), where `pg` and the RDS Data API
return a string, and `numeric[]` as strings and `bytea` as a plain `Uint8Array`. Code that read a count as a number
passed `pnpm dev` and every unit test and broke in production. We made the fake match production, not the other way
round: `pg` is the standard, since it is what a deployment runs and the Data API's codec copies it. `openPglite`
(`packages/kit/src/adapters/fake/pglite-dialect.ts`) overrides `int8` (a string), `bytea` (a `Buffer`) and, per query,
`numeric[]` (an array of numbers, since pglite ignores a constructor parser for an array type). The alternative, parsing
`int8` as a number in the real adapter, was rejected: it loses digits past 2^53 and changes what production has always
returned. A new proof, `packages/kit/src/db/value-type-proofs.ts`, called from `frameworkRlsProofs`, reads one row of
every value type the kit uses on pglite, `pg` and the Data API and fails on any other JavaScript type, so a driver that
drifts again fails a test. The kit's count types are now `string`. `interval` and `timestamp` without a zone still
differ between the engines and are left, since no kit table uses them. This extends the `date` override the dialect
already had.
