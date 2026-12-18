import { Kysely } from 'kysely'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { openPglite, PGliteDialect } from '../adapters/fake/pglite-dialect'
import { family } from '../db/family'
import { migrateRegistryToLatest } from '../db/migrate'
import { migrations } from '../db/migrations'
import type { DB } from '../db/schema'
import type { SecondFactorSweepPage, SecondFactorSweepRead } from '../ports/auth'
import type { DbPort } from '../ports/db'
import { makeTestTmpDir } from '../testing/tmp-dir'
import { runSecondFactorSweep, SECOND_FACTOR_SWEEP_PAGE } from './second-factor-sweep'

/**
 * The one-time second-factor sweep's progress across ticks (safeinsights/sssb#956), on a database migrated to the
 * framework's latest (migration 0036). The provider is a stand-in that serves `total` users in pages and counts what it
 * was asked; what one account's record holds, and why it keeps #806's guarantee, is ../adapters/real/second-factors-seen's.
 */
const tmp = makeTestTmpDir('app-second-factor-sweep-')
let database: Kysely<DB>
let db: DbPort

beforeAll(async () => {
    process.env['APP_DATA_DIR'] = tmp
    database = new Kysely<DB>({ dialect: new PGliteDialect(openPglite()) })
    await migrateRegistryToLatest(database, migrations)
    db = {
        isolation: family.isolation,
        getDb: () => database,
        withTenant: (tenantId, fn) => family.runWithTenant(database, tenantId, fn),
        ready: () => Promise.resolve(),
        migrateToLatest: () => Promise.resolve(),
    }
}, 120_000)
afterAll(async () => {
    delete process.env['APP_DATA_DIR']
    await database.destroy()
})
afterEach(async () => {
    await database.deleteFrom('second_factor_sweep').execute()
})

/** A provider with `total` users, every other one of whom has a factor and no record; `fail` throws at that user. */
function provider(total: number, options: { fail?: number; onAccount?: () => void } = {}) {
    const pages: SecondFactorSweepPage[] = []
    const sweepSecondFactorsSeen = vi.fn(async (page: SecondFactorSweepPage): Promise<SecondFactorSweepRead> => {
        pages.push(page)
        const users = Math.max(0, Math.min(page.limit, total - page.offset))
        let read = 0
        let recorded = 0
        for (let index = page.offset; index < page.offset + users; index += 1) {
            if (!page.keepGoing()) break
            if (index === options.fail) throw new Error('Clerk refused the write')
            options.onAccount?.()
            if (index % 2 === 0) recorded += 1
            read += 1
        }
        return { read, recorded, last: read === users && users < page.limit }
    })
    return { auth: { sweepSecondFactorsSeen }, pages }
}

const progress = () => database.selectFrom('second_factor_sweep').selectAll().executeTakeFirst()
const always = { deadline: Number.POSITIVE_INFINITY }

describe('the one-time second-factor sweep', () => {
    it('does nothing, and writes no progress, for a provider without it', async () => {
        expect(await runSecondFactorSweep(db, {}, always)).toBeNull()
        expect(await progress()).toBeUndefined()
    })

    it('reads every user, page after page, marks itself done, and never sweeps again', async () => {
        const total = SECOND_FACTOR_SWEEP_PAGE * 2 + 30
        const { auth, pages } = provider(total)
        expect(await runSecondFactorSweep(db, auth, always)).toEqual({
            read: total,
            recorded: Math.ceil(total / 2),
            done: true,
        })
        expect(pages.map((page) => page.offset)).toEqual([0, SECOND_FACTOR_SWEEP_PAGE, SECOND_FACTOR_SWEEP_PAGE * 2])
        expect(await progress()).toMatchObject({ next_offset: total, done_at: expect.any(Date) })

        const again = provider(total)
        expect(await runSecondFactorSweep(db, again.auth, always)).toBeNull()
        expect(again.auth.sweepSecondFactorsSeen).not.toHaveBeenCalled()
    })

    it('stops where its time runs out, and the next tick goes on from the user after the last it read', async () => {
        let now = 0
        const clock = () => now
        // Each account takes a millisecond; the first tick has 150 of them.
        const { auth } = provider(400, { onAccount: () => (now += 1) })
        expect(await runSecondFactorSweep(db, auth, { deadline: 150, clock })).toEqual({
            read: 150,
            recorded: 75,
            done: false,
        })
        expect(await progress()).toMatchObject({ next_offset: 150, done_at: null })

        const next = provider(400)
        expect(await runSecondFactorSweep(db, next.auth, always)).toEqual({ read: 250, recorded: 125, done: true })
        expect(next.pages[0]?.offset).toBe(150)
    })

    it('saves the pages it finished before one that failed, throws, and a later tick starts that page again', async () => {
        const { auth } = provider(250, { fail: SECOND_FACTOR_SWEEP_PAGE + 7 })
        await expect(runSecondFactorSweep(db, auth, always)).rejects.toThrow('Clerk refused the write')
        expect(await progress()).toMatchObject({ next_offset: SECOND_FACTOR_SWEEP_PAGE, done_at: null })

        const next = provider(250)
        expect(await runSecondFactorSweep(db, next.auth, always)).toMatchObject({ done: true })
        expect(next.pages[0]?.offset).toBe(SECOND_FACTOR_SWEEP_PAGE)
    })

    it('a stale tick that overlaps never moves the offset back, nor undoes the sweep being done', async () => {
        // Tick A reads the progress (none), then waits inside its first page while tick B sweeps everything.
        let release: () => void = () => {}
        const held = new Promise<void>((resolve) => (release = resolve))
        const slow = {
            sweepSecondFactorsSeen: async () => {
                await held
                return { read: 40, recorded: 40, last: false }
            },
        }
        const a = runSecondFactorSweep(db, slow, { deadline: 1, clock: () => 0 })
        await new Promise((resolve) => setTimeout(resolve, 20))
        const { auth } = provider(230)
        expect(await runSecondFactorSweep(db, auth, always)).toMatchObject({ done: true })
        release()
        await a
        expect(await progress()).toMatchObject({ next_offset: 230, done_at: expect.any(Date) })
    })

    it('marks an instance with no users done on the first tick', async () => {
        const { auth } = provider(0)
        expect(await runSecondFactorSweep(db, auth, always)).toEqual({ read: 0, recorded: 0, done: true })
        expect(await progress()).toMatchObject({ next_offset: 0, done_at: expect.any(Date) })
    })

    it('starts nothing, and saves nothing new, when its time is already up', async () => {
        const { auth } = provider(10)
        expect(await runSecondFactorSweep(db, auth, { deadline: 0, clock: () => 1 })).toEqual({
            read: 0,
            recorded: 0,
            done: false,
        })
        expect(auth.sweepSecondFactorsSeen).not.toHaveBeenCalled()
    })
})
