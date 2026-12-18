import { personalData } from '@sssb/app-config/personal-data'
import { Kysely, sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openPglite, PGliteDialect } from '../adapters/fake/pglite-dialect'
import type { AppPersonalData } from '../core/personal-data'
import type { DbPort } from '../ports/db'
import { family } from './family'
import { migrateRegistryToLatest } from './migrate'
import { migrations } from './migrations'
import { newErasureToken, type PersonErasureInput } from './personal-data'
import { eraseInventoryTables } from './personal-data-inventory'
import type { DB } from './schema'

// The executor on pglite, against the fixture's inventory (dockets written by app_user; docket_stamps and
// docket_watches through the erasers their migration generated). `withTenant` runs as `app_user`, so the grants and the
// tenant policies hold here as on real Postgres; `ownerPort` below sets the tenant WITHOUT that role, as a superuser
// connection that skips even FORCED row-level security, so it shows each statement filters `tenant_id` itself.
let db: Kysely<DB>
let port: DbPort
let ownerPort: DbPort
let harbor: string
let lakeside: string
const orgs: Record<string, string> = {}

beforeAll(async () => {
    db = new Kysely<DB>({ dialect: new PGliteDialect(openPglite()) })
    await migrateRegistryToLatest(db, migrations)
    for (const slug of ['harbor', 'lakeside']) {
        const tenant = await db
            .insertInto('tenants')
            .values({ slug, name: slug })
            .returning('id')
            .executeTakeFirstOrThrow()
        const org = await db
            .insertInto('organizations')
            .values({ tenant_id: tenant.id, slug: 'depot', name: 'Depot' })
            .returning('id')
            .executeTakeFirstOrThrow()
        orgs[tenant.id] = org.id
    }
    const tenants = await db.selectFrom('tenants').select(['id', 'slug']).execute()
    harbor = tenants.find((tenant) => tenant.slug === 'harbor')!.id
    lakeside = tenants.find((tenant) => tenant.slug === 'lakeside')!.id
    port = {
        isolation: family.isolation,
        getDb: () => db,
        withTenant: (tenant, fn) => family.runWithTenant(db, tenant, fn),
        ready: () => Promise.resolve(),
        migrateToLatest: () => Promise.resolve(),
    }
    ownerPort = {
        ...port,
        withTenant: (tenant, fn) =>
            db.transaction().execute(async (trx) => {
                await sql`SELECT set_config('app.current_tenant', ${tenant}, true)`.execute(trx)
                return fn(trx)
            }),
    }
    // The append-only tables, granted to app_user here only, so `plainInventory` can write them as a table that held
    // the grants would be written, beside their generated erasers.
    await sql`GRANT UPDATE, DELETE ON docket_stamps, docket_watches TO app_user`.execute(db)
})

afterAll(async () => {
    await db.destroy()
})

let serial = 0
/** A fresh person, with the two replacements an erasure writes; their addresses in mixed case. */
function person(emails: string[] = []): PersonErasureInput {
    serial += 1
    return {
        userId: `fixture-person-${serial}`,
        emails: emails.length > 0 ? emails : [`Person.${serial}@Harbor.Example`],
        pseudonym: newErasureToken(),
        unlinked: newErasureToken(),
    }
}

/** The running erase request every eraser (and the executor) needs before it will run. */
async function running(tenantId: string, input: PersonErasureInput, state: 'running' | 'settling' = 'running') {
    await db
        .insertInto('personal_data_requests')
        .values({
            tenant_id: tenantId,
            kind: 'erase',
            state,
            subject_user_id: input.userId,
            subject_emails: [...input.emails],
            pseudonym: input.pseudonym,
            unlinked: input.unlinked,
            requested_by: 'fixture-operator',
        })
        .execute()
}

async function docket(tenantId: string, createdBy: string) {
    const row = await db
        .insertInto('dockets')
        .values({ tenant_id: tenantId, org_id: orgs[tenantId]!, label: 'L', body: 'B', created_by_user_id: createdBy })
        .returning('id')
        .executeTakeFirstOrThrow()
    return row.id
}

async function stamp(tenantId: string, stampedBy: string, email: string, remark = 'their words') {
    const row = await db
        .insertInto('docket_stamps')
        .values({
            tenant_id: tenantId,
            org_id: orgs[tenantId]!,
            stamped_by: stampedBy,
            stamper_email: email,
            remark,
            remark_html: `<p>${remark}</p>`,
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    return row.id
}

async function watch(tenantId: string, watcherId: string, email: string) {
    const row = await db
        .insertInto('docket_watches')
        .values({ tenant_id: tenantId, org_id: orgs[tenantId]!, watcher_id: watcherId, watcher_email: email })
        .returning('id')
        .executeTakeFirstOrThrow()
    return row.id
}

const stampRow = (id: string) =>
    db
        .selectFrom('docket_stamps')
        .select(['stamped_by', 'stamper_email', 'remark', 'remark_html'])
        .where('id', '=', id)
        .executeTakeFirstOrThrow()

/** The fixture's entries whose migration generated an eraser (docket_stamps, docket_watches). */
const generatedInventory: AppPersonalData = {
    ...personalData,
    tables: personalData.tables.filter((entry) => entry.eraser === 'generated'),
}

/** The same entries written by `app_user`, as they would be for a table that held the grants. */
const plainInventory: AppPersonalData = {
    ...personalData,
    tables: generatedInventory.tables.map(
        (entry) => Object.fromEntries(Object.entries(entry).filter(([key]) => key !== 'eraser')) as typeof entry,
    ),
}

describe('eraseInventoryTables', () => {
    it('erases the person from every table of the inventory, and only them, in their tenant only', async () => {
        const input = person()
        const [address] = input.emails
        const other = person()
        await running(harbor, input)
        const mine = await docket(harbor, input.userId)
        const theirs = await docket(harbor, other.userId)
        const elsewhere = await docket(lakeside, input.userId)
        const stamped = await stamp(harbor, input.userId, address!)
        const watched = await watch(harbor, input.userId, 'unrelated@harbor.example')
        const byAddress = await watch(harbor, 'fixture-someone-else', address!.toUpperCase())
        const kept = await watch(harbor, other.userId, other.emails[0]!)
        const watchedElsewhere = await watch(lakeside, input.userId, address!)

        // As a superuser, row-level security filters nothing: lakeside's rows survive by the statements' own filter.
        const counts = await eraseInventoryTables(ownerPort, harbor, input)

        expect(counts).toEqual({ dockets: 1, docket_stamps: 1, docket_watches: 2 })
        expect(Object.keys(counts)).toEqual(personalData.tables.map((entry) => entry.table))
        const dockets = await db.selectFrom('dockets').select(['id', 'created_by_user_id']).execute()
        const by = (id: string) => dockets.find((row) => row.id === id)?.created_by_user_id
        expect(by(mine)).toBe(input.unlinked)
        expect(by(theirs)).toBe(other.userId)
        expect(by(elsewhere)).toBe(input.userId)
        expect(await stampRow(stamped)).toEqual({
            stamped_by: input.pseudonym,
            stamper_email: input.unlinked,
            remark: '',
            remark_html: null,
        })
        const watches = (await db.selectFrom('docket_watches').select('id').execute()).map((row) => row.id)
        expect(watches).not.toContain(watched)
        expect(watches).not.toContain(byAddress)
        expect(watches).toContain(kept)
        expect(watches).toContain(watchedElsewhere)
    })

    it('is idempotent: a second call matches nothing and reports 0 for every table', async () => {
        const input = person()
        await running(harbor, input, 'settling')
        await docket(harbor, input.userId)
        await stamp(harbor, input.userId, input.emails[0]!)
        await watch(harbor, input.userId, input.emails[0]!)
        expect(await eraseInventoryTables(port, harbor, input)).toEqual({
            dockets: 1,
            docket_stamps: 1,
            docket_watches: 1,
        })
        expect(await eraseInventoryTables(port, harbor, input)).toEqual({
            dockets: 0,
            docket_stamps: 0,
            docket_watches: 0,
        })
    })

    it("writes a plain entry exactly as the table's generated eraser writes the same spec", async () => {
        // The same rows in both tenants: lakeside's through the generated functions, harbor's by app_user's statements.
        const input = person()
        const [address] = input.emails
        const cases = [
            [input.userId, address!, 'both columns name them'],
            ['fixture-colleague', address!.toUpperCase(), 'only the address names them'],
            [input.userId, 'colleague@harbor.example', 'only the id names them'],
            ['fixture-colleague', 'colleague@harbor.example', 'nothing names them'],
        ] as const
        const rows: Record<string, { generated: string; plain: string }> = {}
        for (const [stampedBy, email, remark] of cases) {
            rows[remark] = {
                generated: await stamp(lakeside, stampedBy, email, remark),
                plain: await stamp(harbor, stampedBy, email, remark),
            }
        }
        const watches = {
            generated: await watch(lakeside, 'fixture-colleague', address!),
            plain: await watch(harbor, 'fixture-colleague', address!),
        }
        await running(lakeside, input)
        await running(harbor, input)

        // Harbor's first, as a superuser: lakeside's identical rows must come through it untouched.
        const plain = await eraseInventoryTables(ownerPort, harbor, input, plainInventory)
        for (const [remark, ids] of Object.entries(rows)) {
            expect((await stampRow(ids.generated)).remark, `lakeside, ${remark}`).toBe(remark)
        }
        expect(
            await db.selectFrom('docket_watches').select('id').where('id', '=', watches.generated).execute(),
        ).toHaveLength(1)
        const generated = await eraseInventoryTables(port, lakeside, input, generatedInventory)

        expect(plain).toEqual(generated)
        expect(plain).toEqual({ docket_stamps: 3, docket_watches: 1 })
        for (const [remark, ids] of Object.entries(rows)) {
            expect(await stampRow(ids.plain), remark).toEqual(await stampRow(ids.generated))
        }
        // The colleague keeps their own id where only the address named the person.
        expect((await stampRow(rows['only the address names them']!.plain)).stamped_by).toBe('fixture-colleague')
        // An erase column that is not a match column (the remark) is rewritten on every row a match column names them
        // in, the colleague's own row included (safeinsights/sssb#858, stated in the guide's personal-data topic).
        expect((await stampRow(rows['only the address names them']!.plain)).remark).toBe('')
        // ...and nothing that did not name them changed at all.
        expect(await stampRow(rows['nothing names them']!.plain)).toEqual({
            stamped_by: 'fixture-colleague',
            stamper_email: 'colleague@harbor.example',
            remark: 'nothing names them',
            remark_html: '<p>nothing names them</p>',
        })
        const left = (await db.selectFrom('docket_watches').select('id').execute()).map((row) => row.id)
        expect(left).not.toContain(watches.plain)
        expect(left).not.toContain(watches.generated)
    })

    it('matches no row by address when the person has none', async () => {
        const input = { ...person(), emails: [] }
        await running(harbor, input)
        const theirs = await stamp(harbor, 'fixture-colleague', 'colleague@harbor.example')
        expect(await eraseInventoryTables(port, harbor, input, plainInventory)).toEqual({
            docket_stamps: 0,
            docket_watches: 0,
        })
        expect((await stampRow(theirs)).stamper_email).toBe('colleague@harbor.example')
    })

    it('refuses to write anything without a running erase request naming this person, addresses and replacements', async () => {
        const input = person()
        const mine = await docket(harbor, input.userId)
        await expect(eraseInventoryTables(port, harbor, input)).rejects.toThrow(/no running erase request/)
        // A request for another tenant, other replacements, or fewer addresses is not this one.
        await running(lakeside, input)
        await running(harbor, { ...input, emails: [] })
        await expect(eraseInventoryTables(port, harbor, input)).rejects.toThrow(/no running erase request/)
        const swapped = { ...input, pseudonym: input.unlinked, unlinked: input.pseudonym }
        await expect(eraseInventoryTables(port, harbor, swapped)).rejects.toThrow(/no running erase request/)
        const row = await db
            .selectFrom('dockets')
            .select('created_by_user_id')
            .where('id', '=', mine)
            .executeTakeFirst()
        expect(row?.created_by_user_id).toBe(input.userId)
    })

    it('refuses a malformed input or inventory before it writes anything', async () => {
        const input = person()
        await running(harbor, input)
        const mine = await docket(harbor, input.userId)
        const refused: [string, PersonErasureInput, AppPersonalData | undefined, RegExp][] = [
            ['a bad replacement', { ...input, pseudonym: 'erased:nope' }, undefined, /erased:<uuid>/],
            ['equal replacements', { ...input, unlinked: input.pseudonym }, undefined, /must differ/],
            ['an empty id', { ...input, userId: '' }, undefined, /id must be set/],
            ['a replacement as the id', { ...input, userId: input.pseudonym }, undefined, /id must be set/],
            ['a machine id', { ...input, userId: 'service-key:wharf' }, undefined, /id must be set/],
            ['an address that is not one', { ...input, emails: ['nobody'] }, undefined, /address/],
            [
                "the framework's own table",
                input,
                {
                    ...personalData,
                    tables: [{ table: 'jobs', match: { requested_by: 'id' }, rows: 'delete', export: null }],
                } as unknown as AppPersonalData,
                /sssb_erase_person/,
            ],
            [
                'a kept table with a match column it does not erase',
                input,
                {
                    ...personalData,
                    tables: [
                        {
                            table: 'dockets',
                            match: { created_by_user_id: 'id' },
                            erase: { body: 'blank' },
                            rows: 'keep',
                            export: { section: 'dockets', columns: ['id'] },
                        },
                    ],
                },
                /would still name the person/,
            ],
            [
                'a table listed twice',
                input,
                { ...personalData, tables: [...personalData.tables, personalData.tables[0]!] },
                /listed twice/,
            ],
        ]
        for (const [name, bad, inventory, message] of refused) {
            await expect(eraseInventoryTables(port, harbor, bad, inventory), name).rejects.toThrow(message)
        }
        const row = await db
            .selectFrom('dockets')
            .select('created_by_user_id')
            .where('id', '=', mine)
            .executeTakeFirst()
        expect(row?.created_by_user_id).toBe(input.userId)
    })

    it('passes the database refusal through: a generated eraser that does not exist', async () => {
        const input = person()
        await running(harbor, input)
        const missing = {
            ...personalData,
            tables: [
                {
                    table: 'dockets',
                    match: { created_by_user_id: 'id' },
                    erase: { created_by_user_id: 'unlinked' },
                    rows: 'keep',
                    eraser: 'generated',
                    export: { section: 'dockets', columns: ['id'] },
                },
            ],
        } satisfies AppPersonalData
        await expect(eraseInventoryTables(port, harbor, input, missing)).rejects.toThrow(/sssb_erase_from_dockets/)
    })
})
