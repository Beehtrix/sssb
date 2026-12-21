import { createHash, randomBytes } from 'node:crypto'
import type { Transaction } from 'kysely'
import { db } from '../adapters/index'
import type { Credential } from '../core/abilities'
import { declaredPersonalTokenCap } from '../core/personal-token-cap-seam'
import { currentInstant } from '../db/family'
import { type PersonalTokenRow, insertPersonalToken } from '../db/personal-tokens'
import type { DB } from '../db/schema'

/**
 * Minting a personal API token (safeinsights/sssb#108), internal: `issuePersonalToken`, which
 * `@sssb/kit/server-lib/personal-tokens` publishes with the names here an app uses, and SSSB's own logins
 * (./cli-login.ts, ./device-login.ts), which spend their approval in the token's own transaction (#1124).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** The longest a token may be asked to live: a year. Longer, and no expiry (null) says it more honestly. */
export const PERSONAL_TOKEN_MAX_DAYS = 366

/** The longest label a person may give a token. */
const PERSONAL_TOKEN_LABEL_MAX = 100

const PREFIX = 'sssb_pat_'

/** Control, format, line and paragraph separator characters: none in a label, which is shown in lists. */
const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u

/**
 * Why {@link issuePersonalToken} refused: a 400 for the first two, a 409 for `too-many` and `erasing`, and a 503 for
 * `late` (the mint took more than two minutes by the database's clock, or the server's clock runs ahead of it): ask
 * again.
 */
export type PersonalTokenRefusal = 'invalid-label' | 'invalid-expiry' | 'too-many' | 'erasing' | 'late'

/** {@link issuePersonalToken} refused; `code` says why. Nothing was stored. */
export class PersonalTokenRefusedError extends Error {
    readonly code: PersonalTokenRefusal
    constructor(code: PersonalTokenRefusal) {
        super(`personal token refused: ${code}`)
        this.code = code
        this.name = 'PersonalTokenRefusedError'
    }
}

/** The SHA-256 of a token's whole text, as 64 lowercase hex digits: what the store keeps. */
export function hashOf(token: string): string {
    return createHash('sha256').update(token, 'utf8').digest('hex')
}

/** A label as stored: trimmed, 1 to {@link PERSONAL_TOKEN_LABEL_MAX} characters, nothing unprintable; else null. */
export function personalTokenLabel(value: unknown): string | null {
    if (typeof value !== 'string') return null
    const label = value.trim()
    if (label === '' || [...label].length > PERSONAL_TOKEN_LABEL_MAX || UNPRINTABLE.test(label)) return null
    return label
}

/** What {@link issuePersonalToken} needs. */
export interface IssuePersonalTokenInput {
    /** The tenant of the team, from SSSB's lookup for the person's session (`tenantIdForSlug`). */
    tenantId: string
    /** The team the token acts in: the session's active team, by SSSB's lookup (`orgIdForSlug`). */
    orgId: string
    /** The person it acts as: the authorized person's own id, never one a request names. */
    userId: string
    /** What the person calls it (`personalTokenLabel`'s rules). */
    label: string
    /** When it stops verifying: within {@link PERSONAL_TOKEN_MAX_DAYS} days from now, or null for never. */
    expiresAt: Date | null
    /**
     * The credential the person approved the login with, recorded on the `personal-token.created` audit row: their
     * session, normally (`{ kind: 'session', id: null }`).
     */
    credential?: Credential | null
    /**
     * Whether the session that minted it, or approved the login that issues it, had passed a second factor of a person
     * who has one set up (`sessionPassedOwnSecondFactor(user)`, `@sssb/kit/core/second-factor`). A token issued without one is revoked once the deployment requires a
     * second factor of its person (reason `second-factor`). Absent reads as `false`.
     */
    secondFactor?: boolean
    /**
     * How the token was asked for, recorded on the audit row as `via`: a lower-case slug of up to 32 characters, such as
     * SSSB's `cli-login`. Absent for a mint on the profile.
     */
    via?: string
}

/** A minted token: its text, shown to the person once, and its row as their list shows it. */
export interface IssuedPersonalToken {
    token: string
    row: PersonalTokenRow
}

/**
 * `issuePersonalToken`'s work (its rules, `@sssb/kit/server-lib/personal-tokens`), and for SSSB's own logins a `spend`
 * of the approval the token is issued from, run on the mint's transaction under the person's lock before anything is
 * stored (`insertPersonalToken`'s): null, storing nothing, when it answers false (the approval was gone).
 */
export async function issueToken(
    input: IssuePersonalTokenInput,
    spend?: (trx: Transaction<DB>) => Promise<boolean>,
): Promise<IssuedPersonalToken | null> {
    const { tenantId, orgId, userId } = input
    if (!UUID.test(tenantId) || !UUID.test(orgId)) {
        throw new Error('issuePersonalToken: the tenant and org ids must be uuids, in lower case')
    }
    if (userId === '' || userId.includes(':')) {
        throw new Error("issuePersonalToken: the user id must be a person's (not empty, no colon)")
    }
    if (input.via !== undefined && !/^[a-z][a-z0-9-]{0,31}$/.test(input.via)) {
        throw new Error('issuePersonalToken: via must be a lower-case slug of up to 32 characters')
    }
    const label = personalTokenLabel(input.label)
    if (label === null) throw new PersonalTokenRefusedError('invalid-label')
    const expiresAt = input.expiresAt
    if (expiresAt !== null) {
        const ahead = expiresAt.getTime() - currentInstant().getTime()
        if (!Number.isFinite(ahead) || ahead <= 0 || ahead > PERSONAL_TOKEN_MAX_DAYS * 86_400_000) {
            throw new PersonalTokenRefusedError('invalid-expiry')
        }
    }
    const cap = declaredPersonalTokenCap()
    const token = `${PREFIX}${tenantId.replaceAll('-', '')}_${randomBytes(32).toString('hex')}`
    const stored = await insertPersonalToken(db, {
        tenantId,
        orgId,
        userId,
        label,
        hash: hashOf(token),
        expiresAt,
        secondFactor: input.secondFactor === true,
        cap,
        ...(spend === undefined ? {} : { spend }),
        audit: {
            actorUserId: userId,
            credential: input.credential ?? null,
            ...(input.via === undefined ? {} : { via: input.via }),
        },
    })
    if (stored === 'spent') return null
    if (typeof stored === 'string') throw new PersonalTokenRefusedError(stored)
    return { token, row: stored }
}
