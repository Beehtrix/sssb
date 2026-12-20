import { auth, db } from '../adapters/index'
import { authorize } from '../authz/authorize'
import { currentInstant } from '../db/family'
import { orgIdForSlug } from '../db/org-lookup'
import { tenantIdForSlug } from '../db/tenant-lookup'
import type { AuthUser } from '../ports/auth'
import { NotFoundError } from '../ports/errors'
import {
    PERSONAL_TOKEN_MAX_DAYS,
    PersonalTokenRefusedError,
    issuePersonalToken,
    listOwnPersonalTokens,
    personalTokenLabel,
    revokeOwnPersonalToken,
} from './personal-tokens'
import { readJsonObject, refuseOtherMethod, requireUuidParam, withPortErrors } from './route-respond'
import { sessionPassedOwnSecondFactor } from '../core/second-factor'
import { requireRecentSecondFactor } from './second-factor'

/**
 * Personal API tokens' route handlers (safeinsights/sssb#108), shipped in the kit so an app mounts each with one line,
 * as it mounts team management's and personal data's:
 *
 *     // src/app/api/personal-tokens/route.ts
 *     export { personalTokensGET as GET, mintPersonalTokenPOST as POST } from '@sssb/kit/server-lib/personal-token-handlers'
 *     // src/app/api/personal-tokens/[id]/route.ts
 *     export { revokePersonalTokenDELETE as DELETE } from '@sssb/kit/server-lib/personal-token-handlers'
 *
 * | handler                     | mount at                             | does                                          |
 * | --------------------------- | ------------------------------------ | --------------------------------------------- |
 * | `personalTokensGET`         | `src/app/api/personal-tokens`        | the person's own tokens, every team's          |
 * | `mintPersonalTokenPOST`     | `src/app/api/personal-tokens`        | mint `{ label, expiresInDays }` in the active team |
 * | `revokePersonalTokenDELETE` | `src/app/api/personal-tokens/[id]`   | revoke one of their own                        |
 *
 * The profile's `PersonalTokensSection` (`@sssb/kit/components/personal-tokens/personal-tokens-section`) reads them at
 * these paths. Each acts on the signed-in person's own tokens only, through their SESSION: `auth.requireUser()`, never a
 * token (a token never mints, lists or revokes tokens), and authorizes its self-only `PersonalToken` subject on its own
 * path. The authorization scan judges them here, in the kit's source: each opens with `withPortErrors(request, …)` (the
 * cross-site guard) and refuses another method (405). Minting asks for a recent second factor (ten minutes) where the
 * deployment requires one of the person: a token outlives the session.
 */

/** How recent a second factor, in minutes, minting a token asks of the person, as an invitation does. */
const MINT_STEP_UP_MINUTES = 10

/** The `[id]` segment of the revoke route. */
type IdParams = { params: Promise<{ id: string }> }

/** The session's tenant, or a 404 where its slug names none. A person's tokens are theirs across the tenant. */
async function sessionTenant(user: AuthUser): Promise<string> {
    const tenantId = await tenantIdForSlug(db, user.tenantSlug)
    if (!tenantId) throw new NotFoundError()
    return tenantId
}

/** `expiresInDays` from a mint's body: a whole number of days up to a year, null for never, or `invalid`. */
function expiryOf(body: Record<string, unknown>, now: number): Date | null | 'invalid' {
    const days = body['expiresInDays']
    if (days === null) return null
    if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > PERSONAL_TOKEN_MAX_DAYS) {
        return 'invalid'
    }
    return new Date(now + days * 86_400_000)
}

/**
 * The signed-in person's own tokens (mount as `GET` at `src/app/api/personal-tokens/route.ts`), every team's, newest
 * first, revoked and expired ones included: `{ tokens: PersonalTokenRow[] }`, each with its team's name. Never a token's
 * text or hash.
 */
export async function personalTokensGET(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'GET')
        if (wrong) return wrong
        const user = await auth.requireUser()
        authorize(user, user.orgSlug, 'read', { type: 'PersonalToken', ownerId: user.id })
        const tenantId = await sessionTenant(user)
        const tokens = await listOwnPersonalTokens(tenantId, user.id)
        return Response.json({ tokens })
    })
}

/**
 * Mints a token for the signed-in person in their ACTIVE team (mount as `POST` at
 * `src/app/api/personal-tokens/route.ts`): body `{ label, expiresInDays }`, `expiresInDays` a whole number from 1 to
 * 366, or null for never. Answers 201 `{ token, row }`: the token's text, which is shown once and never again. 400
 * `invalid-label` or `invalid-expiry`; 404 for a person in no team; 409 `too-many` (as many live tokens in the team as the
 * deployment's cap allows under `refuse`, 25 unless it sets fewer, or 50 minted there in the last day) or `erasing` (an erasure of theirs is running); 503 `late` (the mint ran past its
 * deadline: ask again); 403 `second-factor-step-up` where the deployment requires a second factor of them and theirs
 * is older than ten minutes.
 */
export async function mintPersonalTokenPOST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'POST')
        if (wrong) return wrong
        const user = await auth.requireUser()
        const tenantId = await sessionTenant(user)
        const orgId = user.orgSlug === '' ? null : await orgIdForSlug(db, tenantId, user.orgSlug)
        if (!orgId) throw new NotFoundError()
        authorize(user, orgId, 'create', { type: 'PersonalToken', ownerId: user.id, orgId })
        const body = await readJsonObject(request)
        const label = personalTokenLabel(body['label'])
        if (label === null) return Response.json({ error: 'invalid-label' }, { status: 400 })
        // The world clock in a simulated world, which judges the expiry it sets (`family.currentTime()`).
        const expiresAt = expiryOf(body, currentInstant().getTime())
        if (expiresAt === 'invalid') return Response.json({ error: 'invalid-expiry' }, { status: 400 })
        if (await auth.secondFactorCoversPerson?.()) {
            requireRecentSecondFactor(user, { maxAgeMinutes: MINT_STEP_UP_MINUTES })
        }
        try {
            const issued = await issuePersonalToken({
                tenantId,
                orgId,
                userId: user.id,
                label,
                expiresAt,
                credential: { kind: 'session', id: null },
                secondFactor: sessionPassedOwnSecondFactor(user),
            })
            return Response.json(issued, { status: 201, headers: { 'cache-control': 'no-store' } })
        } catch (error) {
            if (!(error instanceof PersonalTokenRefusedError)) throw error
            const status =
                error.code === 'invalid-label' || error.code === 'invalid-expiry'
                    ? 400
                    : error.code === 'late'
                      ? 503
                      : 409
            return Response.json({ error: error.code }, { status })
        }
    })
}

/**
 * Revokes one of the signed-in person's own tokens not revoked yet (mount as `DELETE` at
 * `src/app/api/personal-tokens/[id]/route.ts`): 204. A token that is not theirs, is in another tenant, does not exist
 * or is already revoked is one answer, 404, so no id can be probed. A token of any of their teams, whichever is active.
 */
export async function revokePersonalTokenDELETE(request: Request, context: IdParams): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'DELETE')
        if (wrong) return wrong
        const user = await auth.requireUser()
        authorize(user, user.orgSlug, 'delete', { type: 'PersonalToken', ownerId: user.id })
        const id = requireUuidParam((await context.params).id)
        const tenantId = await sessionTenant(user)
        const revoked = await revokeOwnPersonalToken({
            tenantId,
            userId: user.id,
            id,
            credential: { kind: 'session', id: null },
        })
        if (!revoked) throw new NotFoundError()
        return new Response(null, { status: 204 })
    })
}
