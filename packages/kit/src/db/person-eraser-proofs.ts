import { randomUUID } from 'node:crypto'
import { type Kysely, sql } from 'kysely'
import { family, type PersonEraserCall } from './family'
import { type PersonEraserSpec, personEraserName, personEraserSpecProblems } from './person-eraser'
import { noteProvedEraser } from './rls-coverage'
import type { RlsProofContext } from './rls-proofs'
import type { DB } from './schema'
import { runWithTenant } from './with-tenant'

/**
 * Proofs for PERSON ERASERS (safeinsights/sssb#101): the framework's `sssb_erase_person` (./personal-data-proofs.ts)
 * and one an app generated with `createPersonEraser` (`@sssb/kit/db/person-eraser`), which the app proves from its
 * `rls-proofs.ts` with `provePersonEraser`. They run wherever the composed proof runner runs: pglite in the conformance
 * suite, real Postgres through both drivers in the contract suite, and as a non-superuser owner in its owner pass.
 */

/** The privileges and settings every eraser must have, read from the catalog. */
export async function proveEraserDefinition(
    { db, expect }: Pick<RlsProofContext, 'db' | 'expect'>,
    name: string,
): Promise<void> {
    const { rows } = await sql<{
        definer: boolean
        config: string[] | string | null
        app_user_may: boolean
        public_may: boolean
    }>`
        SELECT p.prosecdef AS definer,
               p.proconfig AS config,
               pg_catalog.has_function_privilege('app_user', p.oid, 'EXECUTE') AS app_user_may,
               EXISTS (SELECT 1 FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) AS a
                       WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_may
        FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = ${name}
    `.execute(db)
    // Exactly one: an overload with other argument types would be a second door, with its own privileges.
    expect(`${name}: ${rows.length} function(s)`).toBe(`${name}: 1 function(s)`)
    const [row] = rows
    expect(`${name} is SECURITY DEFINER: ${row?.definer}`).toBe(`${name} is SECURITY DEFINER: true`)
    // `proconfig` is text[]; a transport that hands an array back as its literal is read the same way.
    const config = Array.isArray(row?.config) ? row.config.join('|') : String(row?.config ?? '')
    expect(`${name} pins search_path: ${/search_path="?pg_catalog, pg_temp"?/.test(config)}`).toBe(
        `${name} pins search_path: true`,
    )
    expect(`${name} executable by app_user: ${row?.app_user_may}`).toBe(`${name} executable by app_user: true`)
    expect(`${name} executable by PUBLIC: ${row?.public_may}`).toBe(`${name} executable by PUBLIC: false`)
}

/** What the call threw, as text; `''` when it did not throw. */
async function refusal(work: () => Promise<unknown>): Promise<string> {
    try {
        await work()
        return ''
    } catch (error) {
        return String(error instanceof Error ? error.message : error)
    }
}

/**
 * Every refusal an eraser owes, each in a transaction of its own: no tenant set, a malformed replacement, two equal
 * replacements, an empty id, an id that is itself a replacement, a machine actor's id, something that is not an
 * address, and well-formed arguments that no running erase request names (another person, an address the request
 * does not list, another pseudonym or unlinked token). Each must throw, with the reason the eraser gives. `valid` must
 * be named by a running erase request in `tenantId` (`openRunningErasure`); the caller proves nothing changed.
 */
export async function proveEraserRefusals(
    { appDb, expect }: Pick<RlsProofContext, 'appDb' | 'expect'>,
    name: string,
    tenantId: string,
    valid: PersonEraserCall,
): Promise<void> {
    const call = (input: PersonEraserCall) =>
        runWithTenant(appDb, tenantId, (trx) => family.callPersonEraser(trx, name, input))

    // No tenant: app_user, with the tenant setting never set in this transaction.
    const noTenant = await refusal(() =>
        appDb.transaction().execute(async (trx) => {
            await sql`SET LOCAL ROLE app_user`.execute(trx)
            return family.callPersonEraser(trx, name, valid)
        }),
    )
    expect(`${name} with no tenant: ${/no tenant is set/.test(noTenant)}`).toBe(`${name} with no tenant: true`)
    // An empty tenant, as a session that once set it reports afterwards.
    const emptyTenant = await refusal(() =>
        appDb.transaction().execute(async (trx) => {
            await sql`SELECT set_config('role', 'app_user', true), set_config('app.current_tenant', '', true)`.execute(
                trx,
            )
            return family.callPersonEraser(trx, name, valid)
        }),
    )
    expect(`${name} with an empty tenant: ${/no tenant is set/.test(emptyTenant)}`).toBe(
        `${name} with an empty tenant: true`,
    )

    const cases: Array<[string, PersonEraserCall, RegExp]> = [
        ['a malformed pseudonym', { ...valid, pseudonym: 'erased:not-a-uuid' }, /erased:<uuid>/],
        ['an upper-case pseudonym', { ...valid, pseudonym: valid.pseudonym.toUpperCase() }, /erased:<uuid>/],
        ['a malformed unlinked token', { ...valid, unlinked: `x${valid.unlinked}` }, /erased:<uuid>/],
        ['equal replacements', { ...valid, unlinked: valid.pseudonym }, /must differ/],
        ['an empty id', { ...valid, userId: '' }, /must be set/],
        ['an id that is a replacement', { ...valid, userId: `erased:${randomUUID()}` }, /must be set/],
        ['a non-address', { ...valid, emails: [...valid.emails, 'not-an-address'] }, /look like one/],
        ['an address with a space', { ...valid, emails: ['a b@example.test'] }, /look like one/],
        ["a machine actor's id", { ...valid, userId: 'system:proof' }, /no colon/],
        // Well formed, but no running erase request names it: the eraser is never a free-standing rewrite.
        ['another person', { ...valid, userId: `proof-stranger-${randomUUID()}` }, /no running erase request/],
        [
            'an address the request does not name',
            { ...valid, emails: [...valid.emails, 'stranger@example.test'] },
            /no running erase request/,
        ],
        ['another pseudonym', { ...valid, pseudonym: `erased:${randomUUID()}` }, /no running erase request/],
        ['another unlinked token', { ...valid, unlinked: `erased:${randomUUID()}` }, /no running erase request/],
    ]
    for (const [label, input, reason] of cases) {
        const thrown = await refusal(() => call(input))
        expect(`${name} refuses ${label}: ${reason.test(thrown)}`).toBe(`${name} refuses ${label}: true`)
    }
}

/**
 * Opens the erase request an eraser runs for, as the request service would before erasing: in `running`, naming the
 * person, their addresses and both replacements. Seeded as the privileged user; returns its id.
 */
export async function openRunningErasure(
    db: Kysely<DB>,
    tenantId: string,
    input: PersonEraserCall,
    requestedBy = 'proof-operator',
): Promise<string> {
    const [row] = await db
        .insertInto('personal_data_requests')
        .values({
            tenant_id: tenantId,
            kind: 'erase',
            state: 'running',
            subject_user_id: input.userId,
            subject_emails: [...input.emails],
            pseudonym: input.pseudonym,
            unlinked: input.unlinked,
            requested_by: requestedBy,
        })
        .returning('id')
        .execute()
    return row!.id
}

/** Every row of `table` in `tenantId`, read as the privileged user, keyed by `id`, each as JSON. */
async function rowsOf(db: Kysely<DB>, table: string, tenantId: string): Promise<Map<string, string>> {
    const { rows } = await sql<Record<string, unknown> & { id: unknown }>`
        SELECT * FROM ${sql.table(table)} WHERE tenant_id = ${tenantId} ORDER BY id
    `.execute(db)
    return new Map(rows.map((row) => [String(row.id), JSON.stringify(row)]))
}

/** The rows of `table` read as the privileged user, by id. */
async function rowsById(
    db: Kysely<DB>,
    table: string,
    ids: readonly string[],
): Promise<Map<string, Record<string, unknown>>> {
    if (ids.length === 0) return new Map()
    const { rows } = await sql<Record<string, unknown> & { id: unknown }>`
        SELECT * FROM ${sql.table(table)} WHERE id IN (${sql.join(ids)})
    `.execute(db)
    return new Map(rows.map((row) => [String(row.id), row]))
}

/**
 * Proves the eraser an app generated for `spec.table` with `createPersonEraser`, from the app's `rls-proofs.ts`:
 *
 *     await provePersonEraser(context, ledgerEntriesEraser, {
 *         row: ({ tenantId, orgId }) => ({ org_id: orgId, memo: 'a memo', amount: 3 }),
 *     })
 *
 * `row` gives a valid row of the table for a tenant, but for `tenant_id` and the `match` columns, which the proof fills
 * in. Give every column `erase` blanks or nulls a value, so the proof can see it go. The table needs an `id` column to
 * tell its rows apart. The proof:
 *
 * - reads the function from the catalog: one `SECURITY DEFINER` function, `search_path` pinned, executable by
 *   `app_user` and not by PUBLIC;
 * - seeds, as the privileged user, the SAME person (one id, one address) in both proof tenants, a row in the first that
 *   names them in its first match column and someone else in the others (when there are others), and a row of that
 *   other person's;
 * - opens a running erase request for the person in the first tenant, as the request service does before it erases;
 * - proves every refusal (`proveEraserRefusals`) changes nothing;
 * - erases the person in the first tenant as `app_user`, giving their address in upper case, and proves the count, each
 *   column `erase` names, that `rows: 'delete'` removed the rows, that every other column is as it was, and that the
 *   other person's rows and the second tenant's are untouched;
 * - erases again, and proves it returns 0 and changes nothing.
 */
export async function provePersonEraser(
    context: RlsProofContext,
    spec: PersonEraserSpec,
    options: { row: (scope: { tenantId: string; orgId: string }) => Record<string, unknown> },
): Promise<void> {
    const { db, appDb, expect, alphaTenantId, demoTenantId, alphaOrgId, demoOrgId } = context
    const problems = personEraserSpecProblems(spec)
    expect(problems.join('; ')).toBe('')
    const name = personEraserName(spec.table)
    const table = spec.table
    await proveEraserDefinition(context, name)

    const tag = randomUUID().slice(0, 8)
    const subject = { id: `proof-person-${tag}`, email: `Proof.Person.${tag}@Example.Test` }
    const other = { id: `proof-other-${tag}`, email: `proof.other.${tag}@example.test` }
    const matchColumns = Object.entries(spec.match)
    const naming = (person: { id: string; email: string }, firstOnly?: { id: string; email: string }) =>
        Object.fromEntries(
            matchColumns.map(([column, how], index) => {
                const who = firstOnly !== undefined && index > 0 ? firstOnly : person
                return [column, how === 'id' ? who.id : who.email]
            }),
        )
    const insert = async (values: Record<string, unknown>) => {
        const { rows } = await sql<{ id: unknown }>`
            INSERT INTO ${sql.table(table)} (${sql.join(Object.keys(values).map((key) => sql.ref(key)))})
            VALUES (${sql.join(Object.values(values))})
            RETURNING id
        `.execute(db)
        expect(`${table} proof row inserted: ${rows.length}`).toBe(`${table} proof row inserted: 1`)
        return String(rows[0]!.id)
    }
    const seed = (tenantId: string, orgId: string, names: Record<string, unknown>) =>
        insert({ ...options.row({ tenantId, orgId }), ...names, tenant_id: tenantId })

    const subjectRow = await seed(alphaTenantId, alphaOrgId, naming(subject))
    // Named in its first match column, someone else in the rest: only the first is the person's to lose.
    const mixedRow = matchColumns.length > 1 ? await seed(alphaTenantId, alphaOrgId, naming(subject, other)) : null
    const otherRow = await seed(alphaTenantId, alphaOrgId, naming(other))
    await seed(demoTenantId, demoOrgId, naming(subject))

    const pseudonym = `erased:${randomUUID()}`
    const unlinked = `erased:${randomUUID()}`
    const input: PersonEraserCall = { userId: subject.id, emails: [subject.email.toUpperCase()], pseudonym, unlinked }
    await openRunningErasure(db, alphaTenantId, { ...input, emails: [subject.email] })

    const alphaBefore = await rowsOf(db, table, alphaTenantId)
    const demoBefore = await rowsOf(db, table, demoTenantId)
    await proveEraserRefusals(context, name, alphaTenantId, input)
    expect(JSON.stringify([...(await rowsOf(db, table, alphaTenantId))])).toBe(JSON.stringify([...alphaBefore]))

    const erase = () => runWithTenant(appDb, alphaTenantId, (trx) => family.callPersonEraser(trx, name, input))
    const erasedRows = [subjectRow, ...(mixedRow === null ? [] : [mixedRow])]
    expect(`${name} count: ${Number(await erase())}`).toBe(`${name} count: ${erasedRows.length}`)

    const after = await rowsById(db, table, erasedRows)
    const alphaAfter = await rowsOf(db, table, alphaTenantId)
    if (spec.rows === 'delete') {
        expect(`${table}: erased rows left ${after.size}`).toBe(`${table}: erased rows left 0`)
    } else {
        const valueOf: Record<string, unknown> = { pseudonym, unlinked, blank: '', null: null }
        for (const id of erasedRows) {
            const was = JSON.parse(alphaBefore.get(id)!) as Record<string, unknown>
            const now = after.get(id)
            expect(`${table} row kept: ${now !== undefined}`).toBe(`${table} row kept: true`)
            for (const [column, value] of Object.entries(JSON.parse(JSON.stringify(now)) as Record<string, unknown>)) {
                const how = spec.match[column]
                const action = spec.erase[column]
                // A match column is replaced only where it named the person; any other erase column on every row erased.
                const namedThem =
                    how === undefined ||
                    (how === 'id'
                        ? was[column] === subject.id
                        : String(was[column]).toLowerCase() === subject.email.toLowerCase())
                const expected = action !== undefined && namedThem ? valueOf[action] : was[column]
                expect(`${table}.${column}: ${JSON.stringify(value)}`).toBe(
                    `${table}.${column}: ${JSON.stringify(expected)}`,
                )
            }
        }
    }
    // Nothing else in the tenant changed: the other person's row above all.
    for (const [id, json] of alphaBefore) {
        if (erasedRows.includes(id)) continue
        const label = id === otherRow ? 'of the other person' : id
        expect(`${table} row ${label} unchanged: ${alphaAfter.get(id) === json}`).toBe(
            `${table} row ${label} unchanged: true`,
        )
    }
    // The second tenant holds the SAME person, and keeps them: the eraser is confined to the tenant set.
    expect(JSON.stringify([...(await rowsOf(db, table, demoTenantId))])).toBe(JSON.stringify([...demoBefore]))

    // Idempotent: what it wrote no longer matches.
    expect(`${name} second count: ${Number(await erase())}`).toBe(`${name} second count: 0`)
    expect(JSON.stringify([...(await rowsOf(db, table, alphaTenantId))])).toBe(JSON.stringify([...alphaAfter]))

    // Proved: the coverage check let this SECURITY DEFINER function through on its name, pending this (safeinsights/sssb#538).
    noteProvedEraser(context, name)
}
