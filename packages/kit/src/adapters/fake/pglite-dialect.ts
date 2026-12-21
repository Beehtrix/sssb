import { AsyncLocalStorage } from 'node:async_hooks'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { PGlite, types } from '@electric-sql/pglite'
import {
    CompiledQuery,
    PostgresAdapter,
    PostgresIntrospector,
    PostgresQueryCompiler,
    type DatabaseConnection,
    type Dialect,
    type Driver,
    type Kysely,
    type QueryResult,
    type TransactionSettings,
} from 'kysely'
import { pgliteTemplate } from './pglite-template'

/**
 * Every pglite this framework opens — the fake adapter's persisted one and the in-memory one the RLS
 * suite migrates — comes from here, so tests prove the engine configuration the app actually runs.
 *
 * pglite's own value types differ from `pg`'s (and from the RDS Data API's, which copies `pg`) on the same row, so the
 * fake would pass code that production breaks. Each override below hands back what the real adapter's pool does
 * (../real/db.ts); `db/value-type-proofs.ts` runs one query through every engine and fails on any other JS type:
 * - `date` (OID 1082): the wire string (`'2026-10-03'`). pglite's default builds a UTC-midnight `Date`, a different
 *   wrong answer from `pg`'s local-midnight one. `date[]` follows, since pglite parses array elements with the element
 *   type's parser.
 * - `int8` (OID 20), so `count(*)`, `sum(int)` and every `bigint` column: the digits as a string, as `pg` returns
 *   them (it cannot hold 2^53 in a number). pglite's default is a number, or a BigInt past 2^53, which also makes
 *   `JSON.stringify` throw. `int8[]` follows. `numeric` is a string in both, and needs no override.
 * - `numeric[]` (OID 1231): an array of numbers, which is what `pg` does (its `numeric` is a string, its
 *   `numeric[]` an array of floats, measured with pg 8.23 and pg-types 2.2). pglite builds an array type's parser itself from the element's, so the constructor cannot override it:
 *   it is passed with every query (`ARRAY_PARSERS`).
 * - `bytea` (OID 17): a `Buffer`, as `pg` returns; pglite's default is a plain `Uint8Array` with no `toString('hex')`.
 *
 * Known difference left as it is: `interval` (`pg` builds a `PostgresInterval` object, pglite returns the text). No
 * table of the kit's has an `interval` column.
 *
 * `loadDataDir` opens a copy of a database another pglite dumped (`dumpDataDir`), roles and all: the conformance
 * suite's `personal-data` check erases each seed person on a fresh copy of one seeded database. Without one, a pglite
 * opened in memory or on an empty directory loads the test run's template where one is set, in
 * place of running `initdb` (./pglite-template.ts); nothing but SSSB's own test setup sets one.
 */
export function openPglite(dataDir?: string, options: { loadDataDir?: Blob | File } = {}): PGlite {
    const loadDataDir =
        options.loadDataDir ?? (dataDir === undefined || isEmptyDir(dataDir) ? pgliteTemplate() : undefined)
    return new PGlite({
        ...(dataDir === undefined ? {} : { dataDir }),
        ...(loadDataDir === undefined ? {} : { loadDataDir }),
        parsers: {
            [types.DATE]: (value: string) => value,
            [types.INT8]: (value: string) => value,
            [types.BYTEA]: (value: string) => Buffer.from(bytea(value)),
        },
    })
}

/** A directory with nothing in it, or none at all: where pglite would run `initdb`. */
function isEmptyDir(dir: string): boolean {
    return !existsSync(/*turbopackIgnore: true*/ dir) || readdirSync(/*turbopackIgnore: true*/ dir).length === 0
}

const bytea = (value: string): Uint8Array => types.parsers[types.BYTEA]!(value) as Uint8Array

/** `numeric[]`'s type OID, which `pg` parses as an array of floats (its `numeric` is a string). */
const NUMERIC_ARRAY_OID = 1231

/**
 * The parsers a query is passed rather than the constructor: pglite derives an array type's parser from its element's,
 * and ignores one the constructor gives for the array's own OID, while a query's own is used.
 */
const ARRAY_PARSERS = {
    [NUMERIC_ARRAY_OID]: (value: string) => types.arrayParser(value, Number.parseFloat, NUMERIC_ARRAY_OID),
}

/**
 * ONE ENGINE PER DATA DIRECTORY. `@sssb/kit` takes pglite as a peer, over more than one of its majors (the guide says
 * which), and each pglite major is a PostgreSQL major: 0.5 runs 18, 0.6 runs 19. A pglite cannot open a directory
 * another major wrote, and says only that it "failed to initialize properly" (safeinsights/sssb#328). So a persisted
 * world is opened through `pgliteReady`, which explains that failure: the directory's major (its `PG_VERSION`), the
 * installed engine's, and the fix. The failure is all it explains. Nothing is checked before the open, because the
 * installed engine says which major it runs only once it runs: pglite exposes no version, and asking a fresh one costs
 * an initdb, 2-6 s measured on a laptop, which every dev server start would pay. A pglite of another major leaves the
 * directory as it was (measured 2026-12-15, 0.6.3 on a directory 0.5.17 wrote: byte for byte), so letting it try costs
 * nothing. A snapshot restore checks before it touches the world (`assertSnapshotEngine`), since a refusal there must
 * leave the live world alone.
 */

/** The PostgreSQL major a pglite data directory was written by, from its `PG_VERSION`; null when it holds none. */
export function dataDirPostgresMajor(dir: string): number | null {
    const file = path.join(/*turbopackIgnore: true*/ dir, 'PG_VERSION')
    if (!existsSync(/*turbopackIgnore: true*/ file)) return null
    const major = Number.parseInt(readFileSync(/*turbopackIgnore: true*/ file, 'utf8').trim(), 10)
    return Number.isInteger(major) ? major : null
}

async function postgresMajorOf(client: PGlite): Promise<number> {
    const { rows } = await client.query<{ server_version_num: string }>('SHOW server_version_num')
    const major = Math.floor(Number(rows[0]?.server_version_num) / 10_000)
    // A failed ask, never a remembered NaN: whoever asks next asks again.
    if (!Number.isInteger(major) || major <= 0) throw new Error('pglite reported no server_version_num')
    return major
}

let installedMajor: Promise<number> | undefined

/**
 * The installed pglite's PostgreSQL major: remembered from the first world that opened, else asked of a throwaway
 * in-memory pglite (the initdb above). Asked again after a failed ask.
 */
export function installedPostgresMajor(): Promise<number> {
    installedMajor ??= (async () => {
        const probe = openPglite()
        try {
            return await postgresMajorOf(probe)
        } finally {
            await probe.close()
        }
    })().catch((error: unknown) => {
        installedMajor = undefined
        throw error
    })
    return installedMajor
}

/** A pglite data directory written by another PostgreSQL major than the installed pglite runs. */
export class PgliteEngineMismatchError extends Error {
    constructor(dir: string, written: number, installed: number, what: 'world' | 'snapshot') {
        const subject =
            what === 'world'
                ? `The simulated world's database at ${dir}`
                : `The snapshot's database at ${dir} cannot be restored: it`
        const fix =
            what === 'world'
                ? "Delete that directory (or the app's whole .data directory) and restart the dev server, or reset the world " +
                  "from the Simulator's Snapshots tab: either starts a fresh world from the seed."
                : 'Delete the snapshot, or save it again from a world the installed pglite opened. The live world is unchanged.'
        super(
            `${subject} was written by PostgreSQL ${written}, and the installed @electric-sql/pglite runs PostgreSQL ` +
                `${installed}, which cannot open it. ${fix} To keep it as it is, install the pglite version that wrote it.`,
        )
        this.name = 'PgliteEngineMismatchError'
    }
}

/**
 * Waits for a pglite opened on `dataDir` to start. When it fails to, and the directory was written by another
 * PostgreSQL major than the installed pglite runs, throws `PgliteEngineMismatchError` in place of pglite's own error;
 * any other failure is rethrown as it came.
 */
export async function pgliteReady(client: PGlite, dataDir: string): Promise<void> {
    try {
        await client.waitReady
    } catch (error) {
        const written = dataDirPostgresMajor(dataDir)
        const installed = written === null ? null : await installedPostgresMajor().catch(() => null)
        if (written !== null && installed !== null && installed !== written) {
            throw new PgliteEngineMismatchError(dataDir, written, installed, 'world')
        }
        throw error
    }
    // Remembered for a later snapshot restore, which then asks no throwaway engine. A failed ask costs the world
    // nothing: the restore asks again.
    if (installedMajor === undefined) {
        const asked = postgresMajorOf(client)
        installedMajor = asked
        await asked.catch(() => {
            if (installedMajor === asked) installedMajor = undefined
        })
    }
}

/** Refuses a snapshot whose database another PostgreSQL major wrote, before a restore touches the live world. */
export async function assertSnapshotEngine(snapshotDataDir: string): Promise<void> {
    const written = dataDirPostgresMajor(snapshotDataDir)
    if (written === null) return
    const installed = await installedPostgresMajor()
    if (installed !== written) throw new PgliteEngineMismatchError(snapshotDataDir, written, installed, 'snapshot')
}

/**
 * Minimal Kysely dialect over pglite, promoted from spikes/kysely-pglite (the community
 * `kysely-pglite` package predates kysely's `kysely/migration` export split and fails to load).
 *
 * pglite is a single connection with no concurrent transactions, so the driver hands out one
 * shared connection serialized by a mutex — fine for dev and tests, and one more reason all
 * tenant context is transaction-scoped (`SET LOCAL`), never session-level.
 *
 * One connection also means that code inside a transaction which asks for a connection of its own (a nested
 * `withTenant`, a `getDb()` read) waits for the transaction that is waiting for it, forever and without a word. On real
 * Postgres the same code runs, in a second transaction, which is the other half of the mistake. So the work that
 * `insideTransaction` runs is marked, and a connection asked for from inside it, before it has settled, is refused.
 */
export class PGliteDialect implements Dialect {
    private readonly client: PGlite
    /** Whether the calling code runs inside work `insideTransaction` started, and that work has not settled yet. */
    readonly #inside = new AsyncLocalStorage<{ open: boolean }>()

    constructor(client: PGlite) {
        this.client = client
    }

    createAdapter() {
        return new PostgresAdapter()
    }
    createDriver(): Driver {
        return new PGliteDriver(this.client, () => this.#inside.getStore()?.open === true)
    }
    /** Runs `work`, the body of a transaction of this dialect's, so that a connection asked for inside it is refused. */
    async insideTransaction<T>(work: () => Promise<T>): Promise<T> {
        const scope = { open: true }
        try {
            return await this.#inside.run(scope, work)
        } finally {
            // Whatever the work left running keeps this store: from here it may wait its turn like any other code.
            scope.open = false
        }
    }
    createQueryCompiler() {
        return new PostgresQueryCompiler()
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- kysely's Dialect interface signature
    createIntrospector(db: Kysely<any>) {
        return new PostgresIntrospector(db)
    }
}

class PGliteDriver implements Driver {
    readonly #connection: PGliteConnection
    #tail: Promise<void> = Promise.resolve()
    #release: () => void = () => {}
    readonly #insideTransaction: () => boolean

    constructor(client: PGlite, insideTransaction: () => boolean) {
        this.#connection = new PGliteConnection(client)
        this.#insideTransaction = insideTransaction
    }

    async init(): Promise<void> {}

    async acquireConnection(): Promise<DatabaseConnection> {
        if (this.#insideTransaction()) {
            throw new Error(
                'SSSB fake database: code inside a withTenant transaction asked for a connection of its own (a nested ' +
                    'withTenant, or a getDb() read). There is one connection here, so it would wait forever; on real ' +
                    'Postgres it would run in a separate transaction. Use the `trx` the callback was handed. To write ' +
                    'an audit row in it, call recordAuditEventIn(db, trx, …) from @sssb/kit/db/audit, not recordAuditEvent.',
            )
        }
        const prev = this.#tail
        let release!: () => void
        this.#tail = new Promise<void>((resolve) => (release = resolve))
        await prev
        this.#release = release
        return this.#connection
    }

    async releaseConnection(): Promise<void> {
        this.#release()
    }

    async beginTransaction(connection: DatabaseConnection, settings: TransactionSettings): Promise<void> {
        const parts = ['begin']
        if (settings.accessMode) parts.push(settings.accessMode)
        if (settings.isolationLevel) parts.push(`isolation level ${settings.isolationLevel}`)
        await connection.executeQuery(CompiledQuery.raw(parts.join(' ')))
    }

    async commitTransaction(connection: DatabaseConnection): Promise<void> {
        await connection.executeQuery(CompiledQuery.raw('commit'))
    }

    async rollbackTransaction(connection: DatabaseConnection): Promise<void> {
        await connection.executeQuery(CompiledQuery.raw('rollback'))
    }

    // Deliberately a no-op: Kysely's own db.destroy() is never called on this instance. The real
    // close path is closeFakeDb() in ./db.ts, which closes the cached raw PGlite client directly.
    async destroy(): Promise<void> {}
}

class PGliteConnection implements DatabaseConnection {
    private readonly client: PGlite

    constructor(client: PGlite) {
        this.client = client
    }

    async executeQuery<R>(compiledQuery: CompiledQuery): Promise<QueryResult<R>> {
        const result = await this.client.query<R>(compiledQuery.sql, [...compiledQuery.parameters], {
            parsers: ARRAY_PARSERS,
        })
        return {
            rows: result.rows,
            ...(result.affectedRows === undefined ? {} : { numAffectedRows: BigInt(result.affectedRows) }),
        }
    }

    streamQuery(): AsyncIterableIterator<never> {
        throw new Error('pglite does not support streaming queries')
    }
}
