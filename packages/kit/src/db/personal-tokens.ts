import type { Transaction } from 'kysely'
import type { Credential } from '../core/abilities'
import type { DbPort } from '../ports/db'
import { recordAuditEventIn, recordAuditEventsIn } from './audit'
import { currentInstant, family } from './family'
import type { DB } from './schema'

/**
 * The personal API tokens' reads and writes (`personal_tokens`, migration 0039, safeinsights/sssb#108), each inside
 * `withTenant`, each filtering `tenant_id` explicitly as well as through the policy. Internal: the token service
 * (../server-lib/personal-tokens.ts) is the only caller, and it alone sees a token's text; here there is only its hash.
 */

/**
 * Why a token stopped: the CHECK's list (0039, and 0044's `restore` and `second-factor`). `restore`: a database restore
 * was detected, and every live token of the tenant was revoked (../server-lib/personal-token-restore-guard.ts);
 * `second-factor`: minted without a second factor, and the deployment now requires one of its person.
 */
export type PersonalTokenRevokedReason = 'owner' | 'standing' | 'member-removed' | 'restore' | 'second-factor'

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

/** A token found by its hash: whose it is and where it acts. */
export interface PersonalTokenOwner {
    id: string
    tenantId: string
    orgId: string
    userId: string
}

/** A live token found by its hash: whose it is, where it acts, when it was minted and whether with a second factor. */
export interface LivePersonalToken extends PersonalTokenOwner {
    /** When it was minted (the row's `created_at`), as an ISO string. */
    createdAt: string
    /** Whether the minting session had passed a second factor (0044); `false` for every token minted before it. */
    secondFactor: boolean
}

/** How long a token's `last_used_at` is left alone after it is written: a busy CLI is not a write per request. */
const LAST_USED_GRANULARITY_MS = 60_000

/** How long a mint may take, by the database's clock, before it stores nothing (see {@link insertPersonalToken}). */
const MINT_DEADLINE_MS = 2 * 60 * 1_000

/** The furthest ahead of the database's clock a mint's deadline may be: a server clock running ahead cannot stretch it. */
const MINT_DEADLINE_LEAD_MAX_MS = 3 * 60 * 1_000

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

/** The most revoked or expired tokens a person's list holds, newest first: their live ones are always listed. */
export const PERSONAL_TOKENS_LISTED = 100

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
    /** Whether the session that minted it, or approved its login, had passed a second factor. */
    secondFactor: boolean
    /** Who the audit row names as having minted it, with the credential they came with; the owner, normally. */
    audit: { actorUserId: string; credential?: Credential | null; via?: string }
}

/**
 * How many live tokens one person may hold in one team. Past it a mint is refused: a token is cheap to make and hard
 * to account for, and a person who needs more has forgotten what the others are for.
 */
export const PERSONAL_TOKENS_MAX_LIVE = 25

/**
 * How many tokens one person may mint in one team in a day, revoked ones included: the live cap alone would let a
 * mint-and-revoke loop grow the table and the team's audit trail without bound.
 */
export const PERSONAL_TOKENS_MAX_DAILY = 50

const DAY_MS = 86_400_000

/**
 * Stores a minted token and its `personal-token.created` audit row, in one transaction, and returns the row as its
 * owner's list shows it. It stores nothing, and returns:
 * - `'erasing'` while an erasure of the person in the tenant is running or settling: a mint racing the erasure's
 *   start must not put back what it deletes;
 * - `'too-many'` when the person already holds {@link PERSONAL_TOKENS_MAX_LIVE} live tokens in the team, or has minted
 *   {@link PERSONAL_TOKENS_MAX_DAILY} there in the last day (soft bounds: two mints at the same instant may each pass
 *   one by one);
 * - `'late'` once two minutes have passed since the mint began: its deadline is the server's clock plus two minutes,
 *   judged by the database's clock, so a server clock more than two minutes behind the database's, or more than a
 *   minute ahead of it, makes every mint `late`.
 *
 * The same guard as the people directory's sightings (./people-directory.ts): after the tenant scope's own setting,
 * the transaction's first statement is the insert, whose source checks all three and sets
 * `idle_in_transaction_session_timeout`, so a server frozen before its commit is cut off within seconds, long before
 * an erasure's settle pass runs the eraser again, and it locks nothing another request waits on before then.
 *
 * A team of another tenant is refused by the foreign key (0039's pair), so `orgId` must be the tenant's.
 */
export async function insertPersonalToken(
    db: DbPort,
    token: NewPersonalToken,
): Promise<PersonalTokenRow | 'erasing' | 'too-many' | 'late'> {
    const { tenantId, orgId, userId } = token
    const deadline = new Date(Date.now() + MINT_DEADLINE_MS)
    const since = new Date(Date.now() - DAY_MS)
    return db.withTenant(tenantId, async (trx) => {
        const source = trx
            .selectNoFrom((eb) => [
                eb.cast<string>(eb.val(tenantId), 'uuid').as('tenant_id'),
                eb.cast<string>(eb.val(orgId), 'uuid').as('org_id'),
                eb.cast<string>(eb.val(userId), 'text').as('user_id'),
                eb.cast<string>(eb.val(token.label), 'text').as('label'),
                eb.cast<string>(eb.val(token.hash), 'text').as('token_hash'),
                eb.cast<string | null>(eb.val(token.expiresAt?.toISOString() ?? null), 'timestamptz').as('expires_at'),
                eb.cast<boolean>(eb.val(token.secondFactor), 'boolean').as('second_factor'),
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
            .where((eb) => eb(eb.fn('clock_timestamp'), '<', eb.cast(eb.val(deadline.toISOString()), 'timestamptz')))
            .where((eb) =>
                eb(
                    eb.fn('clock_timestamp'),
                    '>',
                    eb.cast(
                        eb.val(new Date(deadline.getTime() - MINT_DEADLINE_LEAD_MAX_MS).toISOString()),
                        'timestamptz',
                    ),
                ),
            )
            .where((eb) =>
                eb(
                    eb
                        .selectFrom('personal_tokens')
                        .select((count) => count.fn.countAll().as('n'))
                        .where('tenant_id', '=', tenantId)
                        .where('org_id', '=', orgId)
                        .where('user_id', '=', userId)
                        .where('revoked_at', 'is', null)
                        .where((live) =>
                            live.or([live('expires_at', 'is', null), live('expires_at', '>', family.currentTime())]),
                        ),
                    '<',
                    PERSONAL_TOKENS_MAX_LIVE,
                ),
            )
            .where((eb) =>
                eb(
                    eb
                        .selectFrom('personal_tokens')
                        .select((count) => count.fn.countAll().as('n'))
                        .where('tenant_id', '=', tenantId)
                        .where('org_id', '=', orgId)
                        .where('user_id', '=', userId)
                        .where('created_at', '>', since),
                    '<',
                    PERSONAL_TOKENS_MAX_DAILY,
                ),
            )
            .where((eb) =>
                eb(
                    eb.fn('set_config', [eb.val('idle_in_transaction_session_timeout'), eb.val('10s'), eb.lit(true)]),
                    'is not',
                    null,
                ),
            )
        const row = await trx
            .insertInto('personal_tokens')
            .columns(['tenant_id', 'org_id', 'user_id', 'label', 'token_hash', 'expires_at', 'second_factor'])
            .expression(source)
            .returning(LISTED)
            .executeTakeFirst()
        if (!row) return whyNotStored(trx, tenantId, orgId, userId, since)
        await recordAuditEventIn(db, trx, {
            orgId,
            actorUserId: token.audit.actorUserId,
            credential: token.audit.credential ?? null,
            action: 'personal-token.created',
            subjectType: 'PersonalToken',
            subjectId: row.id,
            detail: {
                owner: userId,
                expires: row.expires_at === null ? 'never' : 'set',
                ...(token.audit.via === undefined ? {} : { via: token.audit.via }),
            },
        })
        return rowOf(row)
    })
}

/** Why the guarded insert stored nothing: an erasure, the cap, or else its deadline. */
async function whyNotStored(
    trx: Transaction<DB>,
    tenantId: string,
    orgId: string,
    userId: string,
    since: Date,
): Promise<'erasing' | 'too-many' | 'late'> {
    const erasing = await trx
        .selectFrom('personal_data_requests')
        .select('id')
        .where('tenant_id', '=', tenantId)
        .where('kind', '=', 'erase')
        .where('state', 'in', ['running', 'settling'])
        .where('subject_user_id', '=', userId)
        .executeTakeFirst()
    if (erasing) return 'erasing'
    if ((await liveCount(trx, tenantId, orgId, userId)) >= PERSONAL_TOKENS_MAX_LIVE) return 'too-many'
    const minted = await trx
        .selectFrom('personal_tokens')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .where('tenant_id', '=', tenantId)
        .where('org_id', '=', orgId)
        .where('user_id', '=', userId)
        .where('created_at', '>', since)
        .executeTakeFirstOrThrow()
    return Number(minted.n) >= PERSONAL_TOKENS_MAX_DAILY ? 'too-many' : 'late'
}

async function liveCount(trx: Transaction<DB>, tenantId: string, orgId: string, userId: string): Promise<number> {
    const counted = await trx
        .selectFrom('personal_tokens')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .where('tenant_id', '=', tenantId)
        .where('org_id', '=', orgId)
        .where('user_id', '=', userId)
        .where('revoked_at', 'is', null)
        .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', family.currentTime())]))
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
            .select(['id', 'tenant_id', 'org_id', 'user_id', 'created_at', 'second_factor'])
            .where('tenant_id', '=', tenantId)
            .where('token_hash', '=', hash)
            .where('revoked_at', 'is', null)
            .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', family.currentTime())]))
            .executeTakeFirst()
        if (!found) return null
        await trx
            .updateTable('personal_tokens')
            .set({ last_used_at: family.currentTime() })
            .where('tenant_id', '=', tenantId)
            .where('id', '=', found.id)
            .where('revoked_at', 'is', null)
            .where((eb) =>
                eb.or([
                    eb('last_used_at', 'is', null),
                    // The clock `last_used_at` is stamped on (the world clock, in a simulated world), for a write that only
                    // saves writes: a skew moves when the next one lands.
                    eb('last_used_at', '<', new Date(currentInstant().getTime() - LAST_USED_GRANULARITY_MS)),
                ]),
            )
            .execute()
        return {
            id: found.id,
            tenantId: found.tenant_id,
            orgId: found.org_id,
            userId: found.user_id,
            createdAt: iso(found.created_at)!,
            secondFactor: found.second_factor === true,
        }
    })
}

/**
 * How many days after a token stopped (revoked, or expired) a refusal of it is still recorded. A script or a tool left
 * running somewhere keeps trying its dead token, and the first week of refusals tells the person and the team that
 * something still holds it; past that, the same refusals say nothing new, and it is the long tail of dead tokens, kept
 * until their owner's erasure, that left the rows a holder could write with no bound (safeinsights/sssb#108's review).
 */
const DEAD_TOKEN_RECORDED_DAYS = 7

/** A token whose hash matched a row that is no longer live: whose it is, where it acted, and why it stopped. */
export interface DeadPersonalToken extends PersonalTokenOwner {
    /** `revoked` when it was revoked (whether or not it has also expired), else `expired`. */
    reason: 'revoked' | 'expired'
    /** Why it was revoked (the row's `revoked_reason`), or null for a token that only expired. */
    revokedReason: PersonalTokenRevokedReason | null
    /**
     * It stopped (was revoked, or expired) more than {@link DEAD_TOKEN_RECORDED_DAYS} days ago by the server's clock,
     * whichever came first.
     */
    endedLongAgo: boolean
}

/**
 * The token whose hash is `hash` in the tenant when it is NOT live (revoked, or expired by the database's clock), or
 * null: for a token {@link findAndTouchLivePersonalToken} did not find, so a refusal can be recorded against the row it
 * matched (safeinsights/sssb#108). It writes nothing. The same equality on the hash's unique index as the live lookup.
 */
export async function findDeadPersonalToken(
    db: DbPort,
    tenantId: string,
    hash: string,
): Promise<DeadPersonalToken | null> {
    return db.withTenant(tenantId, async (trx) => {
        const found = await trx
            .selectFrom('personal_tokens')
            .select(['id', 'tenant_id', 'org_id', 'user_id', 'revoked_at', 'revoked_reason'])
            .select((eb) => {
                // The clock the ends are stamped on (the world clock, in a simulated world): a skew of minutes moves
                // nothing that matters at a week.
                const cutoff = new Date(currentInstant().getTime() - DEAD_TOKEN_RECORDED_DAYS * DAY_MS).toISOString()
                return eb
                    .or([eb('revoked_at', '<=', cutoff), eb('expires_at', '<=', cutoff)])
                    .$castTo<boolean | null>()
                    .as('ended_long_ago')
            })
            .where('tenant_id', '=', tenantId)
            .where('token_hash', '=', hash)
            .where((eb) =>
                eb.or([
                    eb('revoked_at', 'is not', null),
                    eb.and([eb('expires_at', 'is not', null), eb('expires_at', '<=', family.currentTime())]),
                ]),
            )
            .executeTakeFirst()
        if (!found) return null
        return {
            id: found.id,
            tenantId: found.tenant_id,
            orgId: found.org_id,
            userId: found.user_id,
            reason: found.revoked_at !== null ? 'revoked' : 'expired',
            revokedReason: found.revoked_reason as PersonalTokenRevokedReason | null,
            endedLongAgo: found.ended_long_ago === true,
        }
    })
}

/**
 * Every token of `userId` in the tenant, every team's, each with its team's name: every live one (at most
 * {@link PERSONAL_TOKENS_MAX_LIVE} a team), then the newest {@link PERSONAL_TOKENS_LISTED} revoked or expired ones, so a
 * live token never drops out of its owner's list. Newest first within each.
 */
export async function listPersonalTokens(db: DbPort, tenantId: string, userId: string): Promise<PersonalTokenRow[]> {
    return db.withTenant(tenantId, async (trx) => {
        const base = trx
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
        const live = await base
            .where('t.revoked_at', 'is', null)
            .where((eb) => eb.or([eb('t.expires_at', 'is', null), eb('t.expires_at', '>', family.currentTime())]))
            .execute()
        const ended = await base
            .where((eb) => eb.or([eb('t.revoked_at', 'is not', null), eb('t.expires_at', '<=', family.currentTime())]))
            .limit(PERSONAL_TOKENS_LISTED)
            .execute()
        return [...live, ...ended].map(rowOf)
    })
}

/** Who revokes, for the audit row: a person (with their credential), or SSSB itself. */
export interface RevokedBy {
    actorUserId: string
    credential?: Credential | null
}

/**
 * Revokes the token `id` of `userId` in the tenant that is not revoked yet (an expired one too), with its `personal-token.revoked` audit row in the same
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
            .set({ revoked_at: family.currentTime(), revoked_reason: input.reason })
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
 * Revokes the token `id` of the tenant if it is still live (not revoked, not expired), with its audit row in the same
 * transaction, and returns whether it did: for SSSB itself revoking one token it refused (`second-factor`).
 */
export async function revokeLivePersonalToken(
    db: DbPort,
    input: { tenantId: string; id: string; reason: PersonalTokenRevokedReason; by: RevokedBy },
): Promise<boolean> {
    const { tenantId, id } = input
    return db.withTenant(tenantId, async (trx) => {
        const revoked = await trx
            .updateTable('personal_tokens')
            .set({ revoked_at: family.currentTime(), revoked_reason: input.reason })
            .where('tenant_id', '=', tenantId)
            .where('id', '=', id)
            .where('revoked_at', 'is', null)
            .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', family.currentTime())]))
            .returning(['id', 'org_id', 'user_id'])
            .executeTakeFirst()
        if (!revoked) return false
        await recordRevocation(db, trx, revoked, input.reason, input.by, revoked.user_id)
        return true
    })
}

/** Audit rows per statement: about eight parameters each, well inside Postgres's 65,535 a statement. */
const AUDIT_ROWS_PER_INSERT = 1_000

/**
 * Revokes every live token of the tenant, each with its audit row, in the transaction `trx` (the restore guard's,
 * ../server-lib/personal-token-restore-guard.ts), and returns how many.
 */
export async function revokeEveryLivePersonalTokenIn(
    db: DbPort,
    trx: Transaction<DB>,
    tenantId: string,
    reason: PersonalTokenRevokedReason,
    by: RevokedBy,
): Promise<number> {
    const revoked = await trx
        .updateTable('personal_tokens')
        .set({ revoked_at: family.currentTime(), revoked_reason: reason })
        .where('tenant_id', '=', tenantId)
        .where('revoked_at', 'is', null)
        .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', family.currentTime())]))
        .returning(['id', 'org_id', 'user_id'])
        .execute()
    // A statement per AUDIT_ROWS_PER_INSERT audit rows: a tenant may hold thousands of live tokens, and a row each would
    // be as many round trips (an HTTP call each on the RDS Data API) inside the transaction, while one statement for all
    // of them would pass Postgres's bound on a statement's parameters.
    for (let at = 0; at < revoked.length; at += AUDIT_ROWS_PER_INSERT) {
        await recordAuditEventsIn(
            db,
            trx,
            revoked.slice(at, at + AUDIT_ROWS_PER_INSERT).map((row) => ({
                orgId: row.org_id,
                actorUserId: by.actorUserId,
                credential: by.credential ?? null,
                action: 'personal-token.revoked',
                subjectType: 'PersonalToken',
                subjectId: row.id,
                detail: { owner: row.user_id, reason },
            })),
        )
    }
    return revoked.length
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
            .set({ revoked_at: family.currentTime(), revoked_reason: input.reason })
            .where('tenant_id', '=', tenantId)
            .where('org_id', '=', orgId)
            .where('user_id', '=', userId)
            .where('revoked_at', 'is', null)
            .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', family.currentTime())]))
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
