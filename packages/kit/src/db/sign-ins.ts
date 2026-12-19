import type { ExpressionBuilder } from 'kysely'
import type { DbPort } from '../ports/db'
import { recordAuditEventIn } from './audit'
import { family } from './family'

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
            .where(({ not, exists, selectFrom }) =>
                not(
                    exists(
                        selectFrom('personal_data_requests')
                            .select('id')
                            .where('tenant_id', '=', tenantId)
                            .where('kind', '=', 'erase')
                            .where('state', 'in', ['running', 'settling'])
                            .where('subject_user_id', '=', userId),
                    ),
                ),
            )
            .where(withinDeadline(deadline))
            .where((eb) =>
                eb(
                    eb.fn('set_config', [eb.val('idle_in_transaction_session_timeout'), eb.val('10s'), eb.lit(true)]),
                    'is not',
                    null,
                ),
            )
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
        const erasing = await trx
            .selectFrom('personal_data_requests')
            .select('id')
            .where('tenant_id', '=', tenantId)
            .where('kind', '=', 'erase')
            .where('state', 'in', ['running', 'settling'])
            .where('subject_user_id', '=', userId)
            .limit(1)
            .executeTakeFirst()
        if (erasing !== undefined) return 'erasing'
        const inTime = await trx
            .selectNoFrom((eb) => eb.val(1).as('ok'))
            .where(withinDeadline(deadline))
            .executeTakeFirst()
        return inTime === undefined ? 'late' : 'exists'
    })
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
 * Records `sign-in.failed` for a refused token in its own tenant and team, unless the token already has one in the last
 * {@link FAILED_SIGN_IN_WINDOW_MS} (by the world clock where there is one, else the server's): the check and the insert
 * share a transaction, so a token refused on many servers at once writes a row or two, never one per request. Returns
 * whether it wrote one. The actor is the owner, with the token as the credential (`api-token` and its id) and as the
 * subject (`PersonalToken`). The window's check reads migration 0041's `audit_events_sign_in_failed_idx`.
 */
export async function recordFailedSignIn(db: DbPort, refused: FailedSignIn): Promise<boolean> {
    const now = db.now?.() ?? new Date()
    const since = new Date(now.getTime() - FAILED_SIGN_IN_WINDOW_MS).toISOString()
    return db.withTenant(refused.tenantId, async (trx) => {
        const recent = await trx
            .selectFrom('audit_events')
            .select('id')
            .where('tenant_id', '=', refused.tenantId)
            .where('action', '=', REFUSED)
            .where('credential_id', '=', refused.credentialId)
            .where('at', '>', since)
            .limit(1)
            .executeTakeFirst()
        if (recent !== undefined) return false
        await recordAuditEventIn(db, trx, {
            orgId: refused.orgId,
            actorUserId: refused.userId,
            credential: { kind: 'api-token', id: refused.credentialId },
            action: REFUSED,
            subjectType: 'PersonalToken',
            subjectId: refused.credentialId,
            detail: { reason: refused.reason },
        })
        return true
    })
}
