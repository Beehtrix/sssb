import { staffOrgSlug } from '@sssb/app-config/abilities'
import { organizations, type SeedPerson } from '@sssb/app-config/seed'
import { strToU8, zipSync, type Zippable } from 'fflate'
import type { DemoSighting } from './directory-twin'
import type { AuditEntry } from '../components/simulator/events-app'
import type { InboundEmailRow } from '../components/simulator/inbound-app'
import { defineAbilitiesFor } from '../core/abilities'
import type { NotificationPrefRow } from '../core/notifications'
import type { PersonalDataPolicy } from '../core/personal-data'
import { exportRow, FRAMEWORK_EXPORT_SECTIONS } from '../core/personal-data-copy'
import {
    type PersonalDataAcceptanceHit,
    type PersonalDataHeldNotice,
    type PersonalDataOperatorRow,
    type PersonalDataPersonFound,
    type PersonalDataSelfErase,
    type PersonalDataSelfExport,
    type PersonalDataSelfView,
} from '../core/personal-data-view'
import { canManageOrg, hasStanding, isRestricted } from '../core/roles'
import { type DemoToken, demoTokenExportRows, eraseDemoTokens } from './token-twin'
import type { DemoAcceptance, DemoAgreement, DemoDelivery, DemoInvite, DemoJob, DemoNotification } from './rows'

/**
 * The static demo's twin of personal-data erasure and export (safeinsights/sssb#101, ADR-0016): the same rules the
 * request service (`@sssb/kit/server-lib/personal-data`) keeps, as plain in-memory TypeScript over rows held in React
 * state. The service itself cannot be bundled (it reaches the database and the adapter registry), so what is here is a
 * twin, not a port, and it differs where the demo has no server:
 *
 * - IT BEHAVES LIKE `accountErasure: 'delete'`: the person's account goes with their data, whatever the app's own
 *   setting (`keep`, which keeps the account and removes it from its orgs, is not modelled).
 * - NO BACKGROUND DRAIN. A `held` erasure whose `holdUntil` the WORLD clock passes runs when the clock is advanced
 *   (or "Run due" is pressed), as the schedules and retries do; there is no `running` or `settling` state, the 15
 *   minute settle pass, the app's `precheck` or `erase` hooks, or erasure log. The run is one step, in memory.
 * - A COPY IS MADE AT ONCE, in memory, at the request (no `requested` or `running` export, no size bound, no storage).
 * - NO REPLAY after a restored backup (the demo keeps no erasure log). The acceptance search by address works from the
 *   session's own tombstones (`findAcceptanceHits`), not from a log.
 *
 * Everything here is pure: each move takes the current requests and returns the next ones, with the events (audit rows,
 * notices) the caller records. Who may act is decided here, by the same pure ability model the server uses
 * (`defineAbilitiesFor`), and a refusal throws {@link PersonalDataRefused}.
 */

const DAY_MS = 86_400_000

/** How long a copy stays downloadable (`PERSONAL_DATA_EXPORT_TTL_MS` in the service). */
const DEMO_EXPORT_TTL_MS = 7 * DAY_MS

/** A pause reason is a short code, as the request table takes them. */
const CODE = /^[a-z0-9._-]{1,64}$/

/** The states in which an erasure is open (a demo erasure has no `running`, `settling` or `blocked`). */
const OPEN_STATES: readonly DemoRequestState[] = ['requested', 'held', 'paused']

export type DemoRequestState = 'requested' | 'held' | 'paused' | 'done' | 'cancelled' | 'expired'

/** Twin of a `personal_data_requests` row. Instants are ISO-8601 strings. */
export interface DemoPersonalDataRequest {
    id: string
    kind: 'erase' | 'export'
    state: DemoRequestState
    tenantSlug: string
    /** Null once an erasure is done, as in the table. */
    subjectPersonId: string | null
    subjectEmails: string[] | null
    /** An erasure's evidence pseudonym and unlinked token (`erased:<uuid>`); the token is dropped when it is done. */
    pseudonym: string | null
    unlinked: string | null
    /** Who asked: the person, or an operator; the pseudonym in the person's place once they are erased. */
    requestedBy: string
    pauseReason: string | null
    holdUntil: string | null
    expiresAt: string | null
    /** The team the request was opened from: where its events are recorded. */
    orgSlug: string
    createdAt: string
    /** A copy's zip, for as long as it is downloadable. */
    archive: Uint8Array | null
}

/** Why a move was refused: `forbidden` (the ability model), `not-found`, or `conflict` (the request is not in a state it applies to). */
export class PersonalDataRefused extends Error {
    /** `unavailable`: the app declared no storage, so no copy can be made (the server's 501 `export-unavailable`). */
    readonly code: 'forbidden' | 'not-found' | 'conflict' | 'unavailable'
    constructor(code: 'forbidden' | 'not-found' | 'conflict' | 'unavailable', message: string) {
        super(message)
        this.name = 'PersonalDataRefused'
        this.code = code
    }
}

/** What the caller records for a move: the twin of the service's audit rows and notices. */
export type PersonalDataEvent =
    | {
          type: 'audit'
          verb: string
          request: DemoPersonalDataRequest
          actorId: string
          detail?: Record<string, string | number | boolean>
      }
    | { type: 'hold-notice'; request: DemoPersonalDataRequest; actorId: string }
    | { type: 'export-ready'; request: DemoPersonalDataRequest }

export interface PersonalDataMove {
    requests: DemoPersonalDataRequest[]
    request: DemoPersonalDataRequest
    events: PersonalDataEvent[]
}

/** The signed-in person, acting in one team. */
export interface PersonalDataActor {
    person: SeedPerson
    orgSlug: string
}

/** The request's audit verbs, as the service's. */
const VERB = {
    requested: 'personal-data.erasure-requested',
    approved: 'personal-data.erasure-approved',
    held: 'personal-data.erasure-held',
    paused: 'personal-data.erasure-paused',
    resumed: 'personal-data.erasure-resumed',
    erased: 'personal-data.erased',
    cancelled: 'personal-data.erasure-cancelled',
    exportRequested: 'personal-data.export-requested',
    exported: 'personal-data.exported',
    downloaded: 'personal-data.export-downloaded',
} as const

const newToken = (): string => `erased:${crypto.randomUUID()}`

const iso = (ms: number): string => new Date(ms).toISOString()

function roleIn(person: SeedPerson, orgSlug: string) {
    const membership = person.memberships.find((m) => m.orgSlug === orgSlug) ?? person.memberships[0]
    return membership?.role ?? 'none'
}

/** Whether the actor acts as an operator: active in the operator org, with standing there (`manageAll`). */
export function isOperator(actor: PersonalDataActor): boolean {
    return (
        actor.orgSlug === staffOrgSlug &&
        actor.person.memberships.some((m) => m.orgSlug === staffOrgSlug && hasStanding(m.role))
    )
}

/** The actor's abilities: the pure model the server evaluates, for a person with a session acting in one team. */
function abilityOf(actor: PersonalDataActor) {
    const role = roleIn(actor.person, actor.orgSlug)
    return defineAbilitiesFor({
        credential: { kind: 'session', id: null },
        userId: actor.person.id,
        role,
        restricted: isRestricted(actor.person.restricted, role),
        activeOrgId: actor.orgSlug,
        manageAll: actor.orgSlug === staffOrgSlug,
    })
}

/** The hold's end for an approval at `nowMs`: `holdDays` whole days later. */
function holdEnd(policy: PersonalDataPolicy, nowMs: number): string {
    const { holdDays } = policy
    if (!Number.isInteger(holdDays) || holdDays < 0) {
        throw new Error(`policy.holdDays must be a whole number of days, 0 or more (got ${holdDays})`)
    }
    return iso(nowMs + holdDays * DAY_MS)
}

const isOpen = (request: DemoPersonalDataRequest): boolean => OPEN_STATES.includes(request.state)

/** Replaces the one request with the same id. */
const replaced = (requests: readonly DemoPersonalDataRequest[], next: DemoPersonalDataRequest) =>
    requests.map((request) => (request.id === next.id ? next : request))

/** An erase request of the actor's tenant, or NotFound. */
function eraseRequestOf(
    requests: readonly DemoPersonalDataRequest[],
    actor: PersonalDataActor,
    requestId: string,
): DemoPersonalDataRequest {
    const found = requests.find((r) => r.id === requestId)
    if (!found || found.kind !== 'erase' || found.tenantSlug !== actor.person.tenantSlug) {
        throw new PersonalDataRefused('not-found', 'no such erase request')
    }
    return found
}

/** Whether the person started the request themselves (after `done`, the pseudonym stands in their place). */
const selfStarted = (request: DemoPersonalDataRequest): boolean =>
    (request.subjectPersonId !== null && request.requestedBy === request.subjectPersonId) ||
    (request.pseudonym !== null && request.requestedBy === request.pseudonym)

/** Who an audit row names: the person themselves as the request's pseudonym, never their id. */
function auditActor(request: DemoPersonalDataRequest, actorId: string): string {
    return request.subjectPersonId !== null && actorId === request.subjectPersonId
        ? (request.pseudonym ?? actorId)
        : actorId
}

function auditOf(
    verb: string,
    request: DemoPersonalDataRequest,
    actorId: string,
    detail?: Record<string, string | number | boolean>,
): PersonalDataEvent {
    return {
        type: 'audit',
        verb,
        request,
        actorId: auditActor(request, actorId),
        ...(detail && { detail }),
    }
}

// ── The moves ────────────────────────────────────────────────────────────────────────────────────────────────────

export interface RequestErasureInput {
    actor: PersonalDataActor
    subject: SeedPerson
    /** `self`: the person asks, under the app's `selfErase`; `operator`: an operator erases someone, whatever it says. */
    by: 'self' | 'operator'
    nowMs: number
    policy: PersonalDataPolicy
}

/**
 * Opens an erasure of a person, or converges on the one already open. Under `selfErase: 'request'` the person's own
 * request waits, `requested`, for an operator; under `immediate`, and for an operator's request always, it is `held` for
 * `holdDays` days at once and the hold's notices are due. An operator's start of the person's own `requested` request
 * approves it.
 */
export function requestErasure(
    requests: readonly DemoPersonalDataRequest[],
    input: RequestErasureInput,
): PersonalDataMove {
    const { actor, subject, by, nowMs, policy } = input
    const self = by === 'self'
    if (self && actor.person.id !== subject.id) throw new PersonalDataRefused('forbidden', 'only for yourself')
    if (self && policy.selfErase === 'none') throw new PersonalDataRefused('forbidden', 'this app does not offer it')
    if (!self && !isOperator(actor)) throw new PersonalDataRefused('forbidden', 'only an operator may')
    if (!abilityOf(actor).can('erase', { type: 'User', ownerId: subject.id })) {
        throw new PersonalDataRefused('forbidden', 'may not erase this person')
    }
    if (subject.tenantSlug !== actor.person.tenantSlug) throw new PersonalDataRefused('not-found', 'no such person')

    const open = requests.find((r) => r.kind === 'erase' && r.subjectPersonId === subject.id && isOpen(r))
    if (open) {
        if (open.state !== 'requested' || self) return { requests: [...requests], request: open, events: [] }
        const approved: DemoPersonalDataRequest = { ...open, state: 'held', holdUntil: holdEnd(policy, nowMs) }
        return {
            requests: replaced(requests, approved),
            request: approved,
            events: [
                auditOf(VERB.approved, approved, actor.person.id),
                auditOf(VERB.held, approved, actor.person.id),
                { type: 'hold-notice', request: approved, actorId: actor.person.id },
            ],
        }
    }

    const held = !(self && policy.selfErase === 'request')
    const request: DemoPersonalDataRequest = {
        id: crypto.randomUUID(),
        kind: 'erase',
        state: held ? 'held' : 'requested',
        tenantSlug: subject.tenantSlug,
        subjectPersonId: subject.id,
        subjectEmails: [subject.email.toLowerCase()],
        pseudonym: newToken(),
        unlinked: newToken(),
        requestedBy: actor.person.id,
        pauseReason: null,
        holdUntil: held ? holdEnd(policy, nowMs) : null,
        expiresAt: null,
        orgSlug: actor.orgSlug,
        createdAt: iso(nowMs),
        archive: null,
    }
    const events: PersonalDataEvent[] = [auditOf(VERB.requested, request, actor.person.id, { by })]
    if (held) {
        events.push(auditOf(VERB.held, request, actor.person.id))
        events.push({ type: 'hold-notice', request, actorId: actor.person.id })
    }
    return { requests: [request, ...requests], request, events }
}

/** An operator approves a person's own request: `requested` to `held` for `holdDays` days from now. */
export function approveErasure(
    requests: readonly DemoPersonalDataRequest[],
    input: { actor: PersonalDataActor; requestId: string; nowMs: number; policy: PersonalDataPolicy },
): PersonalDataMove {
    const { actor, requestId, nowMs, policy } = input
    if (!abilityOf(actor).can('approve', { type: 'PersonalDataRequest', orgId: actor.orgSlug })) {
        throw new PersonalDataRefused('forbidden', 'only an operator approves')
    }
    const current = eraseRequestOf(requests, actor, requestId)
    if (current.state === 'held') return { requests: [...requests], request: current, events: [] }
    if (current.state !== 'requested') throw new PersonalDataRefused('conflict', `the request is ${current.state}`)
    const held: DemoPersonalDataRequest = { ...current, state: 'held', holdUntil: holdEnd(policy, nowMs) }
    return {
        requests: replaced(requests, held),
        request: held,
        events: [
            auditOf(VERB.approved, held, actor.person.id),
            auditOf(VERB.held, held, actor.person.id),
            { type: 'hold-notice', request: held, actorId: actor.person.id },
        ],
    }
}

/**
 * Pauses an erasure before it runs, with a reason code. Nobody pauses the erasure of themselves, an operator included.
 * An operator pauses a `requested` or `held` one; a team admin only a `held` one, and only as a team the person is a
 * member of (`people` is who the world holds, to say so).
 */
export function pauseErasure(
    requests: readonly DemoPersonalDataRequest[],
    input: { actor: PersonalDataActor; requestId: string; reason: string; people: readonly SeedPerson[] },
): PersonalDataMove {
    const { actor, requestId, reason, people } = input
    if (!CODE.test(reason)) throw new PersonalDataRefused('forbidden', 'a pause reason is a short code')
    const current = eraseRequestOf(requests, actor, requestId)
    if (current.subjectPersonId !== null && current.subjectPersonId === actor.person.id) {
        throw new PersonalDataRefused('forbidden', 'nobody may pause the erasure of themselves')
    }
    const ability = abilityOf(actor)
    const subjectId = current.subjectPersonId
    if (
        !ability.can('pause', {
            type: 'PersonalDataRequest',
            orgId: actor.orgSlug,
            ...(subjectId !== null && { ownerId: subjectId }),
            requestState: current.state,
        })
    ) {
        throw new PersonalDataRefused('forbidden', 'may not pause this erasure')
    }
    let from: readonly DemoRequestState[] = ['requested', 'held']
    if (!isOperator(actor)) {
        const member = people.some((p) => p.id === subjectId && p.memberships.some((m) => m.orgSlug === actor.orgSlug))
        if (current.state !== 'held' || !member) {
            throw new PersonalDataRefused('forbidden', 'a team admin may pause only a held erasure of a team member')
        }
        from = ['held']
    }
    if (!from.includes(current.state)) {
        throw new PersonalDataRefused('conflict', `the request is ${current.state}, so it cannot be paused`)
    }
    const paused: DemoPersonalDataRequest = { ...current, state: 'paused', pauseReason: reason }
    return {
        requests: replaced(requests, paused),
        request: paused,
        events: [auditOf(VERB.paused, paused, actor.person.id, { reason })],
    }
}

/** Resumes a paused erasure where it was: `held`, keeping its end (one that ran out meanwhile is due at once), or `requested` if no one had approved it. */
export function resumeErasure(
    requests: readonly DemoPersonalDataRequest[],
    input: { actor: PersonalDataActor; requestId: string },
): PersonalDataMove {
    const { actor, requestId } = input
    if (!abilityOf(actor).can('resume', { type: 'PersonalDataRequest', orgId: actor.orgSlug })) {
        throw new PersonalDataRefused('forbidden', 'only an operator resumes')
    }
    const current = eraseRequestOf(requests, actor, requestId)
    if (current.state !== 'paused') throw new PersonalDataRefused('conflict', `the request is ${current.state}`)
    const to = current.holdUntil === null ? 'requested' : 'held'
    const resumed: DemoPersonalDataRequest = { ...current, state: to, pauseReason: null }
    return {
        requests: replaced(requests, resumed),
        request: resumed,
        events: [auditOf(VERB.resumed, resumed, actor.person.id, { to })],
    }
}

/**
 * Cancels an erasure that has not run (`requested`, `held` or `paused`). Who may: an operator any; the person only one
 * they started themselves, while it is `requested` or `held` (the ability rule).
 */
export function cancelErasure(
    requests: readonly DemoPersonalDataRequest[],
    input: { actor: PersonalDataActor; requestId: string },
): PersonalDataMove {
    const { actor, requestId } = input
    const current = eraseRequestOf(requests, actor, requestId)
    if (!mayCancel(actor, current)) throw new PersonalDataRefused('forbidden', 'may not cancel this erasure')
    if (!isOpen(current)) throw new PersonalDataRefused('conflict', `the request is ${current.state}`)
    const cancelled: DemoPersonalDataRequest = { ...current, state: 'cancelled', pauseReason: null }
    return {
        requests: replaced(requests, cancelled),
        request: cancelled,
        events: [auditOf(VERB.cancelled, cancelled, actor.person.id)],
    }
}

/** Whether the actor may cancel `request`, by the ability model. */
function mayCancel(actor: PersonalDataActor, request: DemoPersonalDataRequest): boolean {
    return abilityOf(actor).can('cancel', {
        type: 'PersonalDataRequest',
        orgId: actor.orgSlug,
        ...(request.subjectPersonId !== null && { ownerId: request.subjectPersonId }),
        requestedBy: request.requestedBy,
        requestState: request.state,
    })
}

/**
 * Asks for a copy of a person's data, which the demo makes at once: the request is `done`, its zip (`makeArchive`)
 * kept in memory for 7 days, and the person is told it is ready. Refused while an erasure of the person is open (a copy
 * made while they are being erased would outlive the erasure). The copy goes to the person alone: an operator may ask
 * for one for someone, and there is no move that hands it to them ({@link downloadExport} is the person's only).
 */
export function requestExport(
    requests: readonly DemoPersonalDataRequest[],
    input: {
        actor: PersonalDataActor
        subject: SeedPerson
        by: 'self' | 'operator'
        nowMs: number
        policy: PersonalDataPolicy
        makeArchive: () => Uint8Array
        /** Whether the app keeps storage (`@sssb/kit/core/app-ports`): a copy is made nowhere else. */
        hasStorage: boolean
    },
): PersonalDataMove {
    const { actor, subject, by, nowMs, policy } = input
    const self = by === 'self'
    if (self && actor.person.id !== subject.id) throw new PersonalDataRefused('forbidden', 'only for yourself')
    if (self && !policy.selfExport) throw new PersonalDataRefused('forbidden', 'this app does not offer it')
    if (!self && !isOperator(actor)) throw new PersonalDataRefused('forbidden', 'only an operator may')
    if (!abilityOf(actor).can('export', { type: 'User', ownerId: subject.id })) {
        throw new PersonalDataRefused('forbidden', 'may not ask for this copy')
    }
    // Where the server's service refuses it: once the caller may ask, before the person is looked up or anything written.
    if (!input.hasStorage) {
        throw new PersonalDataRefused('unavailable', 'the app stores no files (storage `none`), so no copy can be made')
    }
    if (subject.tenantSlug !== actor.person.tenantSlug) throw new PersonalDataRefused('not-found', 'no such person')
    if (requests.some((r) => r.kind === 'erase' && r.subjectPersonId === subject.id && isOpen(r))) {
        throw new PersonalDataRefused('conflict', 'an erasure of the person is open, so no copy can be made')
    }
    const request: DemoPersonalDataRequest = {
        id: crypto.randomUUID(),
        kind: 'export',
        state: 'done',
        tenantSlug: subject.tenantSlug,
        subjectPersonId: subject.id,
        subjectEmails: [subject.email.toLowerCase()],
        pseudonym: null,
        unlinked: null,
        requestedBy: actor.person.id,
        pauseReason: null,
        holdUntil: null,
        expiresAt: iso(nowMs + DEMO_EXPORT_TTL_MS),
        orgSlug: actor.orgSlug,
        createdAt: iso(nowMs),
        archive: input.makeArchive(),
    }
    // An earlier copy of the person is superseded: only the latest is kept.
    const rest = requests.map((r) =>
        r.kind === 'export' && r.subjectPersonId === subject.id && r.state === 'done'
            ? { ...r, state: 'expired' as const, archive: null }
            : r,
    )
    return {
        requests: [request, ...rest],
        request,
        events: [
            auditOf(VERB.exportRequested, request, actor.person.id, { by }),
            auditOf(VERB.exported, request, request.requestedBy),
            { type: 'export-ready', request },
        ],
    }
}

/**
 * The person's own download: `download` is decided by the ability model before anything an operator holds, so only the
 * person the copy is about, with a session, gets it. Refused once it has expired.
 */
export function downloadExport(
    requests: readonly DemoPersonalDataRequest[],
    input: { actor: PersonalDataActor; requestId: string; nowMs: number },
): { archive: Uint8Array; events: PersonalDataEvent[] } {
    const { actor, requestId, nowMs } = input
    const found = requests.find((r) => r.id === requestId)
    if (
        !found ||
        found.kind !== 'export' ||
        !abilityOf(actor).can('download', {
            type: 'PersonalDataRequest',
            ...(found.subjectPersonId !== null && { ownerId: found.subjectPersonId }),
        })
    ) {
        // A missing copy and a refusal are the one answer, so no one can probe for a copy that is not theirs.
        throw new PersonalDataRefused('not-found', 'no such copy')
    }
    if (found.state !== 'done' || found.archive === null || Date.parse(found.expiresAt ?? '') <= nowMs) {
        throw new PersonalDataRefused('conflict', 'the copy is gone')
    }
    return { archive: found.archive, events: [auditOf(VERB.downloaded, found, actor.person.id)] }
}

// ── The run ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** The held erasures whose hold the world clock has passed. A paused one waits. */
export function dueErasures(requests: readonly DemoPersonalDataRequest[], nowMs: number): DemoPersonalDataRequest[] {
    return requests.filter((r) => r.kind === 'erase' && r.state === 'held' && Date.parse(r.holdUntil ?? '') <= nowMs)
}

/** A person's tombstone: who is gone, and what stands in their place. */
export interface DemoErasedPerson {
    personId: string
    emails: string[]
    pseudonym: string
    unlinked: string
}

/** Who the erasure's own audit row names: the pseudonym of a request the person started, else the operator who did. */
export const erasureAuditActor = (request: DemoPersonalDataRequest): string =>
    selfStarted(request) ? (request.pseudonym ?? request.requestedBy) : request.requestedBy

/** The request as it ends: `done`, with the person's id and addresses and the unlinked token forgotten. */
function finished(request: DemoPersonalDataRequest): DemoPersonalDataRequest {
    return {
        ...request,
        state: 'done',
        subjectPersonId: null,
        subjectEmails: null,
        unlinked: null,
        requestedBy: erasureAuditActor(request),
    }
}

/** Whether `value` names the person: their id exactly, or one of their addresses, ignoring case. */
const names = (erased: DemoErasedPerson, value: unknown): value is string =>
    typeof value === 'string' && (value === erased.personId || erased.emails.includes(value.toLowerCase()))

/** `value` with every string at any depth that names the person replaced by `replacement`. */
function replaceNaming(erased: DemoErasedPerson, value: unknown, replacement: string): unknown {
    if (names(erased, value)) return replacement
    if (Array.isArray(value)) return value.map((item) => replaceNaming(erased, item, replacement))
    if (typeof value === 'object' && value !== null) {
        return Object.fromEntries(
            Object.entries(value).map(([key, item]) => [key, replaceNaming(erased, item, replacement)]),
        )
    }
    return value
}

/** The `requestId` a hold notice's payload carries, if it has one. */
function heldRequestId(payload: unknown): unknown {
    return typeof payload === 'object' && payload !== null ? (payload as { requestId?: unknown }).requestId : undefined
}

/**
 * What an erasure does to each table the world holds, as functions of the rows (the twin of `sssb_erase_person`, plus the
 * app's inventory through the composition root). Each is idempotent, so a second erasure of the same person changes
 * nothing:
 * - their notifications and preferences are deleted, and so are the hold notices (`personal-data.erasure-held`) of the
 *   request that is running, in anyone's inbox; other notifications naming them keep the unlinked token (a notice of
 *   another request included);
 * - their personal API tokens are deleted;
 * - their agreement acceptances are KEPT, as evidence, under the pseudonym;
 * - audit rows naming them are kept, with the pseudonym;
 * - jobs they started, and mail they sent in, keep the unlinked token (mail they sent loses its subject);
 * - invitations to their address are revoked;
 * - their directory rows are deleted, and another account's row holding one of their addresses loses the address;
 * - webhook deliveries whose payload names them keep the unlinked token;
 * - their requests forget them: a copy is deleted, and the person's other finished erasures lose their subject.
 */
export function erasureOf(erased: DemoErasedPerson) {
    const { personId, pseudonym, unlinked } = erased
    return {
        notifications: (rows: DemoNotification[], running: string): DemoNotification[] =>
            rows
                .filter((row) => row.recipientPersonId !== personId)
                .filter((row) => !(row.kind === VERB.held && heldRequestId(row.payload) === running))
                .map((row) => ({
                    ...row,
                    payload: replaceNaming(erased, row.payload, unlinked) as DemoNotification['payload'],
                })),
        notifPrefs: (prefs: Record<string, NotificationPrefRow[]>): Record<string, NotificationPrefRow[]> =>
            Object.fromEntries(Object.entries(prefs).filter(([key]) => !key.startsWith(`${personId}:`))),
        tokens: (rows: readonly DemoToken[]): readonly DemoToken[] => eraseDemoTokens(rows, personId),
        acceptances: (rows: DemoAcceptance[]): DemoAcceptance[] =>
            rows.map((row) => (row.userId === personId ? { ...row, userId: pseudonym } : row)),
        audit: (rows: AuditEntry[]): AuditEntry[] =>
            rows.map((row) => ({
                ...row,
                actorUserId: names(erased, row.actorUserId) ? pseudonym : row.actorUserId,
                subjectId: names(erased, row.subjectId) ? pseudonym : row.subjectId,
                ...(row.detail && {
                    detail: replaceNaming(erased, row.detail, pseudonym) as Readonly<Record<string, unknown>>,
                }),
            })),
        jobs: (rows: DemoJob[]): DemoJob[] =>
            rows.map((row) => (row.requestedBy === personId ? { ...row, requestedBy: unlinked } : row)),
        inbound: (rows: InboundEmailRow[]): InboundEmailRow[] =>
            rows.map((row) => {
                const from = names(erased, row.fromEmail)
                return {
                    ...row,
                    fromEmail: from ? unlinked : row.fromEmail,
                    toEmail: names(erased, row.toEmail) ? unlinked : row.toEmail,
                    ...(from && { subject: '', error: null }),
                }
            }),
        invites: (rows: DemoInvite[]): DemoInvite[] => rows.filter((row) => !names(erased, row.email)),
        // Their own directory rows go; another account's row holding one of their addresses keeps the row, its address
        // cleared.
        directory: (rows: readonly DemoSighting[]): DemoSighting[] =>
            rows
                .filter((row) => row.personId !== personId)
                .map((row) => (row.email !== null && names(erased, row.email) ? { ...row, email: null } : row)),
        // A delivery's payload naming them keeps the unlinked token, as `sssb_jsonb_replace_strings` writes it.
        deliveries: (rows: readonly DemoDelivery[]): DemoDelivery[] =>
            rows.map((row) => ({
                ...row,
                payload: replaceNaming(erased, row.payload, unlinked) as DemoDelivery['payload'],
            })),
        requests: (rows: DemoPersonalDataRequest[], finishing: string): DemoPersonalDataRequest[] =>
            rows.map((row) => {
                if (row.id === finishing) return finished(row)
                if (row.subjectPersonId === personId) {
                    // Their other requests: a copy is deleted, an open erasure of them is ended with this one.
                    const ended = row.kind === 'export' ? 'expired' : isOpen(row) ? 'cancelled' : row.state
                    return {
                        ...row,
                        state: ended,
                        subjectPersonId: null,
                        subjectEmails: null,
                        unlinked: null,
                        archive: null,
                        requestedBy: row.requestedBy === personId ? pseudonym : row.requestedBy,
                    }
                }
                return row.requestedBy === personId ? { ...row, requestedBy: pseudonym } : row
            }),
    }
}

/** The tombstone of the person a request erases, with the request's own tokens. */
export function erasedPersonOf(
    request: DemoPersonalDataRequest,
    people: readonly SeedPerson[],
): DemoErasedPerson | null {
    const subject = people.find((p) => p.id === request.subjectPersonId)
    if (!subject || request.pseudonym === null || request.unlinked === null) return null
    return {
        personId: subject.id,
        emails: [subject.email.toLowerCase()],
        pseudonym: request.pseudonym,
        unlinked: request.unlinked,
    }
}

// ── Who is told ──────────────────────────────────────────────────────────────────────────────────────────────────

export interface HoldRecipient {
    recipient: SeedPerson
    /** The team the notice is filed in: the first (by slug) that names the recipient. */
    orgSlug: string
    /** The person, by the address the recipient already sees. */
    email: string
}

/**
 * Who is told that an erasure is held, per the app's `notifyDuringHold`: `team-admins`, the admins of every team the
 * person is a member of, and the operators; `operators`, the operators only; `none`, nobody. Never the person, never
 * `actorId` (whoever made the move).
 */
export function holdRecipients(input: {
    policy: PersonalDataPolicy
    subject: SeedPerson
    actorId: string | null
    people: readonly SeedPerson[]
}): HoldRecipient[] {
    const { policy, subject, actorId, people } = input
    if (policy.notifyDuringHold === 'none') return []
    const orgs = organizations
        .filter((org) => org.tenantSlug === subject.tenantSlug)
        .filter((org) => org.slug === staffOrgSlug || policy.notifyDuringHold === 'team-admins')
        .sort((a, b) => a.slug.localeCompare(b.slug))
    const recipients = new Map<string, HoldRecipient>()
    for (const org of orgs) {
        const members = people
            .map((person) => ({ person, role: person.memberships.find((m) => m.orgSlug === org.slug)?.role }))
            .filter((m) => m.role !== undefined)
        const isMember = members.some((m) => m.person.id === subject.id)
        const active = members.filter((m) => m.person.id !== subject.id && m.person.id !== actorId)
        const chosen = [
            ...(policy.notifyDuringHold === 'team-admins' && isMember
                ? active.filter((m) => m.role !== undefined && canManageOrg(m.role))
                : []),
            ...(org.slug === staffOrgSlug ? active.filter((m) => m.role !== undefined && hasStanding(m.role)) : []),
        ]
        for (const { person } of chosen) {
            if (!recipients.has(person.id)) {
                recipients.set(person.id, { recipient: person, orgSlug: org.slug, email: subject.email.toLowerCase() })
            }
        }
    }
    return [...recipients.values()]
}

// ── What the screens show ────────────────────────────────────────────────────────────────────────────────────────

/** The profile's "Your data" view of the person: their open erasure, their latest copy, and what the app offers. */
export function buildSelfView(input: {
    actor: PersonalDataActor
    policy: PersonalDataPolicy
    requests: readonly DemoPersonalDataRequest[]
    nowMs: number
    /** Whether the app keeps storage (`@sssb/kit/core/app-ports`): a copy is offered only where one can be made. */
    hasStorage: boolean
}): PersonalDataSelfView {
    const { actor, policy, requests, nowMs } = input
    const mine = requests.filter((r) => r.subjectPersonId === actor.person.id)
    const open = mine.find((r) => r.kind === 'erase' && isOpen(r))
    const latestCopy = mine.find((r) => r.kind === 'export')
    const erase: PersonalDataSelfErase | null = open
        ? {
              requestId: open.id,
              state: open.state as PersonalDataSelfErase['state'],
              holdUntil: open.holdUntil,
              canCancel: mayCancel(actor, open),
          }
        : null
    let copy: PersonalDataSelfExport | null = null
    if (latestCopy) {
        const expired =
            latestCopy.state === 'expired' ||
            (latestCopy.state === 'done' && Date.parse(latestCopy.expiresAt ?? '') <= nowMs)
        copy = {
            requestId: latestCopy.id,
            state: expired ? 'expired' : 'done',
            expiresAt: latestCopy.expiresAt,
            tooLarge: false,
        }
    }
    return {
        email: actor.person.email,
        offers: { export: policy.selfExport && input.hasStorage, erase: policy.selfErase, holdDays: policy.holdDays },
        erase,
        export: copy,
    }
}

/** What an operator can do to an erasure in each state. */
const OPERATOR_ACTIONS: Readonly<Record<string, PersonalDataOperatorRow['actions']>> = {
    requested: ['approve', 'pause', 'cancel'],
    held: ['pause', 'cancel'],
    paused: ['resume', 'cancel'],
}

/** The operators' list: the open erasures of the operator's tenant. A copy is made at once, so none is ever open. */
export function buildOperatorRows(
    requests: readonly DemoPersonalDataRequest[],
    tenantSlug: string,
): PersonalDataOperatorRow[] {
    return requests
        .filter((r) => r.kind === 'erase' && r.tenantSlug === tenantSlug && isOpen(r))
        .map((r) => ({
            requestId: r.id,
            kind: r.kind,
            state: r.state,
            email: r.subjectEmails?.[0] ?? null,
            holdUntil: r.holdUntil,
            pauseReason: r.pauseReason,
            lastError: null,
            createdAt: r.createdAt,
            actions: OPERATOR_ACTIONS[r.state] ?? [],
        }))
}

/** A person an operator finds by address, in the operator's own tenant. */
export function findPersonByEmail(
    people: readonly SeedPerson[],
    requests: readonly DemoPersonalDataRequest[],
    tenantSlug: string,
    email: string,
): PersonalDataPersonFound | null {
    const wanted = email.trim().toLowerCase()
    const found = people.find((p) => p.tenantSlug === tenantSlug && p.email.toLowerCase() === wanted)
    if (!found) return null
    const openOf = (kind: 'erase' | 'export') =>
        requests.some((r) => r.kind === kind && r.subjectPersonId === found.id && isOpen(r))
    return {
        userId: found.id,
        name: found.name,
        emails: [found.email.toLowerCase()],
        openErase: openOf('erase'),
        openExport: false,
    }
}

/**
 * The agreement acceptances kept under an erased person's pseudonym, found by an address they give. The server finds the
 * pseudonym through its erasure log; the demo has no log, so the tombstone carries the address for the session.
 */
export function findAcceptanceHits(
    erased: readonly DemoErasedPerson[],
    acceptances: readonly DemoAcceptance[],
    email: string,
): PersonalDataAcceptanceHit[] {
    const wanted = email.trim().toLowerCase()
    return erased
        .filter((e) => e.emails.includes(wanted))
        .map((e) => ({
            pseudonym: e.pseudonym,
            acceptances: acceptances
                .filter((a) => a.userId === e.pseudonym)
                .map((a) => ({ agreementId: a.agreementId, version: a.version, acceptedAt: a.acceptedAt })),
        }))
}

/**
 * What a held notice's page shows: the erasure that is held, to an operator or to the admin of a team the person is a
 * member of (the one who may pause it). Anyone else, a request that is not held, and one that does not exist are the
 * same `null`, so no id and no person can be probed through this page.
 */
export function buildHeldNotice(
    requests: readonly DemoPersonalDataRequest[],
    input: { actor: PersonalDataActor; requestId: string; people: readonly SeedPerson[] },
): PersonalDataHeldNotice | null {
    const { actor, requestId, people } = input
    const found = requests.find((r) => r.id === requestId)
    if (
        !found ||
        found.kind !== 'erase' ||
        found.state !== 'held' ||
        found.subjectPersonId === null ||
        found.tenantSlug !== actor.person.tenantSlug
    ) {
        return null
    }
    if (
        !abilityOf(actor).can('pause', {
            type: 'PersonalDataRequest',
            orgId: actor.orgSlug,
            ownerId: found.subjectPersonId,
            requestState: found.state,
        })
    ) {
        return null
    }
    const operator = isOperator(actor)
    const member = people.find(
        (p) => p.id === found.subjectPersonId && p.memberships.some((m) => m.orgSlug === actor.orgSlug),
    )
    if (!member && !operator) return null
    return {
        requestId: found.id,
        email: member?.email ?? found.subjectEmails?.[0] ?? '',
        holdUntil: found.holdUntil ?? '',
    }
}

// ── The copy ─────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The sections of a copy, in order, and each one's columns, are the server's own list (`@sssb/kit/core/personal-data-copy`),
 * labelled from the catalog's `personalData.sections`. Every row is made with `exportRow`, so it holds exactly the
 * server's columns, null where the demo's world keeps no such value (a preference's `updated_at`, an acceptance's
 * `metadata`, an audit row's `credential_kind`, an inbound mail's bodies), and never another person's data: no notice's
 * `payload`, no audit row's `subject_id`. The demo holds nothing for `schedules` and `webhookEndpoints` (no row names a
 * person), so those two sections are empty. `personalTokens` holds the person's tokens (./token-twin.ts): never a
 * token's text, which the demo does not keep.
 */
const SECTIONS = FRAMEWORK_EXPORT_SECTIONS

type Row = Record<string, unknown>

const escapeHtml = (text: string): string =>
    text
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;')

const json = (value: unknown): Uint8Array => strToU8(`${JSON.stringify(value, null, 2)}\n`)

/** What the demo holds about a person, for a copy: rows keyed as the server's tables name their columns. */
export interface PersonalDataSources {
    person: SeedPerson
    name: string
    notifications: readonly DemoNotification[]
    notifPrefs: Readonly<Record<string, readonly NotificationPrefRow[]>>
    acceptances: readonly DemoAcceptance[]
    agreements: readonly DemoAgreement[]
    audit: readonly AuditEntry[]
    jobs: readonly DemoJob[]
    inbound: readonly InboundEmailRow[]
    directory: readonly DemoSighting[]
    tokens: readonly DemoToken[]
}

/**
 * `rows` oldest first, as the server's copy orders each section by its time; the world keeps its rows newest first, so
 * rows of one instant are reversed too, which keeps the order they were written in.
 */
function oldestFirst<T>(rows: readonly T[], time: (row: T) => string): T[] {
    return rows
        .map((row, index) => ({ row, index }))
        .sort((a, b) => time(a.row).localeCompare(time(b.row)) || b.index - a.index)
        .map(({ row }) => row)
}

function rowsOf(sources: PersonalDataSources): Record<(typeof SECTIONS)[number], Row[]> {
    const { person } = sources
    const email = person.email.toLowerCase()
    return {
        notifications: oldestFirst(
            sources.notifications.filter((n) => n.recipientPersonId === person.id),
            (n) => n.createdAt,
        ).map((n) =>
            exportRow('notifications', {
                org_id: n.orgSlug,
                kind: n.kind,
                read_at: n.readAt,
                created_at: n.createdAt,
            }),
        ),
        notificationPreferences: Object.entries(sources.notifPrefs)
            .filter(([key]) => key.startsWith(`${person.id}:`))
            .flatMap(([key, prefs]) =>
                prefs.map((p) =>
                    exportRow('notificationPreferences', {
                        org_id: key.slice(person.id.length + 1),
                        kind: p.kind,
                        channel: p.channel,
                        enabled: p.enabled,
                        updated_at: null,
                    }),
                ),
            ),
        agreements: sources.acceptances
            .filter((a) => a.userId === person.id)
            .map((a) => {
                const agreement = sources.agreements.find((g) => g.id === a.agreementId)
                return exportRow('agreements', {
                    kind: agreement?.kind ?? null,
                    title: agreement?.title ?? null,
                    version: a.version,
                    accepted_at: a.acceptedAt,
                    metadata: null,
                })
            }),
        activity: oldestFirst(
            sources.audit.filter((e) => e.actorUserId === person.id),
            (e) => e.at,
        ).map((e) =>
            exportRow('activity', {
                org_id: e.orgSlug ?? null,
                action: e.action,
                subject_type: e.subjectType,
                credential_kind: null,
                at: e.at,
            }),
        ),
        jobs: oldestFirst(
            sources.jobs.filter((j) => j.requestedBy === person.id),
            (j) => j.createdAt,
        ).map((j) =>
            exportRow('jobs', {
                id: j.id,
                org_id: j.orgSlug,
                kind: j.kind,
                status: j.status,
                attempt: j.attempt ?? 1,
                created_at: j.createdAt,
                updated_at: j.timeline.at(-1)?.at ?? j.createdAt,
            }),
        ),
        schedules: [],
        webhookEndpoints: [],
        inboundMail: oldestFirst(
            sources.inbound.filter((m) => m.fromEmail.toLowerCase() === email),
            (m) => m.createdAt,
        ).map((m) =>
            exportRow('inboundMail', {
                id: m.id,
                org_id: m.orgSlug,
                from_email: m.fromEmail,
                subject: m.subject,
                body_text: null,
                body_html: null,
                status: m.status,
                received_at: m.createdAt,
            }),
        ),
        peopleDirectory: sources.directory
            .filter((d) => d.personId === person.id)
            .sort((a, b) => a.firstSeenAt.localeCompare(b.firstSeenAt))
            .map((d) =>
                exportRow('peopleDirectory', {
                    org_id: d.orgSlug,
                    name: d.name,
                    email: d.email,
                    first_seen_at: d.firstSeenAt,
                    last_seen_at: d.lastSeenAt,
                }),
            ),
        personalTokens: demoTokenExportRows(sources.tokens, person.id),
    }
}

/**
 * Builds a person's copy, as one zip with `fflate`: `account.json`, one `sections/<name>.json` per section (`{ title,
 * description, teams: [{ team, rows }], rows }`, a row with an `org_id` filed under that team), and a `README.html` that
 * says what each holds. The layout is the server's (`server-lib/personal-data-archive.ts`), whose section names it keeps.
 * Labels come from the catalog (`t` resolves a key of its `personalData` namespace, as `t('readme.title')`); nothing in the
 * copy names the product or the framework: it is the person's, about the app.
 */
export function buildDemoArchive(input: {
    sources: PersonalDataSources
    locale: string
    nowMs: number
    t: (key: string, values?: Record<string, string>) => string
}): Uint8Array {
    const { sources, locale, nowMs, t } = input
    const e = escapeHtml
    const teams = new Map(
        organizations
            .filter((org) => org.tenantSlug === sources.person.tenantSlug)
            .sort((a, b) => a.slug.localeCompare(b.slug))
            .map((org) => [org.slug, { slug: org.slug, name: org.name }]),
    )
    const rows = rowsOf(sources)
    const labelled = SECTIONS.map((name) => ({
        name,
        title: t(`sections.${name}.title`),
        description: t(`sections.${name}.description`),
    }))
    const entries: Zippable = {
        'account.json': json({ name: sources.name, emails: [sources.person.email.toLowerCase()] }),
    }
    for (const { name, title, description } of labelled) {
        const byTeam = new Map<string, Row[]>()
        const rest: Row[] = []
        for (const row of rows[name]) {
            const orgId = row['org_id']
            if (typeof orgId === 'string' && teams.has(orgId)) byTeam.set(orgId, [...(byTeam.get(orgId) ?? []), row])
            else rest.push(row)
        }
        entries[`sections/${name}.json`] = json({
            title,
            description,
            teams: [...teams.values()]
                .filter((team) => byTeam.has(team.slug))
                .map((team) => ({ team, rows: byTeam.get(team.slug) })),
            rows: rest,
        })
    }
    const items = labelled
        .map(
            ({ name, title, description }) =>
                `      <li><code>sections/${e(name)}.json</code>: <strong>${e(title)}</strong>` +
                (description ? `. ${e(description)}` : '') +
                '</li>',
        )
        .join('\n')
    entries['README.html'] = strToU8(
        [
            '<!doctype html>',
            `<html lang="${e(locale)}">`,
            '  <head>',
            '    <meta charset="utf-8">',
            `    <title>${e(t('readme.title'))}</title>`,
            '  </head>',
            '  <body>',
            `    <h1>${e(t('readme.title'))}</h1>`,
            `    <p>${e(t('readme.intro'))}</p>`,
            `    <p>${e(t('readme.made', { date: iso(nowMs).slice(0, 10) }))}</p>`,
            `    <p>${e(t('readme.format'))}</p>`,
            `    <h2>${e(t('readme.accountHeading'))}</h2>`,
            `    <p><code>account.json</code>: ${e(t('readme.account'))}</p>`,
            `    <h2>${e(t('readme.sectionsHeading'))}</h2>`,
            `    <p>${e(t('readme.teams'))}</p>`,
            '    <ul>',
            items,
            '    </ul>',
            '  </body>',
            '</html>',
            '',
        ].join('\n'),
    )
    return zipSync(entries, { level: 6, mtime: new Date(nowMs) })
}
