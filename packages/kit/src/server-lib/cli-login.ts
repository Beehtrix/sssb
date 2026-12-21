import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { auth, db } from '../adapters/index'
import { currentInstant } from '../db/family'
import {
    isCliLoginChallenge,
    isCliLoginState,
    isCliLoginVerifier,
    loopbackRedirect,
    loopbackRedirectWith,
} from '../core/cli-login'
import { findCliLoginCode, insertCliLoginCode, spendCliLoginCode, takeCliLoginCodeIn } from '../db/cli-login-codes'
import { orgIdentityForId } from '../db/org-lookup'
import {
    type IssuedPersonalToken,
    PERSONAL_TOKEN_MAX_DAYS,
    issueToken,
    personalTokenLabel,
} from './personal-token-issue'

/**
 * The command-line login (safeinsights/sssb#108, phase 2): a CLI on the person's own machine gets a personal API token
 * by sending them to the app's approval page in their browser, where they approve it from their session, and trading
 * the one-time code the page sends back to its loopback address (RFC 8252, with PKCE, RFC 7636). The request's rules
 * are `@sssb/kit/core/cli-login`'s; the routes are `@sssb/kit/server-lib/cli-login-handlers`'s.
 *
 * THE CODE. `sssb_clc_<tenant>_<secret>`, the tenant's id (32 hex digits) and 32 random bytes (64 hex digits), so the
 * trade finds its row under the tenant's row-level security. It is stored as a SHA-256 only, lives five minutes, and is
 * used once (RFC 6749 4.1.2's "authorization code MUST NOT be used more than once"): a trade whose verifier or redirect
 * does not match deletes it, and so does one whose person is no longer in the team, and a trade that passes deletes it
 * in the transaction that makes its token, under the person's lock, so `revokePersonalTokensIn` either cancels the code
 * first or revokes the token after (safeinsights/sssb#1124).
 */

/** How long a code lives, in milliseconds. The table's CHECK allows at most ten, a backstop for a caller of its own. */
const CODE_LIFETIME_MS = 5 * 60 * 1_000

/** The `via` a token minted through this login records on its `personal-token.created` audit row. */
const VIA = 'cli-login'

const CODE = /^sssb_clc_([0-9a-f]{32})_([0-9a-f]{64})$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

function sha256(text: string): Buffer {
    return createHash('sha256').update(text, 'utf8').digest()
}

/** The tenant a code names, as a uuid, or null for text that is not a code. */
function tenantOf(code: string): string | null {
    const match = CODE.exec(code)
    if (!match) return null
    const hex = match[1]!
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/**
 * Why an approval was refused: a 400 for the first three, a 409 for `erasing` and `too-many` (the day's approvals in the
 * team), a 503 for `late` (the approval ran past its deadline: ask again).
 */
export type CliLoginRefusal = 'invalid-request' | 'invalid-label' | 'invalid-expiry' | 'erasing' | 'too-many' | 'late'

/** {@link approveCliLogin} refused; `code` says why. Nothing was stored. */
export class CliLoginRefusedError extends Error {
    readonly code: CliLoginRefusal
    constructor(code: CliLoginRefusal) {
        super(`command-line login refused: ${code}`)
        this.name = 'CliLoginRefusedError'
        this.code = code
    }
}

/** What the person approved. */
export interface CliLoginApproval {
    /** The session's tenant and active team, from SSSB's lookups. */
    tenantId: string
    orgId: string
    /** The person approving: the session's `user.id`. */
    userId: string
    /** The CLI's loopback redirect, PKCE challenge and state, as the approval page read them. */
    redirectUri: string
    codeChallenge: string
    state: string
    /** The token's label and life, as the person chose them on the page. */
    label: string
    expiresInDays: number | null
    /**
     * Whether the approving session had passed a second factor of a person who has one set up
     * (`sessionPassedOwnSecondFactor(user)`, `@sssb/kit/core/second-factor`): the token the
     * trade issues carries it, and one without it is revoked once the deployment requires a second factor of its
     * person. Absent reads as `false`.
     */
    secondFactor?: boolean
}

/**
 * Records the person's approval and returns where to send their browser: the CLI's loopback redirect with `code` and
 * `state`. Records `cli-login.approved` in the same transaction.
 *
 * Call it ONLY on the path of the person's own session request, after
 * `authorize(user, orgId, 'create', { type: 'PersonalToken', ownerId: user.id, orgId })` and the step-up (approving a
 * command-line sign-in is one the guide's second-factor topic names), as `approveCliLoginPOST` does: the code it makes
 * trades for a token that acts as that person.
 *
 * @throws CliLoginRefusedError `invalid-request` (the redirect is not a loopback one, or the challenge or state is
 *   malformed), `invalid-label`, `invalid-expiry` (not a whole number of days from 1 to 366, nor null), `erasing`,
 *   `too-many` or `late`.
 */
export async function approveCliLogin(approval: CliLoginApproval): Promise<{ redirectTo: string }> {
    const { tenantId, orgId, userId } = approval
    if (!UUID.test(tenantId) || !UUID.test(orgId)) {
        throw new Error('approveCliLogin: the tenant and org ids must be uuids, in lower case')
    }
    if (userId === '' || userId.includes(':')) {
        throw new Error("approveCliLogin: the user id must be a person's (not empty, no colon)")
    }
    const redirectUri = loopbackRedirect(approval.redirectUri)
    if (redirectUri === null || !isCliLoginChallenge(approval.codeChallenge) || !isCliLoginState(approval.state)) {
        throw new CliLoginRefusedError('invalid-request')
    }
    const label = personalTokenLabel(approval.label)
    if (label === null) throw new CliLoginRefusedError('invalid-label')
    const days = approval.expiresInDays
    if (days !== null && (!Number.isInteger(days) || days < 1 || days > PERSONAL_TOKEN_MAX_DAYS)) {
        throw new CliLoginRefusedError('invalid-expiry')
    }
    const code = `sssb_clc_${tenantId.replaceAll('-', '')}_${randomBytes(32).toString('hex')}`
    const stored = await insertCliLoginCode(db, {
        tenantId,
        orgId,
        userId,
        hash: sha256(code).toString('hex'),
        codeChallenge: approval.codeChallenge,
        redirectUri,
        label,
        expiresInDays: days,
        secondFactor: approval.secondFactor === true,
        lifetimeMs: CODE_LIFETIME_MS,
    })
    if (stored !== 'stored') throw new CliLoginRefusedError(stored)
    return { redirectTo: loopbackRedirectWith(redirectUri, { code, state: approval.state }) }
}

/** What a trade presents. */
export interface CliLoginTrade {
    code: unknown
    codeVerifier: unknown
    redirectUri: unknown
}

/**
 * Trades a one-time code for a personal API token: reads the code, checks that the verifier's `S256` is the approved
 * challenge and the redirect is the approved one exactly, and that the person is still a member of the team (the auth
 * port's `getMember`), then issues the token for the person, team, label and life the approval recorded
 * (`issuePersonalToken`'s rules, `via: 'cli-login'`), taking the code in the token's own transaction. A failed check
 * spends the code. Null, for one answer, when the code is unknown, used, cancelled by `revokePersonalTokensIn`, expired
 * or malformed, the verifier or the redirect does not match, or the person is no longer in the team.
 *
 * It acts as nobody: possession of the code and its verifier is what authorizes it, as an invitation's id authorizes its
 * acceptance. A route that calls it is the login trade the guide's callers-and-tokens topic names, exempt from
 * `authorize(...)` by SSSB's exemption for `cli-login/token/route.ts`, whose gate is a call to this function.
 *
 * @throws PersonalTokenRefusedError `too-many`, `erasing` or `late`, from issuing the token (the code is gone).
 */
export async function redeemCliLoginCode(trade: CliLoginTrade): Promise<IssuedPersonalToken | null> {
    const { code, codeVerifier } = trade
    if (typeof code !== 'string' || !isCliLoginVerifier(codeVerifier)) return null
    const redirectUri = loopbackRedirect(trade.redirectUri)
    const tenantId = tenantOf(code)
    if (tenantId === null || redirectUri === null) return null
    const hash = sha256(code).toString('hex')
    const taken = await findCliLoginCode(db, tenantId, hash)
    if (!taken) return null
    const challenge = Buffer.from(sha256(codeVerifier).toString('base64url'))
    const approved = Buffer.from(taken.codeChallenge)
    const matches =
        taken.live &&
        challenge.length === approved.length &&
        timingSafeEqual(challenge, approved) &&
        redirectUri === taken.redirectUri
    // Still a member of the team now: a code approved just before the person was removed mints nothing after it.
    const org = matches ? await orgIdentityForId(db, tenantId, taken.orgId) : null
    if (!org || !(await auth.getMember(org.slug, taken.userId, { tenantId }))) {
        await spendCliLoginCode(db, tenantId, hash)
        return null
    }
    return issueToken(
        {
            tenantId,
            orgId: taken.orgId,
            userId: taken.userId,
            label: taken.label,
            expiresAt:
                taken.expiresInDays === null
                    ? null
                    : new Date(currentInstant().getTime() + taken.expiresInDays * 86_400_000),
            credential: { kind: 'session', id: null },
            secondFactor: taken.secondFactor,
            via: VIA,
        },
        // Taken once, here: a second trade of the code, or one `revokePersonalTokensIn` cancelled it before, stores nothing.
        (trx) => takeCliLoginCodeIn(trx, tenantId, hash),
    )
}
