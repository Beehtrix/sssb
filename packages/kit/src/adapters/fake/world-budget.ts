import { readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import type {
    KyselyPlugin,
    PluginTransformQueryArgs,
    PluginTransformResultArgs,
    QueryResult,
    RootOperationNode,
    UnknownRow,
} from 'kysely'
import { DemoWorldFullError } from '../../ports/errors'
import { dataRoot } from './data-dir'

/**
 * A hosted demo's world has a size it may not grow past (safeinsights/sssb#829).
 *
 * A hosted demo (`DEMO_MODE=1`) is driven by anyone who reaches it: the Simulator signs a visitor in as any person, and
 * from there every write of the app is theirs. Each write lands in the world's files under `.data/` (the database, the
 * store, caught mail), so without a bound a script could fill the server's disk until someone resets the world. This
 * module is that bound: the world's live directories ({@link WORLD_DIRS}: what a reset wipes, never `snapshots/`, which
 * a hosted demo neither saves nor deletes) may hold at most {@link demoWorldMaxBytes}, and a write that would grow them
 * past it is refused with `DemoWorldFullError`, which `mapPortError` (@sssb/kit/server-lib/route-respond) answers with
 * 507 `{ "error": "demo-world-full" }`. A reset or a restore replaces the world, and the count starts again.
 *
 * Who asks: the fake store (`put`, `copy`), the caught mail, SMS and webhook deliveries, the fake identity provider's
 * invitations, and every `INSERT`, `UPDATE` and `MERGE` the fake database runs ({@link demoWorldBudgetPlugin}); a
 * `DELETE` always runs. A page view's analytics event and the Hooks tab's record of a delivery are dropped instead,
 * since a beacon or a record of a call must never fail the request that made it, and a hosted demo catches no LLM
 * request at all (./llm.ts). Nothing asks anywhere but a hosted demo: a
 * developer's `next dev`, an e2e build and every real build write as before.
 *
 * Measured, not exact: the size is read from disk at most every {@link MEASURE_INTERVAL_MS}, and the bytes the store
 * and the catches write in between are added as they go; the database's growth shows at the next reading. A burst can
 * overshoot the bound by what the database takes in one interval, never more.
 */
export function assertDemoWorldRoom(bytes = 0): void {
    if (!demoWorldFull(bytes)) return
    warnFull()
    throw new DemoWorldFullError()
}

/** Whether a write of `bytes` would grow a hosted demo's world past its bound; never on any other server. */
export function demoWorldFull(bytes = 0): boolean {
    const max = demoWorldMaxBytes()
    if (max === null) return false
    return usedBytes() + bytes > max
}

/** What the world's live directories hold, as the bound last read it (at most {@link MEASURE_INTERVAL_MS} ago). */
export function demoWorldUsedBytes(): number {
    return usedBytes()
}

/** Counts bytes just written, until the next reading of the disk sees them. */
export function noteDemoWorldWrite(bytes: number): void {
    if (cache !== null) cache.bytes += bytes
}

/** Forgets the last reading: a reset or a restore has just replaced the world. */
export function forgetDemoWorldUsage(): void {
    cache = null
}

/** Whether this server is a hosted demo (`DEMO_MODE=1`), read here as the registry reads it (../index.ts). */
export function isHostedDemo(): boolean {
    return process.env['DEMO_MODE'] === '1'
}

/** The most a hosted demo's world may hold by default: 512 MiB. */
export const DEFAULT_DEMO_WORLD_MAX_BYTES = 512 * 1024 * 1024

/**
 * The bound, or null where there is none (anything but a hosted demo). `DEMO_WORLD_MAX_BYTES`, a whole number of bytes,
 * sets it for a demo whose disk is larger or smaller; any other value is ignored for the default.
 */
export function demoWorldMaxBytes(): number | null {
    if (!isHostedDemo()) return null
    const raw = process.env['DEMO_WORLD_MAX_BYTES']?.trim()
    const set = raw !== undefined && /^\d+$/.test(raw) ? Number(raw) : NaN
    return Number.isSafeInteger(set) && set > 0 ? set : DEFAULT_DEMO_WORLD_MAX_BYTES
}

/**
 * The world's live directories under `.data/`: what a reset wipes and a snapshot copies (./simulator-admin.ts), and
 * what the bound counts. Everything else there (`snapshots/`) outlives a reset.
 */
export const WORLD_DIRS = [
    'auth',
    'emails',
    'llm-requests',
    'analytics',
    'pglite',
    'storage',
    'simulator',
    'webhooks',
    'sms',
] as const

const MEASURE_INTERVAL_MS = 2_000

let cache: { bytes: number; at: number } | null = null

function usedBytes(): number {
    const now = Date.now()
    if (cache === null || now - cache.at >= MEASURE_INTERVAL_MS) {
        const root = dataRoot()
        cache = { bytes: WORLD_DIRS.reduce((sum, dir) => sum + sizeOf(path.join(root, dir)), 0), at: now }
    }
    return cache.bytes
}

/** The bytes under a path, its files' sizes summed; nothing for one a reset removed while it was read. */
function sizeOf(target: string): number {
    let stat
    try {
        stat = statSync(/*turbopackIgnore: true*/ target)
    } catch {
        return 0
    }
    if (!stat.isDirectory()) return stat.size
    let entries: string[]
    try {
        entries = readdirSync(/*turbopackIgnore: true*/ target)
    } catch {
        return 0
    }
    return entries.reduce((sum, entry) => sum + sizeOf(path.join(target, entry)), 0)
}

let warnedAt = 0

/** Says so in the server's log, at most once a minute: whoever runs the demo resets it, or raises the bound. */
function warnFull(): void {
    const now = Date.now()
    if (now - warnedAt < 60_000) return
    warnedAt = now
    console.warn(
        `SSSB demo: the world holds about ${usedBytes()} bytes, at its bound of ${demoWorldMaxBytes()} ` +
            '(DEMO_WORLD_MAX_BYTES), so writes are refused until it is reset from the Simulator (safeinsights/sssb#829).',
    )
}

const GROWING = new Set(['InsertQueryNode', 'UpdateQueryNode', 'MergeQueryNode'])

/**
 * The fake database's half of the bound (./db.ts installs it): an `INSERT`, `UPDATE` or `MERGE` on a hosted demo whose
 * world is full is refused before it runs; a read or a `DELETE` always runs. A query written as raw SQL is not seen.
 */
export const demoWorldBudgetPlugin: KyselyPlugin = {
    transformQuery(args: PluginTransformQueryArgs): RootOperationNode {
        if (GROWING.has(args.node.kind)) assertDemoWorldRoom()
        return args.node
    },
    transformResult(args: PluginTransformResultArgs): Promise<QueryResult<UnknownRow>> {
        return Promise.resolve(args.result)
    },
}
