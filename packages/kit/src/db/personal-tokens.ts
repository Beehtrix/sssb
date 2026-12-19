import { type Transaction, sql } from 'kysely'
import type { Credential } from '../core/abilities'
import type { DbPort } from '../ports/db'
import { recordAuditEventIn } from './audit'
import type { DB } from './schema'

/**
 * The personal API tokens' reads and writes (`personal_tokens`, migration 0038, safeinsights/sssb#108), each inside
 * `withTenant`, each filtering `tenant_id` explicitly as well as through the policy. Internal: the token service
 * (../server-lib/personal-tokens.ts) is the only caller, and it alone sees a token's text; here there is only its hash.
 */

/** Why a token stopped: the CHECK's list (0038). */
export type PersonalTokenRevokedReason = 'owner' | 'standing' | 'member-removed'

/** A token as its owner's list shows it: never its hash. */
export interface PersonalTokenRow {
    id: string
    orgId: string
    /** The team's name now, or null where the list was not read with it (a token just minted). */
    teamName: string | null
    label: string
    createdAt: string
    expiresAt: string | null
    lastUsedAt: string | null
    revokedAt: string | null
    revokedReason: PersonalTokenRevokedReason | null
}

/** A live token found by its hash: whose it is and where it acts. */
export interface LivePersonalToken {
    id: string
    tenantId: string
    orgId: string
    userId: string
}

/** How long a token's `last_used_at` is left alone after it is written: a busy CLI is not a write per request. */
const LAST_USED_GRANULARITY = '1 minute'

function iso(value: Date | string | null): string | null {
    if (value === null) return null
    return (value instanceof Date ? value : new Date(value)).toISOString()
}

function rowOf(row: {
    id: string
    org_id: string
    label: string
    created_at: Date | string
    expires_at: Date | string | null
    last_used_at: Date | string | null
    revoked_at: Date | string | null
    revoked_reason: string | null
    team_name?: string | null
}): PersonalTokenRow {
    return {
        id: row.id,
        orgId: row.org_id,
        teamName: row.team_name ?? null,
        label: row.label,
        createdAt: iso(row.created_at)!,
        expiresAt: iso(row.expires_at),
        lastUsedAt: iso(row.last_used_at),
        revokedAt: iso(row.revoked_at),
        revokedReason: row.revoked_reason as PersonalTokenRevokedReason | null,
    }
}

/** The most rows a person's list holds. */
export const PERSONAL_TOKENS_LISTED = 200

const LISTED = [
    'id',
    'org_id',
    'label',
    'created_at',
    'expires_at',
    'last_used_at',
    'revoked_at',
    'revoked_reason',
] as const

/** What {@link insertPersonalToken} stores. */
export interface NewPersonalToken {
    tenantId: string
    orgId: string
    userId: string
    label: string
    /** The token's SHA-256, 64 lowercase hex digits. */
    hash: string
    expiresAt: Date | null
    /** Who the audit row names as having minted it, with the credential they came with; the owner, normally. */
    audit: { actorUserId: string; credential?: Credential | null }
}

/**
 * How many live tokens one person may hold in one team. Past it a mint is refused: a token is cheap to make and hard
 * to account for, and a person who needs more has forgotten what the others are for.
 */
export const PERSONAL_TOKENS_MAX_LIVE = 25

/**
 * Stores a minted token and its `personal-token.created` audit row, in one transaction, and returns the row as its
 * owner's list shows it. It stores nothing, and returns:
 * - `'erasing'` while an erasure of the person in the tenant is running or settling: a mint racing the erasure's
 *   start must not put back what it deletes (the same guard as the people directory's sightings);
 * - `'too-many'` when the person already holds {@link PERSONAL_TOKENS_MAX_LIVE} live tokens in the team.
 *
 * A team of another tenant is refused by the foreign key (0038's pair), so `orgId` must be the tenant's.
 */
export async function insertPersonalToken(
    db: DbPort,
    token: NewPersonalToken,
): Promise<PersonalTokenRow | 'erasing' | 'too-many'> {
    const { tenantId, orgId, userId } = token
    return db.withTenant(tenantId, async (trx) => {
        const erasing = await trx
            .selectFrom('personal_data_requests')
            .select('id')
            .where('tenant_id', '=', tenantId)
            .where('kind', '=', 'erase')
            .where('state', 'in', ['running', 'settling'])
            .where('subject_user_id', '=', userId)
            .executeTakeFirst()
        if (erasing) return 'erasing'
        const live = await liveCount(trx, tenantId, orgId, userId)
        if (live >= PERSONAL_TOKENS_MAX_LIVE) return 'too-many'
        const row = await trx
            .insertInto('personal_tokens')
            .values({
                tenant_id: tenantId,
                org_id: orgId,
                user_id: userId,
                label: token.label,
                token_hash: token.hash,
                expires_at: token.expiresAt,
            })
            .returning(LISTED)
            .executeTakeFirstOrThrow()
        await recordAuditEventIn(db, trx, {
            orgId,
            actorUserId: token.audit.actorUserId,
            credential: token.audit.credential ?? null,
            action: 'personal-token.created',
            subjectType: 'PersonalToken',
            subjectId: row.id,
            detail: { owner: userId, expires: row.expires_at === null ? 'never' : 'set' },
        })
        return rowOf(row)
    })
}

async function liveCount(trx: Transaction<DB>, tenantId: string, orgId: string, userId: string): Promise<number> {
    const counted = await trx
        .selectFrom('personal_tokens')
        .select((eb) => eb.fn.countAll<string | number>().as('n'))
        .where('tenant_id', '=', tenantId)
        .where('org_id', '=', orgId)
        .where('user_id', '=', userId)
        .where('revoked_at', 'is', null)
        .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', sql<Date>`now()`)]))
        .executeTakeFirstOrThrow()
    return Number(counted.n)
}

/**
 * The live token whose hash is `hash` in the tenant (not revoked, not expired by the database's clock), or null; and,
 * when found, its `last_used_at` moved to now if it was not written in the last minute. The lookup is an equality on a
 * unique index of a SHA-256 of a 256-bit secret, so its timing says nothing about any token's text.
 */
export async function findAndTouchLivePersonalToken(
    db: DbPort,
    tenantId: string,
    hash: string,
): Promise<LivePersonalToken | null> {
    return db.withTenant(tenantId, async (trx) => {
        const found = await trx
            .selectFrom('personal_tokens')
            .select(['id', 'tenant_id', 'org_id', 'user_id'])
            .where('tenant_id', '=', tenantId)
            .where('token_hash', '=', hash)
            .where('revoked_at', 'is', null)
            .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', sql<Date>`now()`)]))
            .executeTakeFirst()
        if (!found) return null
        await trx
            .updateTable('personal_tokens')
            .set((eb) => ({ last_used_at: eb.fn('now') }))
            .where('tenant_id', '=', tenantId)
            .where('id', '=', found.id)
            .where('revoked_at', 'is', null)
            .where((eb) =>
                eb.or([
                    eb('last_used_at', 'is', null),
                    eb('last_used_at', '<', sql<Date>`now() - ${LAST_USED_GRANULARITY}::interval`),
                ]),
            )
            .execute()
        return { id: found.id, tenantId: found.tenant_id, orgId: found.org_id, userId: found.user_id }
    })
}

/**
 * Every token of `userId` in the tenant, every team's, newest first, revoked ones included, each with its team's name.
 * At most {@link PERSONAL_TOKENS_LISTED}: a person who has minted more sees their newest.
 */
export async function listPersonalTokens(db: DbPort, tenantId: string, userId: string): Promise<PersonalTokenRow[]> {
    return db.withTenant(tenantId, async (trx) => {
        const rows = await trx
            .selectFrom('personal_tokens as t')
            .innerJoin('organizations as o', (join) =>
                join.onRef('o.tenant_id', '=', 't.tenant_id').onRef('o.id', '=', 't.org_id'),
            )
            .select([
                't.id',
                't.org_id',
                't.label',
                't.created_at',
                't.expires_at',
                't.last_used_at',
                't.revoked_at',
                't.revoked_reason',
                'o.name as team_name',
            ])
            .where('t.tenant_id', '=', tenantId)
            .where('t.user_id', '=', userId)
            .orderBy('t.created_at', 'desc')
            .orderBy('t.id', 'desc')
            .limit(PERSONAL_TOKENS_LISTED)
            .execute()
        return rows.map(rowOf)
    })
}

/** Who revokes, for the audit row: a person (with their credential), or SSSB itself. */
export interface RevokedBy {
    actorUserId: string
    credential?: Credential | null
}

/**
 * Revokes the live token `id` of `userId` in the tenant, with its `personal-token.revoked` audit row in the same
 * transaction, and returns whether it did: false for a token that is not theirs, not in the tenant, or already revoked
 * (one answer for all three, so an id cannot be probed).
 */
export async function revokePersonalToken(
    db: DbPort,
    input: {
        tenantId: string
        userId: string
        id: string
        reason: PersonalTokenRevokedReason
        by: RevokedBy
    },
): Promise<boolean> {
    const { tenantId, userId, id } = input
    return db.withTenant(tenantId, async (trx) => {
        const revoked = await trx
            .updateTable('personal_tokens')
            .set((eb) => ({ revoked_at: eb.fn('now'), revoked_reason: input.reason }))
            .where('tenant_id', '=', tenantId)
            .where('user_id', '=', userId)
            .where('id', '=', id)
            .where('revoked_at', 'is', null)
            .returning(['id', 'org_id'])
            .executeTakeFirst()
        if (!revoked) return false
        await recordRevocation(db, trx, revoked, input.reason, input.by, userId)
        return true
    })
}

/**
 * Revokes every live token of `userId` in the team `orgId` (a person who left it, or lost their standing there), each
 * with its audit row, in one transaction, and returns how many. An expired token is left as it is: it acts as nobody.
 */
export async function revokePersonalTokensInTeam(
    db: DbPort,
    input: {
        tenantId: string
        orgId: string
        userId: string
        reason: PersonalTokenRevokedReason
        by: RevokedBy
    },
): Promise<number> {
    const { tenantId, orgId, userId } = input
    return db.withTenant(tenantId, async (trx) => {
        const revoked = await trx
            .updateTable('personal_tokens')
            .set((eb) => ({ revoked_at: eb.fn('now'), revoked_reason: input.reason }))
            .where('tenant_id', '=', tenantId)
            .where('org_id', '=', orgId)
            .where('user_id', '=', userId)
            .where('revoked_at', 'is', null)
            .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', sql<Date>`now()`)]))
            .returning(['id', 'org_id'])
            .execute()
        for (const row of revoked) await recordRevocation(db, trx, row, input.reason, input.by, userId)
        return revoked.length
    })
}

async function recordRevocation(
    db: DbPort,
    trx: Transaction<DB>,
    row: { id: string; org_id: string },
    reason: PersonalTokenRevokedReason,
    by: RevokedBy,
    owner: string,
): Promise<void> {
    await recordAuditEventIn(db, trx, {
        orgId: row.org_id,
        actorUserId: by.actorUserId,
        credential: by.credential ?? null,
        action: 'personal-token.revoked',
        subjectType: 'PersonalToken',
        subjectId: row.id,
        detail: { owner, reason },
    })
}
