import type { ExpressionBuilder, Transaction } from 'kysely'
import type { DbPort } from '../ports/db'
import { family } from './family'
import type { DB } from './schema'

/**
 * The sign-in rows of the audit trail (safeinsights/sssb#959, safeinsights/sssb#108), each written inside `withTenant`
 * as `app_user`, with the INSERT the trail grants and nothing more. Internal: the auth port's sign-in recorder
 * (../adapters/sign-in-audit.ts) and SSSB's personal API tokens' refusal recorder (../server-lib/failed-sign-ins.ts)
 * are the only callers.
 */

/** The verb of a browser session first seen acting in a team. */
const SIGNED_IN = 'sign-in.succeeded'

/** The verb of a refused personal API token that matched its row. */
const REFUSED = 'sign-in.failed'

/**
 * How long after its writer read the request a sign-in row may still land, by the database's clock: what every writer
 * sets its deadline to (`new Date(Date.now() + SIGN_IN_WRITE_DEADLINE_MS)`), far inside an erasure's settle pass.
 */
export const SIGN_IN_WRITE_DEADLINE_MS = 2 * 60 * 1_000

/** The furthest ahead of the database's clock a write's deadline may be (writes are given two minutes). */
const DEADLINE_LEAD_MAX_MS = 3 * 60 * 1_000

/** A session's hash as the detail holds it: the first 16 hex digits of a SHA-256. */
const SESSION_HASH = /^[0-9a-f]{16}$/

/** One browser session, first seen acting in a team. */
export interface SessionSighting {
    tenantId: string
    orgId: string
    /** The person, as their session names them. */
    userId: string
    /** The first 16 hex digits of the SHA-256 of the identity provider's session id: never the id itself. */
    session: string
    /** When the session began, as an ISO 8601 instant, where the provider says. */
    startedAt?: string
}

/** What {@link recordSessionSignIn} did, and when it wrote nothing, why. */
export type SessionSignInOutcome = 'written' | 'exists' | 'erasing' | 'late'

/**
 * Records `sign-in.succeeded` for a session in a team, in ONE statement, at most once: the partial unique index of
 * migration 0041 (`audit_events_sign_in_session_key`) holds one row per tenant, team and session hash, and the insert
 * does nothing on a conflict. The row's time is the world clock where there is one (`DbPort.now`), else the database's
 * own; its actor and subject are the person, its credential the session (with no id: the hash is in the detail).
 *
 * It says what became of the sighting: `written`; `exists` (the session's row was already there); `erasing` (an erasure
 * of the person in the tenant is running or settling, and a session that outlives the erasure's start must not add a row
 * naming them after its pass); or `late` (`deadline` has passed by the database's clock, or is more than three minutes
 * ahead of it, so a write held up, as by a server function frozen mid-write, never lands late). Only when the insert
 * wrote nothing, a second read in the same transaction tells the three apart; `late` is the one a caller may try again. The same statement sets
 * `idle_in_transaction_session_timeout` for its own transaction, so one left open after it is ended within seconds, as
 * the people directory's sightings are (./people-directory.ts).
 */
export async function recordSessionSignIn(
    db: DbPort,
    sighting: SessionSighting,
    deadline: Date,
): Promise<SessionSignInOutcome> {
    const { tenantId, orgId, userId, session, startedAt } = sighting
    if (!SESSION_HASH.test(session)) throw new Error('recordSessionSignIn: the session must be 16 lowercase hex digits')
    if (userId === '' || userId.includes(':')) throw new Error("recordSessionSignIn: the user id must be a person's")
    const detail = startedAt === undefined ? { session } : { session, startedAt: new Date(startedAt).toISOString() }
    const worldClock = db.now?.().toISOString()
    return db.withTenant(tenantId, async (trx) => {
        const source = trx
            .selectNoFrom((eb) => [
                family.scopedTenant().as('tenant_id'),
                eb.cast<string>(eb.val(orgId), 'uuid').as('org_id'),
                eb.cast<string>(eb.val(userId), 'text').as('actor_user_id'),
                eb.cast<string>(eb.val(SIGNED_IN), 'text').as('action'),
                eb.cast<string>(eb.val('User'), 'text').as('subject_type'),
                eb.cast<string>(eb.val(userId), 'text').as('subject_id'),
                eb.cast<string>(eb.val('session'), 'text').as('credential_kind'),
                worldClock === undefined
                    ? family.writeTime().as('at')
                    : eb.cast<string>(eb.val(worldClock), 'timestamptz').as('at'),
                family.json(detail).as('detail'),
            ])
            .where(noErasureUnderWay(tenantId, userId))
            .where(withinDeadline(deadline))
            .where(endsIdleTransaction)
        const result = await trx
            .insertInto('audit_events')
            .columns([
                'tenant_id',
                'org_id',
                'actor_user_id',
                'action',
                'subject_type',
                'subject_id',
                'credential_kind',
                'at',
                'detail',
            ])
            .expression(source)
            // No conflict target: the only unique key a new row can meet is 0041's partial index (the id is a fresh
            // random uuid), whose expression column Kysely's builder cannot name.
            .onConflict((oc) => oc.doNothing())
            .executeTakeFirst()
        if (Number(result.numInsertedOrUpdatedRows ?? 0) > 0) return 'written'
        return whyNotWritten(trx, tenantId, userId, deadline, 'exists')
    })
}

/**
 * The condition that declines a row while an erasure of the person runs or settles in the tenant: a write that outlives
 * the erasure's start must not add a row naming them after its pass.
 */
function noErasureUnderWay(tenantId: string, userId: string) {
    return ({ not, exists, selectFrom }: ExpressionBuilder<DB, never>) =>
        not(exists(erasuresUnderWay(selectFrom, tenantId, userId)))
}

/** The person's erase requests in the tenant that are running or settling. */
function erasuresUnderWay(selectFrom: ExpressionBuilder<DB, never>['selectFrom'], tenantId: string, userId: string) {
    return selectFrom('personal_data_requests')
        .select('id')
        .where('tenant_id', '=', tenantId)
        .where('kind', '=', 'erase')
        .where('state', 'in', ['running', 'settling'])
        .where('subject_user_id', '=', userId)
}

/**
 * The condition that the team's `sign-in.failed` rows since `since` (the owner's alone, given `owner`) number fewer than
 * `cap`. It counts at most `cap` rows, so the check reads no more of a busy team's window than that.
 */
function fewerFailedInWindow(tenantId: string, orgId: string, since: string, cap: number, owner?: string) {
    return (eb: ExpressionBuilder<DB, never>) =>
        eb(
            eb
                .selectFrom(
                    eb
                        .selectFrom('audit_events')
                        .select('id')
                        .where('tenant_id', '=', tenantId)
                        .where('org_id', '=', orgId)
                        .where('action', '=', REFUSED)
                        .where('at', '>', since)
                        .$if(owner !== undefined, (rows) => rows.where('actor_user_id', '=', owner ?? ''))
                        .limit(cap)
                        .as('in_window'),
                )
                .select((count) => count.fn.countAll().as('n')),
            '<',
            cap,
        )
}

/**
 * Sets `idle_in_transaction_session_timeout` for the statement's own transaction, as a condition that always holds, so
 * a transaction left open after the write is ended within seconds, as the people directory's sightings are.
 */
function endsIdleTransaction(eb: ExpressionBuilder<DB, never>) {
    return eb(
        eb.fn('set_config', [eb.val('idle_in_transaction_session_timeout'), eb.val('10s'), eb.lit(true)]),
        'is not',
        null,
    )
}

/**
 * Why a writer's insert wrote nothing, read in its own transaction: `erasing` (an erasure of the person is running or
 * settling), else `late` (the deadline has passed by the database's clock, or is too far ahead of it), else
 * `otherwise`, the writer's own reason (a row already there).
 */
async function whyNotWritten<Otherwise extends string>(
    trx: Transaction<DB>,
    tenantId: string,
    userId: string,
    deadline: Date,
    otherwise: Otherwise,
): Promise<'erasing' | 'late' | Otherwise> {
    // A scalar subquery: the id of one such request, or null, read alike on every driver.
    const erasing = await trx
        .selectNoFrom(({ selectFrom }) => erasuresUnderWay(selectFrom, tenantId, userId).limit(1).as('erasure'))
        .executeTakeFirst()
    if ((erasing?.erasure ?? null) !== null) return 'erasing'
    const inTime = await trx
        .selectNoFrom((eb) => eb.val(1).as('ok'))
        .where(withinDeadline(deadline))
        .executeTakeFirst()
    return inTime === undefined ? 'late' : otherwise
}

/** The two conditions that keep a write inside its deadline: before it, and not more than the lead's maximum ahead. */
function withinDeadline(deadline: Date) {
    return <DB, TB extends keyof DB>(eb: ExpressionBuilder<DB, TB>) =>
        eb.and([
            eb(family.writeTime(), '<', eb.cast<string>(eb.val(deadline.toISOString()), 'timestamptz')),
            eb(
                family.writeTime(),
                '>',
                eb.cast<string>(
                    eb.val(new Date(deadline.getTime() - DEADLINE_LEAD_MAX_MS).toISOString()),
                    'timestamptz',
                ),
            ),
        ])
}

/** Why a personal API token that matched its row was refused: the detail's `reason`. */
export type FailedSignInReason = 'revoked' | 'expired' | 'standing'

/** A refused personal API token, as its row names it: never the token. */
export interface FailedSignIn {
    tenantId: string
    orgId: string
    /** The token's owner. */
    userId: string
    /** The token's row id. */
    credentialId: string
    reason: FailedSignInReason
}

/** How long one token's `sign-in.failed` row stands for every refusal after it: at most one row per token in it. */
export const FAILED_SIGN_IN_WINDOW_MS = 15 * 60 * 1_000

/**
 * About the most `sign-in.failed` rows one person's tokens write in one team in a {@link FAILED_SIGN_IN_WINDOW_MS}: the
 * binding limit (safeinsights/sssb#108's review). Each token writes one row in the window, so this is twenty of the
 * person's dead tokens tried against the team in fifteen minutes, past any honest use; and it is per person, so one
 * member replaying their own dead tokens cannot use up the team's room and silence everyone else's refusals.
 */
export const FAILED_SIGN_IN_OWNER_CAP = 20

/**
 * About the most `sign-in.failed` rows one team takes in a {@link FAILED_SIGN_IN_WINDOW_MS}, every person's together:
 * the backstop that keeps the team's trail bounded however many people's tokens are tried, at about 48,000 rows a day,
 * which the retention purge keeps up with.
 *
 * Both caps are counted in the insert's own statement, which takes no lock: on real Postgres, statements that run at
 * the same instant each count the same committed rows, so a window can pass a cap by about as many refusals as were
 * written at once (on pglite, one connection, it never passes). A `standing` refusal, the one row that says an owner is
 * gone from the team, is never capped: its owner's live tokens bound it, and it is revoked after it.
 */
export const FAILED_SIGN_IN_TEAM_CAP = 500

/** What {@link recordFailedSignIn} did, and when it wrote nothing, why. */
export type FailedSignInOutcome = 'written' | 'recent' | 'capped' | 'erasing' | 'late'

/**
 * Records `sign-in.failed` for a refused token in its own tenant and team, in ONE statement, as
 * {@link recordSessionSignIn} records a session: the actor is the owner, with the token as the credential (`api-token`
 * and its id) and as the subject (`PersonalToken`), the detail its `reason`, the time the world clock's where there is
 * one, else the database's own.
 *
 * It says what became of the refusal: `written`; `recent` (the token already has a row in the last
 * {@link FAILED_SIGN_IN_WINDOW_MS}, by the world clock where there is one, else the server's: the check is part of the
 * insert, so a token refused on many servers at once writes a row or two, never one per request; it reads migration
 * 0041's `audit_events_sign_in_failed_idx`); `capped` (the owner already has {@link FAILED_SIGN_IN_OWNER_CAP} such rows in
 * the team in the same window, or the team {@link FAILED_SIGN_IN_TEAM_CAP}, counted in the same insert from 0029's
 * `audit_events_org_at_id_idx`, without a lock, so refusals at the same instant may pass either by about their number;
 * never for a `standing` refusal); `erasing` (an erasure of the owner in the tenant is running or settling,
 * and a refusal that outlives the erasure's start must not add a row naming them after its pass); or `late` (`deadline`
 * has passed by the database's clock, or is more than three minutes ahead of it, so a write held up, as by a server
 * function frozen mid-write, never lands after the erasure's settle pass). `late` is the one a caller may try again.
 */
export async function recordFailedSignIn(
    db: DbPort,
    refused: FailedSignIn,
    deadline: Date,
): Promise<FailedSignInOutcome> {
    const { tenantId, orgId, userId, credentialId, reason } = refused
    const now = db.now?.() ?? new Date()
    const since = new Date(now.getTime() - FAILED_SIGN_IN_WINDOW_MS).toISOString()
    const worldClock = db.now?.().toISOString()
    return db.withTenant(tenantId, async (trx) => {
        const source = trx
            .selectNoFrom((eb) => [
                family.scopedTenant().as('tenant_id'),
                eb.cast<string>(eb.val(orgId), 'uuid').as('org_id'),
                eb.cast<string>(eb.val(userId), 'text').as('actor_user_id'),
                eb.cast<string>(eb.val(REFUSED), 'text').as('action'),
                eb.cast<string>(eb.val('PersonalToken'), 'text').as('subject_type'),
                eb.cast<string>(eb.val(credentialId), 'text').as('subject_id'),
                eb.cast<string>(eb.val('api-token'), 'text').as('credential_kind'),
                eb.cast<string>(eb.val(credentialId), 'text').as('credential_id'),
                worldClock === undefined
                    ? family.writeTime().as('at')
                    : eb.cast<string>(eb.val(worldClock), 'timestamptz').as('at'),
                family.json({ reason }).as('detail'),
            ])
            .where(({ not, exists, selectFrom }) =>
                not(
                    exists(
                        selectFrom('audit_events')
                            .select('id')
                            .where('tenant_id', '=', tenantId)
                            .where('action', '=', REFUSED)
                            .where('credential_id', '=', credentialId)
                            .where('at', '>', since),
                    ),
                ),
            )
            .$if(reason !== 'standing', (query) =>
                query
                    .where(fewerFailedInWindow(tenantId, orgId, since, FAILED_SIGN_IN_OWNER_CAP, userId))
                    .where(fewerFailedInWindow(tenantId, orgId, since, FAILED_SIGN_IN_TEAM_CAP)),
            )
            .where(noErasureUnderWay(tenantId, userId))
            .where(withinDeadline(deadline))
            .where(endsIdleTransaction)
        const result = await trx
            .insertInto('audit_events')
            .columns([
                'tenant_id',
                'org_id',
                'actor_user_id',
                'action',
                'subject_type',
                'subject_id',
                'credential_kind',
                'credential_id',
                'at',
                'detail',
            ])
            .expression(source)
            .executeTakeFirst()
        if (Number(result.numInsertedOrUpdatedRows ?? 0) > 0) return 'written'
        const why = await whyNotWritten(trx, tenantId, userId, deadline, 'held')
        if (why !== 'held') return why
        const own = await trx
            .selectFrom('audit_events')
            .select('id')
            .where('tenant_id', '=', tenantId)
            .where('action', '=', REFUSED)
            .where('credential_id', '=', credentialId)
            .where('at', '>', since)
            .executeTakeFirst()
        return own === undefined ? 'capped' : 'recent'
    })
}
