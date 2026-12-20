import { randomUUID } from 'node:crypto'
import type { Selectable, Transaction, Updateable } from 'kysely'
import type { AccountDeletion } from '../ports/auth'
import type { Alongside, DbPort } from '../ports/db'
import { family, type PersonEraserCall } from './family'
import { toIso } from './jobs'
import type { DB } from './schema'

/**
 * The database half of personal-data requests (safeinsights/sssb#101): the framework's eraser, an app's generated
 * erasers, and the `personal_data_requests` table (migration 0023). Every function goes through `db.withTenant`, so
 * row-level security is the tenant boundary and every eraser runs in the tenant the caller names, as `app_user`.
 *
 * WHO MAY CALL THESE is not decided here. Each takes a tenant and a person and does what it says; authorizing the
 * person or operator who asked is the caller's (a route's `authorize`, the request service's checks).
 */

/** What a request is for. */
export type PersonalDataRequestKind = 'erase' | 'export'

/** Every state a request can be in (the table's CHECK). */
export const PERSONAL_DATA_REQUEST_STATES = [
    'requested',
    'held',
    'paused',
    'running',
    'settling',
    'done',
    'cancelled',
    'blocked',
    'expired',
] as const
export type PersonalDataRequestState = (typeof PERSONAL_DATA_REQUEST_STATES)[number]

/**
 * The OPEN states: a request in one of them is the person's one open request of its kind (the partial unique index,
 * `personal_data_requests_open_idx`). `done`, `cancelled` and `expired` are finished.
 */
export const OPEN_PERSONAL_DATA_REQUEST_STATES = [
    'requested',
    'held',
    'paused',
    'running',
    'settling',
    'blocked',
] as const satisfies readonly PersonalDataRequestState[]

/** The tables `sssb_erase_person` reports on, each with how many of its rows it changed or deleted. */
export const FRAMEWORK_ERASURE_COUNTS = [
    'notifications',
    'notification_prefs',
    'people_directory',
    'personal_tokens',
    'cli_login_codes',
    'device_logins',
    'agreement_acceptances',
    'audit_events',
    'jobs',
    'job_schedules',
    'webhook_endpoints',
    'webhook_deliveries',
    'inbound_emails',
    'notifications_redacted',
    'personal_data_requests',
] as const
export type FrameworkErasureCounts = Readonly<Record<(typeof FRAMEWORK_ERASURE_COUNTS)[number], number>>

/** The person to erase and the two replacements, as every eraser takes them (`@sssb/kit/db/family`). */
export type PersonErasureInput = PersonEraserCall

/**
 * A new replacement: `erased:<uuid>`, the only shape an eraser accepts. Call it twice for an erasure, once for the
 * evidence pseudonym and once for the unlinked token: they must differ.
 */
export function newErasureToken(): string {
    return `erased:${randomUUID()}`
}

/**
 * Cuts the person out of the FRAMEWORK's tables in `tenantId`, through `sssb_erase_person` (migration 0023, replaced
 * by 0024, 0028, 0039, 0040 and 0043; 0023 lists what it does per table), and returns how many rows each table had changed.
 * Idempotent: a second call with the same input changes nothing and returns zeros.
 *
 * It runs only for an erase request of the tenant in `running` or `settling` whose subject, addresses (a superset of
 * `input.emails`), pseudonym and unlinked token are the input's: open one (`openPersonalDataRequest` with
 * `state: 'running'` and both tokens, or move one there) first. It throws when the database refuses: no such request, a
 * replacement that is not `erased:<uuid>`, two equal replacements, an empty id, an id that is itself a replacement or
 * holds a `:`, an address that is not one.
 */
export async function erasePersonRows(
    db: DbPort,
    tenantId: string,
    input: PersonErasureInput,
): Promise<FrameworkErasureCounts> {
    const result = await db.withTenant(tenantId, (trx) => family.callPersonEraser(trx, 'sssb_erase_person', input))
    const counts = typeof result === 'string' ? (JSON.parse(result) as unknown) : result
    if (typeof counts !== 'object' || counts === null) {
        throw new Error('SSSB db: sssb_erase_person returned no counts')
    }
    const read = counts as Record<string, unknown>
    return Object.fromEntries(
        FRAMEWORK_ERASURE_COUNTS.map((table) => [table, Number(read[table] ?? 0)]),
    ) as FrameworkErasureCounts
}

/**
 * Cuts the person out of ONE app table through the eraser the app's migration generated for it
 * (`createPersonEraser` from `@sssb/kit/db/person-eraser`), and returns how many rows it changed or deleted.
 * Idempotent, and refuses what `erasePersonRows` refuses.
 */
export async function erasePersonFromTable(
    db: DbPort,
    tenantId: string,
    table: string,
    input: PersonErasureInput,
): Promise<number> {
    const result = await db.withTenant(tenantId, (trx) =>
        family.callPersonEraser(trx, `sssb_erase_from_${table}`, input),
    )
    return Number(result ?? 0)
}

/** One request, as the framework reads it. Instants are ISO-8601 strings. */
export interface PersonalDataRequest {
    id: string
    kind: PersonalDataRequestKind
    state: PersonalDataRequestState
    /** NULL once an erase is done, or an ended export's copies are confirmed gone. */
    subjectUserId: string | null
    /** NULL once an erase is done, or an ended export's copies are confirmed gone. */
    subjectEmails: string[] | null
    pseudonym: string | null
    unlinked: string | null
    requestedBy: string
    pauseReason: string | null
    lastError: string | null
    attempts: number
    holdUntil: string | null
    nextRunAt: string | null
    artifactKey: string | null
    expiresAt: string | null
    createdAt: string
    updatedAt: string
    completedAt: string | null
    /**
     * An erasure's account, as its first pass's `deleteAccount` left it; `unknown` from just before the call until its
     * answer is written (a call that failed or was cut off may have deleted it); null until then, and on an export.
     */
    accountOutcome: ErasureAccountOutcome | null
    /**
     * The invitation revocations the current pass's step 3 has finished, `<team slug> <address>` each (0025), which a
     * later run of the pass skips; null outside step 3 of a pass (cleared at `settling` and `done`), and on an export.
     */
    step3Done: string[] | null
    /**
     * When a run first left this erasure to the replay after a backup restore (`last_error` `erase.replay`), kept while
     * it waits (0030, safeinsights/sssb#379); stale, and to be read as no wait, under any other `lastError`.
     */
    replayWaitingSince: string | null
}

/** What an erasure's first pass left of the person's account: `deleteAccount`'s answer, or `unknown` (0025). */
export type ErasureAccountOutcome = AccountDeletion | 'unknown'

const isoOrNull = (value: unknown): string | null => (value === null || value === undefined ? null : toIso(value))

function toRequest(row: Selectable<DB['personal_data_requests']>): PersonalDataRequest {
    return {
        id: row.id,
        kind: row.kind as PersonalDataRequestKind,
        state: row.state as PersonalDataRequestState,
        subjectUserId: row.subject_user_id,
        subjectEmails: row.subject_emails === null ? null : [...row.subject_emails],
        pseudonym: row.pseudonym,
        unlinked: row.unlinked,
        requestedBy: row.requested_by,
        pauseReason: row.pause_reason,
        lastError: row.last_error,
        attempts: Number(row.attempts),
        holdUntil: isoOrNull(row.hold_until),
        nextRunAt: isoOrNull(row.next_run_at),
        artifactKey: row.artifact_key,
        expiresAt: isoOrNull(row.expires_at),
        createdAt: toIso(row.created_at),
        updatedAt: toIso(row.updated_at),
        completedAt: isoOrNull(row.completed_at),
        accountOutcome: row.account_outcome as ErasureAccountOutcome | null,
        step3Done: row.step3_done === null ? null : [...row.step3_done],
        replayWaitingSince: isoOrNull(row.replay_waiting_since),
    }
}

/** The columns a caller may set when it opens a request, or moves one. */
export interface PersonalDataRequestFields {
    /**
     * The person's addresses, lower-cased. A move sets it when a run finds an address the provider has verified since
     * the request opened, since the erasers refuse an address the request does not hold. (Opening a request takes them
     * as `subjectEmails` of its own.)
     */
    subjectEmails?: readonly string[]
    pseudonym?: string | null
    unlinked?: string | null
    pauseReason?: string | null
    lastError?: string | null
    attempts?: number
    holdUntil?: Date | string | null
    nextRunAt?: Date | string | null
    artifactKey?: string | null
    expiresAt?: Date | string | null
    accountOutcome?: ErasureAccountOutcome | null
    step3Done?: readonly string[] | null
    replayWaitingSince?: Date | string | null
}

/** The columns `PersonalDataRequestFields` sets. */
type FieldColumns = Pick<
    Updateable<DB['personal_data_requests']>,
    | 'subject_emails'
    | 'pseudonym'
    | 'unlinked'
    | 'pause_reason'
    | 'last_error'
    | 'attempts'
    | 'hold_until'
    | 'next_run_at'
    | 'artifact_key'
    | 'expires_at'
    | 'account_outcome'
    | 'step3_done'
    | 'replay_waiting_since'
>

function columnsOf(fields: PersonalDataRequestFields): FieldColumns {
    const columns: FieldColumns = {}
    if (fields.subjectEmails !== undefined) columns.subject_emails = [...fields.subjectEmails]
    if (fields.pseudonym !== undefined) columns.pseudonym = fields.pseudonym
    if (fields.unlinked !== undefined) columns.unlinked = fields.unlinked
    if (fields.pauseReason !== undefined) columns.pause_reason = fields.pauseReason
    if (fields.lastError !== undefined) columns.last_error = fields.lastError
    if (fields.attempts !== undefined) columns.attempts = fields.attempts
    if (fields.holdUntil !== undefined) columns.hold_until = fields.holdUntil
    if (fields.nextRunAt !== undefined) columns.next_run_at = fields.nextRunAt
    if (fields.artifactKey !== undefined) columns.artifact_key = fields.artifactKey
    if (fields.expiresAt !== undefined) columns.expires_at = fields.expiresAt
    if (fields.accountOutcome !== undefined) columns.account_outcome = fields.accountOutcome
    if (fields.step3Done !== undefined) columns.step3_done = fields.step3Done === null ? null : [...fields.step3Done]
    if (fields.replayWaitingSince !== undefined) columns.replay_waiting_since = fields.replayWaitingSince
    return columns
}

/** The unique index that holds one open request per person and kind; a violation of it means another request won. */
const OPEN_INDEX = 'personal_data_requests_open_idx'

/** The person's open request of `kind` in the tenant, if there is one. */
export async function findOpenPersonalDataRequest(
    db: DbPort,
    tenantId: string,
    kind: PersonalDataRequestKind,
    subjectUserId: string,
): Promise<PersonalDataRequest | null> {
    const row = await db.withTenant(tenantId, (trx) =>
        trx
            .selectFrom('personal_data_requests')
            .selectAll()
            .where('kind', '=', kind)
            .where('subject_user_id', '=', subjectUserId)
            .where('state', 'in', OPEN_PERSONAL_DATA_REQUEST_STATES)
            .executeTakeFirst(),
    )
    return row ? toRequest(row) : null
}

/**
 * Opens a request for the person, or CONVERGES on the one already open: a person has at most one open request of each
 * kind, so a second request (a double click, two operators at once, a retry) gets the first one back, `created: false`,
 * unchanged. Two that race both end with the same row: the loser's INSERT violates the open index, and it reads the
 * winner's. `alongside` runs in the transaction that opens one, never for one it converged on: the place for its
 * `-requested` event.
 */
export async function openPersonalDataRequest(
    db: DbPort,
    tenantId: string,
    input: {
        /**
         * The request's id: the database's own unless given. Only the replay after a backup restore gives one, reopening
         * the request a log entry names under that entry's id (`@sssb/kit/server-lib/personal-data`'s replay).
         */
        id?: string | undefined
        kind: PersonalDataRequestKind
        subjectUserId: string
        subjectEmails: readonly string[]
        requestedBy: string
        /** `requested` unless given; never a finished state. */
        state?: (typeof OPEN_PERSONAL_DATA_REQUEST_STATES)[number]
        /** When it opened: the caller's clock (the request's own time), else the database's. */
        createdAt?: Date | undefined
    } & PersonalDataRequestFields,
    alongside?: Alongside<PersonalDataRequest>,
): Promise<{ request: PersonalDataRequest; created: boolean }> {
    const { id, kind, subjectUserId, subjectEmails, requestedBy, state = 'requested', createdAt, ...fields } = input
    if (!(OPEN_PERSONAL_DATA_REQUEST_STATES as readonly string[]).includes(state)) {
        throw new Error(`SSSB personal data: a request cannot open as \`${state}\``)
    }
    const existing = await findOpenPersonalDataRequest(db, tenantId, kind, subjectUserId)
    if (existing) return { request: existing, created: false }
    try {
        const request = await db.withTenant(tenantId, async (trx) => {
            const row = await trx
                .insertInto('personal_data_requests')
                .values({
                    ...(id !== undefined && { id }),
                    tenant_id: tenantId,
                    kind,
                    state,
                    subject_user_id: subjectUserId,
                    subject_emails: [...subjectEmails],
                    requested_by: requestedBy,
                    ...(createdAt && { created_at: createdAt.toISOString() }),
                    ...columnsOf(fields),
                })
                .returningAll()
                .executeTakeFirstOrThrow()
            const opened = toRequest(row)
            await alongside?.(trx, opened)
            return opened
        })
        return { request, created: true }
    } catch (error) {
        if (!String(error instanceof Error ? error.message : error).includes(OPEN_INDEX)) throw error
        const winner = await findOpenPersonalDataRequest(db, tenantId, kind, subjectUserId)
        if (!winner) throw error
        return { request: winner, created: false }
    }
}

/**
 * Inserts several requests of the tenant through `trx`, the replay's batch of reopenings (safeinsights/sssb#842), in
 * one statement that skips any row a unique index refuses (`ON CONFLICT DO NOTHING`): an id another tick took, a person
 * with another open request of the kind (the open index, between rows of the batch too), a pseudonym or unlinked token
 * already held. Returns the requests it inserted; the caller takes the others one by one, as `openPersonalDataRequest`
 * would.
 */
export async function insertPersonalDataRequestsIn(
    trx: Transaction<DB>,
    tenantId: string,
    inputs: readonly ({
        id: string
        kind: PersonalDataRequestKind
        subjectUserId: string
        subjectEmails: readonly string[]
        requestedBy: string
        state: (typeof OPEN_PERSONAL_DATA_REQUEST_STATES)[number]
        createdAt: Date
    } & PersonalDataRequestFields)[],
): Promise<PersonalDataRequest[]> {
    if (inputs.length === 0) return []
    const rows = await trx
        .insertInto('personal_data_requests')
        .values(
            inputs.map(({ id, kind, subjectUserId, subjectEmails, requestedBy, state, createdAt, ...fields }) => ({
                id,
                tenant_id: tenantId,
                kind,
                state,
                subject_user_id: subjectUserId,
                subject_emails: [...subjectEmails],
                requested_by: requestedBy,
                created_at: createdAt.toISOString(),
                ...columnsOf(fields),
            })),
        )
        .onConflict((oc) => oc.doNothing())
        .returningAll()
        .execute()
    return rows.map(toRequest)
}

/** One request by its id in the tenant, or null. */
export async function getPersonalDataRequest(
    db: DbPort,
    tenantId: string,
    id: string,
): Promise<PersonalDataRequest | null> {
    const row = await db.withTenant(tenantId, (trx) =>
        trx.selectFrom('personal_data_requests').selectAll().where('id', '=', id).executeTakeFirst(),
    )
    return row ? toRequest(row) : null
}

/**
 * Moves a request from one of the states `from` names to `to`, setting `fields` on the way, in one guarded UPDATE.
 * Returns the moved request, or NULL when it was not in any of those states (someone else moved it first, or there is
 * no such request): the caller lost the race and does nothing.
 *
 * - `updated_at` is always set to `family.currentTime()`: the database's clock, or the world clock in a simulated world.
 * - Into `done`, `cancelled` or `expired`, `completed_at` is set unless it already was (an export expiring after it was
 *   done keeps the instant it was done).
 * - Into any finished state the unlinked token is nulled: kept beside the pseudonym, it would tie every value it
 *   replaced back to the person.
 * - An ERASE into `done` nulls the person's id and addresses, and its `requested_by`, where that is the person's own id,
 *   becomes the pseudonym: a done erase keeps the pseudonym and nothing that names the person.
 * - An EXPORT keeps its subject in every state, `cancelled` and `expired` too: while `done` only the subject may download
 *   the copy, and once ended the row must still say whose copies may remain, so an erasure of the person finds it. It
 *   loses it only where the caller says so (`forgetSubject`): the export's final cleanup, once its copies are confirmed
 *   gone.
 * - `sssb_erase_person` nulls the subject and the unlinked token on the person's other finished requests.
 *
 * `alongside` runs in the move's own transaction, only when it moved the request: the place for the move's audit event.
 */
export async function transitionPersonalDataRequest(
    db: DbPort,
    tenantId: string,
    id: string,
    move: { from: PersonalDataRequestState | readonly PersonalDataRequestState[]; to: PersonalDataRequestState } & {
        fields?: PersonalDataRequestFields
        /**
         * Moves it only while its next run is still this instant (null: unset): the fence of a run that claimed it
         * (`claimPersonalDataRequest`), so a run whose lease ran out and was claimed again by another writes nothing.
         */
        ifNextRunAt?: Date | null
        /**
         * Into `done`, `cancelled` or `expired`: when it finished, the caller's clock (the run's own time), else the
         * database's. A `completed_at` already set is kept either way.
         */
        completedAt?: Date | undefined
        /** Nulls the subject's id and addresses: an export's final cleanup, once its copies are confirmed gone. */
        forgetSubject?: boolean | undefined
    },
    alongside?: Alongside<PersonalDataRequest>,
): Promise<PersonalDataRequest | null> {
    const from = typeof move.from === 'string' ? [move.from] : [...move.from]
    if (from.length === 0) throw new Error('SSSB personal data: a transition needs at least one state to move from')
    const finished = move.to === 'done' || move.to === 'cancelled' || move.to === 'expired'
    return db.withTenant(tenantId, async (trx) => {
        const row = await trx
            .updateTable('personal_data_requests')
            .set((eb) => ({
                ...columnsOf(move.fields ?? {}),
                state: move.to,
                updated_at: family.currentTime(),
                ...(finished
                    ? {
                          completed_at: eb.fn.coalesce(
                              'completed_at',
                              move.completedAt === undefined ? family.currentTime() : eb.val(move.completedAt),
                          ),
                      }
                    : {}),
                // Finished: the unlinked token goes. Kept beside the pseudonym, it would tie every value it replaced
                // back to the person, and nothing runs for the request again.
                ...(finished ? { unlinked: null } : {}),
                // An erase forgets the person once done. An export keeps them until its final cleanup says so
                // (`forgetSubject`): while it is done the person may download it, and only they may; once ended, the row
                // is how an erasure of the person finds copies that may remain.
                ...(move.to === 'expired'
                    ? {
                          subject_user_id: eb
                              .case()
                              .when('kind', '=', 'export')
                              .then(eb.ref('subject_user_id'))
                              .else(null)
                              .end(),
                          subject_emails: eb
                              .case()
                              .when('kind', '=', 'export')
                              .then(eb.ref('subject_emails'))
                              .else(null)
                              .end(),
                      }
                    : {}),
                ...(move.to === 'done'
                    ? {
                          subject_user_id: eb
                              .case()
                              .when('kind', '=', 'erase')
                              .then(null)
                              .else(eb.ref('subject_user_id'))
                              .end(),
                          subject_emails: eb
                              .case()
                              .when('kind', '=', 'erase')
                              .then(null)
                              .else(eb.ref('subject_emails'))
                              .end(),
                          requested_by: eb
                              .case()
                              .when(
                                  eb.and([
                                      eb('kind', '=', 'erase'),
                                      eb('requested_by', '=', eb.ref('subject_user_id')),
                                  ]),
                              )
                              .then(
                                  eb.fn.coalesce(
                                      eb.val(move.fields?.pseudonym ?? null),
                                      eb.ref('pseudonym'),
                                      eb.ref('requested_by'),
                                  ),
                              )
                              .else(eb.ref('requested_by'))
                              .end(),
                      }
                    : {}),
                ...(move.forgetSubject === true ? { subject_user_id: null, subject_emails: null } : {}),
            }))
            .where('id', '=', id)
            .where('state', 'in', from)
            .$if(move.ifNextRunAt !== undefined, (qb) =>
                move.ifNextRunAt === null || move.ifNextRunAt === undefined
                    ? qb.where('next_run_at', 'is', null)
                    : qb.where('next_run_at', '=', move.ifNextRunAt),
            )
            .returningAll()
            .executeTakeFirst()
        if (!row) return null
        const moved = toRequest(row)
        await alongside?.(trx, moved)
        return moved
    })
}

/**
 * Revives a `cancelled` erase request whose subject another erasure has since nulled, for the replay after a backup
 * restore (`@sssb/kit/server-lib/personal-data`'s replay) only: its log entry proves it once finished, and the restored
 * database still holds values the entry names. In one guarded UPDATE it moves the request to `running`, due at
 * `nextRunAt`, naming `subjectUserId` and `subjectEmails` again with a fresh unlinked token, while it is still
 * `cancelled` with no subject. Returns the moved request, or null when it is not (another tick revived it first).
 */
export async function reviveCancelledErasure(
    db: DbPort,
    tenantId: string,
    id: string,
    revive: { subjectUserId: string; subjectEmails: readonly string[]; unlinked: string; nextRunAt: Date },
): Promise<PersonalDataRequest | null> {
    const row = await db.withTenant(tenantId, (trx) =>
        trx
            .updateTable('personal_data_requests')
            .set({
                state: 'running',
                subject_user_id: revive.subjectUserId,
                subject_emails: [...revive.subjectEmails],
                unlinked: revive.unlinked,
                next_run_at: revive.nextRunAt,
                last_error: null,
                attempts: 0,
                updated_at: family.currentTime(),
            })
            .where('id', '=', id)
            .where('tenant_id', '=', tenantId)
            .where('kind', '=', 'erase')
            .where('state', '=', 'cancelled')
            .where('subject_user_id', 'is', null)
            .returningAll()
            .executeTakeFirst(),
    )
    return row ? toRequest(row) : null
}

/**
 * Claims a request for one run, so two runs that overlap (two ticks, or a tick and a route) never both work on it: in
 * one guarded UPDATE it moves the next run to `leaseUntil`, only while the request is still in `state` and due at `now`
 * (its next run unset, or at or before `now`). Returns the claimed request, or null when it is not (another run
 * claimed it first, it moved, or it is not due). The state is unchanged; a run that ends early, or never ends, leaves
 * the request due again at `leaseUntil`.
 */
export async function claimPersonalDataRequest(
    db: DbPort,
    tenantId: string,
    id: string,
    claim: {
        state: PersonalDataRequestState
        now: Date
        leaseUntil: Date
        /** Counts the claim as an attempt (`attempts + 1`), in the same UPDATE: an export's run, which may never return. */
        countAttempt?: boolean
    },
): Promise<PersonalDataRequest | null> {
    const row = await db.withTenant(tenantId, (trx) =>
        trx
            .updateTable('personal_data_requests')
            .set((eb) => ({
                next_run_at: claim.leaseUntil,
                updated_at: family.currentTime(),
                ...(claim.countAttempt === true && { attempts: eb('attempts', '+', 1) }),
            }))
            .where('id', '=', id)
            .where('state', '=', claim.state)
            .where((eb) => eb.or([eb('next_run_at', 'is', null), eb('next_run_at', '<=', claim.now)]))
            .returningAll()
            .executeTakeFirst(),
    )
    return row ? toRequest(row) : null
}

/**
 * The tenant's requests in one of `states` whose next run is due (`next_run_at` at or before `now`), oldest due first,
 * at most `limit` of them: the tick's drain reads this for one tenant at a time.
 */
export async function listDuePersonalDataRequests(
    db: DbPort,
    tenantId: string,
    options: { states: readonly PersonalDataRequestState[]; now?: Date; limit?: number },
): Promise<PersonalDataRequest[]> {
    if (options.states.length === 0) return []
    const now = options.now ?? new Date()
    const limit = Math.max(1, Math.min(options.limit ?? 50, 500))
    const rows = await db.withTenant(tenantId, (trx) =>
        trx
            .selectFrom('personal_data_requests')
            .selectAll()
            .where('state', 'in', options.states)
            .where('next_run_at', 'is not', null)
            .where('next_run_at', '<=', now)
            .orderBy('next_run_at', 'asc')
            .orderBy('id', 'asc')
            .limit(limit)
            .execute(),
    )
    return rows.map(toRequest)
}

/**
 * The person's own requests in the tenant, newest first, at most `limit` (default 20): the profile's "Your data" section
 * reads the open erasure and the latest copy from them. An erasure that is `done` has forgotten its subject, so the
 * person's finished erasures are not among them; their finished exports are, until the export's cleanup forgets them.
 */
export async function listPersonalDataRequestsOfPerson(
    db: DbPort,
    tenantId: string,
    subjectUserId: string,
    limit = 20,
): Promise<PersonalDataRequest[]> {
    const rows = await db.withTenant(tenantId, (trx) =>
        trx
            .selectFrom('personal_data_requests')
            .selectAll()
            .where('tenant_id', '=', tenantId)
            .where('subject_user_id', '=', subjectUserId)
            .orderBy('created_at', 'desc')
            .orderBy('id', 'desc')
            .limit(Math.max(1, Math.min(limit, 100)))
            .execute(),
    )
    return rows.map(toRequest)
}

/**
 * The tenant's OPEN requests of both kinds, oldest first, at most `limit` (default 100): what an operator's list shows.
 * The tenant is filtered explicitly as well as by the table's policy.
 */
export async function listOpenPersonalDataRequests(
    db: DbPort,
    tenantId: string,
    limit = 100,
): Promise<PersonalDataRequest[]> {
    const rows = await db.withTenant(tenantId, (trx) =>
        trx
            .selectFrom('personal_data_requests')
            .selectAll()
            .where('tenant_id', '=', tenantId)
            .where('state', 'in', OPEN_PERSONAL_DATA_REQUEST_STATES)
            .orderBy('created_at', 'asc')
            .orderBy('id', 'asc')
            .limit(Math.max(1, Math.min(limit, 500)))
            .execute(),
    )
    return rows.map(toRequest)
}
