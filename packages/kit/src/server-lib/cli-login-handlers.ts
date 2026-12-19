import { auth, db } from '../adapters/index'
import { authorize } from '../authz/authorize'
import { orgIdForSlug } from '../db/org-lookup'
import { tenantIdForSlug } from '../db/tenant-lookup'
import { NotFoundError } from '../ports/errors'
import { CliLoginRefusedError, approveCliLogin, redeemCliLoginCode } from './cli-login'
import { PersonalTokenRefusedError } from './personal-tokens'
import { readJsonObject, refuseOtherMethod, withPortErrors } from './route-respond'
import { sessionPassedOwnSecondFactor } from '../core/second-factor'
import { requireRecentSecondFactor } from './second-factor'

/**
 * The command-line login's route handlers (safeinsights/sssb#108, phase 2), shipped in the kit so an app mounts each
 * with one line:
 *
 *     // src/app/api/cli-login/approve/route.ts
 *     export { approveCliLoginPOST as POST } from '@sssb/kit/server-lib/cli-login-handlers'
 *     // src/app/api/cli-login/token/route.ts
 *     export { cliLoginTokenPOST as POST } from '@sssb/kit/server-lib/cli-login-handlers'
 *
 * | handler               | mount at                          | caller                                        |
 * | --------------------- | --------------------------------- | --------------------------------------------- |
 * | `approveCliLoginPOST` | `src/app/api/cli-login/approve`   | the approval page, from the person's session  |
 * | `cliLoginTokenPOST`   | `src/app/api/cli-login/token`     | the CLI, with the code and its verifier       |
 *
 * The approval page (`CliLoginApproval`, `@sssb/kit/components/cli-login/cli-login-approval`) posts to the first and
 * sends the browser where it answers. The second acts as nobody, so it passes the authorization scan only by SSSB's
 * exemption for `cli-login/token/route.ts`, whose gate is its call to `redeemCliLoginCode`, known by this kit's file
 * (./cli-login.ts, unpublished: safeinsights/sssb#1013), so the route is this handler re-exported; mounted anywhere
 * else it fails. Both open with `withPortErrors(request, …)`, the cross-site guard: a CLI sends no `Sec-Fetch-Site` and a JSON
 * body, so it passes.
 */

/** How recent a second factor, in minutes, approving a command-line sign-in asks of the person. */
const APPROVE_STEP_UP_MINUTES = 10

/**
 * Approves a command-line login for the signed-in person in their ACTIVE team (mount as `POST` at
 * `src/app/api/cli-login/approve/route.ts`): body `{ redirectUri, codeChallenge, state, label, expiresInDays }`.
 * Answers 200 `{ redirectTo }`, the CLI's loopback redirect with the one-time code and the state, where the page sends
 * the browser. 400 `invalid-request`, `invalid-label` or `invalid-expiry`; 404 for a person in no team; 409 `erasing`, or
 * `too-many` (50 approvals in the team in a day); 503 `late` (ask again);
 * 403 `second-factor-step-up` where the deployment requires a second factor of them and theirs is older than ten
 * minutes. `no-store`: the answer carries the code.
 */
export async function approveCliLoginPOST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'POST')
        if (wrong) return wrong
        const user = await auth.requireUser()
        const tenantId = await tenantIdForSlug(db, user.tenantSlug)
        if (!tenantId) throw new NotFoundError()
        const orgId = user.orgSlug === '' ? null : await orgIdForSlug(db, tenantId, user.orgSlug)
        if (!orgId) throw new NotFoundError()
        authorize(user, orgId, 'create', { type: 'PersonalToken', ownerId: user.id, orgId })
        const body = await readJsonObject(request)
        if (await auth.secondFactorCoversPerson?.()) {
            requireRecentSecondFactor(user, { maxAgeMinutes: APPROVE_STEP_UP_MINUTES })
        }
        const days = body['expiresInDays']
        try {
            const approved = await approveCliLogin({
                tenantId,
                orgId,
                userId: user.id,
                redirectUri: String(body['redirectUri'] ?? ''),
                codeChallenge: String(body['codeChallenge'] ?? ''),
                state: String(body['state'] ?? ''),
                label: typeof body['label'] === 'string' ? body['label'] : '',
                expiresInDays: days === null ? null : typeof days === 'number' ? days : Number.NaN,
                secondFactor: sessionPassedOwnSecondFactor(user),
            })
            return Response.json(approved, { headers: { 'cache-control': 'no-store' } })
        } catch (error) {
            if (!(error instanceof CliLoginRefusedError)) throw error
            const status =
                error.code === 'erasing' || error.code === 'too-many' ? 409 : error.code === 'late' ? 503 : 400
            return Response.json({ error: error.code }, { status })
        }
    })
}

/**
 * Trades a command-line login's one-time code for a personal API token (mount as `POST` at
 * `src/app/api/cli-login/token/route.ts`): body `{ code, codeVerifier, redirectUri }`. Answers 200 `{ token, row }`,
 * `no-store`: the token's text, once. 400 `invalid-grant` for any code that does not trade (unknown, used, expired,
 * another tenant's, a verifier or redirect that does not match): one answer, so nothing about a code can be probed.
 * 409 `too-many` or `erasing`, 503 `late`, from issuing the token. Nobody is signed in: the code and its verifier are
 * the credential.
 */
export async function cliLoginTokenPOST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'POST')
        if (wrong) return wrong
        const body = await readJsonObject(request)
        try {
            const issued = await redeemCliLoginCode({
                code: body['code'],
                codeVerifier: body['codeVerifier'],
                redirectUri: body['redirectUri'],
            })
            if (!issued) return Response.json({ error: 'invalid-grant' }, { status: 400 })
            return Response.json(issued, { headers: { 'cache-control': 'no-store' } })
        } catch (error) {
            if (!(error instanceof PersonalTokenRefusedError)) throw error
            const status = error.code === 'late' ? 503 : 409
            return Response.json({ error: error.code }, { status })
        }
    })
}
