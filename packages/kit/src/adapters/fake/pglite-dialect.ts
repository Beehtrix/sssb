import { AsyncLocalStorage } from 'node:async_hooks'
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

/**
 * Every pglite this framework opens — the fake adapter's persisted one and the in-memory one the RLS
 * suite migrates — comes from here, so tests prove the engine configuration the app actually runs.
 *
 * The one override is `date` (OID 1082): handed back as the wire string (`'2026-10-03'`), exactly as
 * the real adapter's pool does (../real/db.ts says why). pglite's default would build a UTC-midnight
 * `Date` — a different wrong answer from `pg`'s local-midnight one, so without this the fake and the
 * real engine disagree on the same row. pglite parses array elements with the element type's parser,
 * so `date[]` follows without a second entry.
 *
 * `loadDataDir` opens a copy of a database another pglite dumped (`dumpDataDir`), roles and all: the conformance
 * suite's `personal-data` check erases each seed person on a fresh copy of one seeded database.
 */
export function openPglite(dataDir?: string, options: { loadDataDir?: Blob | File } = {}): PGlite {
    return new PGlite({
        ...(dataDir === undefined ? {} : { dataDir }),
        ...(options.loadDataDir === undefined ? {} : { loadDataDir: options.loadDataDir }),
        parsers: { [types.DATE]: (value: string) => value },
    })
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
        const result = await this.client.query<R>(compiledQuery.sql, [...compiledQuery.parameters])
        return {
            rows: result.rows,
            ...(result.affectedRows === undefined ? {} : { numAffectedRows: BigInt(result.affectedRows) }),
        }
    }

    streamQuery(): AsyncIterableIterator<never> {
        throw new Error('pglite does not support streaming queries')
    }
}
