import { sql } from 'kysely'
import type { RlsProofSuite } from './rls-proofs'

/**
 * THE VALUE TYPES every engine hands the app, proved to be one set: the same
 * row read through pglite (the simulated world and every unit test), through `pg` and through the RDS Data API (a
 * deployment) must arrive as the SAME JavaScript values. The drivers disagree by default, and code that passes against
 * the fake then breaks in production: `count(*)` is a number on pglite and a string on `pg`, and `row.n === 0`,
 * `total + 1` and a JSON field of it behave differently. The fake's overrides (../adapters/fake/pglite-dialect.ts) and
 * the real adapter's (../adapters/real/db.ts, the Data API's codec) are what this pins, and they run in the framework's
 * half so every app's unit suite (pglite) and contract suite (`pg`, and the Data API through its emulator) run it.
 *
 * ONE query, one column per case, so a failure names the column and both values. It is no isolation proof, and rides
 * this suite because it is the one that runs on every engine.
 *
 * The cases are what `pg` returns (`pg` is the standard: it is what production runs, and the Data API's codec copies it).
 * Types the kit's tables never use and the engines still differ on (`interval`, `timestamp` without a zone) are not here:
 * the dialect's header names them.
 */
const CASES: readonly { column: string; expression: string; expected: string }[] = [
    // int8: a string, so a count never passes `=== 0` in dev and fails in production. Past 2^53 it stays exact.
    { column: 'int8', expression: '1::int8', expected: 'string "1"' },
    { column: 'int8_past_2_53', expression: '9007199254740993::int8', expected: 'string "9007199254740993"' },
    { column: 'count', expression: '(SELECT count(*) FROM (VALUES (1), (2)) AS v(x))', expected: 'string "2"' },
    { column: 'int8_array', expression: 'ARRAY[1::int8, NULL]', expected: 'array [string "1", null]' },
    // the smaller integers stay numbers
    { column: 'int4', expression: '2::int4', expected: 'number 2' },
    { column: 'int2', expression: '3::int2', expected: 'number 3' },
    { column: 'int4_array', expression: 'ARRAY[1, 2]', expected: 'array [number 1, number 2]' },
    // numeric: a string, except in an array, where `pg` parses floats
    { column: 'numeric', expression: '1.50::numeric', expected: 'string "1.50"' },
    { column: 'numeric_array', expression: 'ARRAY[1.5::numeric, 2]', expected: 'array [number 1.5, number 2]' },
    { column: 'float8', expression: '1.5::float8', expected: 'number 1.5' },
    // instants and days
    {
        column: 'timestamptz',
        expression: "'2026-11-16T23:04:05.678Z'::timestamptz",
        expected: 'Date 2026-11-16T23:04:05.678Z',
    },
    {
        column: 'timestamptz_array',
        expression: "ARRAY['2026-11-16T23:04:05.678Z'::timestamptz]",
        expected: 'array [Date 2026-11-16T23:04:05.678Z]',
    },
    { column: 'date', expression: "'2026-10-03'::date", expected: 'string "2026-10-03"' },
    {
        column: 'date_array',
        expression: "ARRAY['2026-10-03'::date, '2026-10-04']",
        expected: 'array [string "2026-10-03", string "2026-10-04"]',
    },
    // the rest
    { column: 'bool', expression: 'true', expected: 'boolean true' },
    { column: 'bool_array', expression: 'ARRAY[true, false]', expected: 'array [boolean true, boolean false]' },
    { column: 'jsonb', expression: `'{"a": [1, "two", null]}'::jsonb`, expected: 'object {"a":[1,"two",null]}' },
    { column: 'jsonb_scalar', expression: `'7'::jsonb`, expected: 'number 7' },
    { column: 'json', expression: `'{"a": 1}'::json`, expected: 'object {"a":1}' },
    { column: 'jsonb_array', expression: `ARRAY['{"a": 1}'::jsonb]`, expected: 'array [object {"a":1}]' },
    { column: 'text_array', expression: `ARRAY['a', 'b', NULL]`, expected: 'array [string "a", string "b", null]' },
    {
        column: 'uuid',
        expression: `'6f1f4f6e-6b1a-4c1e-9d4b-3a1f2c3d4e5f'::uuid`,
        expected: 'string "6f1f4f6e-6b1a-4c1e-9d4b-3a1f2c3d4e5f"',
    },
    { column: 'bytea', expression: `'\\x00ff'::bytea`, expected: 'Buffer 00ff' },
    { column: 'null', expression: 'NULL::int8', expected: 'null' },
    {
        column: 'nested_array',
        expression: 'ARRAY[[1, 2], [3, 4]]',
        expected: 'array [array [number 1, number 2], array [number 3, number 4]]',
    },
]

/** A value as `kind payload`: what the case's `expected` says, so a mismatch reads as the two strings. */
function describeValue(value: unknown): string {
    if (value === null) return 'null'
    if (value === undefined) return 'undefined'
    if (Array.isArray(value)) return `array [${value.map(describeValue).join(', ')}]`
    if (value instanceof Date) return `Date ${Number.isNaN(value.getTime()) ? 'invalid' : value.toISOString()}`
    // A Buffer is a Uint8Array, and only a Buffer is what `pg` returns.
    if (value instanceof Uint8Array)
        return `${Buffer.isBuffer(value) ? 'Buffer' : 'Uint8Array'} ${Buffer.from(value).toString('hex')}`
    if (typeof value === 'string') return `string ${JSON.stringify(value)}`
    if (typeof value === 'object') return `object ${JSON.stringify(value)}`
    return `${typeof value} ${String(value)}`
}

export const valueTypeProofs: RlsProofSuite = async ({ db, expect }) => {
    const selected = sql.join(CASES.map((one) => sql`${sql.raw(one.expression)} AS ${sql.id(one.column)}`))
    const { rows } = await sql<Record<string, unknown>>`SELECT ${selected}`.execute(db)
    const row = rows[0] ?? {}
    for (const one of CASES) {
        expect(`${one.column}: ${describeValue(row[one.column])}`).toBe(`${one.column}: ${one.expected}`)
    }
}
