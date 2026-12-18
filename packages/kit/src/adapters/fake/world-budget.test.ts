// @vitest-environment node
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RootOperationNode } from 'kysely'
import { DemoWorldFullError } from '../../ports/errors'
import { makeTestTmpDir } from '../../testing/tmp-dir'
import { setDataRoot } from './data-dir'
import {
    assertDemoWorldRoom,
    DEFAULT_DEMO_WORLD_MAX_BYTES,
    demoWorldBudgetPlugin,
    demoWorldFull,
    demoWorldMaxBytes,
    forgetDemoWorldUsage,
    noteDemoWorldWrite,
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
    writeFileSync(path.join(root, dir, name), Buffer.alloc(bytes))
}

const node = (kind: string) => ({ kind }) as unknown as RootOperationNode
const transform = (kind: string) =>
    demoWorldBudgetPlugin.transformQuery({ node: node(kind), queryId: { queryId: 'q' } })

describe('demoWorldMaxBytes', () => {
    it('is no bound at all outside a hosted demo, whatever DEMO_WORLD_MAX_BYTES says', () => {
        vi.stubEnv('DEMO_MODE', undefined)
        vi.stubEnv('DEMO_WORLD_MAX_BYTES', '10')
        expect(demoWorldMaxBytes()).toBeNull()
        fill('storage', 'big', 100)
        expect(demoWorldFull(1_000_000)).toBe(false)
        expect(() => assertDemoWorldRoom(1_000_000)).not.toThrow()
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
        vi.stubEnv('DEMO_WORLD_MAX_BYTES', '1000')
    })

    it("counts every world directory, the database's included, and nothing outside them", () => {
        fill('pglite', 'base', 400)
        fill('emails', 'one.json', 300)
        fill('snapshots/tour-start/pglite', 'base', 10_000)
        fill('not-the-world', 'x', 10_000)
        expect(demoWorldFull(300)).toBe(false)
        expect(demoWorldFull(301)).toBe(true)
        expect(() => assertDemoWorldRoom(301)).toThrow(DemoWorldFullError)
    })

    it('counts what was just written before the disk is read again, and reads it again after the interval', () => {
        vi.useFakeTimers({ now: 0, toFake: ['Date'] })
        fill('storage', 'a', 500)
        expect(demoWorldFull()).toBe(false)
        noteDemoWorldWrite(600)
        expect(demoWorldFull()).toBe(true)
        // The noted bytes were never written: the next reading of the disk forgets them.
        vi.setSystemTime(2_000)
        expect(demoWorldFull()).toBe(false)
    })

    it('a reset or a restore is read afresh at once', () => {
        vi.useFakeTimers({ now: 0, toFake: ['Date'] })
        fill('storage', 'a', 2_000)
        expect(demoWorldFull()).toBe(true)
        writeFileSync(path.join(root, 'storage', 'a'), Buffer.alloc(10))
        expect(demoWorldFull()).toBe(true)
        forgetDemoWorldUsage()
        expect(demoWorldFull()).toBe(false)
    })

    it('says so in the log, at most once a minute', () => {
        // Past any warning an earlier test of this file gave, in real time.
        vi.useFakeTimers({ now: Date.now() + 3_600_000, toFake: ['Date'] })
        fill('storage', 'a', 2_000)
        for (let i = 0; i < 3; i += 1) expect(() => assertDemoWorldRoom()).toThrow(DemoWorldFullError)
        expect(console.warn).toHaveBeenCalledTimes(1)
        expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('DEMO_WORLD_MAX_BYTES'))
    })

    it('the database refuses an INSERT, an UPDATE or a MERGE on a full world, and runs a read or a DELETE', () => {
        fill('pglite', 'base', 2_000)
        for (const kind of ['InsertQueryNode', 'UpdateQueryNode', 'MergeQueryNode']) {
            expect(() => transform(kind), kind).toThrow(DemoWorldFullError)
        }
        for (const kind of ['SelectQueryNode', 'DeleteQueryNode', 'RawNode']) {
            expect(transform(kind).kind, kind).toBe(kind)
        }
        forgetDemoWorldUsage()
        writeFileSync(path.join(root, 'pglite', 'base'), Buffer.alloc(10))
        expect(transform('InsertQueryNode').kind).toBe('InsertQueryNode')
    })
})

describe('WORLD_DIRS', () => {
    it('is the list a reset wipes: simulator-admin.ts takes it from here', async () => {
        const { readFileSync } = await import('node:fs')
        const admin = readFileSync(path.join(__dirname, 'simulator-admin.ts'), 'utf8')
        expect(admin).toContain('const LIVE_DIRS = WORLD_DIRS')
        expect(WORLD_DIRS).toContain('pglite')
        expect(WORLD_DIRS).not.toContain('snapshots')
    })
})
