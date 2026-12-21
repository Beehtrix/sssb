import type { PersonalTokenRow } from '../db/personal-tokens'
import type { DemoSighting } from './directory-twin'
import type { DemoToken } from './token-twin'
import type { SeedOrg, SeedPerson, SeedTenant, PersonRole } from '@sssb/app-config/seed'
import type { Dispatch, SetStateAction } from 'react'
import type { ActorLog, BuilderDriver, ServiceDriver } from '../components/simulator/actor-runtime'
import type { SimulatorNotice } from '../components/simulator/simulator-panel'
import type { Person } from '../components/simulator/people-app'
import type { AnalyticsEvent, AuditEntry } from '../components/simulator/events-app'
import type { InboundComposeInput, InboundEmailRow } from '../components/simulator/inbound-app'
import type { ScheduleRowLike } from '../components/simulator/jobs-app'
import type { MailItem } from '../components/simulator/mail-app'
import type { SmsMessageRow } from '../components/simulator/messages-app'
import type { FeatureFlag } from '../components/simulator/snapshots-app'
import type { PickerChallenge, PickerVerifyResult } from '../components/auth/people-picker'
import type { SecondFactorKind } from '../components/auth/second-factor-step'
import type { DemoFillSources } from '../components/demo-fill/context'
import type { PendingAgreement } from '../core/agreements'
import type { DemoSecondFactorRequirement } from './second-factor-requirement'
import type {
    PersonalDataAcceptanceHit,
    PersonalDataHeldNotice,
    PersonalDataOperatorRow,
    PersonalDataPauseReason,
    PersonalDataPersonFound,
    PersonalDataSelfView,
} from '../core/personal-data-view'
import type { SecondFactorState } from '../core/second-factor'
import type { SecondFactorClient } from '../ports/second-factor'
import type { JobNotify, JobRetry } from '../core/jobs'
import type { ScheduleSpec } from '../core/schedules'
import type {
    NotificationChannel,
    NotificationKind,
    NotificationPayload,
    NotificationPrefRow,
} from '../core/notifications'
import type { WebhookEventKind, WebhookEventPayload } from '../core/webhook-events'
import type { DemoServiceScope } from './actor-drivers'
import type {
    DemoAcceptance,
    DemoAgreement,
    DemoDelivery,
    DemoEndpoint,
    DemoInvite,
    DemoJob,
    DemoNotification,
} from './rows'

/**
 * The CONTRACT between the framework's simulated world (./world.ts) and an app's static-demo
 * composition root — what the root must supply, and what it gets back. Kept as its own module for the
 * same reason ../seed/contracts.ts is: it is the surface a second app codes against, and it should be
 * readable end to end without scrolling through an implementation.
 */

// ── What the composition root supplies ────────────────────────────────────────────────────────────

/**
 * What a demo inbound handler is given — the in-memory twin of InboundContext
 * (../inbound-email/handlers.ts). `members` stands in for the handler's `auth.listMembers(orgSlug)`
 * call, and `recordAudit` for its `recordAuditEvent(db, …)`: intake owns org resolution here (the twin
 * addresses the world by slug), so a handler that writes its own domain audit event hands it back
 * rather than resolving a tenant itself.
 */
export interface DemoInboundContext {
    org: SeedOrg
    members: SeedPerson[]
    /**
     * The sender's address, normalized, and only when intake authenticated it (`senderAuthenticated`), as the server's
     * `InboundContext.fromEmail` is: null otherwise. The one address to match a person by; anyone can write any `From`.
     */
    fromEmail: string | null
    /** What the `From` header says, normalized: for a record or a reply, never to match a person by. */
    claimedFrom: string
    /** Whether `fromEmail` is set: one plain `From` address, signed by exactly its domain (`inboundSender`). */
    senderAuthenticated: boolean
    subject: string
    /** Normalized plain-text body (quoted reply chain stripped — ../core/inbound-email.ts). */
    bodyText: string
    recordAudit: (entry: { action: string; subjectType: string; subjectId: string; actorUserId: string }) => void
}

/** Same two outcomes the real handler contract has: it produced its effect, or it declined with a
 *  reason. A throw is the third, as in the real contract: the twin's intake files the message `failed`.
 *  Like
 *  the real contract, 'handled' may name the row it created (`subjectId`), which is what a demo preset's
 *  `inbound` step binds to its `as` name. */
export type DemoInboundResult =
    { status: 'handled'; actorUserId: string; subjectId?: string } | { status: 'unmatched'; reason: string }

export type DemoInboundHandler = (ctx: DemoInboundContext) => DemoInboundResult

/**
 * What a STATIC half of a demo-preset operation kind is given (@sssb/kit/core/presets.ts) — the twin of the
 * server half's context, plus the handful of world operations an app twin needs to act as an EXPLICIT
 * actor in an EXPLICIT team. Never "whoever is signed in": a preset replays before anyone is, and the
 * world's ambient helpers (`logAudit`, the signed-in person) would attribute the step to the wrong desk.
 */
export interface StaticPresetOperationContext {
    /** Named results bound so far in this replay. `resolve` throws for a name no earlier step bound, and
     *  the replay then settles false — the twin of the server half's throw. */
    refs: { resolve(name: string): string }
    /** A person by id: the seed plus everyone who has accepted an invite in this world. */
    findPerson: (personId: string) => SeedPerson | undefined
    /** Append an audit row attributed to `entry.actorUserId`, in the named tenant and team — the twin of
     *  `recordAuditEvent` with the ids the server half resolved. */
    recordAudit: (
        entry: { action: string; subjectType: string; subjectId: string | null; actorUserId: string },
        scope: { tenantSlug: string; orgSlug: string },
    ) => void
    /** The world's single-recipient notification twin (`DemoWorld.notifyMemberOf`). */
    notifyMemberOf: DemoWorld['notifyMemberOf']
    /** SSSB's own static halves, so an app entry that REPLACES a framework kind can wrap SSSB's twin
     *  rather than re-implement world state the context does not expose. */
    framework: Readonly<Record<string, StaticPresetOperationHandler>>
}

/**
 * One operation kind's STATIC half: perform the step in the in-memory world, answering `{ ref }` with the
 * id of what it created (when it created something, so `as` can name it) or `false` when this world
 * cannot perform it — which abandons the replay and settles it false, like the server half's throw.
 * Synchronous: the replay runs one step per commit (@sssb/kit/demo-static/world.ts `applyPreset`).
 *
 * Written as a method type on purpose: method parameters are compared bivariantly, so a half typed for
 * its own kind's arguments fits the `Record<string, StaticPresetOperationHandler>` registry.
 */
export type StaticPresetOperationHandler<Args = unknown> = {
    method(args: Args, ctx: StaticPresetOperationContext): { ref?: string | undefined } | false
}['method']

export interface DemoWorldOptions {
    /**
     * Twin of `params.auth.secondFactor`: whose session must have passed a second factor. `'off'` when left out. A
     * session passes one at the sign-in's code step, at a step-up, or when the Simulator becomes a person who has a
     * factor set up;
     * setting one up passes nothing, so the person signs in again with it, as the simulated server has them do. The
     * shell keeps a pending person on its security screen. Presentation only: there is no server to refuse anything.
     */
    secondFactor?: DemoSecondFactorRequirement
    /**
     * In-memory twins of the app's inbound-email handlers (@sssb/app-config/inbound-email). They cannot be
     * the real ones — those take a db handle and are async — so the composition root supplies twins
     * keyed by the same handler slugs, and the intake twin looks them up the same way.
     */
    inboundHandlers?: Record<string, DemoInboundHandler>
    /**
     * Twin of digestEmailHandler's app-row query (../jobs/digest-email.ts). The framework's scheduled
     * digest summarizes APP rows, which the world cannot see; the composition root supplies their
     * bodies newest-first, and the counting/snipping stays framework-side, like the real handler.
     */
    digestBodies?: (scope: { tenantSlug: string; orgSlug: string }) => string[]
    /**
     * Messages the world has ALREADY sent when it starts — the twin of an app seeding its opening
     * state through the email port (@sssb/kit/db/seed.ts). Without it, a `file://` demo opens with an empty
     * outbox while `pnpm dev` opens with a badge on the Simulator pill, which is a parity gap rather
     * than a physics one. Restored on reset, like every other seeded thing.
     */
    initialMail?: { to: string; subject: string; html: string }[]
    /**
     * Clears the composition root's OWN rows when the world resets — the twin of wiping `.data/`. It may answer a promise
     * (an app's world of its own that takes a while to rebuild): `resetWorld`, a preset's load and a tour that starts
     * from a reset wait for it, and the Snapshots tab shows the world busy meanwhile. A rejection is the app's to
     * report: the world counts the reset done. A tour that starts from a reset waits at most 90 seconds for it, then
     * reports a miss (`no answer`) and starts on the world as it is: keep a rebuild well inside that.
     */
    onReset?: () => void | Promise<void>
    /**
     * Twin of the seam's optional `jobNotify` export (`@sssb/app-config/jobs`): when each app job kind's terminal
     * state notifies its team's admins. Supplied here, as `inboundHandlers` are, because the seam module imports
     * every server handler, which the static bundle cannot carry: an app that sets `jobNotify` passes the same map
     * from a module of its own that both import. A kind the map leaves out is `always`. A job fails here only when
     * `jobOutcome` says so; as on the server, a failure that armed a retry notifies no one, and the last attempt's
     * outcome is what notifies.
     */
    jobNotify?: Record<string, JobNotify>
    /**
     * Twin of the seam's optional `jobRetry` export (`@sssb/app-config/jobs`, safeinsights/sssb#135): how each app job
     * kind is tried again after it fails. Supplied here for the reason `jobNotify` is: an app that sets `jobRetry`
     * passes the same map. A kind the map leaves out, and an entry core/jobs' `isJobRetry` would refuse, runs once.
     * A failure with attempts left adds the next attempt as a new queued job, which waits out its delay on the world
     * clock: advancing the clock past it, or run-due, starts it; Run pending does not.
     */
    jobRetry?: Record<string, JobRetry>
    /**
     * Twin of the seam's optional `teamSchedules` export (`@sssb/app-config/jobs`): the app job kinds every team runs on
     * a schedule. Supplied here for the reason `jobNotify` is: an app that sets `teamSchedules` passes the same map. Each
     * seeded team gets a schedule of each kind the seed did not give it, as the server's seeder and tick do, and an
     * entry whose spec does not parse is left out. The map names app kinds only (the conformance suite's
     * `job-schedules` check), which this twin, having no `appJobKinds`, does not check again.
     */
    teamSchedules?: Record<string, ScheduleSpec>
    /**
     * How the composition root's job kinds end in this world: the twin of a handler that throws. Called once per
     * attempt with the job's kind and attempt (from 1); `{ error }` fails that attempt with that message, and
     * `undefined` completes it. Absent, every job completes. This is how a demo, or a test, makes a job fail.
     */
    jobOutcome?: (job: { kind: string; attempt: number }) => { error: string } | undefined
    /**
     * Static halves of the app's demo-preset operation kinds, keyed by kind — the twins of its server
     * halves (`@sssb/app-config/preset-operations`), supplied here for the same reason `inboundHandlers` are:
     * they act on the composition root's own rows, and a server half could never be bundled. Composed over
     * SSSB's own halves, so an entry with a framework kind's name replaces SSSB's. A registered kind with
     * no static half makes any preset using it settle false in this world.
     */
    presetOperations?: Record<string, StaticPresetOperationHandler>
    /**
     * Called once when an erasure RUNS (the world clock passes its hold), with the person and the two replacements the
     * erasure writes (`erased:<uuid>` each): the evidence pseudonym, and the token nothing finds again. The twin of what
     * the app's inventory (`@sssb/app-config/personal-data`) says to do to the app's own tables, supplied here for the
     * reason `inboundHandlers` are: the world cannot see the composition root's rows. Absent, the app's rows are left.
     */
    onPersonErased?: (erased: { personId: string; emails: string[]; pseudonym: string; unlinked: string }) => void
}

/**
 * The signed-in person's personal API tokens in the simulated world (./token-twin.ts): what the profile's section is
 * driven by. The calls are synchronous: a refused move THROWS an Error whose message says why. A mint's is the server's
 * code (`invalid-label`, `invalid-expiry`, `too-many`), each of which the section words, or `failed` for a person in
 * no team, for which it shows its generic error; a revoke's is `not-found`.
 */
export interface DemoPersonalTokens {
    /** Every team's tokens of the person, as the server's list orders them: live first, newest first. */
    list: () => PersonalTokenRow[]
    /** Makes a token in the person's active team and returns its text, which is shown once and kept nowhere. */
    mint: (input: { label: string; expiresInDays: number | null }) => string
    /** Revokes one of their own tokens (reason `owner`); any other id throws `not-found`, as the server's one 404. */
    revoke: (id: string) => void
    /**
     * The instant the twin judges a token's status by (real time plus the demo's offset), the one `list` sorts live from
     * ended by: the section is handed it so the two never disagree.
     */
    nowMs: () => number
}

/**
 * Personal-data erasure and export in the simulated world (./personal-data-twin.ts): what the profile's "Your data"
 * section and the operators' screen are driven by. Every move that is refused rejects.
 */
export interface DemoPersonalData {
    /** Whether the signed-in person acts as an operator: they may use the operators' screen. */
    isOperator: boolean
    /** The signed-in person's own view; null when nobody is signed in. */
    selfView: PersonalDataSelfView | null
    requestExport: () => Promise<void>
    /** Saves the person's own copy through the browser. Operators have no download of anyone else's. */
    downloadExport: () => void
    requestErase: (confirmEmail: string) => Promise<void>
    cancelErase: () => Promise<void>
    /** The operators' list: the open erasures of the signed-in person's tenant. */
    operatorRows: PersonalDataOperatorRow[]
    findPerson: (email: string) => PersonalDataPersonFound | null
    /** The acceptances kept under an erased person's pseudonym, by the address they give. */
    findAcceptances: (email: string) => PersonalDataAcceptanceHit[]
    approve: (requestId: string) => Promise<void>
    pause: (requestId: string, reason: PersonalDataPauseReason) => Promise<void>
    resume: (requestId: string) => Promise<void>
    cancel: (requestId: string) => Promise<void>
    requestExportFor: (personId: string) => Promise<void>
    requestEraseFor: (personId: string) => Promise<void>
    /** What a held notice's page shows the signed-in person, or null when there is nothing for them to do. */
    heldNotice: (requestId: string) => PersonalDataHeldNotice | null
}

// ── What the composition root gets back ───────────────────────────────────────────────────────────

/**
 * What a world's notification twins (`DemoWorld.notifyAdminsOf`, `notifyMemberOf`) take beside the kind and its payload
 * (safeinsights/sssb#671), as the server's `notifyMember` takes `actionUrl`.
 */
export interface NotifyOptions {
    /**
     * The absolute `http:` or `https:` URL the email's one link goes to, for a kind whose copy has an `actionKey`: the
     * caller passes it, as the server's caller does, because the demo has no public origin of its own to build one from.
     * Absent, or for a kind without an `actionKey`, or not an absolute http(s) URL: the email has no link. The demo's
     * Mail tab shows the link but cannot follow it, as the demo has no page at that address: it says so when pressed.
     */
    actionUrl?: string | undefined
}

/**
 * Everything ./shell.tsx renders and every operation an app's composition root can drive. Written out
 * rather than inferred from the hook: this IS the framework's public seam for a second app's static
 * demo, so it is worth reading as a list of what the simulated world can do.
 */
export interface DemoWorld {
    // Who is looking, and at what.
    route: string
    person: SeedPerson | null
    activeOrgSlug: string
    setActiveOrgSlug: Dispatch<SetStateAction<string>>
    /** The ambient site — follows whoever is signed in, never user-switchable (orgs never span tenants). */
    tenant: SeedTenant
    org: SeedOrg
    /** The signed-in display name, honouring an unsaved profile edit. */
    name: string
    /** Seed people plus everyone who has accepted an invite in this session. */
    allPeople: SeedPerson[]
    orgsForActivePerson: SeedOrg[]
    roleInOrg: (person: SeedPerson, orgSlug: string) => PersonRole
    /**
     * Signs the person in, or, for one with an authenticator app, answers the second step the sign-in asks for
     * (`PeoplePicker`'s `onPick` takes that answer) and signs no one in until `verifySignIn` takes a code.
     */
    signIn: (personId: string, returnTo?: string) => void | PickerChallenge
    /**
     * The code for a second step `signIn` asked for: signs the person in when taken (`PeoplePicker`'s `onVerify`).
     * Either one signed in lands on `returnTo` (a route, as `go` takes it), the twin of the server's
     * `signin?returnTo=`, and on the dashboard without one.
     */
    verifySignIn: (
        personId: string,
        kind: SecondFactorKind,
        code: string,
        returnTo?: string,
    ) => Promise<PickerVerifyResult>
    /** The signed-in person's session lacks the second factor `DemoWorldOptions.secondFactor` requires of it. */
    pendingSecondFactor: boolean
    /** The signed-in person's own second factor, as the security screen and the profile's status line read it. */
    secondFactorState: SecondFactorState
    /** The security screen's client, acting on the person signed in when a call is made, and no one else. */
    secondFactorClient: SecondFactorClient
    /**
     * The twin of the server's step-up: null where a sensitive action may go on, else that it now asks for a second factor
     * (`enrol`: the person has nothing to prove one with), read when called.
     */
    stepUpNeeded(maxAgeMinutes: number): { enrol: boolean } | null
    /** The code an authenticator app would show for a Simulator People-tab key (`person:<id>`) now, or none. */
    authenticatorCode: (key: string) => Promise<string | null>
    /**
     * The demo fill's sources (`@sssb/kit/components/demo-fill`): what the person a field names (a sign-in's code step),
     * else the signed-in person, would type there. Stable across renders.
     */
    demoFillSources: DemoFillSources
    signOut: () => void
    /**
     * While nobody is signed in, the person who signed out last, if the world still holds them: `null` while somebody is
     * signed in, after a reset, before anybody has signed out, and once that person is erased.
     * `DemoShell` hands it to the app's `welcome` and `signedOut` screens, for a "back as …".
     */
    signedOutPerson: SeedPerson | null
    /**
     * Whether signing this person in asks for a code (they have an authenticator app). `DemoShell` drops a code step it
     * shows once this is false: after a reset, say, which takes every authenticator away.
     */
    awaitsCode: (personId: string) => boolean
    saveProfile: (values: { name: string }) => void

    // Access gates (the twin of the protected layout's gate evaluation).
    blockingAgreement: PendingAgreement | undefined
    advisoryAgreements: PendingAgreement[]
    acceptAgreement: (agreementId: string) => void

    // Recording surfaces.
    logEvent: (event: string, properties?: Record<string, unknown>) => void
    logAudit: (action: string, subjectType: string, subjectId: string | null) => void
    pushNotice: (text: string) => void

    // Emissions an app's own mutations trigger, exactly as the real routes do after they commit.
    enqueueWebhook: (kind: WebhookEventKind, payload: WebhookEventPayload) => void
    notifyAdminsOf: (
        orgSlug: string,
        kind: NotificationKind,
        payload: NotificationPayload,
        excludePersonId?: string,
        options?: NotifyOptions,
    ) => void
    /** The single-recipient twin: a kind addressed to a person, not to a team's managers. */
    notifyMemberOf: (
        orgSlug: string,
        recipientPersonId: string,
        kind: NotificationKind,
        payload: NotificationPayload,
        excludePersonId?: string,
        options?: NotifyOptions,
    ) => void

    // Jobs.
    jobs: DemoJob[]
    /** Cross-tenant queued/running/completed counts — the Actors tab's world strip. */
    jobCounts: { queued: number; running: number; completed: number }
    /** Twin of POST /api/jobs + the fake executor: honours the 'jobs-held' knob and, unheld, runs the first
     *  attempt at once (`jobOutcome`, `jobRetry`), emitting what the server emits: the job.status_changed webhook at
     *  each hop (into running, and to the end) and the notification at the end. */
    startJob: (kind: string) => void
    /** Stable factories for the two actor-driver shapes; scope comes from the app's actor registry. */
    serviceDriver: (scope: DemoServiceScope, log: ActorLog) => ServiceDriver
    builderDriver: (serviceManagedOrgSlugs: readonly string[], log: ActorLog) => BuilderDriver

    // Invites + membership.
    invites: DemoInvite[]
    inviteError: string | null
    sendInvite: (input: { email: string; role: string }) => Promise<void>
    acceptInvite: (inviteId: string, acceptedName: string) => void
    // Team management (safeinsights/sssb#123): the twins of the team handlers, each refusing what the server refuses
    // (rank, oneself, the last admin) with a localized `teamError` before it rejects.
    teamError: string | null
    /** A refused rename, said apart from the member actions' `teamError`. */
    renameError: string | null
    changeMemberRole: (memberId: string, role: string) => Promise<void>
    removeMember: (memberId: string) => Promise<void>
    revokeInvite: (inviteId: string) => Promise<void>
    renameTeam: (name: string) => Promise<void>
    /** A team's name as a rename left it, else the seed's. */
    orgName: (slug: string) => string

    // Notifications.
    notifications: DemoNotification[]
    notifPrefs: Record<string, NotificationPrefRow[]>
    /**
     * Marks the signed-in person's unread notifications read: those whose ids `ids` names, or, without it, all of them
     * (the bell's open). An id of somebody else's notification, or of none, is passed over.
     */
    markNotificationsRead: (ids?: readonly string[]) => void
    toggleNotifPref: (kind: NotificationKind, channel: NotificationChannel, enabled: boolean) => void

    // Webhook endpoints (the org screen's card).
    endpoints: DemoEndpoint[]
    newWebhookSecret: string | null
    dismissNewWebhookSecret: () => void
    /** Throws `DemoWebhookEndpointRefused` (./world.ts) where the server's route answers 400. */
    createEndpoint: (input: { url: string; eventKinds: string[] }) => void
    toggleEndpoint: (id: string, enabled: boolean) => void
    deleteEndpoint: (id: string) => void

    // Agreements (the profile screen's acceptances list + the Snapshots bump control).
    agreements: DemoAgreement[]
    acceptances: DemoAcceptance[]
    bumpAgreement: (id: string) => void

    // Everything the Simulator panel renders.
    notices: SimulatorNotice[]
    people: Person[]
    viewpoint: string | null
    personEmail: string | null
    selectPerson: (key: string) => void
    mail: {
        scoped: MailItem[]
        /** Every caught email, whoever it went to, newest first: what a tour's email card looks in (`showEmail`). */
        all: MailItem[]
        scope: 'person' | 'all'
        setScope: Dispatch<SetStateAction<'person' | 'all'>>
        allCount: number
        seenAt: string | null
        markSeen: () => void
        openLink: (href: string) => void
        copyLink: (href: string) => void
        clear: () => void
    }
    inbound: InboundEmailRow[]
    inboundDomain: string
    /** Every team an inbound address can name, with its tenant (the address names both): the compose form
     *  offers the whole world, cross-tenant, exactly like a real MX would accept. */
    inboundOrgs: { slug: string; name: string; tenantSlug: string }[]
    /** The handler slugs the compose form suggests — the registry's own keys, so a newly registered
     *  handler shows up without the panel being told about it twice. */
    inboundHandlerSlugs: string[]
    composeInbound: (input: InboundComposeInput) => void
    smsMessages: SmsMessageRow[]
    events: AnalyticsEvent[]
    auditEntries: AuditEntry[]
    /** Where the demo's people directory has seen people: the twin of the table's rows. */
    directory: readonly DemoSighting[]
    /** Every person's personal API tokens: the twin of the table's rows (never a token's text, which no row holds). */
    tokens: readonly DemoToken[]
    schedules: ScheduleRowLike[]
    jobsHeld: boolean
    runPendingJobs: () => void
    clock: {
        offsetMs: number
        worldNowIso: string
        advance: (deltaMs: number) => void
        reset: () => void
        runDue: () => void
    }
    deliveries: DemoDelivery[]
    failingEndpointIds: string[]
    toggleEndpointFailure: (endpointId: string, failing: boolean) => void
    runDueDeliveriesNow: () => void
    /** The actors a demo preset has individually held (`actor.hold`), by actor id; `true` = held. An actor
     *  host answers its shell's `held()` with this OR the app's world-wide hold flag — the twin of the
     *  server's per-actor `held` route. Cleared on reset. */
    actorHolds: Record<string, boolean>
    featureFlags: FeatureFlag[]
    setFeatureFlag: (flag: string, enabled: boolean) => void
    demoBannerOn: boolean
    /**
     * Back to the seed, as the Snapshots tab's reset does. When the app's `onReset` answers a promise, this answers one
     * too, settled once the app's rows are back (as a preset's load waits for them), so a caller that awaits it starts
     * from the whole world; otherwise it answers nothing, and the reset is done when it returns. `await` it either way.
     */
    resetWorld: () => void | Promise<void>
    /** Load a registered demo preset (@sssb/kit/core/presets.ts): reset, replay its operations, sit down as its
     *  viewpoint. Resolves true once the world is ready; false when no preset has that id, or when the
     *  replay was abandoned (a reset or another load mid-replay) or hit a step it could not perform. */
    applyPreset: (id: string) => Promise<boolean>

    // Personal data: erasure and a copy of a person's data.
    personalData: DemoPersonalData

    // The signed-in person's own personal API tokens (./token-twin.ts), minted in the team they act in.
    personalTokens: DemoPersonalTokens
}
