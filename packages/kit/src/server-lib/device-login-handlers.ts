import { clientAddress, publicOrigin } from '../adapters/edge-headers'
import { auth, db } from '../adapters/index'
import { authorize } from '../authz/authorize'
import { DEFAULT_LOCALE } from '../core/locale'
import { orgIdForSlug } from '../db/org-lookup'
import { tenantIdForSlug } from '../db/tenant-lookup'
import type { AuthUser } from '../ports/auth'
import { NotFoundError } from '../ports/errors'
import {
    type DeviceLoginPerson,
    DeviceLoginRefusedError,
    decideDeviceLogin,
    lookUpDeviceLogin,
    pollDeviceLogin,
    startDeviceLogin,
} from './device-login'
import { PersonalTokenRefusedError } from './personal-tokens'
import { readJsonObject, refuseOtherMethod, withPortErrors } from './route-respond'
import { sessionPassedOwnSecondFactor } from '../core/second-factor'
import { requireRecentSecondFactor } from './second-factor'

/**
 * The device login's route handlers (safeinsights/sssb#108, phase 3; RFC 8628), shipped in the kit so an app mounts
 * each with one line, as the command-line login's:
 *
 * | handler                 | mount at                                | caller                                  |
 * | ----------------------- | --------------------------------------- | --------------------------------------- |
 * | `startDeviceLoginPOST`  | `src/app/api/cli-login/device`          | the CLI, asking for its codes           |
 * | `deviceLoginTokenPOST`  | `src/app/api/cli-login/device/token`    | the CLI, polling with its device code   |
 * | `deviceLoginLookupPOST` | `src/app/api/cli-login/device/lookup`   | the device page, from the person's session |
 * | `deviceLoginDecidePOST` | `src/app/api/cli-login/device/decide`   | the device page, from the person's session |
 *
 * The CLI's two act as nobody, so each passes the authorization scan only by SSSB's exemption for its path, whose gate
 * is its call to `startDeviceLogin` or `pollDeviceLogin`, known by this kit's file (./device-login.ts, unpublished:
 * safeinsights/sssb#1001), so each route is its handler re-exported; mounted anywhere else they fail. The page's two authorize the
 * person's `PersonalToken` create in their session's active team. All four open with `withPortErrors(request, …)`, the
 * cross-site guard: a CLI sends no `Sec-Fetch-Site` and a JSON body, so it passes.
 */

/** How recent a second factor, in minutes, approving a device login asks of the person. */
const APPROVE_STEP_UP_MINUTES = 10

const NO_STORE = { 'cache-control': 'no-store' }

/** The session's person, tenant and active team, by SSSB's lookups, or a 404. The handler authorizes. */
async function sessionPerson(user: AuthUser): Promise<DeviceLoginPerson> {
    const tenantId = await tenantIdForSlug(db, user.tenantSlug)
    if (!tenantId) throw new NotFoundError()
    const orgId = user.orgSlug === '' ? null : await orgIdForSlug(db, tenantId, user.orgSlug)
    if (!orgId) throw new NotFoundError()
    return { tenantId, orgId, userId: user.id }
}

function refused(error: unknown): Response {
    if (error instanceof DeviceLoginRefusedError) {
        if (error.code === 'too-many') {
            // A fixed window of a minute: by then the count has started again.
            return Response.json({ error: error.code }, { status: 429, headers: { 'retry-after': '60' } })
        }
        return Response.json({ error: error.code }, { status: 400 })
    }
    throw error
}

/**
 * A CLI asks for a device login (mount as `POST` at `src/app/api/cli-login/device/route.ts`): body `{ label, tenant? }`,
 * `tenant` the tenant's slug where the deployment has several. Answers 200 `{ deviceCode, userCode, verificationUri,
 * expiresIn, interval }`, `no-store`: the CLI keeps the device code and shows the person the user code and the address.
 * 400 `invalid-label` or `unknown-tenant`; 429 `too-many`, with `Retry-After` (the network's or
 * the IPv6 site's starts a minute, or too many waiting).
 */
export async function startDeviceLoginPOST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'POST')
        if (wrong) return wrong
        const body = await readJsonObject(request)
        try {
            const started = await startDeviceLogin({
                tenant: body['tenant'],
                label: body['label'],
                address: clientAddress(request),
                origin: publicOrigin(request),
                locale: DEFAULT_LOCALE,
            })
            return Response.json(started, { headers: NO_STORE })
        } catch (error) {
            return refused(error)
        }
    })
}

/**
 * A CLI polls (mount as `POST` at `src/app/api/cli-login/device/token/route.ts`): body `{ deviceCode }`. Answers 200
 * `{ token, row }`, `no-store`, once the person has approved; else 400 `{ error }` with RFC 8628's codes:
 * `authorization_pending`, `slow_down` (wait the interval, now five seconds longer, or a minute after many misses from the network), `expired_token`, `access_denied`,
 * or `invalid_grant` (no such request). 409 `too-many` or `erasing`, 503 `late`, from issuing the token. Nobody is
 * signed in: the device code is the credential.
 */
export async function deviceLoginTokenPOST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'POST')
        if (wrong) return wrong
        const body = await readJsonObject(request)
        try {
            const answer = await pollDeviceLogin({ deviceCode: body['deviceCode'], address: clientAddress(request) })
            if ('issued' in answer) return Response.json(answer.issued, { headers: NO_STORE })
            return Response.json({ error: answer.error }, { status: 400, headers: NO_STORE })
        } catch (error) {
            if (!(error instanceof PersonalTokenRefusedError)) throw error
            return Response.json({ error: error.code }, { status: error.code === 'late' ? 503 : 409 })
        }
    })
}

/**
 * The device page looks up the code the person typed (mount as `POST` at
 * `src/app/api/cli-login/device/lookup/route.ts`): body `{ userCode }`. Answers 200 `{ label, requestedAt }` for a
 * request waiting in the person's tenant, else 404 `{ error: 'unknown-code' }`, one answer for every other case. 429
 * `too-many` past 20 lookups and decisions a minute. 404 for a person in no team.
 */
export async function deviceLoginLookupPOST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'POST')
        if (wrong) return wrong
        const user = await auth.requireUser()
        const person = await sessionPerson(user)
        authorize(user, person.orgId, 'create', { type: 'PersonalToken', ownerId: user.id, orgId: person.orgId })
        const body = await readJsonObject(request)
        try {
            const found = await lookUpDeviceLogin(person, body['userCode'])
            if (!found) return Response.json({ error: 'unknown-code' }, { status: 404 })
            return Response.json(found, { headers: NO_STORE })
        } catch (error) {
            return refused(error)
        }
    })
}

/**
 * The person approves or denies the request their typed code names (mount as `POST` at
 * `src/app/api/cli-login/device/decide/route.ts`): body `{ userCode, approve, label, expiresInDays, team }` (`label` and
 * `expiresInDays` when approving: the token's name, and a whole number of days from 1 to 366 or null for none).
 * `team` is the team the page showed (the session's active team's slug when it rendered); 409 `team-changed` when the
 * session's active team is no longer it. Approving asks for a recent second factor where the deployment requires one
 * of them. Answers 200 `{ decided: true }`;
 * 404 `{ error: 'unknown-code' }`; 400 `invalid-label` or `invalid-expiry`; 429 `too-many`; 403
 * `second-factor-step-up`.
 */
export async function deviceLoginDecidePOST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'POST')
        if (wrong) return wrong
        const user = await auth.requireUser()
        const person = await sessionPerson(user)
        authorize(user, person.orgId, 'create', { type: 'PersonalToken', ownerId: user.id, orgId: person.orgId })
        const body = await readJsonObject(request)
        // The team the page showed: a person who switched team in another tab since decides nothing they were not shown.
        if (body['team'] !== user.orgSlug) return Response.json({ error: 'team-changed' }, { status: 409 })
        const approve = body['approve'] === true
        if (approve && (await auth.secondFactorCoversPerson?.())) {
            requireRecentSecondFactor(user, { maxAgeMinutes: APPROVE_STEP_UP_MINUTES })
        }
        try {
            const decided = await decideDeviceLogin(person, {
                userCode: body['userCode'],
                approve,
                label: body['label'],
                expiresInDays: body['expiresInDays'],
                secondFactor: sessionPassedOwnSecondFactor(user),
            })
            if (!decided) return Response.json({ error: 'unknown-code' }, { status: 404 })
            return Response.json({ decided: true })
        } catch (error) {
            return refused(error)
        }
    })
}
