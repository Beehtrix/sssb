import type { Transaction } from 'kysely'
import type { DbPort } from '../ports/db'
import { recordAuditEventIn } from './audit'
import { currentInstant, family } from './family'
import { personalTokenLockKey } from './personal-token-lock'
import type { DB } from './schema'

/**
 * The command-line login's one-time codes (`cli_login_codes`, migration 0040, safeinsights/sssb#108), each statement
 * inside `withTenant` and filtering `tenant_id` explicitly as well as through the policy. Internal: the login service
 * (../server-lib/cli-login.ts) is the only caller, and it alone sees a code's text; here there is only its hash.
 */

/** What an approval stores. */
export interface NewCliLoginCode {
    tenantId: string
    orgId: string
    userId: string
    /** The code's SHA-256, 64 lowercase hex digits. */
    hash: string
    codeChallenge: string
    redirectUri: string
    label: string
    expiresInDays: number | null
    /** Whether the approving session had passed a second factor: the token the trade issues carries it. */
    secondFactor: boolean
    /** How long the code lives, in milliseconds (at most ten minutes, the table's CHECK). */
    lifetimeMs: number
}

/** A code taken for a trade: what the person approved. */
export interface TakenCliLoginCode {
    orgId: string
    userId: string
    codeChallenge: string
    redirectUri: string
    label: string
    expiresInDays: number | null
    /** Whether the approving session had passed a second factor. */
    secondFactor: boolean
}

/** How many command-line logins one person may approve in one team in a day: a loop of approvals is bounded. */
const CLI_LOGIN_APPROVALS_MAX_DAILY = 50

const DAY_MS = 86_400_000
/** How long an approval may take, by the database's clock, before it stores nothing. */
const APPROVE_DEADLINE_MS = 2 * 60 * 1_000
/** The furthest ahead of the database's clock an approval's deadline may be. */
const APPROVE_DEADLINE_LEAD_MAX_MS = 3 * 60 * 1_000

/**
 * Stores an approval's code with its `cli-login.approved` audit row, in one transaction, and deletes the person's own
 * codes that have expired (a CLI that never traded leaves one; a take deletes any code it is handed, and an erasure the
 * person's codes). Returns why it stored nothing:
 * - `'erasing'` while an erasure of the person in the tenant is running or settling;
 * - `'too-many'` once the person has approved {@link CLI_LOGIN_APPROVALS_MAX_DAILY} logins in the team in a day
 *   (counted from the audit trail, since a code is deleted when it is traded; a soft bound);
 * - `'late'` once two minutes have passed since the approval began: its deadline is the server's clock plus two
 *   minutes, judged by the database's clock, so a server clock more than two minutes behind the database's, or more
 *   than a minute ahead of it, makes every approval `late`.
 *
 * As a token's mint does (./personal-tokens.ts), the transaction's first statement after the tenant scope's setting
 * takes the person's lock (`personalTokenLockKey`) and sets `idle_in_transaction_session_timeout`, so a server frozen
 * before its commit is cut off within seconds and holds no lock an erasure waits on before then; the insert that
 * follows checks all three in its source. The lock orders the approval with `revokePersonalTokensIn`: an approval
 * committed before it is cancelled by it, and one that waited for it is stored after the app's change.
 */
export async function insertCliLoginCode(
    db: DbPort,
    code: NewCliLoginCode,
): Promise<'stored' | 'erasing' | 'too-many' | 'late'> {
    const { tenantId, orgId, userId } = code
    const now = Date.now()
    const issuedAt = currentInstant().getTime()
    const deadline = new Date(now + APPROVE_DEADLINE_MS)
    // The audit rows counted are stamped by the database port's clock, the Simulator's in a simulated world.
    const since = new Date((db.now?.() ?? new Date(now)).getTime() - DAY_MS)
    return db.withTenant(tenantId, async (trx) => {
        await family.lockKey(trx, personalTokenLockKey(tenantId, userId))
        const source = trx
            .selectNoFrom((eb) => [
                eb.cast<string>(eb.val(tenantId), 'uuid').as('tenant_id'),
                eb.cast<string>(eb.val(orgId), 'uuid').as('org_id'),
                eb.cast<string>(eb.val(userId), 'text').as('user_id'),
                eb.cast<string>(eb.val(code.hash), 'text').as('code_hash'),
                eb.cast<string>(eb.val(code.codeChallenge), 'text').as('code_challenge'),
                eb.cast<string>(eb.val(code.redirectUri), 'text').as('redirect_uri'),
                eb.cast<string>(eb.val(code.label), 'text').as('label'),
                eb.cast<number | null>(eb.val(code.expiresInDays), 'integer').as('expires_in_days'),
                // Both ends on one clock, so the table's CHECK holds whatever the database's says; the take judges expiry
                // by `family.currentTime()`, which is the world clock in a simulated world, so this is too.
                eb.cast<string>(eb.val(new Date(issuedAt).toISOString()), 'timestamptz').as('created_at'),
                eb
                    .cast<string>(eb.val(new Date(issuedAt + code.lifetimeMs).toISOString()), 'timestamptz')
                    .as('expires_at'),
                eb.cast<boolean>(eb.val(code.secondFactor), 'boolean').as('second_factor'),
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
            .where((eb) =>
                eb(
                    eb
                        .selectFrom('audit_events')
                        .select((count) => count.fn.countAll().as('n'))
                        .where('tenant_id', '=', tenantId)
                        .where('org_id', '=', orgId)
                        .where('actor_user_id', '=', userId)
                        .where('action', '=', 'cli-login.approved')
                        .where('at', '>', since.toISOString()),
                    '<',
                    CLI_LOGIN_APPROVALS_MAX_DAILY,
                ),
            )
            .where((eb) => eb(eb.fn('clock_timestamp'), '<', eb.cast(eb.val(deadline.toISOString()), 'timestamptz')))
            .where((eb) =>
                eb(
                    eb.fn('clock_timestamp'),
                    '>',
                    eb.cast(
                        eb.val(new Date(deadline.getTime() - APPROVE_DEADLINE_LEAD_MAX_MS).toISOString()),
                        'timestamptz',
                    ),
                ),
            )
        const stored = await trx
            .insertInto('cli_login_codes')
            .columns([
                'tenant_id',
                'org_id',
                'user_id',
                'code_hash',
                'code_challenge',
                'redirect_uri',
                'label',
                'expires_in_days',
                'created_at',
                'expires_at',
                'second_factor',
            ])
            .expression(source)
            .returning('id')
            .executeTakeFirst()
        if (!stored) return whyNotStored(trx, tenantId, orgId, userId, since)
        // The person's own expired codes only: an erasure holds the erased person's rows until its pass commits, and
        // that person cannot get here (the insert refused them), so this waits on no erasure.
        await trx
            .deleteFrom('cli_login_codes')
            .where('tenant_id', '=', tenantId)
            .where('user_id', '=', userId)
            .where('expires_at', '<=', family.currentTime())
            .execute()
        await recordAuditEventIn(db, trx, {
            orgId,
            actorUserId: userId,
            credential: { kind: 'session', id: null },
            action: 'cli-login.approved',
            subjectType: 'PersonalToken',
            detail: { owner: userId },
        })
        return 'stored'
    })
}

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
    const approved = await trx
        .selectFrom('audit_events')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .where('tenant_id', '=', tenantId)
        .where('org_id', '=', orgId)
        .where('actor_user_id', '=', userId)
        .where('action', '=', 'cli-login.approved')
        .where('at', '>', since.toISOString())
        .executeTakeFirstOrThrow()
    return Number(approved.n) >= CLI_LOGIN_APPROVALS_MAX_DAILY ? 'too-many' : 'late'
}

/** A code found for a trade, not yet spent: what the person approved, and whether it is still live. */
export interface FoundCliLoginCode extends TakenCliLoginCode {
    /** False once it has expired by the database's clock: it trades for nothing, and the trade spends it. */
    live: boolean
}

/**
 * The code whose hash is `hash` in the tenant, or null when there is none or it is another tenant's. It spends nothing:
 * a trade reads the approval first, checks it, and spends it either with {@link spendCliLoginCode} (a check failed) or
 * with {@link takeCliLoginCodeIn}, in the transaction that makes its token.
 */
export async function findCliLoginCode(db: DbPort, tenantId: string, hash: string): Promise<FoundCliLoginCode | null> {
    return db.withTenant(tenantId, async (trx) => {
        const row = await trx
            .selectFrom('cli_login_codes')
            .select((eb) => [
                'org_id',
                'user_id',
                'code_challenge',
                'redirect_uri',
                'label',
                'expires_in_days',
                'second_factor',
                eb('expires_at', '>', family.currentTime()).as('live'),
            ])
            .where('tenant_id', '=', tenantId)
            .where('code_hash', '=', hash)
            .executeTakeFirst()
        if (!row) return null
        return {
            orgId: row.org_id,
            userId: row.user_id,
            codeChallenge: row.code_challenge,
            redirectUri: row.redirect_uri,
            label: row.label,
            expiresInDays: row.expires_in_days,
            secondFactor: row.second_factor === true,
            live: row.live === true,
        }
    })
}

/** Deletes the code whose hash is `hash` in the tenant, if it is there: a trade whose check failed spends it. */
export async function spendCliLoginCode(db: DbPort, tenantId: string, hash: string): Promise<void> {
    await db.withTenant(tenantId, async (trx) => {
        await takeCliLoginCodeIn(trx, tenantId, hash)
    })
}

/**
 * Takes the code whose hash is `hash` in the tenant, ONCE, on `trx` (the transaction that makes its token): deletes it
 * and answers whether it was there and still live when the take ran: false when another trade took it,
 * `revokePersonalTokensIn` cancelled it, or it expired while its trade waited. Two
 * trades of one code cannot both have it: the delete is the read.
 */
export async function takeCliLoginCodeIn(trx: Transaction<DB>, tenantId: string, hash: string): Promise<boolean> {
    const row = await trx
        .deleteFrom('cli_login_codes')
        .where('tenant_id', '=', tenantId)
        .where('code_hash', '=', hash)
        // After the lock: `currentTime()` is the transaction's start (`now()`) on a real database, before any wait, and
        // the world clock in a simulated one, so the later of it and the clock now.
        .returning((eb) => [
            eb('expires_at', '>', eb.fn<string>('greatest', [family.currentTime(), family.writeTime()])).as('live'),
        ])
        .executeTakeFirst()
    // An expired code is spent all the same, and trades for nothing: its trade may have waited on the person's lock.
    return row?.live === true
}

/**
 * Deletes every code of `userId` in the tenant `trx` is scoped to (one team's, with `orgId`), approved and not yet
 * traded: `revokePersonalTokensIn`'s, under the person's lock, so no login approved before it mints after it.
 */
export async function deleteCliLoginCodesOfIn(trx: Transaction<DB>, userId: string, orgId?: string): Promise<void> {
    await trx
        .deleteFrom('cli_login_codes')
        .where('tenant_id', '=', family.scopedTenant())
        .where('user_id', '=', userId)
        .$if(orgId !== undefined, (query) => query.where('org_id', '=', orgId!))
        .execute()
}
