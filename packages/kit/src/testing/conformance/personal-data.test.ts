import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AnyAppPersonalData } from '../../core/personal-data'
import type { InventoryExport } from '../../db/personal-data-inventory'

// The `personal-data` check against scratch inventories built on the fixture's (packages/kit/test-fixture), for what no
// app's own inventory exercises: an entry that exports no `id`, sections that differ only by case, and an export hook
// that puts another person's rows in a copy. The app's real suite runs the check as is (../conformance.test.ts).

const scratch = vi.hoisted(() => ({
    inventory: null as AnyAppPersonalData | null,
    /** Changes what the inventory's reader hands the run (a reader that lost a row filter, say). */
    reader: null as ((parts: InventoryExport[]) => InventoryExport[]) | null,
}))

vi.mock('@sssb/app-config/personal-data', async (importOriginal) => {
    const actual = await importOriginal<{ personalData: AnyAppPersonalData }>()
    return {
        get personalData() {
            return scratch.inventory ?? actual.personalData
        },
    }
})

vi.mock('../../db/personal-data-inventory', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../db/personal-data-inventory')>()
    return {
        ...actual,
        readInventoryExport: async (...args: Parameters<typeof actual.readInventoryExport>) => {
            const parts = await actual.readInventoryExport(...args)
            return scratch.reader ? scratch.reader(parts) : parts
        },
    }
})

const { personalData: fixture } = await import('@sssb/app-config/personal-data')
const { personalDataCheck } = await import('./personal-data')

const STATIC =
    "each tables entry is a sound eraser spec over the table's own columns, matches the eraser its migration generated, and its export names real columns"
const EXPORT =
    "each seed person's copy holds exactly the app rows that name them, the hook's part for the tables it covers, and no other seed person's identifiers"

/** Runs one of the check's tests on a fresh preparation, against `inventory` (and the suite's `appContext`, if given). */
async function run(name: string, inventory: AnyAppPersonalData, app?: { value: unknown }): Promise<string | null> {
    scratch.inventory = inventory
    const context = { appDir: '', ...(app ? { appContext: app } : {}) }
    personalDataCheck.setup?.(context)
    try {
        await personalDataCheck.tests[name]!(context)
        return null
    } catch (error) {
        return error instanceof Error ? error.message : String(error)
    }
}

/** The fixture's inventory, its `dockets` entry changed. */
const withDockets = (change: (entry: AnyAppPersonalData['tables'][number]) => object): AnyAppPersonalData => ({
    ...fixture,
    tables: fixture.tables.map((entry) =>
        entry.table === 'dockets' ? (change(entry) as AnyAppPersonalData['tables'][number]) : entry,
    ),
})

afterEach(() => {
    scratch.inventory = null
    scratch.reader = null
})

describe('the personal-data check, on scratch inventories', () => {
    it('passes the fixture as it is', async () => {
        expect(await run(EXPORT, fixture)).toBeNull()
    }, 120_000)

    it('refuses two entries whose sections differ only by case (one file each on a case-sensitive disk, one elsewhere)', async () => {
        const clash = withDockets((entry) => ({ ...entry, export: { ...entry.export, section: 'DocketStamps' } }))
        expect(await run(STATIC, clash)).toMatch(
            /`docket_stamps`: export.section `docketStamps` and `dockets`'s `DocketStamps` differ only by case/,
        )
        // A section of the framework's, too.
        const framework = withDockets((entry) => ({ ...entry, export: { ...entry.export, section: 'Notifications' } }))
        expect(await run(STATIC, framework)).toMatch(/`Notifications`.*only by case/)
    }, 60_000)

    it("compares an entry that exports no id row by row: one of the person's rows swapped for another goes red", async () => {
        const noId = withDockets((entry) => ({
            ...entry,
            export: { section: 'dockets', columns: ['org_id', 'label', 'body', 'status'] },
        }))
        expect(await run(EXPORT, noId)).toBeNull()
        // Same count, one row not theirs.
        scratch.reader = (parts) =>
            parts.map((part) =>
                part.table === 'dockets' && part.rows.length > 0
                    ? { ...part, rows: [{ ...part.rows[0], label: 'Not their docket' }, ...part.rows.slice(1)] }
                    : part,
            )
        expect(await run(EXPORT, noId)).toMatch(/`dockets` → section `dockets`.*Not their docket/)
    }, 120_000)

    it("refuses a copy holding another person's identifiers: anywhere for another tenant's, in a row that does not name the person for their own tenant's", async () => {
        const hooked = (rows: (me: string, harbor: boolean) => Record<string, unknown>[]): AnyAppPersonalData => ({
            ...fixture,
            export: async ({ subject }) => ({
                sections: { extras: rows(subject.userId, subject.tenantSlug === 'harbor') },
            }),
        })
        // The subject's own row may name a colleague of their tenant.
        expect(
            await run(
                EXPORT,
                hooked((me, harbor) => [harbor ? { me, colleague: 'fixture-hand' } : { me }]),
            ),
        ).toBeNull()
        // A row of a colleague's that does not name the subject.
        expect(
            await run(
                EXPORT,
                hooked(() => [{ owner: 'fixture-hand' }]),
            ),
        ).toMatch(/fixture-lead: .*section `extras`.*fixture-hand.*does not name them/)
        // Another tenant's person, even in a row that names the subject.
        expect(
            await run(
                EXPORT,
                hooked((me) => [{ me, seen: 'eli.landsman@example.test' }]),
            ),
        ).toMatch(/fixture-lead: .*another tenant's.*fixture-limited/)
    }, 120_000)
})

describe("the personal-data check hands the app's hooks context.app (safeinsights/sssb#885)", () => {
    const ENDS_DONE = 'erasing each seed person through the request service, as an operator, ends done'
    // The suite's option stands in for the server seam, which an app's registry keeps from loading under Vitest. The
    // fixture's seam loads and exports one, so the second case fails were the seam asked.
    const given = { docketClerk: { stamp: (id: string) => `given:${id}` } }
    const needsGiven: AnyAppPersonalData = {
        ...fixture,
        erase: async ({ app }) => (app === given ? 'done' : 'pending'),
    }

    it('hands them the appContext the suite is given, in place of the seam', async () => {
        expect(await run(ENDS_DONE, needsGiven, { value: given })).toBeNull()
    }, 120_000)

    it('hands them none without it, never the seam (whose fixture exports one)', async () => {
        const needsNone: AnyAppPersonalData = {
            ...fixture,
            erase: async ({ app }) => (app === undefined ? 'done' : 'pending'),
        }
        expect(await run(ENDS_DONE, needsNone)).toBeNull()
    }, 120_000)
})

describe('the personal-data check on a hook that nests a transaction (safeinsights/sssb#685)', () => {
    const ENDS_DONE = 'erasing each seed person through the request service, as an operator, ends done'

    it("refuses it with the simulated database's message, where it used to wait on the one connection until the timeout", async () => {
        const nesting: AnyAppPersonalData = {
            ...fixture,
            erase: async ({ subject, db }) => {
                await db.withTenant(subject.tenantId, () => db.withTenant(subject.tenantId, async () => undefined))
                return 'done'
            },
        }
        expect(await run(ENDS_DONE, nesting)).toMatch(/asked for a connection of its own/)
    }, 60_000)
})
