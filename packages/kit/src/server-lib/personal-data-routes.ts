import { staffOrgSlug } from '@sssb/app-config/abilities'
import { personalData } from '@sssb/app-config/personal-data'
import { worldNow } from '../adapters/fake/clock'
import { auth, db, erasureLog, isSimulated, storageInUse } from '../adapters/index'
import { abilityActorFromUser } from '../authz/authorize'
import { defineAbilitiesFor } from '../core/abilities'
import type { PersonalDataSelfView } from '../core/personal-data-view'
import {
    getPersonalDataRequest,
    listPersonalDataRequestsOfPerson,
    type PersonalDataRequest,
    type PersonalDataRequestKind,
} from '../db/personal-data'
import { orgIdForSlug } from '../db/org-lookup'
import { tenantOrgs } from '../db/personal-data-lookups'
import { tenantIdForSlug } from '../db/tenant-lookup'
import type { AuthUser } from '../ports/auth'
import { AmbiguousAccountError, ForbiddenError, NotFoundError } from '../ports/errors'
import {
    approveRequest,
    cancelRequest,
    downloadExport,
    type PersonalDataActor,
    type PersonalDataDeps,
    PersonalDataExportUnavailableError,
    requestErasure,
    requestErasureWithoutAccount,
    requestExport,
    resumeRequest,
} from './personal-data'
import { buildSelfView } from './personal-data-views'
import { requireRecentSecondFactor } from './second-factor'

/**
 * What an app's personal-data routes share (safeinsights/sssb#101, ADR-0016 decision 8): the dependencies the request
 * service takes, the session's tenant and org, and the person's own view. Server-only (it reads the adapter registry),
 * so a route imports it and a screen never does.
 *
 * It AUTHORIZES NOTHING. A route calls `authorize(...)` from `@sssb/kit/authz/authorize` on its own path, then the
 * service (`@sssb/kit/server-lib/personal-data`): the service functions take an actor the route has already authorized.
 */

/**
 * The service's dependencies from the adapter registry. `notify` is built when a notice goes out (a hold announced to the
 * operators and team admins), `storage` is null where the app declared storage `none`, and `erasureLog` is the replay's
 * (`@sssb/kit/adapters/index`). A route runs no request itself (the scheduled tick's drain does), so nothing else is
 * needed here.
 */
export function personalDataDeps(): PersonalDataDeps {
    return {
        db,
        auth,
        storage: storageInUse,
        erasureLog,
        notify: async () => (await import('./notify-deps')).makeNotifyDeps(),
    }
}

/**
 * "Now" for a route that opens or approves a request: the world's clock in a simulated world (real time plus the offset a
 * demo advanced it by), so a hold counted from here is the one the Simulator's clock then runs it by, as the scheduled tick's
 * `now` is (./scheduled-tick.ts); the real time otherwise. `worldNow()` is reached only behind `isSimulated`.
 */
export function routeNow(): Date {
    return isSimulated ? worldNow() : new Date()
}

/** The signed-in person as the service's actor: a session, which is what its abilities were judged on. */
export function sessionActor(user: AuthUser): PersonalDataActor {
    return { userId: user.id, credential: { kind: 'session', id: null } }
}

/** The session's tenant and active org as ids, or null when either no longer exists (a route answers 404). */
export async function sessionScope(user: AuthUser): Promise<{ tenantId: string; orgId: string } | null> {
    const tenantId = await tenantIdForSlug(db, user.tenantSlug)
    if (!tenantId) return null
    const orgId = await orgIdForSlug(db, tenantId, user.orgSlug)
    return orgId ? { tenantId, orgId } : null
}

/**
 * Whether the signed-in person may cancel `request` (the ability rule: an erasure they started themselves, while it is
 * `requested` or `held`), for the screen's button. The cancel route authorizes again.
 */
function personMayCancel(user: AuthUser, orgId: string, request: PersonalDataRequest): boolean {
    return defineAbilitiesFor(abilityActorFromUser(user, orgId)).can('cancel', {
        type: 'PersonalDataRequest',
        orgId,
        ...(request.subjectUserId !== null && { ownerId: request.subjectUserId }),
        requestedBy: request.requestedBy,
        requestState: request.state,
    })
}

/** The signed-in person's own "Your data" view: their open erasure, their latest copy, and what the app offers them. */
export async function selfViewFor(
    user: AuthUser,
    scope: { tenantId: string; orgId: string },
    now?: Date,
): Promise<PersonalDataSelfView> {
    const requests = await listPersonalDataRequestsOfPerson(db, scope.tenantId, user.id)
    return buildSelfView({
        email: user.email,
        policy: personalData.policy,
        hasStorage: storageInUse !== null,
        requests,
        mayCancel: (request) => personMayCancel(user, scope.orgId, request),
        now: now ?? routeNow(),
    })
}

/**
 * The session's tenant and active org, or `NotFoundError` (a 404) when either no longer exists. A person with no active
 * org (no membership: the session names none) is still a person of the tenant, with their own data: the request is
 * recorded in the org the service uses for a request's later events (the tenant's operator org, else its first org),
 * so self-service does not need a membership. An active org that names no org (it was deleted) stays a 404.
 */
export async function requireScope(user: AuthUser): Promise<{ tenantId: string; orgId: string }> {
    if (user.orgSlug === '') {
        const tenantId = await tenantIdForSlug(db, user.tenantSlug)
        if (!tenantId) throw new NotFoundError()
        const orgs = await tenantOrgs(db, tenantId)
        const org = orgs.find((o) => o.slug === staffOrgSlug) ?? orgs[0]
        if (!org) throw new NotFoundError()
        return { tenantId, orgId: org.id }
    }
    const scope = await sessionScope(user)
    if (!scope) throw new NotFoundError()
    return scope
}

/**
 * The request of this id and kind in the tenant, or `NotFoundError`: who may act on a request often depends on the request
 * (whom it is about, who started it, its state), so a route reads it before it authorizes. A missing request and one of
 * the other kind are the one answer.
 */
export async function requestForRoute(
    scope: { tenantId: string },
    id: string,
    kind: PersonalDataRequestKind,
): Promise<PersonalDataRequest> {
    const found = await getPersonalDataRequest(db, scope.tenantId, id)
    if (!found || found.kind !== kind) throw new NotFoundError()
    return found
}

/**
 * What a route throws from a refused `authorize` where the request was read first: the refusal is answered as a missing
 * request is, so no id can be probed. Any other error is itself. Use as `throw refusedAsMissing(error)` in a `catch`
 * that always rethrows.
 */
export function refusedAsMissing(error: unknown): unknown {
    return error instanceof ForbiddenError ? new NotFoundError() : error
}

/**
 * How recent a second factor, in minutes, asking for a copy of a person's data (and downloading it), or for their erasure
 * (and approving or resuming it), asks of the caller,
 * where the deployment requires one of them (`auth.secondFactorCoversPerson`, `AUTH_SECOND_FACTOR`;
 * safeinsights/sssb#421): the person's own, and an operator's for someone. A copy holds everything about a person in
 * every team of theirs, and an erasure cannot be undone, so a session that has not just proved a second factor (a stolen
 * session that passed one a day ago) gets neither.
 */
export const PERSONAL_DATA_STEP_UP_MINUTES = 10

/**
 * The step-up before a copy is asked for or downloaded, or an erasure asked for, approved or resumed, where the
 * deployment requires a second factor of the caller: `SecondFactorStepUpError` (a 403) unless their session passed one
 * in the last `PERSONAL_DATA_STEP_UP_MINUTES`. Nothing where it requires none, so an app that never turns the setting on
 * sees no change. Exported for an app's download route to answer a browser's check before it navigates (say `?check`):
 * a navigation cannot show the code dialog, a `fetch` through `useSecondFactorStepUp` can.
 */
export async function stepUpForPersonalData(user: AuthUser): Promise<void> {
    if (await auth.secondFactorCoversPerson?.()) {
        requireRecentSecondFactor(user, { maxAgeMinutes: PERSONAL_DATA_STEP_UP_MINUTES })
    }
}

/** What a request-moving route answers: the request's id and where it is now. */
const moved = (request: { id: string; state: string }): Response =>
    Response.json({ ok: true, requestId: request.id, state: request.state })

/**
 * Asks for a copy of `subjectUserId`'s data (the route has authorized it: `by: 'self'` for the person's own, `'operator'`
 * for an operator's), and answers 501 where the app keeps no storage: a fact of the deployment, not of the request. The
 * caller is asked for a recent second factor where the deployment requires one of them (`PERSONAL_DATA_STEP_UP_MINUTES`).
 */
export async function askForCopy(
    user: AuthUser,
    scope: { tenantId: string; orgId: string },
    input: { by: 'self' | 'operator'; subjectUserId: string },
): Promise<Response> {
    await stepUpForPersonalData(user)
    try {
        const { request } = await requestExport(personalDataDeps(), {
            ...scope,
            actor: sessionActor(user),
            now: routeNow(),
            ...input,
        })
        return moved(request)
    } catch (error) {
        if (error instanceof PersonalDataExportUnavailableError) {
            return Response.json({ error: 'export-unavailable' }, { status: 501 })
        }
        throw error
    }
}

/**
 * Asks for the erasure of `subjectUserId` (the route has authorized it), held, or waiting for approval, as the policy says.
 * The caller is asked for a recent second factor where the deployment requires one of them
 * (`PERSONAL_DATA_STEP_UP_MINUTES`).
 */
export async function askForErasure(
    user: AuthUser,
    scope: { tenantId: string; orgId: string },
    input: { by: 'self' | 'operator'; subjectUserId: string },
): Promise<Response> {
    await stepUpForPersonalData(user)
    const { request } = await requestErasure(personalDataDeps(), {
        ...scope,
        actor: sessionActor(user),
        now: routeNow(),
        ...input,
    })
    return moved(request)
}

/**
 * Opens an operator's erasure of a person the identity provider does not hold (`requestErasureWithoutAccount`), after
 * the route has authorized `manageAll`'s `approve`. A recent second factor is asked for as `askForErasure` asks it. An
 * address two accounts hold is a 409 (`ambiguous`); one the provider holds, or another person's open erasure holds, a
 * 409 (`conflict`): the normal path then.
 */
export async function askForErasureWithoutAccount(
    user: AuthUser,
    scope: { tenantId: string; orgId: string },
    input: { emails: readonly string[]; reason: string },
): Promise<Response> {
    await stepUpForPersonalData(user)
    try {
        const { request } = await requestErasureWithoutAccount(personalDataDeps(), {
            ...scope,
            actor: sessionActor(user),
            now: routeNow(),
            ...input,
        })
        return moved(request)
    } catch (error) {
        if (error instanceof AmbiguousAccountError) return Response.json({ error: 'ambiguous' }, { status: 409 })
        throw error
    }
}

/**
 * Refuses a request to the download route that another site made the person's browser send (`Sec-Fetch-Site`
 * `cross-site` or `same-site`): a link on a page or in a mail would otherwise have the signed-in owner's browser fetch
 * their copy and write an audit row, which nobody asked for. A navigation from the app itself is `same-origin`, a typed
 * address `none`, and a caller that sends no such header (a machine, an older browser) is let through to the route's own
 * checks. The cross-site guard of `withPortErrors` covers mutations only (`@sssb/kit/server-lib/cross-site`).
 */
export function refuseCrossSiteDownload(request: Request): Response | null {
    const site = request.headers.get('sec-fetch-site')
    if (site === null || site === 'same-origin' || site === 'none') return null
    return Response.json({ error: 'cross-site' }, { status: 403 })
}

/**
 * Sends the person to a short-lived link to their copy (a 303), after the route has read the request and authorized
 * `download` on it. The service answers anyone but the subject the one not-found answer again. It steps up as asking
 * for a copy does (`stepUpForPersonalData`): a copy an operator asked for, or one the person asked for days ago, is no
 * proof that this session just passed a second factor. A navigation shows no dialog, so an app's browser code checks
 * first with a `fetch` that its download route, after the same lookup and `authorize`, answers with
 * `stepUpForPersonalData` and nothing else (both SSSB apps: `?check`), and navigates once that passes.
 */
export async function redirectToCopy(
    user: AuthUser,
    scope: { tenantId: string },
    requestId: string,
): Promise<Response> {
    await stepUpForPersonalData(user)
    const { url } = await downloadExport(
        { db, storage: storageInUse },
        { tenantId: scope.tenantId, requestId, actor: sessionActor(user), now: routeNow() },
    )
    // Never kept by a cache: the link is signed for five minutes and the download is audited.
    return new Response(null, { status: 303, headers: { location: url, 'cache-control': 'no-store' } })
}

/**
 * Cancels, approves or resumes an erasure (the route has authorized the move). The service does not look at who asks:
 * the route's `authorize` is the whole check. Approving and resuming, which let an erasure that cannot be undone run,
 * step up as asking for one does (`stepUpForPersonalData`); a cancel, which only keeps the data, does not.
 */
export async function moveErasure(
    move: 'cancel' | 'approve' | 'resume',
    user: AuthUser,
    scope: { tenantId: string },
    requestId: string,
    /**
     * For a cancel: the states this caller may cancel from (a person's own: `requested` and `held`), so a request moved out
     * of them meanwhile (an operator paused it) is a 409, not cancelled. Absent, any state it can be cancelled from.
     */
    from?: readonly PersonalDataRequest['state'][],
): Promise<Response> {
    const input = { tenantId: scope.tenantId, requestId, actor: sessionActor(user) }
    if (move === 'cancel') {
        return moved(await cancelRequest(personalDataDeps(), { ...input, ...(from && { from }) }))
    }
    await stepUpForPersonalData(user)
    return move === 'approve'
        ? moved(await approveRequest(personalDataDeps(), { ...input, now: routeNow() }))
        : moved(await resumeRequest(personalDataDeps(), { ...input, now: routeNow() }))
}
