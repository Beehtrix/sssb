// @vitest-environment node
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RootOperationNode } from 'kysely'
import { DemoWorldFullError } from '../../ports/errors'
import { makeTestTmpDir } from '../../testing/tmp-dir'
import { setDataRoot } from './data-dir'
import {
    DEFAULT_DEMO_WORLD_MAX_BYTES,
    demoWorldBudgetPlugin,
    demoWorldFull,
    demoWorldMaxBytes,
    demoWorldUsage,
    exemptFromDemoWorldBound,
    forgetDemoWorldUsage,
    MAX_DEMO_WORLD_FILES,
    reserveDemoWorldRoom,
    tryReserveDemoWorldRoom,
    WORLD_DIRS,
} from './world-budget'

// safeinsights/sssb#829: a hosted demo's world has a size it may not grow past.
let previousRoot: string | undefined
let root: string

beforeEach(() => {
    root = makeTestTmpDir('sssb-world-budget-')
    previousRoot = setDataRoot(root)
    forgetDemoWorldUsage()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
    setDataRoot(previousRoot)
    vi.unstubAllEnvs()
    vi.useRealTimers()
    vi.restoreAllMocks()
    forgetDemoWorldUsage()
})

/** Writes `bytes` bytes into one of the world's directories. */
function fill(dir: string, name: string, bytes: number): void {
    mkdirSync(path.join(root, dir), { recursive: true })
    writeFileSync(path.join(root, dir, name), Buffer.alloc(bytes, 1))
}

const node = (kind: string) => ({ kind }) as unknown as RootOperationNode
const transform = (kind: string) =>
    demoWorldBudgetPlugin.transformQuery({ node: node(kind), queryId: { queryId: 'q' } })
const MB = 1024 * 1024

describe('demoWorldMaxBytes', () => {
    it('is no bound at all outside a hosted demo, whatever DEMO_WORLD_MAX_BYTES says', () => {
        vi.stubEnv('DEMO_MODE', undefined)
        vi.stubEnv('DEMO_WORLD_MAX_BYTES', '10')
        expect(demoWorldMaxBytes()).toBeNull()
        fill('storage', 'big', 100_000)
        expect(demoWorldFull()).toBe(false)
        expect(tryReserveDemoWorldRoom(1_000_000_000, MAX_DEMO_WORLD_FILES * 2)).toBe(true)
        expect(() => reserveDemoWorldRoom(1_000_000_000)).not.toThrow()
        expect(transform('InsertQueryNode').kind).toBe('InsertQueryNode')
    })

    it.each<[string | undefined, number]>([
        [undefined, DEFAULT_DEMO_WORLD_MAX_BYTES],
        ['2048', 2048],
        [' 2048 ', 2048],
        ['0', DEFAULT_DEMO_WORLD_MAX_BYTES],
        ['-5', DEFAULT_DEMO_WORLD_MAX_BYTES],
        ['1e9', DEFAULT_DEMO_WORLD_MAX_BYTES],
        ['lots', DEFAULT_DEMO_WORLD_MAX_BYTES],
        ['99999999999999999999', DEFAULT_DEMO_WORLD_MAX_BYTES],
    ])('on a hosted demo, DEMO_WORLD_MAX_BYTES=%j is %i', (value, expected) => {
        vi.stubEnv('DEMO_MODE', '1')
        vi.stubEnv('DEMO_WORLD_MAX_BYTES', value)
        expect(demoWorldMaxBytes()).toBe(expected)
    })
})

describe('on a hosted demo', () => {
    beforeEach(() => {
        vi.stubEnv('DEMO_MODE', '1')
        vi.stubEnv('DEMO_WORLD_MAX_BYTES', String(10 * MB))
    })

    it("counts disk blocks, a block per directory, and every world directory, the database's included, and no other", () => {
        fill('pglite', 'base', 3 * MB)
        fill('emails', 'one.json', 10)
        fill('snapshots/tour-start/pglite', 'base', 50 * MB)
        fill('not-the-world', 'x', 50 * MB)
        const used = demoWorldUsage()
        expect(used.files).toBe(2)
        // A 10-byte file still takes a block; each directory takes one.
        expect(used.bytes).toBeGreaterThanOrEqual(3 * MB + 4096 + 2 * 4096)
        expect(used.bytes).toBeLessThan(4 * MB)
    })

    it('charges a write before it lands, in whole blocks plus one, so a burst cannot all fit', () => {
        fill('pglite', 'base', 4 * MB)
        const results = Array.from({ length: 10 }, () => tryReserveDemoWorldRoom(MB))
        // 4 MiB used, 10 MiB bound: five more of 1 MiB and a block each fit, the sixth does not.
        expect(results.filter(Boolean)).toHaveLength(5)
        expect(() => reserveDemoWorldRoom(MB)).toThrow(DemoWorldFullError)
    })

    it('refuses the one write that would not fit, by its own size, and takes the one that would', () => {
        fill('pglite', 'base', 4 * MB)
        const room = 10 * MB - demoWorldUsage().bytes
        // A write is charged its bytes in whole blocks and one block more.
        const fits = Math.floor(room / 4096 - 1) * 4096
        expect(tryReserveDemoWorldRoom(fits + 4096, 1)).toBe(false)
        expect(tryReserveDemoWorldRoom(fits, 1)).toBe(true)
        expect(tryReserveDemoWorldRoom(1, 1)).toBe(false)
    })

    it('charges an append to a file that exists its bytes, not a block', () => {
        fill('pglite', 'base', MB)
        const before = demoWorldUsage().bytes
        for (let i = 0; i < 100; i += 1) expect(tryReserveDemoWorldRoom(300, 0)).toBe(true)
        expect(demoWorldUsage().bytes).toBe(before + 30_000)
        expect(demoWorldUsage().files).toBe(1)
    })

    it('reads the stores from disk again before refusing, at most once a minute, so what was deleted is free again', () => {
        vi.useFakeTimers({ now: 0, toFake: ['Date'] })
        fill('storage', 'big', 8 * MB)
        expect(tryReserveDemoWorldRoom(3 * MB)).toBe(false)
        // Deleted (as a store's delete leaves it): not credited back, and not read again within the minute.
        writeFileSync(path.join(root, 'storage', 'big'), Buffer.alloc(10, 1))
        vi.setSystemTime(30_000)
        expect(tryReserveDemoWorldRoom(3 * MB)).toBe(false)
        vi.setSystemTime(61_000)
        expect(tryReserveDemoWorldRoom(3 * MB)).toBe(true)
    })

    it('credits a write that did not land back, once, and only to the world it was charged to', () => {
        fill('pglite', 'base', 4 * MB)
        const before = demoWorldUsage().bytes
        const release = reserveDemoWorldRoom(5 * MB)
        expect(demoWorldUsage().bytes).toBeGreaterThan(before + 5 * MB)
        release()
        release()
        expect(demoWorldUsage().bytes).toBe(before)

        const stale = reserveDemoWorldRoom(MB)
        forgetDemoWorldUsage()
        const fresh = demoWorldUsage().bytes
        stale()
        expect(demoWorldUsage().bytes).toBe(fresh)
    })

    it('bounds the files, which fill a disk before its bytes when they are many and small', () => {
        vi.stubEnv('DEMO_WORLD_MAX_BYTES', String(1024 * MB))
        expect(tryReserveDemoWorldRoom(0, MAX_DEMO_WORLD_FILES)).toBe(true)
        expect(tryReserveDemoWorldRoom(0, 1)).toBe(false)
        expect(() => reserveDemoWorldRoom(0)).toThrow(DemoWorldFullError)
    })

    it('reads the stores from disk once, and the database again after its interval', () => {
        vi.useFakeTimers({ now: 0, toFake: ['Date'] })
        fill('pglite', 'base', MB)
        expect(demoWorldFull()).toBe(false)
        // A file no write of this process charged is not seen until the world is read again from scratch.
        fill('storage', 'dropped-in', 20 * MB)
        expect(demoWorldFull()).toBe(false)
        // The database is read again after its interval.
        fill('pglite', 'grown', 20 * MB)
        expect(demoWorldFull()).toBe(false)
        vi.setSystemTime(2_000)
        expect(demoWorldFull()).toBe(true)
    })

    it('a reset or a restore is read afresh at once', () => {
        fill('storage', 'a', 20 * MB)
        expect(demoWorldFull()).toBe(true)
        writeFileSync(path.join(root, 'storage', 'a'), Buffer.alloc(10, 1))
        expect(demoWorldFull()).toBe(true)
        forgetDemoWorldUsage()
        expect(demoWorldFull()).toBe(false)
    })

    it('says so in the log, at most once a minute', () => {
        // Past any warning an earlier test of this file gave, in real time.
        vi.useFakeTimers({ now: Date.now() + 3_600_000, toFake: ['Date'] })
        fill('storage', 'a', 20 * MB)
        for (let i = 0; i < 3; i += 1) expect(() => reserveDemoWorldRoom()).toThrow(DemoWorldFullError)
        expect(console.warn).toHaveBeenCalledTimes(1)
        expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('DEMO_WORLD_MAX_BYTES'))
    })

    it('the database refuses an INSERT, an UPDATE or a MERGE on a full world, and runs a read or a DELETE', () => {
        fill('pglite', 'base', 20 * MB)
        for (const kind of ['InsertQueryNode', 'UpdateQueryNode', 'MergeQueryNode']) {
            expect(() => transform(kind), kind).toThrow(DemoWorldFullError)
        }
        for (const kind of ['SelectQueryNode', 'DeleteQueryNode', 'RawNode']) {
            expect(transform(kind).kind, kind).toBe(kind)
        }
        forgetDemoWorldUsage()
        writeFileSync(path.join(root, 'pglite', 'base'), Buffer.alloc(10, 1))
        expect(transform('InsertQueryNode').kind).toBe('InsertQueryNode')
    })

    it('charges each database write what its values hold, so a burst of large rows cannot pass between two readings', () => {
        vi.useFakeTimers({ now: 0, toFake: ['Date'] })
        fill('pglite', 'base', MB)
        const row = (text: string) =>
            demoWorldBudgetPlugin.transformQuery({
                node: {
                    kind: 'InsertQueryNode',
                    values: {
                        kind: 'ValuesNode',
                        values: [{ kind: 'PrimitiveValueListNode', values: [text, 7, null] }],
                    },
                } as unknown as RootOperationNode,
                queryId: { queryId: 'q' },
            })
        const big = 'x'.repeat(2 * MB)
        const passed = Array.from({ length: 10 }, () => {
            try {
                row(big)
                return true
            } catch (error) {
                expect(error).toBeInstanceOf(DemoWorldFullError)
                return false
            }
        })
        // 1 MiB on disk and 10 MiB of bound: four rows of 2 MiB fit, the fifth does not, all within one reading.
        expect(passed.filter(Boolean)).toHaveLength(4)
        // The next reading of the disk replaces the charges with what the database really holds.
        vi.setSystemTime(2_000)
        expect(() => row(big)).not.toThrow()
    })

    it("never refuses the database's migrations and seed, nor charges what they write", async () => {
        fill('pglite', 'base', 20 * MB)
        await exemptFromDemoWorldBound(async () => {
            await Promise.resolve()
            expect(transform('InsertQueryNode').kind).toBe('InsertQueryNode')
            expect(() => reserveDemoWorldRoom(MB)).not.toThrow()
            expect(demoWorldFull()).toBe(false)
        })
        expect(() => transform('InsertQueryNode')).toThrow(DemoWorldFullError)
    })
})

describe('WORLD_DIRS', () => {
    it('is the list a reset wipes: simulator-admin.ts takes it from here', () => {
        const admin = readFileSync(path.join(__dirname, 'simulator-admin.ts'), 'utf8')
        expect(admin).toContain('const LIVE_DIRS = WORLD_DIRS')
    })

    it("names every directory the kit's source writes under .data, but the snapshots", () => {
        const src = path.join(__dirname, '..', '..')
        const named = new Set<string>()
        for (const file of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
            if (!file.endsWith('.ts') || file.includes('.test.')) continue
            for (const match of readFileSync(path.join(src, file), 'utf8').matchAll(/dataDir\('([a-z-]+)'/g)) {
                named.add(match[1]!)
            }
        }
        expect(named.has('storage')).toBe(true)
        named.delete('snapshots')
        expect([...named].filter((dir) => !(WORLD_DIRS as readonly string[]).includes(dir))).toEqual([])
    })
})
