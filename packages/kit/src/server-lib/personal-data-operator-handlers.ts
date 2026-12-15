import { auth, db, erasureLog } from '../adapters/index'
import { authorize, canInActiveOrg } from '../authz/authorize'
import {
    isErasableAddress,
    PERSONAL_DATA_NO_ACCOUNT_REASONS,
    PERSONAL_DATA_PAUSE_REASONS,
    type PersonalDataAcceptanceHit,
    type PersonalDataHeldNotice,
    type PersonalDataPersonFound,
} from '../core/personal-data-view'
import { listUserAcceptanceRecords } from '../db/agreements'
import {
    getPersonalDataRequest,
    listOpenPersonalDataRequests,
    listPersonalDataRequestsOfPerson,
    OPEN_PERSONAL_DATA_REQUEST_STATES,
} from '../db/personal-data'
import { AmbiguousAccountError, ForbiddenError, NotFoundError } from '../ports/errors'
import { findErasedPseudonyms, pauseRequest } from './personal-data'
import {
    askForCopy,
    askForErasure,
    askForErasureWithoutAccount,
    moveErasure,
    personalDataDeps,
    requireScope,
    sessionActor,
    sessionScope,
} from './personal-data-routes'
import { buildOperatorRow } from './personal-data-views'
import { readJsonObject, refuseOtherMethod, requireUuidParam, withPortErrors } from './route-respond'

/**
 * The operators' personal-data route handlers, shipped in the kit so an app with operators mounts each with one line
 * (safeinsights/sssb#472, ADR-0016 decision 8):
 *
 *     // src/app/api/personal-data/requests/route.ts
 *     export { openRequestsGET as GET } from '@sssb/kit/server-lib/personal-data-operator-handlers'
 *
 * Each is judged by the authorization scan in this file, as an app's own route is (`@sssb/kit/authz/route-scan`, "THE
 * KIT'S OWN HANDLERS"): it opens with `withPortErrors(request, …)`, resolves the caller with `auth.requireUser()` and
 * calls `authorize(...)` with the subject fixed here. Each handler's name ends with the one verb to mount it as, and it
 * refuses any other method first (a `GET` handler takes `HEAD` too).
 *
 * Only the tenant's operators may do these (`PersonalDataRequest`'s `read`, `approve` and `resume`), but for a team
 * admin's pause during the hold, from the held notice's page. Under a fixed org source there are no operators and no
 * team admins, so every one of them refuses everyone, given the start-up check that keeps `restricted` out of the staff
 * org (`fixedOrgProblem`, `../adapters/auth-tenancy`): don't mount them there. The app's own admins act through a route
 * of the app's own, authorizing on a subject of their own.
 */

/** The `[id]` segment of the routes that act on one request. */
type RequestParams = { params: Promise<{ id: string }> }

/** What the handlers that read the session's org answer where it names none. */
const unknownOrg = (): Response => Response.json({ error: 'unknown org' }, { status: 404 })
const invalidPayload = (): Response => Response.json({ error: 'invalid-payload' }, { status: 400 })

/**
 * The tenant's open personal-data requests, for the operators' screen (mount as `GET` at
 * `src/app/api/personal-data/requests/route.ts`). `read` on a request is the operators' alone (a team admin has only
 * the one pause, from a held notice), so anyone else gets 403 before the table is read.
 */
export async function openRequestsGET(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'GET')
        if (wrong) return wrong
        const user = await auth.requireUser()
        const scope = await sessionScope(user)
        if (!scope) return unknownOrg()
        authorize(user, scope.orgId, 'read', { type: 'PersonalDataRequest', orgId: scope.orgId })
        const requests = await listOpenPersonalDataRequests(db, scope.tenantId)
        return Response.json({ requests: requests.map(buildOperatorRow) })
    })
}

/**
 * What a held notice's page shows (mount as `GET` at `src/app/api/personal-data/requests/[id]/route.ts`): the erasure
 * that is held, for an operator, or for the admin of a team the person is in (the one who may pause it). Anyone else, a
 * request that is not held, one that is not an erasure, and one that does not exist are answered alike: the same 404,
 * so no id and no person can be probed through this page.
 */
export async function heldNoticeGET(request: Request, context: RequestParams): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'GET')
        if (wrong) return wrong
        const user = await auth.requireUser()
        const id = requireUuidParam((await context.params).id)
        const scope = await sessionScope(user)
        if (!scope) return unknownOrg()
        const found = await getPersonalDataRequest(db, scope.tenantId, id)
        if (!found || found.kind !== 'erase' || found.state !== 'held' || found.subjectUserId === null) {
            throw new NotFoundError()
        }
        // Who may pause it may see it: the operators, and an admin of a team the person is an active member of.
        try {
            authorize(user, scope.orgId, 'pause', {
                type: 'PersonalDataRequest',
                orgId: scope.orgId,
                ownerId: found.subjectUserId,
                requestState: found.state,
            })
        } catch (error) {
            throw error instanceof ForbiddenError ? new NotFoundError() : error
        }
        // The ability knows the admin manages the active team, not that the person belongs to it: the team's own member
        // list does. An operator needs no membership, and is shown the address the request holds.
        const members = await auth.listMembers(user.orgSlug)
        const member = members.find((m) => m.status === 'active' && m.id === found.subjectUserId)
        const operator = canInActiveOrg(user, 'approve', 'PersonalDataRequest')
        if (!member && !operator) throw new NotFoundError()
        const notice: PersonalDataHeldNotice = {
            requestId: found.id,
            email: member?.email ?? found.subjectEmails?.[0] ?? '',
            holdUntil: found.holdUntil ?? '',
        }
        return Response.json({ notice })
    })
}

/**
 * An operator finds a person by an address, to ask for their copy or start their erasure (mount as `POST` at
 * `src/app/api/personal-data/find/route.ts`). The provider's own lookup, in this tenant only (an account of another
 * tenant is not found); an address two accounts share is 409. Only the operators may ask: it is a search of the
 * tenant's people by address.
 */
export async function findPersonPOST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'POST')
        if (wrong) return wrong
        const user = await auth.requireUser()
        const { email } = await readJsonObject(request)
        const scope = await sessionScope(user)
        if (!scope) return unknownOrg()
        authorize(user, scope.orgId, 'read', { type: 'PersonalDataRequest', orgId: scope.orgId })
        if (typeof email !== 'string' || !email.includes('@')) return invalidPayload()
        let account
        try {
            account = await personalDataDeps().auth.findAccount(user.tenantSlug, { email: email.trim() })
        } catch (error) {
            // Two accounts of the tenant hold the address, which the port refuses to choose between: the operator finds
            // the person by id instead. Any other failure (the provider down, the database waking) keeps its own answer.
            if (!(error instanceof AmbiguousAccountError)) throw error
            return Response.json({ error: 'ambiguous' }, { status: 409 })
        }
        if (!account) return Response.json({ error: 'not found' }, { status: 404 })
        const own = await listPersonalDataRequestsOfPerson(db, scope.tenantId, account.id)
        const open = (kind: 'erase' | 'export') =>
            own.some(
                (r) => r.kind === kind && (OPEN_PERSONAL_DATA_REQUEST_STATES as readonly string[]).includes(r.state),
            )
        const found: PersonalDataPersonFound = {
            userId: account.id,
            name: account.name,
            emails: account.emails,
            openErase: open('erase'),
            openExport: open('export'),
        }
        return Response.json({ found })
    })
}

/**
 * Approves a person's erasure request (mount as `POST` at `src/app/api/personal-data/requests/[id]/approve/route.ts`):
 * the operators' act alone. The session alone decides it (whom it is about does not), so `authorize` comes before the
 * request is looked up, and a person who may not hears the same refusal whether the id names a request or not.
 */
export async function approveErasurePOST(request: Request, context: RequestParams): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'POST')
        if (wrong) return wrong
        const user = await auth.requireUser()
        const id = requireUuidParam((await context.params).id)
        const scope = await requireScope(user)
        authorize(user, scope.orgId, 'approve', { type: 'PersonalDataRequest', orgId: scope.orgId })
        return moveErasure('approve', user, scope, id)
    })
}

/**
 * Pauses an erasure with a reason code (mount as `POST` at `src/app/api/personal-data/requests/[id]/pause/route.ts`).
 * An operator pauses a waiting or held one; the admin of a team the person is in pauses a held one, as that team, to
 * take over the person's work before it goes (never an erasure of themselves). Who may depends on the request (its
 * state, whom it is about), so it is read first, and a missing request, one this person may not pause, and one about
 * someone outside the admin's team are the one 404.
 */
export async function pauseErasurePOST(request: Request, context: RequestParams): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'POST')
        if (wrong) return wrong
        const user = await auth.requireUser()
        const id = requireUuidParam((await context.params).id)
        const { reason } = await readJsonObject(request)
        // Judged before any request is looked up: it depends on the body alone, so it answers alike for every id.
        if (typeof reason !== 'string' || !(PERSONAL_DATA_PAUSE_REASONS as readonly string[]).includes(reason)) {
            return invalidPayload()
        }
        const scope = await sessionScope(user)
        if (!scope) return unknownOrg()
        const found = await getPersonalDataRequest(db, scope.tenantId, id)
        if (!found || found.kind !== 'erase') throw new NotFoundError()
        try {
            authorize(user, scope.orgId, 'pause', {
                type: 'PersonalDataRequest',
                orgId: scope.orgId,
                ...(found.subjectUserId !== null && { ownerId: found.subjectUserId }),
                requestState: found.state,
            })
        } catch (error) {
            throw error instanceof ForbiddenError ? new NotFoundError() : error
        }
        const operator = canInActiveOrg(user, 'approve', 'PersonalDataRequest')
        try {
            const paused = await pauseRequest(personalDataDeps(), {
                tenantId: scope.tenantId,
                requestId: id,
                actor: sessionActor(user),
                reason,
                ...(operator ? { by: 'operator' as const } : { by: 'team-admin' as const, orgId: scope.orgId }),
            })
            return Response.json({ ok: true, requestId: paused.id, state: paused.state })
        } catch (error) {
            // The service checks a team admin's pause names a member of their team, which the ability cannot see: that
            // refusal is the one 404 too, so a person outside the admin's team cannot be told from a missing request.
            throw !operator && error instanceof ForbiddenError ? new NotFoundError() : error
        }
    })
}

/**
 * Resumes a person's erasure request (mount as `POST` at `src/app/api/personal-data/requests/[id]/resume/route.ts`):
 * the operators' act alone. The session alone decides it (whom it is about does not), so `authorize` comes before the
 * request is looked up, and a person who may not hears the same refusal whether the id names a request or not.
 */
export async function resumeErasurePOST(request: Request, context: RequestParams): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'POST')
        if (wrong) return wrong
        const user = await auth.requireUser()
        const id = requireUuidParam((await context.params).id)
        const scope = await requireScope(user)
        authorize(user, scope.orgId, 'resume', { type: 'PersonalDataRequest', orgId: scope.orgId })
        return moveErasure('resume', user, scope, id)
    })
}

/**
 * An operator asks for someone's copy of their data (mount as `POST` at `src/app/api/personal-data/people/export/route.ts`).
 * Asking here is the operators' act alone: the handler first asks for what only an operator holds (`approve` on a
 * request, `manageAll`'s), whatever id the body names, so a person asks for their own copy through their own route and
 * the app's policy instead. DOWNLOADING it is never an operator's: the copy goes to the person it is about, through
 * their own session, and no handler here serves it to an operator.
 */
export async function copyForPersonPOST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'POST')
        if (wrong) return wrong
        const user = await auth.requireUser()
        const { userId } = await readJsonObject(request)
        const scope = await requireScope(user)
        if (typeof userId !== 'string' || !userId) return invalidPayload()
        authorize(user, scope.orgId, 'approve', { type: 'PersonalDataRequest', orgId: scope.orgId })
        authorize(user, scope.orgId, 'export', { type: 'User', ownerId: userId })
        return askForCopy(user, scope, { by: 'operator', subjectUserId: userId })
    })
}

/**
 * An operator starts the erasure of a person (mount as `POST` at `src/app/api/personal-data/people/erase/route.ts`):
 * held for the app's days, the person's teams' admins told, then run by the scheduled tick. The operators' handler
 * alone: it first asks for what only an operator holds (`approve` on a request, `manageAll`'s), whatever id the body
 * names, so a person cannot start their own erasure here and skip the typed confirmation and the app's policy: their
 * own goes through `askToBeErasedPOST`.
 */
export async function eraseForPersonPOST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'POST')
        if (wrong) return wrong
        const user = await auth.requireUser()
        const { userId } = await readJsonObject(request)
        const scope = await requireScope(user)
        if (typeof userId !== 'string' || !userId) return invalidPayload()
        authorize(user, scope.orgId, 'approve', { type: 'PersonalDataRequest', orgId: scope.orgId })
        authorize(user, scope.orgId, 'erase', { type: 'User', ownerId: userId })
        return askForErasure(user, scope, { by: 'operator', subjectUserId: userId })
    })
}

/**
 * An operator erases a person the identity provider does not hold (mount as `POST` at
 * `src/app/api/personal-data/people/erase-without-account/route.ts`, safeinsights/sssb#400): an invitee who never signed
 * up, an outside sender of inbound mail, an account deleted at the provider. The body names the person's address
 * (`email`), or the id the app's rows hold them by (`userId`), or both, and a reason from
 * `PERSONAL_DATA_NO_ACCOUNT_REASONS`. The operators' act alone (`approve` on a request, `manageAll`'s), asked before the
 * body is read, so anyone else hears 403 whatever it names. 409 where the provider holds the person (`conflict`: erase
 * them by their account) or two accounts share the address (`ambiguous`). Whether the address is the requester's is for
 * the operator to establish first, outside the app.
 */
export async function eraseWithoutAccountPOST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'POST')
        if (wrong) return wrong
        const user = await auth.requireUser()
        const scope = await requireScope(user)
        authorize(user, scope.orgId, 'approve', { type: 'PersonalDataRequest', orgId: scope.orgId })
        const { email, userId, reason } = await readJsonObject(request)
        const hasEmail = typeof email === 'string' && isErasableAddress(email.trim().toLowerCase())
        const hasId = typeof userId === 'string' && userId.trim() !== ''
        if (
            (email !== undefined && !hasEmail) ||
            (userId !== undefined && !hasId) ||
            (!hasEmail && !hasId) ||
            typeof reason !== 'string' ||
            !(PERSONAL_DATA_NO_ACCOUNT_REASONS as readonly string[]).includes(reason)
        ) {
            return invalidPayload()
        }
        return askForErasureWithoutAccount(user, scope, {
            emails: hasEmail ? [email] : [],
            ...(hasId && { subjectUserId: userId.trim() }),
            reason,
        })
    })
}

/**
 * Shows an agreement acceptance a person disputes after their erasure (mount as `POST` at
 * `src/app/api/personal-data/acceptances/route.ts`): the address they give is hashed under the erasure log's key, and
 * the acceptances kept under the evidence pseudonym of each erased person who held it are returned. The operators' act
 * alone (it reads the log). 501 where the app keeps no erasure log (no storage).
 */
export async function findAcceptancesPOST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'POST')
        if (wrong) return wrong
        const user = await auth.requireUser()
        const { email } = await readJsonObject(request)
        const scope = await sessionScope(user)
        if (!scope) return unknownOrg()
        authorize(user, scope.orgId, 'read', { type: 'PersonalDataRequest', orgId: scope.orgId })
        if (typeof email !== 'string' || !email.includes('@')) return invalidPayload()
        if (!erasureLog) return Response.json({ error: 'erasure-log-unavailable' }, { status: 501 })
        const pseudonyms = await findErasedPseudonyms(erasureLog, scope.tenantId, email)
        const hits: PersonalDataAcceptanceHit[] = []
        for (const pseudonym of pseudonyms) {
            const kept = await listUserAcceptanceRecords(db, scope.tenantId, pseudonym)
            hits.push({
                pseudonym,
                acceptances: kept.map((a) => ({
                    agreementId: a.agreementId,
                    version: a.version,
                    acceptedAt: a.acceptedAt,
                })),
            })
        }
        return Response.json({ hits })
    })
}
