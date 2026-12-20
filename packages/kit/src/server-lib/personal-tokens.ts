import { createHash, randomBytes } from 'node:crypto'
import { auth, db } from '../adapters/index'
import { describeFailure } from '../adapters/people-directory'
import { issuedBeforeMembership } from '../authz/authorize'
import type { Credential } from '../core/abilities'
import { declaredPersonalTokenCap } from '../core/personal-token-cap'
import { currentInstant } from '../db/family'
import { orgIdentityForId } from '../db/org-lookup'
import { tenantSlugForId } from '../db/personal-data-lookups'
import {
    type PersonalTokenRow,
    insertPersonalToken,
    listPersonalTokens,
    revokePersonalToken,
    revokePersonalTokensInTeam,
    revokeLivePersonalToken,
    findAndTouchLivePersonalToken,
    findDeadPersonalToken,
} from '../db/personal-tokens'
import { SIGN_IN_WRITE_DEADLINE_MS } from '../db/sign-ins'
import { noteUnmatchedToken, recordRefusedToken, withinRefusalBudget } from './failed-sign-ins'
import type { PersonCredentialVerifier, VerifiedPersonCredential } from './person-caller'

export type {
    PersonalTokenRevokedReason,
    PersonalTokenRow,
    RevokedBy,
    RevokePersonalTokensIn,
} from '../db/personal-tokens'
export { PERSONAL_TOKENS_MAX_DAILY, PERSONAL_TOKENS_MAX_LIVE, revokePersonalTokensIn } from '../db/personal-tokens'
export type {
    PersonalTokenCap,
    PersonalTokenCapPolicy,
    PersonalTokenCapSetting,
} from '../core/personal-token-cap'

/**
 * Personal API tokens (safeinsights/sssb#108, phase 1): a secret a person mints from their own session, which a
 * command-line tool, a script or an agent then sends in a header, acting as that person in one team. SSSB stores only
 * a hash of it (`personal_tokens`, migration 0039), erases a person's tokens with them, and lists their metadata in
 * the person's copy of their data.
 *
 * A route that takes a token as well as the session resolves its caller with SSSB's verifier, {@link personalTokens}:
 *
 *     const { actor, tenantId, org } = await requirePersonCaller(request, personalTokens)
 *     authorize(actor, 'create', { type: 'Item', orgId: org.id })
 *
 * The person mints, lists and revokes their tokens through the kit's handlers (`@sssb/kit/server-lib/personal-token-handlers`)
 * and the profile's `PersonalTokensSection`. A command-line tool's loopback and device logins are SSSB's (./cli-login.ts
 * and ./device-login.ts, mounted through their handlers); an app that approves a login of its own issues the token with
 * {@link issuePersonalToken}, after its own `authorize` and step-up.
 *
 * THE TOKEN. `sssb_pat_<tenant>_<secret>`: the tenant's id (32 hex digits, its uuid without hyphens), so the row can be
 * looked up under its tenant's row-level security before the caller is known, and 32 random bytes (64 hex digits).
 * The tenant's id is not secret. The whole text is hashed (SHA-256) for the store; the text itself is returned once,
 * when it is minted, and never stored, logged or shown again.
 *
 * WHAT A TOKEN IS. Its owner, in the team they were acting in when they minted it, judged by their standing there each
 * time it is used (`requirePersonCaller`): once they are no longer a member there, a call with it is refused (401),
 * though it still matches its row. SSSB revokes it (`standing`) when it is next used and the team's member list,
 * read without error and naming someone, lacks them (never under a fixed org source, whose teams list no one), or at
 * once when a manager removes them through SSSB's team handler (`member-removed`). A token minted before its owner's
 * current membership of the team began is refused and revoked too (`standing`; safeinsights/sssb#1009), and so is one
 * minted without a second factor once the deployment requires one of its owner (`second-factor`, #985). After a
 * database restore, the restore guard revokes every live token of the tenant (`restore`, #991,
 * ./personal-token-restore-guard.ts). Under the deployment's cap's `revoke-least-recently-used`, a mint past the cap
 * revokes its owner's least recently used tokens in the team (`cap`, #1075, {@link issuePersonalToken}), and an app may
 * revoke a person's tokens on its own transaction (`app`, #1076, `revokePersonalTokensIn`). It never wields an
 * operator's `manageAll`, and reaches a session-only subject only where the app's `nonSessionAdministration` widens
 * that subject to `api-token`. It never mints, lists or revokes tokens: the
 * `PersonalToken` subject takes a session for each (#1011).
 */

/** The header a token arrives in. */
export const PERSONAL_TOKEN_HEADER = 'x-sssb-token'

/** The credential kind a token's actor carries, recorded on its audit rows. */
const PERSONAL_TOKEN_KIND = 'api-token'

/** The longest a token may be asked to live: a year. Longer, and no expiry (null) says it more honestly. */
export const PERSONAL_TOKEN_MAX_DAYS = 366

/** The longest label a person may give a token. */
const PERSONAL_TOKEN_LABEL_MAX = 100

const PREFIX = 'sssb_pat_'
const TOKEN = /^sssb_pat_([0-9a-f]{32})_([0-9a-f]{64})$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
/** Control, format, line and paragraph separator characters: none in a label, which is shown in lists. */
const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u
/** Who a revocation is recorded under when SSSB itself revokes a token on its use. */
const TOKENS_ACTOR = 'system:personal-tokens'

/**
 * How long a token whose person the member read refused, but whose team's list still names them (a ban, say), is not
 * asked about again: each ask is a page of the team's members from the identity provider. In this process only.
 */
const KEPT_RECHECK_MS = 5 * 60 * 1_000
/** The most tokens {@link keptUntil} remembers; past it, it forgets them all. */
const KEPT_MAX = 1_000
/** Token row id → until when `standingLost` leaves it alone. */
const keptUntil = new Map<string, number>()

/**
 * How long a person the deployment does not require a second factor of is not asked about again, for a token minted
 * without one: each ask reads their teams from the identity provider. In this process only.
 */
const UNCOVERED_RECHECK_MS = 5 * 60 * 1_000
/** The most people {@link uncoveredUntil} remembers; past it, it forgets them all. */
const UNCOVERED_MAX = 1_000
/** `<tenant id> <user id>` → until when a token of theirs minted without a second factor is not asked about. */
const uncoveredUntil = new Map<string, number>()
/**
 * How long after it was given a "not required" answer still stands when an ask fails (the identity provider throttles
 * or is down), so a provider's bad minute does not refuse every token minted without a second factor; and how long a
 * failed ask waits before the next. In this process only.
 */
const UNCOVERED_STALE_MS = 15 * 60 * 1_000
const FAILED_ASK_BACKOFF_MS = 60 * 1_000
/** Whether the missing coverage read has been said once, in this process. */
let warnedNoAccountCheck = false
/** `<tenant id> <user id>` → when the provider last said a factor is not required of them. */
const uncoveredAt = new Map<string, number>()

/**
 * Whether the deployment requires a second factor of the owner of a token minted without one (safeinsights/sssb#985),
 * asked of the auth port and remembered for {@link UNCOVERED_RECHECK_MS} when it does not. Throws what the port throws.
 */
async function secondFactorNowRequired(tenantId: string, userId: string): Promise<boolean> {
    if (!auth.secondFactorCoversAccount) {
        if (!warnedNoAccountCheck) {
            warnedNoAccountCheck = true
            console.warn(
                'SSSB personal tokens: the auth port has no secondFactorCoversAccount, so a token minted without a second ' +
                    'factor is never revoked when one becomes required (safeinsights/sssb#985)',
            )
        }
        return false
    }
    const key = `${tenantId} ${userId}`
    const now = Date.now()
    if ((uncoveredUntil.get(key) ?? 0) > now) return false
    let covered: boolean
    try {
        const tenantSlug = await tenantSlugForId(db, tenantId)
        if (tenantSlug === null) return false
        covered = await auth.secondFactorCoversAccount(tenantSlug, userId)
    } catch (error) {
        // The provider said "not required" recently enough: that stands, and it is asked again after a short wait, so
        // a failing provider is not asked on every use. Past the stale window the failure refuses.
        const at = uncoveredAt.get(key)
        if (at !== undefined && now - at < UNCOVERED_STALE_MS) {
            uncoveredUntil.set(key, Math.min(now + FAILED_ASK_BACKOFF_MS, at + UNCOVERED_STALE_MS))
            return false
        }
        throw error
    }
    if (covered) {
        uncoveredUntil.delete(key)
        uncoveredAt.delete(key)
        return true
    }
    if (uncoveredUntil.size >= UNCOVERED_MAX || uncoveredAt.size >= UNCOVERED_MAX) {
        uncoveredUntil.clear()
        uncoveredAt.clear()
    }
    uncoveredUntil.set(key, now + UNCOVERED_RECHECK_MS)
    uncoveredAt.set(key, now)
    return false
}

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
function hashOf(token: string): string {
    return createHash('sha256').update(token, 'utf8').digest('hex')
}

/** The tenant a token names, as a uuid, or null for text that is not a token. */
function tenantOf(token: string): string | null {
    const match = TOKEN.exec(token)
    if (!match) return null
    const hex = match[1]!
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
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
 * Mints a personal API token for `userId` in the team `orgId` and returns its text, ONCE: only its hash is stored.
 * Records `personal-token.created` in the same transaction.
 *
 * The deployment's cap on the person's live tokens in the team (`params.auth.personalTokens`, read from the identity
 * seam's `personalTokens`; SSSB's own {@link PERSONAL_TOKENS_MAX_LIVE} where it declares none) is applied in that
 * transaction, on every path that mints: under `refuse`, a mint at the cap is refused (`too-many`); under
 * `revoke-least-recently-used`, it is stored, and the person's least recently used live tokens there (by last use, or
 * when they were minted for one never used) are revoked to make room, reason `cap`, each with its audit row.
 *
 * Call it ONLY for a person authorized from their own session, in the team that session is acting in:
 *
 *     const user = await auth.requireUser()
 *     const tenantId = await tenantIdForSlug(db, user.tenantSlug)       // SSSB's lookups, for the session's slugs
 *     const orgId = await orgIdForSlug(db, tenantId, user.orgSlug)
 *     authorize(user, orgId, 'create', { type: 'PersonalToken', ownerId: user.id, orgId })
 *     if (await auth.secondFactorCoversPerson?.()) requireRecentSecondFactor(user, { maxAgeMinutes: 10 })
 *     const secondFactor = sessionPassedOwnSecondFactor(user)     // @sssb/kit/core/second-factor
 *     const { token } = await issuePersonalToken({ tenantId, orgId, userId: user.id, label, expiresAt, secondFactor })
 *
 * That is how SSSB's own handler mints one (`mintPersonalTokenPOST`). An app's own command-line login (one it approves
 * in a page of its own) authorizes and steps up the same way in its APPROVAL, then calls this
 * either there or in the route that trades the one-time code the approval recorded, with the person, tenant and team
 * that approval recorded, never ones the trade's request names. The token acts as the person, so whatever calls this
 * has already decided that the person at the keyboard is its owner. It authorizes nothing itself, and nothing checks
 * that its caller did.
 *
 * @throws PersonalTokenRefusedError `invalid-label`, `invalid-expiry` (in the past, or more than a year away),
 *   `too-many` (the person has minted `PERSONAL_TOKENS_MAX_DAILY` tokens in the team in a day, or, under the cap's
 *   `refuse`, already holds as many live tokens there as it allows), `erasing` (an erasure of the person is running),
 *   or `late` (the mint ran past its deadline: ask again).
 * @throws Error (a programming error) for a tenant or org id that is not a uuid, an empty or machine user id, or an
 *   identity seam whose `personalTokens` does not parse.
 */
export async function issuePersonalToken(input: IssuePersonalTokenInput): Promise<IssuedPersonalToken> {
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
        audit: {
            actorUserId: userId,
            credential: input.credential ?? null,
            ...(input.via === undefined ? {} : { via: input.via }),
        },
    })
    if (typeof stored === 'string') throw new PersonalTokenRefusedError(stored)
    return { token, row: stored }
}

/**
 * The tokens of `userId` in the tenant, every team's: every live one, then the newest 100 revoked or expired ones,
 * newest first within each; never a hash.
 */
export function listOwnPersonalTokens(tenantId: string, userId: string): Promise<PersonalTokenRow[]> {
    return listPersonalTokens(db, tenantId, userId)
}

/**
 * Revokes `userId`'s token `id` that is not revoked yet (an expired one too), recording `personal-token.revoked` (reason `owner`) under the person and the
 * credential they came with. False for a token that is not theirs in the tenant, or is already revoked: one answer.
 */
export function revokeOwnPersonalToken(input: {
    tenantId: string
    userId: string
    id: string
    credential?: Credential | null
}): Promise<boolean> {
    const id = input.id.toLowerCase()
    if (!UUID.test(id)) return Promise.resolve(false)
    return revokePersonalToken(db, {
        tenantId: input.tenantId,
        userId: input.userId,
        id,
        reason: 'owner',
        by: { actorUserId: input.userId, credential: input.credential ?? null },
    })
}

/**
 * Revokes every live token of `userId` in the team `orgId`, recording each under `actorUserId` (the manager who removed
 * them) with reason `member-removed`, and returns how many. SSSB's `removeMemberDELETE` calls it; an app route of its
 * own that removes a member calls it too, after the auth port's `removeMember` succeeds.
 */
export function revokeMemberPersonalTokens(input: {
    tenantId: string
    orgId: string
    userId: string
    actorUserId: string
}): Promise<number> {
    return revokePersonalTokensInTeam(db, {
        tenantId: input.tenantId,
        orgId: input.orgId,
        userId: input.userId,
        reason: 'member-removed',
        by: { actorUserId: input.actorUserId },
    })
}

/**
 * A token `verify` did not find live: recorded against the row it matched (revoked or expired), or noted as matching
 * none. Never throws: the lookup's own failure is logged by its code and the refusal stands. Its caller waits for it at
 * most a second, the lookup included (`withinRefusalBudget`).
 */
async function refused(tenantId: string, hash: string): Promise<void> {
    // Set when the request was read, before the lookup: the row lands within the deadline of the refusal, or never.
    const deadline = new Date(Date.now() + SIGN_IN_WRITE_DEADLINE_MS)
    let dead
    try {
        dead = await findDeadPersonalToken(db, tenantId, hash)
    } catch (error) {
        console.error(`[personal-tokens] a refused token was not looked up: ${describeFailure(error)}`)
        return
    }
    if (dead === null) return noteUnmatchedToken()
    // No row once the token's refusals say nothing new: it stopped more than DEAD_TOKEN_RECORDED_DAYS ago, or it was
    // revoked because its owner left the team (`standing`, `member-removed`), whose trail is no longer theirs to write
    // in. The refusal that found them gone already wrote its row (`standing`, in `standingLost`).
    if (dead.endedLongAgo || dead.revokedReason === 'standing' || dead.revokedReason === 'member-removed') return
    await recordRefusedToken(
        db,
        {
            tenantId: dead.tenantId,
            orgId: dead.orgId,
            userId: dead.userId,
            credentialId: dead.id,
            reason: dead.reason,
        },
        deadline,
    )
}

/**
 * SSSB's verifier for its personal API tokens, for `requirePersonCaller(request, personalTokens)`. Frozen: only this
 * object may claim the `api-token` kind, and `requirePersonCaller` knows it by identity, so no module may swap its
 * functions. A token in
 * {@link PERSONAL_TOKEN_HEADER} verifies while its row is live (not revoked, not expired by the database's clock), and
 * moves its last use to now (at most once a minute). When `requirePersonCaller` then finds its person no longer a
 * member of its team, the caller is refused, and `standingLost` revokes every live token of theirs in that team
 * (reason `standing`, recorded by `system:personal-tokens`) once the team's member list confirms they are gone, so the
 * list shows why it stopped. When the list still names them, it revokes only this token, and only where the member
 * read says their membership began after it was minted (`issuedAt`, more than five minutes after).
 *
 * A token minted without a second factor (`second_factor` false, every token from before migration 0044 included) is
 * judged before it acts: where the auth port says the deployment requires a second factor of its person
 * (`secondFactorCoversAccount`), it is refused and revoked (`second-factor`). A "not required" answer is kept for five
 * minutes in the process, and while the provider cannot answer it stands for fifteen minutes from when it was given,
 * asking again at most once a minute; past that, or with no answer yet, the call is refused and nothing revoked. A port
 * without the read leaves such a token alone, and says so once in the server's log.
 *
 * A token refused against its own row, revoked, expired, or its owner no longer a member of its team, is recorded on
 * the team's audit trail as `sign-in.failed` (reason `revoked`, `expired` or `standing`), as its owner, at most once
 * per token in 15 minutes, and about `FAILED_SIGN_IN_OWNER_CAP` rows per owner and `FAILED_SIGN_IN_TEAM_CAP` per team
 * in that window but for a `standing` row (./failed-sign-ins.ts):
 * the tenant, team and person are the row's, never the request's. Not recorded: a token that stopped more than
 * `DEAD_TOKEN_RECORDED_DAYS` days ago, and one revoked because its owner left the team (`standing`, `member-removed`),
 * past the one `standing` row of the refusal that found them gone. A token matching no row is a line in the server's
 * log. The caller's 401 is the same either way.
 */
export const personalTokens: PersonCredentialVerifier = Object.freeze({
    header: PERSONAL_TOKEN_HEADER,
    async verify(token: string): Promise<VerifiedPersonCredential | null> {
        const tenantId = tenantOf(token)
        if (tenantId === null) {
            noteUnmatchedToken()
            return null
        }
        const hash = hashOf(token)
        const live = await findAndTouchLivePersonalToken(db, tenantId, hash)
        if (!live) {
            await withinRefusalBudget(refused(tenantId, hash))
            return null
        }
        if (!live.secondFactor) {
            // Minted without a second factor: refused, and revoked so its owner's list says why, once the deployment
            // requires one of its person. A read that fails refuses this call and revokes nothing.
            let required: boolean
            try {
                required = await secondFactorNowRequired(live.tenantId, live.userId)
            } catch (error) {
                console.error(`[personal-tokens] a token's second factor was not judged: ${describeFailure(error)}`)
                return null
            }
            if (required) {
                await revokeLivePersonalToken(db, {
                    tenantId: live.tenantId,
                    id: live.id,
                    reason: 'second-factor',
                    by: { actorUserId: TOKENS_ACTOR },
                })
                await withinRefusalBudget(refused(tenantId, hash))
                return null
            }
        }
        return {
            userId: live.userId,
            tenantId: live.tenantId,
            orgId: live.orgId,
            credential: { kind: PERSONAL_TOKEN_KIND, id: live.id },
            issuedAt: live.createdAt,
        }
    },
    async standingLost(verified: VerifiedPersonCredential): Promise<void> {
        await recordRefusedToken(
            db,
            {
                tenantId: verified.tenantId,
                orgId: verified.orgId,
                userId: verified.userId,
                credentialId: verified.credential.id,
                reason: 'standing',
            },
            new Date(Date.now() + SIGN_IN_WRITE_DEADLINE_MS),
        )
        const now = Date.now()
        if ((keptUntil.get(verified.credential.id) ?? 0) > now) return
        // The member read answers null for states that end without the person leaving: a team row not yet bound to
        // its provider organization (a cutover), a ban lifted later, a provider that briefly cannot find the
        // organization. A revocation cannot be undone, so it waits for the team's own member list, read without
        // error and naming someone, to lack the person (a banned member is still listed). Otherwise the 401 stands
        // and the token is judged again next time.
        const org = await orgIdentityForId(db, verified.tenantId, verified.orgId)
        if (!org) return
        const members = await auth.listMembers(org.slug, { tenantId: verified.tenantId })
        if (members.length === 0 || members.some((m) => m.status === 'active' && m.id === verified.userId)) {
            // Listed: refused because the token was issued to an earlier membership (safeinsights/sssb#1009), which
            // the standing read again says for certain, so it is revoked; or for a state that may pass (a ban), kept.
            // Only this token: their tokens of the membership they hold now are theirs to keep.
            const standing = await auth.getMember(org.slug, verified.userId, { tenantId: verified.tenantId })
            if (standing && issuedBeforeMembership(verified.issuedAt, standing.memberSince)) {
                await revokeLivePersonalToken(db, {
                    tenantId: verified.tenantId,
                    id: verified.credential.id,
                    reason: 'standing',
                    by: { actorUserId: TOKENS_ACTOR },
                })
                return
            }
            if (keptUntil.size >= KEPT_MAX) keptUntil.clear()
            keptUntil.set(verified.credential.id, now + KEPT_RECHECK_MS)
            return
        }
        await revokePersonalTokensInTeam(db, {
            tenantId: verified.tenantId,
            orgId: verified.orgId,
            userId: verified.userId,
            reason: 'standing',
            by: { actorUserId: TOKENS_ACTOR },
        })
    },
})
