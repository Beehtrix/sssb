import { AsyncLocalStorage } from 'node:async_hooks'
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
 * a hosted demo neither saves nor deletes) may take at most {@link demoWorldMaxBytes} of disk and hold at most
 * {@link MAX_DEMO_WORLD_FILES} files, and a write past either is refused with `DemoWorldFullError`, which
 * `mapPortError` (@sssb/kit/server-lib/route-respond) answers with 507 `{ "error": "demo-world-full" }`. A reset or a
 * restore replaces the world, and the count starts again.
 *
 * Who asks: the fake store (`put`, `copy`), the caught mail and SMS, the fake identity provider's invitations
 * ({@link reserveDemoWorldRoom}), and every `INSERT`, `UPDATE` and `MERGE` the fake database runs
 * ({@link demoWorldBudgetPlugin}); a read or a `DELETE` always runs. A page view's analytics event and the Hooks tab's
 * record of a delivery are dropped instead ({@link tryReserveDemoWorldRoom}), since a beacon or a record of a call must
 * never fail the request that made it, and a hosted demo catches no LLM request at all (./llm.ts). The database's
 * migrations and its seed ({@link exemptFromDemoWorldBound}) are never refused: a fresh world must always be able to
 * open. Nothing asks anywhere but a hosted demo: a developer's `next dev`, an e2e build and every real build write as
 * before.
 *
 * How it counts, so that no request walks the whole world but rarely (at a start, after a reset, a refusal a minute):
 *
 * - The stores (everything but `pglite/`) are read from disk when the bound is first asked after the process starts or
 *   the world was replaced, and from then on each write is charged when it is reserved, before it lands, so two at once
 *   cannot both pass. A write is charged a new file's bytes in whole disk blocks and one block more for its sidecar or
 *   directory, and an append to a file that exists its bytes; a file read from disk is charged its allocated blocks. A
 *   delete is not credited back, so the count only overstates: a write that does not fit reads the stores from disk
 *   again before it is refused, at most once a minute.
 * - The database (`pglite/`), whose files are as many as its tables and indexes whatever a visitor writes, is read from
 *   disk again at most every {@link DB_MEASURE_INTERVAL_MS}, and between two readings each write is charged what its
 *   values hold ({@link demoWorldBudgetPlugin}). The charge is an estimate: an index, a dead row an `UPDATE` leaves and the
 *   write-ahead log are counted at the next reading, so that is what a burst can overshoot by.
 * - The files a visitor can make are bounded too ({@link MAX_DEMO_WORLD_FILES}), since many small ones fill a disk's
 *   inodes before its bytes, and a reading of the disk stops once it has counted past that many.
 */
export function reserveDemoWorldRoom(bytes = 0, files = 1): () => void {
    if (!tryReserveDemoWorldRoom(bytes, files)) {
        warnFull()
        throw new DemoWorldFullError()
    }
    if (demoWorldMaxBytes() === null || exempt.getStore() === true) return () => {}
    const charged = charge(bytes, files)
    const counted = state.stores
    let released = false
    return () => {
        // Credited back only to the count it was charged to: a reset meanwhile started a new one.
        if (released || counted === null || counted !== state.stores) return
        released = true
        counted.bytes -= charged.bytes
        counted.files -= charged.files
    }
}

/**
 * Charges a write of `bytes` in `files` files to the world when it fits, and says whether it did; never refuses, and
 * charges nothing, anywhere but a hosted demo.
 */
export function tryReserveDemoWorldRoom(bytes = 0, files = 1): boolean {
    const max = demoWorldMaxBytes()
    if (max === null || exempt.getStore() === true) return true
    const charged = charge(bytes, files)
    const fits = () => {
        const used = usage()
        return used.bytes + charged.bytes <= max && used.files + charged.files <= MAX_DEMO_WORLD_FILES
    }
    if (!fits()) {
        // The count only overstates (a delete is never credited back; a write a reset raced is not counted at all), so
        // before refusing, the stores are read from disk again: at most once a minute, so that reading stays rare.
        if (Date.now() - state.storesReadAt < STORES_REREAD_INTERVAL_MS && Date.now() >= state.storesReadAt)
            return false
        state.stores = null
        if (!fits()) return false
    }
    state.stores!.bytes += charged.bytes
    state.stores!.files += charged.files
    return true
}

/** Whether a hosted demo's world is past its bound already, for a write that charges nothing of its own (a row). */
export function demoWorldFull(): boolean {
    const max = demoWorldMaxBytes()
    if (max === null || exempt.getStore() === true) return false
    const used = usage()
    return used.bytes > max || used.files > MAX_DEMO_WORLD_FILES
}

/** Runs `fn` with no bound: the database's migrations and seed, which a fresh world needs before anything else. */
export function exemptFromDemoWorldBound<T>(fn: () => Promise<T>): Promise<T> {
    return exempt.run(true, fn)
}

/** Forgets what was counted: a reset or a restore has just replaced the world. */
export function forgetDemoWorldUsage(): void {
    state.stores = null
    state.db = null
}

/** What the world takes, as the bound counts it: its disk bytes and its files. */
export function demoWorldUsage(): { bytes: number; files: number } {
    return usage()
}

/** Whether this server is a hosted demo (`DEMO_MODE=1`), read here as the registry reads it (../index.ts). */
export function isHostedDemo(): boolean {
    return process.env['DEMO_MODE'] === '1'
}

/** The most disk a hosted demo's world may take by default: 512 MiB. */
export const DEFAULT_DEMO_WORLD_MAX_BYTES = 512 * 1024 * 1024

/** The most files a hosted demo's world may hold. */
export const MAX_DEMO_WORLD_FILES = 50_000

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

const BLOCK = 4096
const DB_MEASURE_INTERVAL_MS = 2_000
const STORES_REREAD_INTERVAL_MS = 60_000

/**
 * The count, kept on `globalThis` as ./db.ts keeps the database: a server build can carry this module in more than one
 * chunk, and a reset in one must be seen by the writes of every other.
 */
interface BudgetState {
    exempt: AsyncLocalStorage<true>
    /** The stores' disk use, read once and then charged write by write; null until first asked. */
    stores: { bytes: number; files: number } | null
    /** The database's disk use as last read, and what its writes were charged since. */
    db: { bytes: number; files: number; at: number; pending: number } | null
    /** When the stores were last read from disk. */
    storesReadAt: number
    warnedAt: number
}
const globalBudget = globalThis as unknown as { __sssbDemoWorldBudget?: BudgetState }
const state: BudgetState = (globalBudget.__sssbDemoWorldBudget ??= {
    exempt: new AsyncLocalStorage<true>(),
    stores: null,
    db: null,
    storesReadAt: 0,
    warnedAt: 0,
})
const exempt = state.exempt

/**
 * A write's charge: a new file's bytes in whole blocks and a block more for its sidecar or directory; an append to a
 * file that exists (`files` 0), its bytes as they are.
 */
function charge(bytes: number, files: number): { bytes: number; files: number } {
    const written = Math.max(0, bytes)
    return files === 0
        ? { bytes: written, files: 0 }
        : { bytes: Math.ceil(written / BLOCK) * BLOCK + files * BLOCK, files }
}

function usage(): { bytes: number; files: number } {
    // The `turbopackIgnore` marks here and in `walk`: these are the world's data directories at run time, never code,
    // and a bundler that traced them as dynamic file access would ship the kit's source with the server (Next's
    // standalone output), as ./simulator-admin.ts says of its own.
    const root = dataRoot()
    if (state.stores === null) {
        const counted = { bytes: 0, files: 0 }
        for (const dir of WORLD_DIRS)
            if (dir !== 'pglite') walk(path.join(/*turbopackIgnore: true*/ root, dir), counted)
        state.stores = counted
        state.storesReadAt = Date.now()
    }
    if (state.db === null || Date.now() - state.db.at >= DB_MEASURE_INTERVAL_MS) {
        const counted = { bytes: 0, files: 0 }
        walk(path.join(/*turbopackIgnore: true*/ root, 'pglite'), counted)
        // Stamped after the walk, so a slow one is not read again at once; what the writes were charged is now on disk.
        state.db = { ...counted, at: Date.now(), pending: 0 }
    }
    return {
        bytes: state.stores.bytes + state.db.bytes + state.db.pending,
        files: state.stores.files + state.db.files,
    }
}

/**
 * Adds a path's disk use to `counted`: each file's allocated blocks (its length where the file system reports none) and
 * a block for each directory. It stops once past the file bound, which is already full; a path a reset removed while it
 * was read counts nothing.
 */
function walk(target: string, counted: { bytes: number; files: number }): void {
    if (counted.files > MAX_DEMO_WORLD_FILES) return
    let stat
    try {
        stat = statSync(/*turbopackIgnore: true*/ target)
    } catch {
        return
    }
    if (!stat.isDirectory()) {
        counted.files += 1
        counted.bytes += stat.blocks > 0 ? stat.blocks * 512 : stat.size
        return
    }
    counted.bytes += BLOCK
    let entries: string[]
    try {
        entries = readdirSync(/*turbopackIgnore: true*/ target)
    } catch {
        return
    }
    for (const entry of entries) walk(path.join(/*turbopackIgnore: true*/ target, entry), counted)
}

/** Says so in the server's log, at most once a minute: whoever runs the demo resets it, or raises the bound. */
function warnFull(): void {
    const now = Date.now()
    if (now - state.warnedAt < 60_000 && now >= state.warnedAt) return
    state.warnedAt = now
    const used = usage()
    console.warn(
        `SSSB demo: the world takes about ${used.bytes} bytes in ${used.files} files, at its bound of ` +
            `${demoWorldMaxBytes()} bytes (DEMO_WORLD_MAX_BYTES) or ${MAX_DEMO_WORLD_FILES} files, so writes are ` +
            'refused until it is reset from the Simulator (safeinsights/sssb#829).',
    )
}

const GROWING = new Set(['InsertQueryNode', 'UpdateQueryNode', 'MergeQueryNode'])

/** What a row costs beyond its values (its header, its share of an index), in the charge for a database write. */
const ROW_OVERHEAD = 128

/**
 * The fake database's half of the bound (./db.ts installs it): an `INSERT`, `UPDATE` or `MERGE` on a hosted demo is
 * charged what it writes (its values' bytes, and a row's overhead for each row) before it runs, and refused when that
 * does not fit, so a burst of large rows cannot all pass between two readings of the database; a read or a `DELETE`
 * always runs, and so do the migrations and the seed ({@link exemptFromDemoWorldBound}). It reads the root of a query
 * only: a write inside a `WITH` under a `SELECT`, or one written as raw SQL, is not seen.
 */
export const demoWorldBudgetPlugin: KyselyPlugin = {
    transformQuery(args: PluginTransformQueryArgs): RootOperationNode {
        if (!GROWING.has(args.node.kind) || demoWorldMaxBytes() === null || exempt.getStore() === true) return args.node
        const max = demoWorldMaxBytes()!
        const used = usage()
        const written = { bytes: 0, rows: 0 }
        measureValues(args.node, written)
        const charged = written.bytes + Math.max(1, written.rows) * ROW_OVERHEAD
        if (used.bytes + charged > max || used.files > MAX_DEMO_WORLD_FILES) {
            warnFull()
            throw new DemoWorldFullError()
        }
        state.db!.pending += charged
        return args.node
    },
    transformResult(args: PluginTransformResultArgs): Promise<QueryResult<UnknownRow>> {
        return Promise.resolve(args.result)
    },
}

/** Adds the bytes of every value a query node carries, and counts its rows of values, to `written`. */
function measureValues(node: unknown, written: { bytes: number; rows: number }): void {
    if (node === null || typeof node !== 'object') return
    if (Array.isArray(node)) {
        for (const item of node) measureValues(item, written)
        return
    }
    const kind = (node as { kind?: unknown }).kind
    if (kind === 'ValueNode') {
        written.bytes += valueBytes((node as { value: unknown }).value)
        return
    }
    if (kind === 'PrimitiveValueListNode') {
        written.rows += 1
        for (const value of (node as { values: readonly unknown[] }).values) written.bytes += valueBytes(value)
        return
    }
    if (kind === 'ValueListNode') written.rows += 1
    for (const child of Object.values(node)) measureValues(child, written)
}

function valueBytes(value: unknown): number {
    if (typeof value === 'string') return Buffer.byteLength(value)
    if (value instanceof Uint8Array) return value.byteLength
    if (value === null || value === undefined) return 0
    if (typeof value === 'object') {
        try {
            return Buffer.byteLength(JSON.stringify(value) ?? '')
        } catch {
            return 0
        }
    }
    return 8
}
