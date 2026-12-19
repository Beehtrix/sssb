import type { DbPort } from '../ports/db'
import { recordAuditEventIn } from './audit'
import { family } from './family'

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
}

/**
 * Stores an approval's code with its `cli-login.approved` audit row, in one transaction, after deleting the person's
 * codes that have expired (nothing else removes one a CLI never traded). Returns false, storing nothing, while an
 * erasure of the person in the tenant is running or settling.
 */
export async function insertCliLoginCode(db: DbPort, code: NewCliLoginCode): Promise<boolean> {
    const { tenantId, orgId, userId } = code
    return db.withTenant(tenantId, async (trx) => {
        const erasing = await trx
            .selectFrom('personal_data_requests')
            .select('id')
            .where('tenant_id', '=', tenantId)
            .where('kind', '=', 'erase')
            .where('state', 'in', ['running', 'settling'])
            .where('subject_user_id', '=', userId)
            .executeTakeFirst()
        if (erasing) return false
        await trx
            .deleteFrom('cli_login_codes')
            .where('tenant_id', '=', tenantId)
            .where('user_id', '=', userId)
            .where('expires_at', '<=', family.currentTime())
            .execute()
        await trx
            .insertInto('cli_login_codes')
            .values({
                tenant_id: tenantId,
                org_id: orgId,
                user_id: userId,
                code_hash: code.hash,
                code_challenge: code.codeChallenge,
                redirect_uri: code.redirectUri,
                label: code.label,
                expires_in_days: code.expiresInDays,
                // `created_at` is the database's clock (its default); the end is the server's, which the table's CHECK holds
                // within ten minutes of it, and the take judges by the database's.
                expires_at: new Date(Date.now() + code.lifetimeMs),
            })
            .execute()
        await recordAuditEventIn(db, trx, {
            orgId,
            actorUserId: userId,
            credential: { kind: 'session', id: null },
            action: 'cli-login.approved',
            subjectType: 'PersonalToken',
            detail: { owner: userId },
        })
        return true
    })
}

/**
 * Takes the code whose hash is `hash` in the tenant, ONCE: deletes it and returns what was approved, or null when there
 * is none, it is another tenant's, or it has expired by the database's clock (an expired one is left for the person's
 * next approval to delete). Two trades of one code cannot both have it: the delete is the read.
 */
export async function takeCliLoginCode(db: DbPort, tenantId: string, hash: string): Promise<TakenCliLoginCode | null> {
    return db.withTenant(tenantId, async (trx) => {
        const row = await trx
            .deleteFrom('cli_login_codes')
            .where('tenant_id', '=', tenantId)
            .where('code_hash', '=', hash)
            .where('expires_at', '>', family.currentTime())
            .returning(['org_id', 'user_id', 'code_challenge', 'redirect_uri', 'label', 'expires_in_days'])
            .executeTakeFirst()
        if (!row) return null
        return {
            orgId: row.org_id,
            userId: row.user_id,
            codeChallenge: row.code_challenge,
            redirectUri: row.redirect_uri,
            label: row.label,
            expiresInDays: row.expires_in_days,
        }
    })
}
