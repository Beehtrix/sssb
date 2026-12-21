import { staffOrgSlug } from '@sssb/app-config/abilities'
import { personalData } from '@sssb/app-config/personal-data'
import { presets } from '@sssb/app-config/presets'
import { flags as appSimulatorFlags } from '@sssb/app-config/simulator'
import {
    agreements as seedAgreements,
    findOrg,
    jobSchedules as seedJobSchedules,
    findTenant,
    organizations,
    people,
    tenants,
    type PersonRole,
    type SeedPerson,
} from '@sssb/app-config/seed'
import { useLocale, useTranslations } from 'next-intl'
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import type { PickerChallenge, PickerVerifyResult } from '../components/auth/people-picker'
import type { SecondFactorKind } from '../components/auth/second-factor-step'
import type { DemoFillSources } from '../components/demo-fill/context'
import type { DemoSecret } from '../components/demo-fill'
import { useDisplayTimeZone } from '../components/time-zone'
import { SCHEDULER_AUDIT_ACTOR, WEBHOOKS_AUDIT_ACTOR } from '../core/audit'
import { NO_SECOND_FACTOR } from '../core/second-factor'
import { simulatedPassword } from '../core/simulated-identity'
import { demoRequiresSecondFactor } from './second-factor-requirement'
import { createDemoSecondFactors } from './second-factors'
import type { ActorLog } from '../components/simulator/actor-runtime'
import type { SimulatorNotice } from '../components/simulator/simulator-panel'
import type { Person } from '../components/simulator/people-app'
import type { AnalyticsEvent, AuditEntry } from '../components/simulator/events-app'
import type { InboundComposeInput, InboundEmailRow } from '../components/simulator/inbound-app'
import type { ScheduleRowLike } from '../components/simulator/jobs-app'
import type { MailItem } from '../components/simulator/mail-app'
import type { SmsMessageRow } from '../components/simulator/messages-app'
import {
    type AcceptanceView,
    type AgreementView,
    agreementFacts,
    computePendingAgreements,
    gatesForAgreements,
    pendingAgreementForGateId,
} from '../core/agreements'
import { advisoryGates, evaluateGates, firstBlockingGate } from '../core/gates'
import {
    DEMO_INBOUND_DOMAIN,
    formatInboundRecipient,
    type InboundReceivedDetail,
    inboundSender,
    normalizeEmailAddress,
    normalizeInboundBody,
    parseInboundRecipient,
    simulatedSenderVerdict,
} from '../core/inbound-email'
import { declaredPorts } from '../core/app-ports'
import { JOB_STATUS_CHANGED_STATUSES, type JobStatus } from '../core/job-status'
import { DEFAULT_LOCALE, isLocale } from '../core/locale'
import {
    type NotificationKind,
    type NotificationPayload,
    type NotificationPrefRow,
    appNotificationEmailHtml,
    notificationEmailAction,
    FRAMEWORK_NOTIFICATION_NAMESPACE,
    notificationCopy,
    isMandatoryNotificationKind,
    resolveEnabledChannels,
} from '../core/notifications'
import {
    expandPreset,
    type ActorHoldArgs,
    type FlagArgs,
    type InboundArgs,
    type InviteArgs,
    type PresetOperation,
} from '../core/presets'
import type { PersonalDataPauseReason } from '../core/personal-data-view'
import { canManageOrg, hasStanding, isRole, mayGrantRole, mayManageMemberWithRole, type Role } from '../core/roles'
import { computeNextRunAt, parseScheduleSpec, type ScheduleSpec } from '../core/schedules'
import {
    backoffDelayMs,
    MAX_DELIVERY_ATTEMPTS,
    type WebhookEventKind,
    type WebhookEventPayload,
} from '../core/webhook-events'
import { isWebhookEventKind } from '../core/webhook-events'
import { webhookSignatureHeader } from '../core/webhook-signing'
import { webhookUrlRefusal } from '../core/webhook-url'
import { createDemoBuilderDriver, createDemoServiceDriver, type DemoServiceScope } from './actor-drivers'
import type {
    DemoPersonalData,
    DemoPersonalTokens,
    DemoWorld,
    DemoWorldOptions,
    NotifyOptions,
    StaticPresetOperationContext,
    StaticPresetOperationHandler,
} from './contracts'
import { type DemoSighting, recordDemoSighting } from './directory-twin'
import { type DemoToken, listDemoTokens, mintDemoToken, revokeDemoToken, revokeDemoTokensInTeam } from './token-twin'
import { declaredPersonalTokenCap } from '../core/personal-token-cap-seam'
import {
    approveErasure,
    buildDemoArchive,
    buildHeldNotice,
    buildOperatorRows,
    buildSelfView,
    cancelErasure,
    type DemoErasedPerson,
    type DemoPersonalDataRequest,
    downloadExport as downloadCopy,
    dueErasures,
    erasedPersonOf,
    erasureAuditActor,
    erasureOf,
    findAcceptanceHits,
    findPersonByEmail,
    holdRecipients,
    isOperator,
    pauseErasure,
    type PersonalDataEvent,
    type PersonalDataMove,
    type PersonalDataActor,
    PersonalDataRefused,
    requestErasure,
    requestExport,
    resumeErasure,
} from './personal-data-twin'
import { buildDigestEmailHtml, buildInviteEmailHtml, buildNotificationEmailHtml } from './email-html'
import { go, useHashRoute } from './hash-route'
import { demoJobRetryFor, demoRetryDelayMs } from './job-retry'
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
 * THE in-memory framework world for the `file://` static demo (ADR-0006, ADR-0012). Everything the
 * framework owns a table (or a `.data/` file) for on the server exists here as React state, mutated by
 * twins of the same server operations and read by the SAME router-agnostic screens and the SAME pure
 * `core/` logic. No server, no database, no fetch — which is exactly what makes it shareable as one
 * HTML file, and what forces the handful of DEGRADEs marked below.
 *
 * The line this file sits on: everything here is FRAMEWORK — auth/invites/people, mail, inbound mail,
 * notifications and prefs, jobs and schedules, the world clock, webhooks, agreements, audit, analytics,
 * feature flags, the people/viewpoint/continuity model. An app's OWN tables stay in its composition root
 * (src/demo-static/app.tsx), which calls this hook, adds its rows, and renders ./shell.tsx. Where the
 * framework genuinely needs app vocabulary it comes through the ADR-0012 seam (`@sssb/app-config/*`) or
 * through DemoWorldOptions — never from `@/*`, which the fence bans outright.
 */

/** How long a Simulator notice stays up. */
const NOTICE_MS = 6_000

/** Fixed historical instant for seeded pre-acceptances (render-pure; shown only as a date). */
const SEED_ACCEPTED_AT = '2026-01-01T00:00:00.000Z'

/** The seeded weekly digest schedule (twin of ../db/seed.ts): research team, Monday 13:00 UTC. */

/** How many recent rows the digest lists, and the snippet length used as each row's "title" —
 *  the same two constants ../jobs/digest-email.ts uses. */
const DIGEST_RECENT_LIMIT = 5
const DIGEST_SNIPPET_LENGTH = 60

/** Attribution for intake events no handler claimed (twin of ../inbound-email/intake.ts). */
const INBOUND_SYSTEM_ACTOR = 'system:inbound-email'

/**
 * The Snapshots knobs, off at world start — the twin of KNOWN_FLAGS in ../adapters/fake/analytics.ts, and
 * composed the same way: the framework's own two, plus whatever the app registered on the seam. An app
 * flag that only existed server-side would be a knob the `file://` demo could not reach.
 */
const INITIAL_FLAGS: Record<string, boolean> = {
    'demo-banner': false,
    'jobs-held': false,
    ...Object.fromEntries(appSimulatorFlags.map((flag) => [flag.id, false])),
}

const DEFAULT_ACTIVE_ORG = organizations[0]!.slug

/** One step of a demo-preset replay: the preset's own operations, then the two the replay adds — sitting
 *  down as the viewpoint, and announcing the load. Tagged by `step`, not by `op`, because operation kinds
 *  are an open registry: an app kind may be called anything, `viewpoint` included. */
type ReplayStep =
    | { step: 'operation'; operation: PresetOperation }
    | { step: 'viewpoint'; personId: string }
    | { step: 'loaded'; title: string }

/** Truncating snippet used as a row's "title" in the digest (twin of the real handler's `snippet`). */
function digestSnippet(body: string): string {
    const oneLine = body.replace(/\s+/g, ' ').trim()
    return oneLine.length > DIGEST_SNIPPET_LENGTH ? `${oneLine.slice(0, DIGEST_SNIPPET_LENGTH - 1)}…` : oneLine
}

/** A team's digest recipient (twin of the server handler's `digestRecipient` in a simulated world): among everyone
 *  in the world (the seed and accepted invitees, as the fake auth adapter lists members), its admin, else its first
 *  member with standing (never the role `none`), else a synthetic per-org address. */
function digestRecipientEmail(orgSlug: string, everyone: readonly SeedPerson[]): string {
    const members = everyone.filter((p) => p.memberships.some((m) => m.orgSlug === orgSlug && hasStanding(m.role)))
    const admin = members.find((p) => p.memberships.some((m) => m.orgSlug === orgSlug && m.role === 'admin'))
    return (admin ?? members[0])?.email ?? `${orgSlug}@digest.example`
}

function makeSeedAgreements(): DemoAgreement[] {
    return seedAgreements.map((a) => ({
        id: `agr-${a.tenantSlug}-${a.kind}`,
        tenantSlug: a.tenantSlug,
        kind: a.kind,
        version: a.version,
        title: a.title,
        bodyMd: a.bodyMd,
        gating: a.gating,
    }))
}

/** Seed the pre-acceptances that keep the world unblocked: every person in a tenant pre-accepts that
 *  tenant's `preAcceptedByAllInTenant` agreement at v1 (the alpha ToS), so nothing blocks until a bump.
 *  An agreement accepted by nobody is how the advisory banner gets something to show. */
function makeSeedAcceptances(): DemoAcceptance[] {
    const rows: DemoAcceptance[] = []
    for (const a of seedAgreements) {
        if (!a.preAcceptedByAllInTenant) continue
        const id = `agr-${a.tenantSlug}-${a.kind}`
        for (const p of people.filter((person) => person.tenantSlug === a.tenantSlug)) {
            rows.push({ agreementId: id, userId: p.id, version: a.version, acceptedAt: SEED_ACCEPTED_AT })
        }
    }
    return rows
}

/**
 * Twin of the framework seeder's job_schedules pass (../db/seed.ts): whatever the APP's seed data
 * says, computed forward from now. It used to be one hard-coded row carrying one app's slugs — which
 * meant the `file://` demo silently showed a different schedule list from `pnpm dev` the moment the
 * app seeded a second one.
 */
/**
 * The seeded schedules, each due at its first boundary after `worldNow` (the world clock's now, not real now), then
 * every seeded team's schedule of each kind `teamSchedules` names that the seed did not give it (twin of the seeder's
 * and the tick's `reconcileTeamSchedules`). An entry whose spec does not parse is left out, as the server leaves it.
 */
function makeSeedSchedules(worldNow: Date, teamSchedules: Record<string, unknown> = {}): ScheduleRowLike[] {
    const seeded: ScheduleRowLike[] = seedJobSchedules.map((schedule, index) => ({
        id: `seed-schedule-${index}`,
        kind: schedule.kind,
        spec: schedule.spec,
        nextRunAt: computeNextRunAt(schedule.spec, worldNow).toISOString(),
        enabled: true,
        tenantSlug: schedule.tenantSlug,
        orgSlug: schedule.orgSlug,
    }))
    const held = new Set(seeded.map((row) => `${row.tenantSlug}/${row.orgSlug}/${row.kind}`))
    const perTeam: ScheduleRowLike[] = []
    for (const [kind, value] of Object.entries(teamSchedules)) {
        let spec: ScheduleSpec
        try {
            spec = parseScheduleSpec(value)
        } catch {
            continue
        }
        for (const org of organizations) {
            if (held.has(`${org.tenantSlug}/${org.slug}/${kind}`)) continue
            perTeam.push({
                id: `team-schedule-${org.tenantSlug}-${org.slug}-${kind}`,
                kind,
                spec,
                nextRunAt: computeNextRunAt(spec, worldNow).toISOString(),
                enabled: true,
                tenantSlug: org.tenantSlug,
                orgSlug: org.slug,
            })
        }
    }
    return [...seeded, ...perTeam]
}

/** Demo-only signing secret: a random hex string, shown once on create (twin of the server's
 *  randomBytes secret). crypto.getRandomValues runs from file://, so this is real randomness. */
function makeWebhookSecret(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(24))
    return `whsec_${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`
}

/** The static demo's twin of the fake identity provider's team overlay (`team.json`). */
interface DemoTeamOverlay {
    roles: Record<string, Record<string, PersonRole>>
    removed: Record<string, string[]>
    /** Memberships an existing person gained by accepting an invitation (the fake's `added`). */
    added: Record<string, { orgSlug: string; role: PersonRole }[]>
}

const EMPTY_TEAM: DemoTeamOverlay = { roles: {}, removed: {}, added: {} }

/** A person's memberships as team management left them. */
function withTeamOverlay(person: SeedPerson, team: DemoTeamOverlay): SeedPerson {
    const removed = team.removed[person.id]
    const roles = team.roles[person.id]
    const added = team.added[person.id]
    if (!removed && !roles && !added) return person
    const own = person.memberships.map((m) => m.orgSlug)
    return {
        ...person,
        memberships: [...person.memberships, ...(added ?? []).filter((m) => !own.includes(m.orgSlug))]
            .filter((m) => !removed?.includes(m.orgSlug))
            .map((m) => (roles?.[m.orgSlug] ? { ...m, role: roles[m.orgSlug]! } : m)),
    }
}

/** Resolve a person's role for one org, falling back to their first membership when the slug isn't
 *  (or is no longer) one they belong to — mirrors resolveMembership in the fake adapter. */
function roleInOrg(person: SeedPerson, orgSlug: string): PersonRole {
    return person.memberships.find((m) => m.orgSlug === orgSlug)?.role ?? firstMembership(person).role
}

/** A person's first membership. The static demo needs every seed person to have one (SeedPerson.memberships). */
function firstMembership(person: SeedPerson): SeedPerson['memberships'][number] {
    const first = person.memberships[0]
    if (!first) throw new Error(`person ${person.id} has no memberships`)
    return first
}

/** Turn the composition root's seeded outbox into MailItems (ids and timestamps are ours). */
function seededMail(initial: DemoWorldOptions['initialMail']): MailItem[] {
    return (initial ?? []).map((mail, index) => ({
        id: `seed-mail-${index}`,
        to: mail.to,
        subject: mail.subject,
        html: mail.html,
        at: new Date().toISOString(),
    }))
}

/**
 * A webhook endpoint the demo will not register, with the code the server's route answers its 400 with: `invalid-url`,
 * `no-public-address` or `invalid-event-kinds`. The card says the endpoint was not created, as it does for a 400.
 */
export class DemoWebhookEndpointRefused extends Error {
    readonly code: 'invalid-url' | 'no-public-address' | 'invalid-event-kinds'
    constructor(code: 'invalid-url' | 'no-public-address' | 'invalid-event-kinds') {
        super(`the webhook endpoint was refused: ${code}`)
        this.name = 'DemoWebhookEndpointRefused'
        this.code = code
    }
}

/** What a settled reset answers, whatever the app's own reset did: the app reports its own failure. */
const noop = (): void => undefined

export function useDemoWorld(options: DemoWorldOptions = {}): DemoWorld {
    const {
        inboundHandlers = {},
        digestBodies,
        onReset,
        presetOperations: appPresetOperationHalves = {},
        jobNotify = {},
        jobRetry = {},
        teamSchedules = {},
        jobOutcome,
        onPersonErased,
        secondFactor: requiredSecondFactor = 'off',
    } = options
    const route = useHashRoute()
    const locale = useLocale()
    const displayTimeZone = useDisplayTimeZone()
    const tEmail = useTranslations('email')
    const tSimulator = useTranslations('simulator')
    const tOrg = useTranslations('org')
    const tNotifications = useTranslations('notifications')
    const tRoot = useTranslations()

    const [person, setPerson] = useState<SeedPerson | null>(null)
    // Who signed out last, by id: read only while nobody is signed in (`signedOutPerson` below), so a sign-in needs no
    // clearing, and looked up each render, so a person erased or removed since is nobody to offer back.
    const [lastSignedOut, setLastSignedOut] = useState<string | null>(null)
    // Each person's second factor, in memory (the twin of the simulated provider's store): a change re-renders the world.
    const [secondFactors] = useState(() => createDemoSecondFactors())
    const [, secondFactorsChanged] = useReducer((version: number) => version + 1, 0)
    useEffect(() => secondFactors.subscribe(secondFactorsChanged), [secondFactors])
    // The person the security screen's client acts on is read when a call is made (from this ref, which an effect keeps
    // current after each render), so a call held across a sign-out or a switch of person acts on whoever is signed in
    // then, and on no one when no one is.
    const signedInPerson = useRef<SeedPerson | null>(null)
    useEffect(() => {
        signedInPerson.current = person
    }, [person])
    // Stable: the People tab asks again at once for a new function.
    const authenticatorCode = useCallback(
        async (key: string) => secondFactors.currentCode(key.replace(/^person:/, '')),
        [secondFactors],
    )
    const secondFactorClient = useMemo(() => secondFactors.client(() => signedInPerson.current), [secondFactors])
    // The demo fill's sources: the person a field names (a sign-in's code step, before anyone is signed in), else the
    // person signed in when the button is pressed. A set-up is only ever the signed-in person's own.
    const demoFillSources = useMemo<DemoFillSources>(() => {
        const whose = (secret: DemoSecret) =>
            ('person' in secret ? secret.person : undefined) ?? signedInPerson.current?.id
        return {
            'authenticator-code': {
                keeper: 'authenticator-app',
                entry: async (secret) => {
                    const id = whose(secret)
                    return id === undefined ? null : secondFactors.currentCode(id)
                },
            },
            'backup-code': {
                // Where a person keeps the backup codes they were shown.
                keeper: 'password-manager',
                entry: async (secret) => {
                    const id = whose(secret)
                    return id === undefined ? null : secondFactors.backupCode(id)
                },
            },
            'setup-code': {
                keeper: 'authenticator-app',
                entry: async () => {
                    const id = signedInPerson.current?.id
                    return id === undefined ? null : secondFactors.setupCode(id)
                },
            },
            // The session's own account's simulated password, for the reverification step before a set-up.
            password: {
                keeper: 'password-manager',
                entry: async () => {
                    const id = signedInPerson.current?.id
                    return id === undefined ? null : simulatedPassword(id)
                },
            },
        }
    }, [secondFactors])
    const [inviteError, setInviteError] = useState<string | null>(null)
    const [activeOrgSlug, setActiveOrgSlug] = useState(DEFAULT_ACTIVE_ORG)
    // The names people saved on their profile, by person id: one person's is never another's.
    const [displayNames, setDisplayNames] = useState<Readonly<Record<string, string>>>({})
    const [emails, setEmails] = useState<MailItem[]>(() => seededMail(options.initialMail))
    // Every email this world sends gets an id never used before, whatever was cleared or erased in between: a tour's
    // baseline names a row by its id (`useTours`), and a reused one would stand for a different email.
    // Ids never repeat, across a reload included: a tour's baseline, kept in sessionStorage, names one, and a world that
    // came back seeded must not hand the same id to a new email. A per-mount nonce, then a counter.
    const [mailNonce] = useState(() => Math.random().toString(36).slice(2, 10))
    const mailSeq = useRef(0)
    const nextMailId = () => `email-${mailNonce}-${(mailSeq.current += 1)}`
    const [invites, setInvites] = useState<DemoInvite[]>([])
    // People created by accepting an invite (Bob's lifecycle) — merged with the seed list
    // everywhere the seed list used to stand alone: People, the sign-in picker, the org member list.
    const [dynamicPeople, setDynamicPeople] = useState<SeedPerson[]>([])
    // Twin of the fake identity provider's team overlay (`team.json`, ../adapters/fake/auth.ts; safeinsights/sssb#123):
    // roles an admin changed, the teams people were removed from or joined. And of its renamed teams (`org-names.json`).
    const [team, setTeam] = useState<DemoTeamOverlay>(EMPTY_TEAM)
    const [orgNames, setOrgNames] = useState<Record<string, string>>({})
    const [teamError, setTeamError] = useState<string | null>(null)
    const [renameError, setRenameError] = useState<string | null>(null)
    // The Simulator viewpoint when NO ONE is signed in (an invited-but-unregistered person's
    // "desktop": signed-out main pane + their inbox in the panel). Cleared whenever a real
    // person signs in; real sign-ins always derive their viewpoint from `person` instead.
    const [invitedViewpoint, setInvitedViewpoint] = useState<string | null>(null)
    const [events, setEvents] = useState<AnalyticsEvent[]>([])
    // Twin of the audit_events table — appended by the twin's own mutations, shown read-only in the
    // Simulator Events tab beneath the analytics events (full parity: audit is just rows).
    const [auditEntries, setAuditEntries] = useState<AuditEntry[]>([])
    const [flags, setFlags] = useState<Record<string, boolean>>(INITIAL_FLAGS)
    // Twin of .data/simulator/actor-holds.json: the actors the world has individually held, by actor id.
    // Only a demo preset's `actor.hold` writes it (the world-wide hold is the app's own flag, above).
    const [actorHolds, setActorHolds] = useState<Record<string, boolean>>({})
    const [jobs, setJobs] = useState<DemoJob[]>([])
    // Twin of the inbound_emails table — the world's received mail, drives the Simulator Mail-tab
    // inbound list. Filed by composeInbound below (the twin of intakeInboundEmail).
    const [inbound, setInbound] = useState<InboundEmailRow[]>([])
    // Twins of webhook_endpoints / webhook_deliveries + the fake failure toggle set.
    const [endpoints, setEndpoints] = useState<DemoEndpoint[]>([])
    const [deliveries, setDeliveries] = useState<DemoDelivery[]>([])
    const [failingEndpoints, setFailingEndpoints] = useState<Set<string>>(() => new Set())
    // The secret to show exactly once, right after creating an endpoint (twin of the create response).
    const [newWebhookSecret, setNewWebhookSecret] = useState<string | null>(null)
    // Twins of the notification fan-out: the notifications rows (header bell), the fake-SMS
    // catch-store (Simulator Messages tab), and per-(person:org) preference rows (opt-out).
    const [notifications, setNotifications] = useState<DemoNotification[]>([])
    const [smsMessages, setSmsMessages] = useState<SmsMessageRow[]>([])
    const [notifPrefs, setNotifPrefs] = useState<Record<string, NotificationPrefRow[]>>({})
    // Twin of the job_schedules table — seeded with the weekly research digest.
    const [schedules, setSchedules] = useState<ScheduleRowLike[]>(() => makeSeedSchedules(new Date(), teamSchedules))
    // Twins of the agreements + agreement_acceptances tables — the access-gate worked example.
    const [agreements, setAgreements] = useState<DemoAgreement[]>(() => makeSeedAgreements())
    const [acceptances, setAcceptances] = useState<DemoAcceptance[]>(() => makeSeedAcceptances())
    // Twin of the fake world-clock offset (.data/simulator/clock.json) — mount time + this = world "now".
    const [clockOffsetMs, setClockOffsetMs] = useState(0)
    // A fixed real-time anchor captured once at mount (lazy init — the one place an impure read is
    // allowed). The seed schedule's next_run_at was computed from ~this same instant, so firing and the
    // world-clock DISPLAY both read `mountedAtMs + offset`, keeping them consistent and render-pure.
    const [mountedAtMs] = useState(() => Date.now())
    // Twins of personal_data_requests and of the people an erasure has removed (the tombstones: an erased person is
    // gone from People, the member lists and the sign-in picker). The ref mirrors the requests for the handlers, which
    // may make two moves before the next render; the render reads the state.
    const [pdRequests, setPdRequests] = useState<DemoPersonalDataRequest[]>([])
    const pdRequestsRef = useRef<DemoPersonalDataRequest[]>([])
    const [erasedPeople, setErasedPeople] = useState<DemoErasedPerson[]>([])
    // Twin of the people_directory table (./directory-twin.ts).
    const [directory, setDirectory] = useState<readonly DemoSighting[]>([])
    // Twin of the personal_tokens table (./token-twin.ts), and how many tokens the world has minted: a token's text
    // is numbered by it. The ref mirrors the rows for the handlers, which may make two moves before the next render.
    const [tokens, setTokens] = useState<readonly DemoToken[]>([])
    const tokensRef = useRef<readonly DemoToken[]>([])
    const tokenSeq = useRef(0)
    const [mailScope, setMailScope] = useState<'person' | 'all'>('person')
    // Twin of mailSeenAt (the real app persists this to .data/simulator/state.json, keyed by PersonKey).
    const [mailSeenAt, setMailSeenAt] = useState<Record<string, string>>({})
    const [notices, setNotices] = useState<SimulatorNotice[]>([])
    const noticeSeq = useRef(0)
    // Continuity twin (ADR-0006): the real app persists this to .data/simulator/state.json; with no
    // server an in-memory map keyed by person id stands in for it.
    const continuityMap = useRef(new Map<string, { route: string; org: string }>())
    // The demo-preset replay queue (see applyPreset): the steps still to run, drained one per render.
    const [replay, setReplay] = useState<ReplayStep[] | null>(null)
    // Resolves the promise applyPreset handed out, once the queue drains.
    const replayDone = useRef<((completed: boolean) => void) | null>(null)
    // The replay's named results (an operation's `as` → the twin id of what it created). A ref, not state:
    // only replay steps read it, each in its own timer tick. Cleared by every reset, so by every load.
    const presetRefs = useRef(new Map<string, string>())
    // Always-current mirror of `jobs` for the actor drivers: refs may not be written during render
    // (react-hooks/refs), so an effect keeps it in sync instead — the drivers read through the ref
    // rather than a stale closure, so they never need rebuilding when a tick fires.
    const jobsRef = useRef<DemoJob[]>(jobs)
    useEffect(() => {
        jobsRef.current = jobs
    }, [jobs])

    const erasedIds = new Set(erasedPeople.map((erased) => erased.personId))
    // Team management's overlay applied. A person removed from their last team leaves every list here: the demo has
    // no screen for a signed-in person in no team (the server's `none`), and every seed person has a membership.
    const allPeople = [...people, ...dynamicPeople]
        .filter((p) => !erasedIds.has(p.id))
        .map((p) => withTeamOverlay(p, team))
        .filter((p) => p.memberships.length > 0)
    const org = organizations.find((o) => o.slug === activeOrgSlug) ?? organizations[0]!
    // The tenant (ambient site) is never user-switchable — it follows whoever's signed in, not the
    // active org (orgs never span tenants, so this always agrees with the active org's own site).
    const tenant = findTenant(person ? person.tenantSlug : org.tenantSlug) ?? tenants[0]!
    const name = person ? (displayNames[person.id] ?? person.name) : ''
    // The demo's session fact, as the configured auth port reads it: passed only by a session that passed a second factor
    // (a sign-in's code, a step-up, a removal's or a renewal's code, the Simulator's stand-in) of a person who has one.
    const pendingSecondFactor =
        person !== null &&
        (secondFactors.passedAt(person.id) === null || secondFactors.state(person.id).factors.length === 0) &&
        demoRequiresSecondFactor(requiredSecondFactor, person, staffOrgSlug)

    // Twin of the auth port's sighting: whoever is signed in, and not still owing a second factor, is seen in the team
    // they act in, at sign-in, on each switch of team and when they save a new name.
    useEffect(() => {
        if (!person || pendingSecondFactor) return
        const at = new Date().toISOString()
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setDirectory((rows) => recordDemoSighting(rows, person, activeOrgSlug, name, at))
    }, [person, activeOrgSlug, name, pendingSecondFactor])

    // Twin of the audit trail's sign-in row (`sign-in.succeeded`, safeinsights/sssb#959): a session's first sight in a team
    // it acts in, once per session per team. A new person signed in is a new session; the session is named by a random
    // stand-in for the server's hash of its id.
    const signInSession = useRef<{ personId: string; session: string; teams: Set<string> } | null>(null)
    useEffect(() => {
        if (!person) {
            signInSession.current = null
            return
        }
        if (pendingSecondFactor || !person.memberships.some((m) => m.orgSlug === activeOrgSlug)) return
        if (signInSession.current?.personId !== person.id) {
            const session = Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) =>
                byte.toString(16).padStart(2, '0'),
            ).join('')
            signInSession.current = { personId: person.id, session, teams: new Set() }
        }
        const current = signInSession.current
        if (current.teams.has(activeOrgSlug)) return
        current.teams.add(activeOrgSlug)
        appendAudit(
            {
                action: 'sign-in.succeeded',
                subjectType: 'User',
                subjectId: person.id,
                actorUserId: person.id,
                detail: { session: current.session },
            },
            person.tenantSlug,
            activeOrgSlug,
        )
        // appendAudit only appends to the trail: a new one each render, which must not run this again.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [person, activeOrgSlug, pendingSecondFactor])

    // Whether the world is mounted: a notice pushed after it unmounts, and the timer that takes a notice down when it fires
    // after (on a page torn down at the end of a test file), set no state of a world that is gone (safeinsights/sssb#1147).
    // A flag, not cleared timers: React's rehearsal of an unmount in development (StrictMode) mounts it again, and a
    // notice whose timer it cleared would stay up for good.
    const noticesLive = useRef(true)
    useEffect(() => {
        noticesLive.current = true
        return () => {
            noticesLive.current = false
        }
    }, [])

    function pushNotice(text: string) {
        if (!noticesLive.current) return
        const id = (noticeSeq.current += 1)
        setNotices((prev) => [...prev, { id, text }])
        setTimeout(() => {
            if (noticesLive.current) setNotices((prev) => prev.filter((notice) => notice.id !== id))
        }, NOTICE_MS)
    }

    function logEvent(event: string, properties?: Record<string, unknown>) {
        setEvents((prev) => [{ id: `evt-${prev.length}`, at: new Date().toISOString(), event, properties }, ...prev])
    }

    /** Twin of recordAuditEvent (../db/audit.ts): append a compliance-record row for the active
     *  tenant/org and whoever's signed in — the same who/what/when the real routes write post-mutation. */
    function logAudit(
        action: string,
        subjectType: string,
        subjectId: string | null,
        detail?: Readonly<Record<string, unknown>>,
    ) {
        appendAudit(
            { action, subjectType, subjectId, actorUserId: person?.id ?? '', ...(detail && { detail }) },
            tenant.slug,
            activeOrgSlug,
        )
    }

    /** The same append, for a mutation whose tenant/org is RESOLVED rather than ambient (inbound mail
     *  files into the addressed team, not the team you happen to be looking at). */
    function appendAudit(
        entry: {
            action: string
            subjectType: string
            subjectId: string | null
            actorUserId: string
            detail?: Readonly<Record<string, unknown>>
        },
        tenantSlug: string,
        orgSlug: string,
        // The twin's WORLD clock, like the server's (DbPort.now in the fake database): real time plus the offset the
        // demo advanced, so an event recorded after a jump is dated in that time and two events a moment apart still
        // differ. (Not `mountedAtMs + offset`, which is frozen between advances; that is for the clock DISPLAY.)
        at = new Date(Date.now() + clockOffsetMs).toISOString(),
    ) {
        setAuditEntries((prev) => [{ id: `audit-${prev.length}`, at, ...entry, tenantSlug, orgSlug }, ...prev])
    }

    // ── Access gates — the twin of the protected-layout gate evaluation ───────────────────────────
    // Drives the SAME pure core (computePendingAgreements → gatesForAgreements → evaluateGates) the real
    // server runs, over the in-memory agreements/acceptances. Full parity; the only "degrade" is that
    // accept updates state in place instead of POST + reload.
    const tenantAgreements: AgreementView[] = agreements
        .filter((a) => a.tenantSlug === tenant.slug)
        .map((a) => ({
            id: a.id,
            kind: a.kind,
            version: a.version,
            title: a.title,
            bodyMd: a.bodyMd,
            gating: a.gating,
        }))
    const myAcceptances: AcceptanceView[] = person
        ? acceptances
              .filter((x) => x.userId === person.id)
              .map((x) => ({ agreementId: x.agreementId, version: x.version, acceptedAt: x.acceptedAt }))
        : []
    const pendingAgreements = computePendingAgreements(tenantAgreements, myAcceptances)
    const pendingGates = evaluateGates(gatesForAgreements(tenantAgreements), agreementFacts(pendingAgreements))
    const blockingGate = firstBlockingGate(pendingGates)
    const blockingAgreement = blockingGate ? pendingAgreementForGateId(blockingGate.id, pendingAgreements) : undefined
    const advisoryAgreements = advisoryGates(pendingGates).flatMap((gate) => {
        const agreement = pendingAgreementForGateId(gate.id, pendingAgreements)
        return agreement ? [agreement] : []
    })

    /** Accept an agreement for the signed-in person (twin of POST /api/agreements/accept): append an
     *  acceptance row at the agreement's CURRENT version + audit it. Re-render clears the gate naturally. */
    function acceptAgreement(agreementId: string) {
        if (!person) return
        const agreement = agreements.find((a) => a.id === agreementId)
        if (!agreement) return
        setAcceptances((prev) => [
            ...prev,
            { agreementId, userId: person.id, version: agreement.version, acceptedAt: new Date().toISOString() },
        ])
        logAudit('agreement.accepted', 'AgreementAcceptance', agreementId, { version: agreement.version })
    }

    /** Bump an agreement's version (twin of the Simulator bump god op): re-arms the gate for everyone
     *  whose latest acceptance is now stale. */
    function bumpAgreement(id: string) {
        const current = agreements.find((a) => a.id === id)
        if (!current) return
        setAgreements((prev) => prev.map((a) => (a.id === id ? { ...a, version: a.version + 1 } : a)))
        pushNotice(tSimulator('noticeAgreementBumped', { version: current.version + 1 }))
    }

    // ── Notification fan-out ──────────────────────────────────────────────────────────────────────

    /**
     * Twin of the server notification fan-out (../server-lib/notify.ts): resolve the recipient's enabled
     * channels via the SHARED core resolver (opt-out / default-on) and emit on each one — an in-app
     * `notifications` row (the header bell), a MailItem (the same catch-store the invite email lands in),
     * and a fake-SMS row (the Simulator Messages tab). The email + SMS copy comes from the SHARED core
     * `notificationCopy` mapper, so the bell, the email, and the SMS can never drift.
     */
    function notifyPerson(
        recipient: SeedPerson,
        orgSlug: string,
        kind: NotificationKind,
        payload: NotificationPayload,
        options?: NotifyOptions,
    ) {
        const prefs = notifPrefs[`${recipient.id}:${orgSlug}`] ?? []
        const channels = resolveEnabledChannels(prefs, kind)
        if (channels.includes('in_app')) {
            setNotifications((prev) => [
                {
                    id: crypto.randomUUID(),
                    recipientPersonId: recipient.id,
                    orgSlug,
                    kind,
                    payload,
                    readAt: null,
                    createdAt: new Date().toISOString(),
                },
                ...prev,
            ])
        }
        if (channels.includes('email') || channels.includes('sms')) {
            // The days a notice names, in the demo's display zone (its URL's), which stands for every recipient's.
            const copy = notificationCopy(kind, payload, { locale, timeZone: displayTimeZone })
            // Same rule as the server: an app kind's copy resolves in the app catalog's namespace.
            const c = (key: string, values?: Record<string, string>) =>
                tRoot(`${copy.namespace ?? FRAMEWORK_NOTIFICATION_NAMESPACE}.${key}`, values)
            if (channels.includes('email')) {
                const title = c(copy.titleKey, copy.values)
                const body = c(copy.bodyKey, copy.values)
                const footer = tNotifications('emailFooter')
                // The email's one link (safeinsights/sssb#671), built as the server's send builds it from the URL its
                // caller passes: the demo has no public origin, so a caller that wants a link names the URL itself.
                const action = notificationEmailAction(
                    copy,
                    options?.actionUrl,
                    (key, values) => tRoot(key, values),
                    // As the server's send says it: the link the caller asked for is gone, and why.
                    () =>
                        console.warn(
                            `SSSB notification "${kind}": its actionUrl is not an absolute http(s) URL without credentials, so the email has no link`,
                        ),
                )
                // The app's template when it registers one (`notificationEmailHtml`), handed the same escaped copy as
                // the server's send; else the hand-built twin of SSSB's.
                const html =
                    appNotificationEmailHtml({
                        kind,
                        locale: isLocale(locale) ? locale : DEFAULT_LOCALE,
                        labels: { preview: title, heading: title, body, footer },
                        ...(action && { action }),
                    }) ?? buildNotificationEmailHtml({ title, body, footer }, action)
                const id = nextMailId()
                setEmails((prev) => [
                    {
                        id,
                        to: recipient.email,
                        subject: c(copy.subjectKey, copy.values),
                        html,
                        at: new Date().toISOString(),
                    },
                    ...prev,
                ])
            }
            if (channels.includes('sms')) {
                setSmsMessages((prev) => [
                    {
                        id: crypto.randomUUID(),
                        to: recipient.name,
                        body: c(copy.smsKey, copy.values),
                        kind,
                        at: new Date().toISOString(),
                    },
                    ...prev,
                ])
            }
        }
    }

    /**
     * Twin of notifyMember: fan a notification to ONE named member of `orgSlug` — the recipient shape
     * for a kind addressed to a person rather than to whoever manages the team. `excludePersonId`
     * drops the actor, so handing something to yourself notifies nobody.
     */
    function notifyMemberOf(
        orgSlug: string,
        recipientPersonId: string,
        kind: NotificationKind,
        payload: NotificationPayload,
        excludePersonId?: string,
        options?: NotifyOptions,
    ) {
        if (recipientPersonId === excludePersonId) return
        const recipient = allPeople.find(
            (p) => p.id === recipientPersonId && p.memberships.some((m) => m.orgSlug === orgSlug),
        )
        if (recipient) notifyPerson(recipient, orgSlug, kind, payload, options)
    }

    /** Twin of notifyAdmins: fan a notification to every person who is an ACTIVE member of `orgSlug`
     *  with a role that passes canManageOrg, optionally excluding the acting person (org.invited
     *  addresses the inviter's peers, not the inviter). */
    function notifyAdminsOf(
        orgSlug: string,
        kind: NotificationKind,
        payload: NotificationPayload,
        excludePersonId?: string,
        options?: NotifyOptions,
    ) {
        for (const p of allPeople) {
            if (p.id === excludePersonId) continue
            if (!p.memberships.some((m) => m.orgSlug === orgSlug)) continue
            if (!canManageOrg(roleInOrg(p, orgSlug))) continue
            notifyPerson(p, orgSlug, kind, payload, options)
        }
    }

    /**
     * Twin of notifyJobTerminal: a user-facing job reaching a terminal state notifies its OWN team's
     * admins, and when the team has none, the person who started it while they are still a member.
     *
     * The server gates this on `isNotifiedJobKind` — `appJobKinds`, i.e. "kinds the app registered are
     * work someone submitted and is waiting on; the framework's scheduled kinds are internal machinery
     * and would just be noise" (see the decision log). The twin gets the same gate STRUCTURALLY rather
     * than from a list: a job reaches runAttempt only from startJob (the composition root's twin of a user
     * submitting work), from runDueSchedules for a scheduled kind other than the framework's digest (which it spawns
     * already completed, notifying no one), or as a later attempt of one of those. So the callers below ARE the
     * app's kinds. Importing the seam's registry to re-derive that would have dragged every server handler's db/email
     * dependencies into a bundle that has neither.
     */
    function notifyJobTerminal(
        job: { id: string; kind: string; orgSlug: string | null; requestedBy?: string | null; attempt?: number },
        status: 'completed' | 'failed',
    ) {
        if (job.orgSlug === null) return
        // The twin of the server's `jobNotify` check (server-lib/notify.ts's `notifiesOn`, a value import of core/jobs,
        // which reaches the seam's handlers, so it is not used): `always` (and a kind the map leaves out) notifies
        // both ends, `failure` only a failure, `never` nothing.
        const mode = jobNotify[job.kind]
        if (mode === 'never' || (mode === 'failure' && status !== 'failed')) return
        const orgSlug = job.orgSlug
        const attempt = job.attempt ?? 1
        const payload = {
            jobId: job.id,
            jobKind: job.kind,
            status,
            // As the server's payload: how many attempts a kind that retried made, when more than one.
            ...(attempt > 1 && { attempts: attempt }),
        }
        const hasAdmin = allPeople.some(
            (p) => p.memberships.some((m) => m.orgSlug === orgSlug) && canManageOrg(roleInOrg(p, orgSlug)),
        )
        if (hasAdmin) notifyAdminsOf(orgSlug, 'job.completed', payload)
        else if (job.requestedBy) notifyMemberOf(orgSlug, job.requestedBy, 'job.completed', payload)
    }

    // ── Outbound webhooks ─────────────────────────────────────────────────────────────────────────

    /** Twin of enqueueWebhookEvent: fan an event to a pending delivery per matching enabled endpoint in
     *  `scope`'s org (endpoints are org-scoped). next_attempt is world-now, so a drain fires it at once. */
    function enqueueWebhookFor(
        scope: { tenantSlug: string; orgSlug: string },
        kind: WebhookEventKind,
        payload: WebhookEventPayload,
    ) {
        const worldNowMs = mountedAtMs + clockOffsetMs
        const matching = endpoints.filter(
            (e) =>
                e.tenantSlug === scope.tenantSlug &&
                e.orgSlug === scope.orgSlug &&
                e.enabled &&
                e.eventKinds.includes(kind),
        )
        if (matching.length === 0) return
        const created: DemoDelivery[] = matching.map((endpoint) => ({
            id: crypto.randomUUID(),
            endpointId: endpoint.id,
            tenantSlug: endpoint.tenantSlug,
            orgSlug: endpoint.orgSlug,
            eventKind: kind,
            payload,
            status: 'pending',
            attemptCount: 0,
            nextAttemptAtMs: worldNowMs,
            lastError: null,
            createdAtMs: worldNowMs,
            deliveredAtMs: null,
            signature: null,
            body: null,
        }))
        setDeliveries((prev) => [...created, ...prev])
    }

    /** An app's own mutation emits for the org it is acting in: the active one, as the real routes' session is. */
    function enqueueWebhook(kind: WebhookEventKind, payload: WebhookEventPayload) {
        enqueueWebhookFor({ tenantSlug: tenant.slug, orgSlug: activeOrgSlug }, kind, payload)
    }

    /**
     * What the server's recordJobStatus emits at a job's hop: the job.status_changed webhook to the JOB's org (not the
     * viewer's), at every hop `JOB_STATUS_CHANGED_STATUSES` names (into `running`, and to the end); an org-less job
     * emits none. A job's end calls it as the webhook half of its terminal hop; a service actor's completion takes only
     * this half, as its server route calls recordJobStatus alone.
     */
    function emitJobWebhook(
        job: { id: string; kind: string; tenantSlug: string; orgSlug: string | null },
        status: JobStatus = 'completed',
    ) {
        if (job.orgSlug === null || !JOB_STATUS_CHANGED_STATUSES.includes(status)) return
        enqueueWebhookFor({ tenantSlug: job.tenantSlug, orgSlug: job.orgSlug }, 'job.status_changed', {
            jobId: job.id,
            jobKind: job.kind,
            status,
            orgId: job.orgSlug,
        })
    }

    /**
     * A job's whole terminal hop: the webhook, then the admin notification, as the in-process runner, the fake jobs
     * adapter and the builder's completion webhook do. A job's attempt (runAttempt) and the builder actor take it; a
     * failure that armed a retry takes only the webhook half.
     */
    function emitJobTerminal(
        job: {
            id: string
            kind: string
            tenantSlug: string
            orgSlug: string | null
            requestedBy?: string | null
            attempt?: number
        },
        status: 'completed' | 'failed' = 'completed',
    ) {
        emitJobWebhook(job, status)
        notifyJobTerminal(job, status)
    }

    /** Twin of runDueDeliveries: attempt each due pending/failed delivery, signing the envelope with the
     *  REAL core signer; a toggled-failing endpoint fails and re-arms on the SAME backoff the server
     *  uses, marking 'dead' at MAX_DELIVERY_ATTEMPTS. Reads current state from the closure (the house
     *  pattern here, like runDueSchedules). Returns how many were delivered. */
    /**
     * When a drain's row happens, on the world clock: real time plus the offset the drain was handed (`worldNowMs` is the
     * mount time plus it), as `appendAudit`'s default is and the server's rows take the database's world now. Never
     * `worldNowMs` itself, which stands still between advances; and never the offset's state, which an advance of the
     * clock has not settled yet when it runs its drains in the same handler.
     */
    function drainAt(worldNowMs: number): string {
        return new Date(Date.now() + (worldNowMs - mountedAtMs)).toISOString()
    }

    function runDueDeliveries(worldNowMs: number): number {
        let delivered = 0
        const attempted = deliveries.map((delivery) => {
            if (!['pending', 'failed'].includes(delivery.status) || delivery.nextAttemptAtMs > worldNowMs) {
                return delivery
            }
            const endpoint = endpoints.find((e) => e.id === delivery.endpointId)
            const attempt = delivery.attemptCount + 1
            /** The server's rows for a delivery's end, by the webhooks writer: which event to which endpoint. */
            const recordEnd = (action: 'webhook.delivered' | 'webhook.dead', detail: Record<string, unknown>) =>
                appendAudit(
                    {
                        action,
                        subjectType: 'WebhookDelivery',
                        subjectId: delivery.id,
                        actorUserId: WEBHOOKS_AUDIT_ACTOR,
                        detail: { eventKind: delivery.eventKind, endpointId: delivery.endpointId, ...detail },
                    },
                    delivery.tenantSlug,
                    delivery.orgSlug,
                    drainAt(worldNowMs),
                )
            if (!endpoint || !endpoint.enabled) {
                recordEnd('webhook.dead', { reason: 'endpoint-disabled' })
                return { ...delivery, status: 'dead', attemptCount: attempt, lastError: 'endpoint disabled' }
            }
            const body = JSON.stringify({
                id: delivery.id,
                kind: delivery.eventKind,
                createdAt: new Date(delivery.createdAtMs).toISOString(),
                data: delivery.payload,
            })
            const signature = webhookSignatureHeader(endpoint.secret, body, Math.floor(worldNowMs / 1000))
            if (!failingEndpoints.has(endpoint.id)) {
                delivered += 1
                recordEnd('webhook.delivered', { attempts: attempt })
                return {
                    ...delivery,
                    status: 'delivered',
                    attemptCount: attempt,
                    deliveredAtMs: worldNowMs,
                    lastError: null,
                    signature,
                    body,
                }
            }
            const dead = attempt >= MAX_DELIVERY_ATTEMPTS
            if (dead) recordEnd('webhook.dead', { attempts: attempt, reason: 'retries-exhausted' })
            return {
                ...delivery,
                status: dead ? 'dead' : 'failed',
                attemptCount: attempt,
                nextAttemptAtMs: worldNowMs + backoffDelayMs(attempt),
                lastError: 'fake failure toggle',
                signature,
                body,
            }
        })
        // Merged by id into the latest state, so a delivery enqueued earlier in the same handler (a retry drain's
        // job.status_changed, say) survives this drain; it is not attempted until the next one.
        const byId = new Map(attempted.map((delivery) => [delivery.id, delivery]))
        setDeliveries((prev) => prev.map((delivery) => byId.get(delivery.id) ?? delivery))
        return delivered
    }

    // ── Jobs, schedules and the world clock ───────────────────────────────────────────────────────

    /**
     * One attempt of a job, the twin of the in-process runner's (../jobs/run-in-process.ts) plus what
     * recordJobStatus arms (../db/jobs.ts). `jobOutcome` says how it ends: completed, or failed with its error.
     * The timeline gets running at `startMs` and the end 200 ms later; the hop into running emits its webhook first,
     * as recordJobStatus does. A completion takes the whole terminal hop.
     * A failure takes the webhook; when the kind's `jobRetry` has attempts left it also builds the next attempt, a
     * new queued row (`retryOf` the first attempt's id) that waits until world-now plus the kind's delay, and
     * notifies no one; with none left it notifies as the server does. Returns the row as it ended and the armed
     * retry, for the caller to commit: it writes no job state itself. Call it from an event handler, never inside a
     * state updater, since it emits.
     */
    function runAttempt(job: DemoJob, startMs: number, worldNowMs: number): { ran: DemoJob; retry: DemoJob | null } {
        const attempt = job.attempt ?? 1
        // The hop into running, which the server's recordJobStatus emits for too, before the attempt's end.
        emitJobWebhook(job, 'running')
        const outcome = jobOutcome?.({ kind: job.kind, attempt })
        const running = { status: 'running', at: new Date(startMs).toISOString() }
        const endedAt = new Date(startMs + 200).toISOString()
        if (!outcome) {
            const ran: DemoJob = {
                ...job,
                status: 'completed',
                runAfterMs: null,
                timeline: [...job.timeline, running, { status: 'completed', at: endedAt }],
            }
            emitJobTerminal(ran, 'completed')
            return { ran, retry: null }
        }
        const policy = demoJobRetryFor(jobRetry, job.kind)
        const armed =
            attempt < policy.attempts
                ? {
                      attempt: attempt + 1,
                      attempts: policy.attempts,
                      runAfterMs: worldNowMs + demoRetryDelayMs(policy, attempt),
                  }
                : null
        const ran: DemoJob = {
            ...job,
            status: 'failed',
            error: outcome.error,
            runAfterMs: null,
            timeline: [
                ...job.timeline,
                running,
                {
                    status: 'failed',
                    at: endedAt,
                    message: armed
                        ? `retry armed: attempt ${armed.attempt} of ${armed.attempts} at ${new Date(armed.runAfterMs).toISOString()}`
                        : null,
                },
            ],
        }
        if (!armed) {
            emitJobTerminal(ran, 'failed')
            return { ran, retry: null }
        }
        // A failure that armed a retry is not the job's end: the webhook says it failed, and no one is notified.
        emitJobWebhook(ran, 'failed')
        const retry: DemoJob = {
            id: crypto.randomUUID(),
            kind: job.kind,
            status: 'queued',
            tenantSlug: job.tenantSlug,
            orgSlug: job.orgSlug,
            createdAt: endedAt,
            error: null,
            requestedBy: job.requestedBy ?? null,
            attempt: armed.attempt,
            retryOf: job.retryOf ?? job.id,
            runAfterMs: armed.runAfterMs,
            timeline: [
                {
                    status: 'queued',
                    at: endedAt,
                    message: `attempt ${armed.attempt} of ${armed.attempts}, after: ${outcome.error}`,
                },
            ],
        }
        return { ran, retry }
    }

    /** Commit attempts runAttempt ran over queued jobs already in the world: each row replaced (while still queued),
     *  each armed retry added, newest first. */
    function commitAttempts(runs: { ran: DemoJob; retry: DemoJob | null }[]) {
        if (runs.length === 0) return
        const ranById = new Map(runs.map((run) => [run.ran.id, run.ran]))
        const retries = runs.flatMap((run) => (run.retry ? [run.retry] : []))
        setJobs((prev) => [
            ...retries,
            ...prev.map((job) => (job.status === 'queued' ? (ranById.get(job.id) ?? job) : job)),
        ])
    }

    /**
     * Twin of POST /api/jobs + fakeJobs.start: when the 'jobs-held' knob is on the job stays 'queued'
     * for a later Run-pending step; otherwise its first attempt runs at once (runAttempt), with the full
     * queued → running → completed (or failed) story a few hundred ms apart, exactly like the fake adapter,
     * and emits what the server emits — the job.status_changed webhook recordJobStatus sends at each hop, and
     * the org-admin notification notifyJobTerminal sends at the end.
     * DEGRADE: no downloadUrl — the static shell has no server to serve result bytes (physics forbid).
     */
    function startJob(kind: string) {
        // One wall-clock read for the whole timeline, so the three hops are a fixed few hundred ms
        // apart rather than however long React took between them (an event handler, not render, so
        // reading the clock here is correct).
        const now = Date.now()
        const held = flags['jobs-held'] ?? false
        const job: DemoJob = {
            id: crypto.randomUUID(),
            kind,
            status: 'queued',
            tenantSlug: tenant.slug,
            orgSlug: activeOrgSlug,
            createdAt: new Date(now).toISOString(),
            error: null,
            requestedBy: person?.id ?? null,
            timeline: [{ status: 'queued', at: new Date(now).toISOString() }],
        }
        // As the route records it with the job: by the person, which kind (never the payload).
        logAudit('job.submitted', 'Job', job.id, { jobKind: kind })
        // Held jobs stay queued (no terminal transition), so they emit later — from the Run-pending
        // step below, or from an actor completing them.
        if (held) {
            setJobs((prev) => [job, ...prev])
            return
        }
        const { ran, retry } = runAttempt(job, now + 200, mountedAtMs + clockOffsetMs)
        setJobs((prev) => [...(retry ? [retry] : []), ran, ...prev])
    }

    /**
     * Simulator "Run pending jobs" twin (fakeJobs' runPendingJobs): run an attempt of every queued job
     * (runAttempt, so `jobOutcome` decides how each ends), each emitting its own terminal hop. A retry still
     * waiting out its backoff is not stepped: the retry drain starts it once the world clock reaches it.
     * Pure in-memory logic (no server), so this is genuine parity — not a degrade.
     */
    function runPendingJobs() {
        const pending = jobs.filter((job) => job.status === 'queued' && (job.runAfterMs ?? null) === null)
        const now = Date.now()
        commitAttempts(pending.map((job) => runAttempt(job, now, mountedAtMs + clockOffsetMs)))
        pushNotice(tSimulator('noticeJobsRan', { count: pending.length }))
    }

    /**
     * Twin of runDueRetries (../db/jobs.ts): start every retry whose backoff has run out at the given world "now"
     * (queued, `runAfterMs` at or before it), clearing `runAfterMs` and running the attempt as Run pending does. A
     * retry that attempt arms waits for a later drain. Reads current jobs from the render closure (the house pattern
     * here); returns how many it started.
     */
    function runDueRetries(worldNowMs: number): number {
        const due = jobs.filter(
            (job) =>
                job.status === 'queued' &&
                job.runAfterMs !== undefined &&
                job.runAfterMs !== null &&
                job.runAfterMs <= worldNowMs,
        )
        if (due.length === 0) return 0
        // A held world (the Simulator's jobs-held knob) leaves a due retry queued for Run pending, as the server's
        // drain hands it to `fakeJobs.start`, which holds it: its wait is over, so it is an ordinary queued job now.
        if (flags['jobs-held'] ?? false) {
            const ids = new Set(due.map((job) => job.id))
            setJobs((prev) => prev.map((job) => (ids.has(job.id) ? { ...job, runAfterMs: null } : job)))
            return due.length
        }
        const now = Date.now()
        commitAttempts(due.map((job) => runAttempt({ ...job, runAfterMs: null }, now, worldNowMs)))
        return due.length
    }

    /**
     * Twin of runDueSchedules: fire every enabled schedule due at the given world "now" — spawn a
     * digest-email job (completed inline) and land the digest in the Mail store, or a job of any other kind, run as
     * startJob runs one — then advance
     * next_run_at, coalescing missed periods so a big clock jump fires once, never once per skipped
     * week. Reads current schedules from the render closure (the house pattern here); returns how many
     * fired. Genuine parity — schedules are just rows plus pure core.
     */
    function runDueSchedules(worldNowMs: number): number {
        const fired: ScheduleRowLike[] = []
        const advanced = schedules.map((schedule) => {
            const spec = schedule.spec
            // A row with no spec (the server's view of one that does not parse) never fires, as the server turns it off.
            if (!schedule.enabled || spec === null || new Date(schedule.nextRunAt).getTime() > worldNowMs)
                return schedule
            fired.push(schedule)
            let next = computeNextRunAt(spec, new Date(schedule.nextRunAt))
            for (let i = 0; next.getTime() <= worldNowMs && i < 100_000; i++) next = computeNextRunAt(spec, next)
            if (next.getTime() <= worldNowMs) next = computeNextRunAt(spec, new Date(worldNowMs))
            return { ...schedule, nextRunAt: next.toISOString() }
        })
        if (fired.length === 0) return 0
        setSchedules(advanced)

        const iso = new Date(worldNowMs).toISOString()
        const newJobs: DemoJob[] = []
        const newEmails: MailItem[] = []
        const held = flags['jobs-held'] ?? false
        /** The server's `schedule.fired` row: by the scheduler, which kind ran and the job it spawned. */
        const recordFired = (schedule: ScheduleRowLike, jobId: string) =>
            appendAudit(
                {
                    action: 'schedule.fired',
                    subjectType: 'JobSchedule',
                    subjectId: schedule.id,
                    actorUserId: SCHEDULER_AUDIT_ACTOR,
                    detail: { jobKind: schedule.kind, jobId },
                },
                schedule.tenantSlug,
                schedule.orgSlug,
                drainAt(worldNowMs),
            )
        for (const schedule of fired) {
            // Any kind but the framework's digest is a job of its own kind, queued and run as the server's tick
            // starts it (runAttempt: `jobOutcome`, `jobRetry` and `jobNotify` apply), or left queued while jobs are held.
            if (schedule.kind !== 'digest-email') {
                const job: DemoJob = {
                    id: crypto.randomUUID(),
                    kind: schedule.kind,
                    status: 'queued',
                    tenantSlug: schedule.tenantSlug,
                    orgSlug: schedule.orgSlug,
                    createdAt: iso,
                    error: null,
                    requestedBy: null,
                    timeline: [{ status: 'queued', at: iso, message: 'scheduled' }],
                }
                recordFired(schedule, job.id)
                if (held) {
                    newJobs.push(job)
                    continue
                }
                const { ran, retry } = runAttempt(job, worldNowMs + 200, worldNowMs)
                newJobs.push(...(retry ? [retry] : []), ran)
                continue
            }
            const jobId = crypto.randomUUID()
            recordFired(schedule, jobId)
            // The digest's two hops, each emitted as the server's recordJobStatus emits them.
            const digestJob = {
                id: jobId,
                kind: 'digest-email',
                tenantSlug: schedule.tenantSlug,
                orgSlug: schedule.orgSlug,
            }
            emitJobWebhook(digestJob, 'running')
            emitJobWebhook(digestJob, 'completed')
            newJobs.push({
                id: jobId,
                kind: 'digest-email',
                status: 'completed',
                tenantSlug: schedule.tenantSlug,
                orgSlug: schedule.orgSlug,
                createdAt: iso,
                error: null,
                timeline: [
                    { status: 'queued', at: iso, message: 'scheduled' },
                    { status: 'running', at: iso },
                    { status: 'completed', at: iso },
                ],
            })
            const orgName = findOrg(schedule.orgSlug)?.name ?? schedule.orgSlug
            const bodies = digestBodies?.({ tenantSlug: schedule.tenantSlug, orgSlug: schedule.orgSlug }) ?? []
            const recent = bodies.slice(0, DIGEST_RECENT_LIMIT).map(digestSnippet)
            newEmails.push({
                id: `${worldNowMs}-${jobId.slice(0, 8)}`,
                to: digestRecipientEmail(schedule.orgSlug, allPeople),
                subject: tEmail('digestSubject', { org: orgName }),
                at: iso,
                html: buildDigestEmailHtml(
                    {
                        heading: tEmail('digestHeading', { org: orgName }),
                        intro: tEmail('digestIntro', { org: orgName }),
                        countLine: tEmail('digestCount', { count: bodies.length }),
                        recentHeading: tEmail('digestRecentHeading'),
                        emptyLine: tEmail('digestEmpty'),
                        footer: tEmail('digestFooter'),
                    },
                    recent,
                ),
            })
        }
        setJobs((prev) => [...newJobs, ...prev])
        setEmails((prev) => [...newEmails, ...prev])
        return fired.length
    }

    // World-clock controls (twin of the real glue's clock handlers). Advance moves the offset forward
    // then drains due schedules at the new world "now"; run-due drains without moving; reset returns to
    // real time. worldNow is computed directly from the new offset (setState is async).
    function advanceClock(deltaMs: number) {
        const newOffset = clockOffsetMs + deltaMs
        setClockOffsetMs(newOffset)
        const spawned = runDueSchedules(mountedAtMs + newOffset)
        // Then due job retries, as the server's clock route and tick do: advancing past a failed attempt's delay
        // starts its next attempt.
        runDueRetries(mountedAtMs + newOffset)
        // Same tick drains due webhook deliveries — "advance past a retry's backoff and watch it fire"
        // works in the twin too. Silent (the Hooks tab shows the result); the notice stays
        // schedule-focused to match the real glue.
        runDueDeliveries(mountedAtMs + newOffset)
        // And the erasures whose hold has now run out.
        runDuePersonalData(mountedAtMs + newOffset)
        pushNotice(
            spawned > 0 ? tSimulator('noticeScheduleFired', { count: spawned }) : tSimulator('noticeClockAdvanced'),
        )
    }

    function resetClock() {
        setClockOffsetMs(0)
        pushNotice(tSimulator('noticeClockReset'))
    }

    function runDueSchedulesNow() {
        const spawned = runDueSchedules(mountedAtMs + clockOffsetMs)
        runDueRetries(mountedAtMs + clockOffsetMs)
        runDuePersonalData(mountedAtMs + clockOffsetMs)
        pushNotice(spawned > 0 ? tSimulator('noticeScheduleFired', { count: spawned }) : tSimulator('noticeNoDue'))
    }

    // The actor drivers read/write jobs through the stable ref + setter, so these factories never need
    // to change identity — an actor's tick closure can be rebuilt freely without restarting its loop.
    // A completed job's terminal hop reads the CURRENT endpoints and preferences, so the drivers reach it through a
    // ref that every render points at this render's emitters.
    const jobCompletedRef = useRef({ webhook: emitJobWebhook, terminal: emitJobTerminal })
    useEffect(() => {
        jobCompletedRef.current = { webhook: emitJobWebhook, terminal: emitJobTerminal }
    })
    const serviceDriver = useCallback(
        (scope: DemoServiceScope, log: ActorLog) =>
            // The service route (POST /api/service/jobs/[id]/status) emits the webhook and notifies no one.
            createDemoServiceDriver(
                {
                    jobsRef,
                    setJobs,
                    log,
                    onRunning: (job) => jobCompletedRef.current.webhook(job, 'running'),
                    onCompleted: (job) => jobCompletedRef.current.webhook(job),
                },
                scope,
            ),
        [],
    )
    const builderDriver = useCallback(
        (serviceManagedOrgSlugs: readonly string[], log: ActorLog) =>
            createDemoBuilderDriver(
                {
                    jobsRef,
                    setJobs,
                    log,
                    onRunning: (job) => jobCompletedRef.current.webhook(job, 'running'),
                    onCompleted: (job) => jobCompletedRef.current.terminal(job),
                },
                serviceManagedOrgSlugs,
            ),
        [],
    )

    // ── Personal data: erasure and a copy of a person's data ───────────────────────────────────────
    // The twin of the request service (./personal-data-twin.ts has the rules; this is the state and the effects). Time
    // here is the WORLD clock: a hold is counted from it, and an erasure runs when Advance (or Run due) passes its end.

    const everyonePeople = [...people, ...dynamicPeople]
    const worldNowMs = () => mountedAtMs + clockOffsetMs
    const pdActor: PersonalDataActor | null = person ? { person, orgSlug: activeOrgSlug } : null

    function commitTokens(next: readonly DemoToken[]) {
        tokensRef.current = next
        setTokens(next)
    }

    function commitRequests(next: DemoPersonalDataRequest[]) {
        pdRequestsRef.current = next
        setPdRequests(next)
    }

    /** Records what a move says happened: the audit rows, and the notices to the operators, team admins and person. */
    function recordPersonalDataEvents(events: readonly PersonalDataEvent[], nowMs: number) {
        const at = new Date(nowMs).toISOString()
        for (const event of events) {
            const { request } = event
            if (event.type === 'audit') {
                appendAudit(
                    {
                        action: event.verb,
                        subjectType: 'PersonalDataRequest',
                        subjectId: request.id,
                        actorUserId: event.actorId,
                        ...(event.detail && { detail: event.detail }),
                    },
                    request.tenantSlug,
                    request.orgSlug,
                    at,
                )
                continue
            }
            const subject = everyonePeople.find((p) => p.id === request.subjectPersonId)
            if (!subject) continue
            if (event.type === 'hold-notice') {
                for (const to of holdRecipients({
                    policy: personalData.policy,
                    subject,
                    actorId: event.actorId,
                    people: allPeople,
                })) {
                    notifyPerson(to.recipient, to.orgSlug, 'personal-data.erasure-held', {
                        requestId: request.id,
                        email: to.email,
                        holdUntil: request.holdUntil ?? '',
                    })
                }
            } else {
                const member = subject.memberships.some((m) => m.orgSlug === request.orgSlug)
                notifyPerson(
                    subject,
                    member ? request.orgSlug : firstMembership(subject).orgSlug,
                    'personal-data.export-ready',
                    {
                        requestId: request.id,
                        expiresAt: request.expiresAt ?? '',
                    },
                )
            }
        }
    }

    function applyMove(move: PersonalDataMove) {
        commitRequests(move.requests)
        recordPersonalDataEvents(move.events, worldNowMs())
    }

    /** What a move needs of the world, or the refusal a signed-out caller gets. */
    function requireActor(): PersonalDataActor {
        if (!pdActor) throw new PersonalDataRefused('forbidden', 'nobody is signed in')
        return pdActor
    }

    function subjectOf(personId: string) {
        const subject = allPeople.find((p) => p.id === personId)
        if (!subject) throw new PersonalDataRefused('not-found', 'no such person')
        return subject
    }

    /** A person's copy, made from what the world holds about them now. */
    function makeCopy(subject: SeedPerson): Uint8Array {
        return buildDemoArchive({
            sources: {
                person: subject,
                name: displayNames[subject.id] ?? subject.name,
                notifications,
                notifPrefs,
                acceptances,
                agreements,
                audit: auditEntries,
                jobs,
                inbound,
                directory,
                tokens,
            },
            locale,
            nowMs: worldNowMs(),
            t: (key, values) => tRoot(`personalData.${key}`, values),
        })
    }

    /**
     * The run: every held erasure whose hold the world clock has passed erases its person, in one step (the server's
     * `running`, `settling` and `done`, without the minutes between). The person's own rows are deleted, what is kept
     * as evidence keeps a pseudonym, what merely named them an unlinked token, and they are tombstoned: gone from People,
     * the member lists and the sign-in picker. Returns how many ran. Idempotent: the mappers change nothing the second
     * time, and a request of a person already gone is left alone.
     */
    function runDuePersonalData(nowMs: number): number {
        let requests = pdRequestsRef.current
        let ran = 0
        for (const request of dueErasures(requests, nowMs)) {
            const erased = erasedPersonOf(request, allPeople)
            if (!erased) continue
            const erase = erasureOf(erased)
            setNotifications((rows) => erase.notifications(rows, request.id))
            setNotifPrefs(erase.notifPrefs)
            setAcceptances(erase.acceptances)
            setAuditEntries(erase.audit)
            setJobs(erase.jobs)
            setInbound(erase.inbound)
            setInvites(erase.invites)
            setDirectory(erase.directory)
            setDeliveries(erase.deliveries)
            commitTokens(erase.tokens(tokensRef.current))
            requests = erase.requests(requests, request.id)
            appendAudit(
                {
                    action: 'personal-data.erased',
                    subjectType: 'PersonalDataRequest',
                    subjectId: request.id,
                    actorUserId: erasureAuditActor(request),
                },
                request.tenantSlug,
                request.orgSlug,
                new Date(nowMs).toISOString(),
            )
            setErasedPeople((prev) => [...prev, erased])
            continuityMap.current.delete(`person:${erased.personId}`)
            // Their second factor goes with them: the secret and the backup codes are theirs.
            secondFactors.forget(erased.personId)
            onPersonErased?.({
                personId: erased.personId,
                emails: erased.emails,
                pseudonym: erased.pseudonym,
                unlinked: erased.unlinked,
            })
            if (person?.id === erased.personId) {
                // Their session ends with them.
                setPerson(null)
                go('')
            }
            ran += 1
        }
        if (ran > 0) commitRequests(requests)
        return ran
    }

    /** Saves a copy through the browser: a Blob, and an anchor's download. No network, so it works from `file://`. */
    function saveCopy(archive: Uint8Array) {
        const url = URL.createObjectURL(new Blob([archive.slice()], { type: 'application/zip' }))
        const link = document.createElement('a')
        link.href = url
        link.download = `copy-${new Date(worldNowMs()).toISOString().slice(0, 10)}.zip`
        link.click()
        // Long enough for every browser to have started the download from the link.
        setTimeout(() => URL.revokeObjectURL(url), 30_000)
    }

    // Twin of the personal API tokens' routes (./token-twin.ts; ../server-lib/personal-token-handlers.ts): the signed-in
    // person's own tokens, minted in the team they act in. The audit rows are the server's, `personal-token.created` in
    // the active team and `personal-token.revoked` in the token's. Time is the audit's: real time plus the demo's offset.
    const personalTokensTwin: DemoPersonalTokens = {
        nowMs: () => Date.now() + clockOffsetMs,
        list: () => {
            if (!person) return []
            const nowMs = Date.now() + clockOffsetMs
            return listDemoTokens(
                tokens,
                person.id,
                nowMs,
                (slug) => orgNames[slug] ?? organizations.find((o) => o.slug === slug)?.name ?? null,
            )
        },
        /** Makes a token for the signed-in person in their active team and returns its text, which is shown once. */
        mint: (input: { label: string; expiresInDays: number | null }): string => {
            // The server's 404 for a person in no team (nobody signed in is its 401): the section shows its generic error.
            if (!person || !person.memberships.some((m) => m.orgSlug === activeOrgSlug)) throw new Error('failed')
            const minted = mintDemoToken(tokensRef.current, {
                personId: person.id,
                orgSlug: activeOrgSlug,
                label: input.label,
                expiresInDays: input.expiresInDays,
                nowMs: Date.now() + clockOffsetMs,
                seq: tokenSeq.current + 1,
                cap: declaredPersonalTokenCap(),
            })
            tokenSeq.current += 1
            commitTokens(minted.rows)
            logAudit('personal-token.created', 'PersonalToken', minted.row.id, {
                owner: person.id,
                expires: minted.row.expiresAt === null ? 'never' : 'set',
            })
            // The deployment's cap made room (`revoke-least-recently-used`): each revoked token's row, under the person
            // who minted, as the server records it in the mint's own transaction.
            for (const ended of minted.revoked) {
                logAudit('personal-token.revoked', 'PersonalToken', ended.id, { owner: person.id, reason: 'cap' })
            }
            return minted.text
        },
        /** Revokes one of the signed-in person's own tokens; a token that is not theirs, or is revoked already, is one refusal. */
        revoke: (id: string): void => {
            const revoked = person
                ? revokeDemoToken(tokensRef.current, person.id, id, Date.now() + clockOffsetMs)
                : null
            if (!person || !revoked) throw new Error('not-found')
            commitTokens(revoked.rows)
            appendAudit(
                {
                    action: 'personal-token.revoked',
                    subjectType: 'PersonalToken',
                    subjectId: id,
                    actorUserId: person.id,
                    detail: { owner: person.id, reason: 'owner' },
                },
                person.tenantSlug,
                revoked.row.orgSlug,
            )
        },
    }

    // Whether the app keeps storage, as it declares (`params.ports.storage`, through the identity seam's `ports`): the
    // demo offers and makes a copy of a person's data only where the deployment can, as the server's simulated world does.
    const appKeepsStorage = declaredPorts().storage !== 'none'
    const personalDataTwin: DemoPersonalData = {
        isOperator: pdActor ? isOperator(pdActor) : false,
        selfView: pdActor
            ? buildSelfView({
                  actor: pdActor,
                  policy: personalData.policy,
                  requests: pdRequests,
                  nowMs: worldNowMs(),
                  hasStorage: appKeepsStorage,
              })
            : null,
        requestExport: async () => {
            const actor = requireActor()
            applyMove(
                requestExport(pdRequestsRef.current, {
                    actor,
                    subject: actor.person,
                    by: 'self',
                    nowMs: worldNowMs(),
                    policy: personalData.policy,
                    makeArchive: () => makeCopy(actor.person),
                    hasStorage: appKeepsStorage,
                }),
            )
        },
        downloadExport: () => {
            if (!pdActor) return
            const latest = pdRequestsRef.current.find(
                (r) => r.kind === 'export' && r.subjectPersonId === pdActor.person.id,
            )
            if (!latest) return
            try {
                const { archive, events } = downloadCopy(pdRequestsRef.current, {
                    actor: pdActor,
                    requestId: latest.id,
                    nowMs: worldNowMs(),
                })
                recordPersonalDataEvents(events, worldNowMs())
                saveCopy(archive)
            } catch (error) {
                // A copy that has gone (expired) is the server's 404: nothing is saved.
                if (!(error instanceof PersonalDataRefused)) throw error
            }
        },
        requestErase: async (confirmEmail) => {
            const actor = requireActor()
            // The screen checks this too; the twin refuses a mismatch as the route does.
            if (confirmEmail.trim().toLowerCase() !== actor.person.email.trim().toLowerCase()) {
                throw new PersonalDataRefused('conflict', 'the address does not match')
            }
            applyMove(
                requestErasure(pdRequestsRef.current, {
                    actor,
                    subject: actor.person,
                    by: 'self',
                    nowMs: worldNowMs(),
                    policy: personalData.policy,
                }),
            )
        },
        cancelErase: async () => {
            const actor = requireActor()
            const open = pdRequestsRef.current.find(
                (r) =>
                    r.kind === 'erase' &&
                    r.subjectPersonId === actor.person.id &&
                    ['requested', 'held', 'paused'].includes(r.state),
            )
            if (!open) throw new PersonalDataRefused('not-found', 'no open erasure')
            applyMove(cancelErasure(pdRequestsRef.current, { actor, requestId: open.id }))
        },
        operatorRows: pdActor && isOperator(pdActor) ? buildOperatorRows(pdRequests, pdActor.person.tenantSlug) : [],
        findPerson: (email) =>
            pdActor && isOperator(pdActor)
                ? findPersonByEmail(allPeople, pdRequests, pdActor.person.tenantSlug, email)
                : null,
        findAcceptances: (email) =>
            pdActor && isOperator(pdActor) ? findAcceptanceHits(erasedPeople, acceptances, email) : [],
        approve: async (requestId) => {
            applyMove(
                approveErasure(pdRequestsRef.current, {
                    actor: requireActor(),
                    requestId,
                    nowMs: worldNowMs(),
                    policy: personalData.policy,
                }),
            )
        },
        pause: async (requestId, reason: PersonalDataPauseReason) => {
            applyMove(
                pauseErasure(pdRequestsRef.current, { actor: requireActor(), requestId, reason, people: allPeople }),
            )
        },
        resume: async (requestId) => {
            applyMove(resumeErasure(pdRequestsRef.current, { actor: requireActor(), requestId }))
        },
        cancel: async (requestId) => {
            applyMove(cancelErasure(pdRequestsRef.current, { actor: requireActor(), requestId }))
        },
        requestExportFor: async (personId) => {
            const actor = requireActor()
            const subject = subjectOf(personId)
            applyMove(
                requestExport(pdRequestsRef.current, {
                    actor,
                    subject,
                    by: 'operator',
                    nowMs: worldNowMs(),
                    policy: personalData.policy,
                    makeArchive: () => makeCopy(subject),
                    hasStorage: appKeepsStorage,
                }),
            )
        },
        requestEraseFor: async (personId) => {
            const actor = requireActor()
            applyMove(
                requestErasure(pdRequestsRef.current, {
                    actor,
                    subject: subjectOf(personId),
                    by: 'operator',
                    nowMs: worldNowMs(),
                    policy: personalData.policy,
                }),
            )
        },
        heldNotice: (requestId) =>
            pdActor ? buildHeldNotice(pdRequests, { actor: pdActor, requestId, people: allPeople }) : null,
    }

    // ── Inbound mail ──────────────────────────────────────────────────────────────────────────────

    /**
     * Twin of intakeInboundEmail (../inbound-email/intake.ts): the world emails the app. Parse the
     * recipient with the SAME pure core parser, resolve the org from the seed in the tenant the address names
     * (the single-tenant shape only in a world of one tenant, as `resolveInboundOrg` reads it without a fixed tenancy), then dispatch to the
     * registered handler twin, with the team's members in that tenant — an unregistered slug lands an 'unmatched'
     * row, exactly like a missing entry in the real registry. Genuine parity (pure logic), no physics
     * degrade. Audit is written for the RESOLVED org/actor (not the signed-in viewpoint), so inbound
     * mail into a team you're not looking at is still attributed correctly.
     */
    function composeInbound(input: InboundComposeInput) {
        intakeInbound(input)
    }

    /** composeInbound's body: answers what the handler twin created (`subjectId`, when it created
     *  something), or null when no row was filed at all — an address naming no team. */
    function intakeInbound(input: InboundComposeInput): { subjectId?: string } | null {
        const to = formatInboundRecipient({
            tenantSlug: input.tenantSlug,
            orgSlug: input.orgSlug,
            handler: input.handler,
            domain: DEMO_INBOUND_DOMAIN,
        })
        const parsed = parseInboundRecipient(to)
        const tenantSlug = parsed?.tenantSlug ?? (tenants.length === 1 ? tenants[0]!.slug : null)
        const seedOrg = parsed
            ? organizations.find((o) => o.tenantSlug === tenantSlug && o.slug === parsed.orgSlug)
            : null
        if (!parsed || !seedOrg) {
            pushNotice(tSimulator('noticeInboundSent', { status: tSimulator('inboundStatus_unmatched') }))
            return null
        }
        // Who it is from, by the server's rule (`inboundSender`), over the Simulator's verdict: signed by its own domain
        // unless composed as not, as the server's compose route takes it.
        const sender = inboundSender(
            input.from,
            input.senderAuthenticated === false ? null : simulatedSenderVerdict(input.from),
        )
        const bodyText = normalizeInboundBody(input.body)
        // The inbound ROW keeps real time, as the server's inbound_emails.created_at does (the database's own
        // now()); its AUDIT rows take the world clock, through appendAudit's default.
        const at = new Date().toISOString()
        const id = `inbound-${at}-${inbound.length}`

        let status = 'unmatched'
        let handlerClaimed: string | null = null
        let error: string | null = null
        let actor = INBOUND_SYSTEM_ACTOR
        let subjectId: string | undefined
        // The same closed vocabulary the server intake records (@sssb/kit/core/inbound-email).
        let detail: InboundReceivedDetail = { outcome: 'unmatched', cause: 'no-handler' }

        // An own entry only, as in the server intake: `+constructor` names no handler.
        const handler = Object.hasOwn(inboundHandlers, parsed.handler) ? inboundHandlers[parsed.handler] : undefined
        if (!handler) {
            error = `no handler: ${parsed.handler}`
        } else {
            handlerClaimed = parsed.handler
            // A THROW is the third outcome, as in the server intake (@sssb/kit/inbound-email/intake.ts): the
            // row is kept as 'failed' and nothing else stops — a preset replaying this email carries on
            // with no named result, exactly as the server replay does.
            try {
                const result = handler({
                    org: seedOrg,
                    members: allPeople.filter(
                        (p) =>
                            p.tenantSlug === seedOrg.tenantSlug &&
                            p.memberships.some((m) => m.orgSlug === seedOrg.slug),
                    ),
                    fromEmail: sender.fromEmail,
                    claimedFrom: sender.claimedFrom,
                    senderAuthenticated: sender.senderAuthenticated,
                    subject: input.subject,
                    bodyText,
                    recordAudit: (entry) => appendAudit(entry, seedOrg.tenantSlug, seedOrg.slug),
                })
                if (result.status === 'handled') {
                    status = 'handled'
                    actor = result.actorUserId
                    subjectId = result.subjectId
                    detail = { outcome: 'handled' }
                } else {
                    error = result.reason
                    detail = { outcome: 'unmatched', cause: 'declined' }
                }
            } catch (thrown) {
                status = 'failed'
                error = thrown instanceof Error ? thrown.message : String(thrown)
                detail = { outcome: 'failed', cause: 'handler-threw' }
            }
        }

        setInbound((prev) => [
            {
                id,
                toEmail: normalizeEmailAddress(to) || to,
                // The row keeps what the message claims, as the server's does.
                fromEmail: sender.claimedFrom,
                subject: input.subject,
                status,
                handler: handlerClaimed,
                error,
                createdAt: at,
                tenantSlug: seedOrg.tenantSlug,
                orgSlug: seedOrg.slug,
            },
            ...prev,
        ])
        appendAudit(
            {
                action: 'inbound-email.received',
                subjectType: 'InboundEmail',
                subjectId: id,
                actorUserId: actor,
                detail,
            },
            seedOrg.tenantSlug,
            seedOrg.slug,
        )
        pushNotice(
            tSimulator('noticeInboundSent', {
                status: tSimulator(`inboundStatus_${status}` as 'inboundStatus_handled'),
            }),
        )
        return subjectId === undefined ? {} : { subjectId }
    }

    // ── Invites and membership ────────────────────────────────────────────────────────────────────

    /**
     * Twin of `sendOrgInvite` (@sssb/kit/server-lib/invite.ts) — what happens once an invite is allowed: mint
     * it, land its email in the catch-store, audit it, and notify the team's OTHER admins. The inviter and
     * the team are explicit because the demo-preset replay names both; the org screen passes whoever is
     * signed in. Answers false for a team the seed does not have, or for the duplicate the real API
     * refuses with a 409.
     *
     * One known divergence: the server renders the email in the INVITER's locale (the invitee has none
     * yet); this twin renders it in the locale the demo is being viewed in, because the static shell
     * loads one catalog at a time. Same keys, same placeholders — only the language can differ.
     */
    function inviteInto(inviter: SeedPerson, orgSlug: string, email: string, role: string): boolean {
        const target = findOrg(orgSlug)
        // Never fall back to the ambient team: an invite always names the one it is for.
        if (!target) return false
        // The team's name as a rename left it, as the server's invitation reads the team's row.
        const teamName = orgNames[target.slug] ?? target.name
        // The team's own members and invitations, as the server's duplicate check reads them: a person of another team,
        // or one removed from this one, may be invited.
        const taken = [
            ...allPeople.filter((p) => p.memberships.some((m) => m.orgSlug === orgSlug)).map((p) => p.email),
            ...invites.filter((i) => i.orgSlug === orgSlug).map((i) => i.email),
        ]
        if (taken.some((existing) => existing.toLowerCase() === email.toLowerCase())) return false
        // crypto.randomUUID keeps twin ids collision-free (and symmetric with the fake adapter) — a
        // length-based id could be reused after an accept shrinks the list, making a stale email link
        // accept the WRONG invite.
        const id = crypto.randomUUID()
        const html = buildInviteEmailHtml(
            {
                heading: tEmail('inviteHeading', { org: teamName }),
                body: tEmail('inviteBody', { inviter: inviter.name, org: teamName, role }),
                button: tEmail('inviteButton'),
                linkFallback: tEmail('inviteLinkFallback'),
            },
            `#/accept-invite/${id}`,
        )
        setInvites((prev) => [...prev, { id, email, role, orgSlug: target.slug }])
        const mailId = nextMailId()
        setEmails((prev) => [
            {
                id: mailId,
                to: email,
                subject: tEmail('inviteSubject', { org: teamName }),
                html,
                at: new Date().toISOString(),
            },
            ...prev,
        ])
        logEvent('org_invite_sent', { tenant: target.tenantSlug, org: target.slug, role })
        appendAudit(
            {
                action: 'membership.invited',
                subjectType: 'Membership',
                subjectId: id,
                actorUserId: inviter.id,
                detail: { role },
            },
            target.tenantSlug,
            target.slug,
        )
        // Notify the inviting team's OTHER admins (the invitee has no account yet, so they can't hold
        // an in-app row — see the decision log).
        notifyAdminsOf(target.slug, 'org.invited', { email, role, orgName: teamName }, inviter.id)
        pushNotice(tSimulator('noticeNewMail', { email }))
        return true
    }

    /** Twin of POST /api/org/invites: the signed-in person invites into the active team. */
    async function sendInvite({ email, role }: { email: string; role: string }) {
        setInviteError(null)
        // The same allowlist the real invite route enforces. The org screen only offers assignable
        // roles, so no click reaches this — but a tour script or other non-UI caller can pass 'admin'
        // straight in. The error is set before throwing because the org screen swallows the rejection
        // and shows only `inviteError`. (A demo preset's invite never gets here: it is held to the same
        // rule at build time, by the `invite` kind's check in @sssb/kit/core/presets.ts.)
        if (!person || !mayGrantRole(activeMemberRole(), role)) {
            setInviteError(tOrg('inviteFailed'))
            throw new Error('role not assignable')
        }
        if (!person) return
        // The name they saved on their profile, like the rest of the signed-in header.
        if (!inviteInto({ ...person, name }, activeOrgSlug, email, role)) {
            setInviteError(tOrg('inviteDuplicate'))
            throw new Error('duplicate')
        }
    }

    /**
     * The twin of the team handlers' checks (../server-lib/team-handlers.ts, safeinsights/sssb#123): the signed-in person
     * manages the active team, the target is someone else of a rank they may act on, and a role they may grant. A
     * refusal is said in `teamError` before it throws, as the screen swallows the rejection.
     */
    function refuseTeamAction(targetId: string, targetRole: string, grant?: string): Role {
        const actorRole = activeMemberRole()
        const allowed =
            person !== null &&
            targetId !== person.id &&
            canManageOrg(actorRole) &&
            isRole(targetRole) &&
            mayManageMemberWithRole(actorRole, targetRole) &&
            (grant === undefined || mayGrantRole(actorRole, grant))
        if (!allowed) {
            setTeamError(tOrg('actionFailed'))
            throw new Error('not allowed')
        }
        return actorRole
    }

    /**
     * The signed-in person's role in the active team, read from the world's people as the overlay leaves them, or
     * `none` when they are no member of it: never `roleInOrg`'s fallback to another team's role.
     */
    function activeMemberRole(): Role {
        const self = person ? allPeople.find((p) => p.id === person.id) : undefined
        return self?.memberships.find((m) => m.orgSlug === activeOrgSlug)?.role ?? 'none'
    }

    /** The active team's members, as the overlay leaves them. */
    function activeTeamMembers(): SeedPerson[] {
        return allPeople.filter((p) => p.memberships.some((m) => m.orgSlug === activeOrgSlug))
    }

    /** Twin of the configured port's last-admin guard: taking the admin role from the team's last admin is refused. */
    function refuseLastAdmin(target: SeedPerson): void {
        if (roleInOrg(target, activeOrgSlug) !== 'admin') return
        if (activeTeamMembers().some((p) => p.id !== target.id && roleInOrg(p, activeOrgSlug) === 'admin')) return
        setTeamError(tOrg('lastAdmin'))
        throw new Error('last-admin')
    }

    /** Twin of PUT /api/org/members/[id]. */
    async function changeMemberRole(memberId: string, role: string) {
        setTeamError(null)
        const target = activeTeamMembers().find((p) => p.id === memberId)
        if (!target) {
            setTeamError(tOrg('actionFailed'))
            throw new Error('not found')
        }
        const from = roleInOrg(target, activeOrgSlug)
        refuseTeamAction(memberId, from, role)
        if (role !== 'admin') refuseLastAdmin(target)
        const to = role as PersonRole
        setTeam((prev) => ({
            ...prev,
            roles: { ...prev.roles, [memberId]: { ...(prev.roles[memberId] ?? {}), [activeOrgSlug]: to } },
        }))
        logAudit('membership.role-changed', 'Membership', memberId, { from, to })
    }

    /** Twin of DELETE /api/org/members/[id]. */
    async function removeMember(memberId: string) {
        setTeamError(null)
        const target = activeTeamMembers().find((p) => p.id === memberId)
        if (!target) {
            setTeamError(tOrg('actionFailed'))
            throw new Error('not found')
        }
        const role = roleInOrg(target, activeOrgSlug)
        refuseTeamAction(memberId, role)
        refuseLastAdmin(target)
        setTeam((prev) => ({
            ...prev,
            removed: { ...prev.removed, [memberId]: [...(prev.removed[memberId] ?? []), activeOrgSlug] },
        }))
        logAudit('membership.removed', 'Membership', memberId, { role })
        // As the server's `removeMemberDELETE` does: the person's live tokens in the team end, one audit row each under
        // the manager who removed them.
        const ended = revokeDemoTokensInTeam(
            tokensRef.current,
            memberId,
            activeOrgSlug,
            'member-removed',
            Date.now() + clockOffsetMs,
        )
        commitTokens(ended.rows)
        for (const token of ended.revoked) {
            logAudit('personal-token.revoked', 'PersonalToken', token.id, { owner: memberId, reason: 'member-removed' })
        }
    }

    /** Twin of DELETE /api/org/invites/[id]. */
    async function revokeInvite(inviteId: string) {
        setTeamError(null)
        const invite = invites.find((i) => i.id === inviteId && i.orgSlug === activeOrgSlug)
        if (!invite) {
            setTeamError(tOrg('actionFailed'))
            throw new Error('not found')
        }
        refuseTeamAction(inviteId, invite.role)
        setInvites((prev) => prev.filter((i) => i.id !== inviteId))
        logAudit('membership.invite-revoked', 'Membership', inviteId, { role: invite.role })
    }

    /** Twin of PUT /api/org: the team's managers rename it (the `Org` update rule). */
    async function renameTeam(raw: string) {
        setRenameError(null)
        const name = raw.trim()
        if (!person || !canManageOrg(activeMemberRole())) {
            setRenameError(tOrg('actionFailed'))
            throw new Error('not allowed')
        }
        if (name === '' || [...name].length > 80 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)) {
            setRenameError(tOrg('renameInvalid'))
            throw new Error('invalid-name')
        }
        setOrgNames((prev) => ({ ...prev, [activeOrgSlug]: name }))
        logAudit('org.renamed', 'Org', activeOrgSlug)
    }

    /** Twin of the accept-invite route: mint the person, consume the invite, sign them in, and record
     *  clickwrap-on-join acceptance of the tenant's current agreements so they aren't immediately gated. */
    function acceptInvite(inviteId: string, acceptedName: string) {
        const invite = invites.find((i) => i.id === inviteId)
        if (!invite) return
        const joinTenant = findOrg(invite.orgSlug)?.tenantSlug ?? ''
        // An existing person of the tenant with the invited address gains the membership (the fake's `acceptInvite`), as
        // Clerk adds it to the account: never a second person of one address.
        const own = [...people, ...dynamicPeople].find(
            (p) =>
                !erasedIds.has(p.id) &&
                p.tenantSlug === joinTenant &&
                p.email.toLowerCase() === invite.email.toLowerCase(),
        )
        if (own) {
            const role = invite.role as PersonRole
            const ownsTeam = own.memberships.some((m) => m.orgSlug === invite.orgSlug)
            // The overlay as it will be, computed once: the signed-in person is set from it, never from this render's
            // `team`, which still lacks the membership just re-joined (and may still hold its removal).
            const next: DemoTeamOverlay = {
                removed: {
                    ...team.removed,
                    [own.id]: (team.removed[own.id] ?? []).filter((s) => s !== invite.orgSlug),
                },
                // The role the invitation offers, never one a change left on a membership since removed (the fake drops it
                // the same): a membership of their own record by the override, an added one by its own role.
                roles: {
                    ...team.roles,
                    [own.id]: ownsTeam
                        ? { ...(team.roles[own.id] ?? {}), [invite.orgSlug]: role }
                        : Object.fromEntries(
                              Object.entries(team.roles[own.id] ?? {}).filter(([slug]) => slug !== invite.orgSlug),
                          ),
                },
                added: {
                    ...team.added,
                    [own.id]: [
                        ...(team.added[own.id] ?? []).filter((m) => m.orgSlug !== invite.orgSlug),
                        { orgSlug: invite.orgSlug, role },
                    ],
                },
            }
            setTeam(next)
            setInvites((prev) => prev.filter((i) => i.id !== invite.id))
            setInvitedViewpoint(null)
            secondFactors.endSession(own.id)
            setPerson(withTeamOverlay(own, next))
            setActiveOrgSlug(invite.orgSlug)
            // The clickwrap on join, as the server's accept route records it for an existing account too.
            recordJoinAcceptances(own.id, joinTenant)
            // As the new-person path does: the accept route is used up, so the screen leaves it.
            go('dashboard')
            return
        }
        const newPerson: SeedPerson = {
            id: `person-invited-${invite.id.slice(0, 8)}`,
            name: acceptedName,
            email: invite.email,
            locale: 'en',
            tenantSlug: joinTenant,
            memberships: [{ orgSlug: invite.orgSlug, role: invite.role as PersonRole }],
            // The role says it, as a Clerk invitation writes only the role: a person-level flag would outlive a promotion.
            restricted: false,
        }
        setDynamicPeople((prev) => [...prev, newPerson])
        setInvites((prev) => prev.filter((i) => i.id !== invite.id))
        setInvitedViewpoint(null)
        // Accepting is their sign-in: it starts their session's reverification window.
        secondFactors.endSession(newPerson.id)
        setPerson(newPerson)
        setActiveOrgSlug(invite.orgSlug)
        recordJoinAcceptances(newPerson.id, joinTenant)
        go('dashboard')
    }

    /** Twin of `recordJoinAcceptances` (../server-lib/accept-invite.ts): joining accepts the tenant's current agreements. */
    function recordJoinAcceptances(userId: string, tenantSlug: string) {
        setAcceptances((prev) => [
            ...prev,
            ...agreements
                .filter((a) => a.tenantSlug === tenantSlug)
                .map((a) => ({
                    agreementId: a.id,
                    userId,
                    version: a.version,
                    acceptedAt: new Date().toISOString(),
                })),
        ])
    }

    function completeSignIn(picked: SeedPerson, returnTo: string | undefined) {
        setPerson(picked)
        setInvitedViewpoint(null)
        setActiveOrgSlug(firstMembership(picked).orgSlug)
        go(returnTo ?? 'dashboard')
    }

    /** The sign-in's first step: a person with an authenticator app is not signed in but asked for a code, and one without is signed in. */
    function signIn(personId: string, returnTo?: string): void | PickerChallenge {
        const picked = allPeople.find((p) => p.id === personId)
        if (!picked) return
        // A new sign-in is a new session: it has passed no second factor until this one's code is taken.
        secondFactors.endSession(personId)
        const challenge = secondFactors.signInChallenge(personId)
        if (challenge) return { secondFactor: challenge.factors.map((kind) => ({ kind })) }
        completeSignIn(picked, returnTo)
    }

    /** The second step: signs the person in only for a person who was asked for one, and only when the code is taken. */
    async function verifySignIn(
        personId: string,
        kind: SecondFactorKind,
        code: string,
        returnTo?: string,
    ): Promise<PickerVerifyResult> {
        const picked = allPeople.find((p) => p.id === personId)
        if (!picked || !secondFactors.signInChallenge(personId)) return false
        if (kind !== 'authenticator' && kind !== 'backup') return false
        const result = secondFactors.verifySignIn(personId, kind, code)
        if (result === 'too-many-attempts') return 'too-many-attempts'
        if (result !== 'ok') return false
        completeSignIn(picked, returnTo)
        return true
    }

    function signOut() {
        if (person) secondFactors.endSession(person.id)
        if (person) setLastSignedOut(person.id)
        setPerson(null)
        setInvitedViewpoint(null)
        go('')
    }

    function saveProfile(values: { name: string }) {
        if (!person) return
        setDisplayNames((names) => ({ ...names, [person.id]: values.name }))
    }

    // ── The Simulator people, viewpoint and mail scoping ────────────────────────────────────────────

    // Keep the continuity map current on every route or org change for whoever's signed in.
    // A ref mutation, not state — this deliberately doesn't trigger a re-render.
    useEffect(() => {
        if (!person) return
        const key = `person:${person.id}`
        // The welcome route and the sign-in route both show the welcome screen to a signed-in person. A visit to one is
        // not a page to come back to: the page they were on stays remembered (the team still follows), and a person
        // who was never on a page comes back to the dashboard (safeinsights/sssb#662).
        const onWelcome = ['', 'signin'].includes(route.split('?')[0] ?? '')
        const kept = onWelcome ? continuityMap.current.get(key)?.route : undefined
        continuityMap.current.set(key, { route: kept ?? (onWelcome ? 'dashboard' : route), org: activeOrgSlug })
    }, [route, activeOrgSlug, person])

    const path = route.split('?')[0]
    useEffect(() => {
        // Mirrors the real app's PageViewTracker beacon (fire on every route change); the static
        // shell has no server to send it to, so it goes straight into the in-memory event log.
        // Deliberately keyed on `route` only — an org switch alone shouldn't log a page_view.
        // The path alone, as the server's tracker sends it and is keyed: a query holds search words and ids.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        logEvent('page_view', { tenant: tenant.slug, path: path || 'welcome' })
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [path])

    const peopleRows: Person[] = [
        ...allPeople.map((p) => {
            const key = `person:${p.id}`
            const seenAt = mailSeenAt[key]
            return {
                key,
                name: p.name,
                email: p.email,
                role: p.memberships[0]?.role ?? '',
                orgs: p.memberships,
                tenantSlug: p.tenantSlug,
                status: 'active' as const,
                hasAccount: true as const,
                unreadMail: emails.filter((email) => email.to === p.email && (!seenAt || email.at > seenAt)).length,
                authenticator: secondFactors.state(p.id).factors.includes('authenticator'),
                lastSeen: directory
                    .filter((row) => row.personId === p.id)
                    .map((row) => ({ orgSlug: row.orgSlug, at: row.lastSeenAt }))
                    .sort((a, b) => a.orgSlug.localeCompare(b.orgSlug)),
            }
        }),
        ...invites.map((invite) => {
            const key = `invited:${invite.id}`
            const seenAt = mailSeenAt[key]
            return {
                key,
                name: null,
                email: invite.email,
                role: invite.role,
                orgs: [{ orgSlug: invite.orgSlug, role: invite.role }],
                tenantSlug: findOrg(invite.orgSlug)?.tenantSlug ?? '',
                status: 'invited' as const,
                hasAccount: false as const,
                unreadMail: emails.filter((email) => email.to === invite.email && (!seenAt || email.at > seenAt))
                    .length,
            }
        }),
    ]
    const viewpoint = person ? `person:${person.id}` : invitedViewpoint
    // Mirrors the server host's derivation (../components/simulator/simulator-host.tsx): resolve the viewpoint's email
    // from the same people list the People tab renders, rather than re-deriving it a second way.
    const personEmail = peopleRows.find((p) => p.key === viewpoint)?.email ?? null
    const scopedEmails =
        mailScope === 'all' || !personEmail ? emails : emails.filter((email) => email.to === personEmail)

    function selectPerson(key: string) {
        if (key.startsWith('invited:')) {
            const inviteId = key.replace(/^invited:/, '')
            if (!invites.some((invite) => invite.id === inviteId)) return
            // Mirrors POST /api/simulator/viewpoint's invited: branch: a viewpoint change, not a
            // sign-in — the main pane goes to the signed-out welcome screen, the panel follows.
            setPerson(null)
            setInvitedViewpoint(key)
            go('')
            return
        }
        const personId = key.replace(/^person:/, '')
        const target = allPeople.find((p) => p.id === personId)
        if (!target) return
        const remembered = continuityMap.current.get(key)
        setPerson(target)
        // The Simulator's control stands in for a sign-in with the code, for a person who has a factor to give one with.
        secondFactors.standIn(target.id)
        setInvitedViewpoint(null)
        // A team they were removed from since is not theirs to return to (the fake's `resolveMembership` falls back the same).
        const rememberedOrg =
            remembered && target.memberships.some((m) => m.orgSlug === remembered.org) ? remembered.org : undefined
        setActiveOrgSlug(rememberedOrg ?? firstMembership(target).orgSlug)
        go(remembered?.route ?? 'dashboard')
    }

    function markMailSeen() {
        if (!viewpoint) return
        // World time, never behind real time: a digest the clock's Advance made is dated ahead, and an email stamped
        // with real now must still count as seen after the clock is reset.
        const seenAt = new Date(Date.now() + Math.max(0, clockOffsetMs)).toISOString()
        setMailSeenAt((prev) => ({ ...prev, [viewpoint]: seenAt }))
    }

    function openMailLink(href: string) {
        // Mirrors the real glue's policy, translated to the shell's hash router — and like the
        // real glue, a link this shell won't follow gets a notice instead of a silent nothing.
        if (href.startsWith('#')) {
            go(href.replace(/^#\/?/, ''))
            return
        }
        pushNotice(tSimulator('noticeLinkUnusable', { href }))
    }

    function copyMailLink(href: string) {
        void navigator.clipboard
            .writeText(href)
            .then(() => pushNotice(tSimulator('noticeLinkCopied')))
            .catch(() => pushNotice(tSimulator('noticeLinkCopyFailed')))
    }

    function clearMail() {
        setEmails([])
        pushNotice(tSimulator('noticeMailCleared'))
    }

    /**
     * Twin of the real Snapshots reset (ADR-0006): the shell has no `.data/` filesystem to wipe, so
     * "reset the world" just means setting every piece of in-memory state back to its initial value and
     * navigating to the welcome route — no save/restore here, there's no server to snapshot against
     * (SnapshotsApp hides that half of the UI when `snapshots` is undefined). The composition root's own rows
     * go back through `onReset`, since this world can't see them. When that answers a promise, so does this, settled
     * once the app's rows are back (a rejection too: the app reports its own), so a caller that awaits it starts from
     * the whole world; otherwise it answers nothing, as it always did, and the reset is done when it returns.
     */
    function resetWorld(): void | Promise<void> {
        return resetAll() ?? undefined
    }

    /** The reset itself: the app's own reset still under way, when its `onReset` answered a promise, else `null`. */
    function resetAll(): Promise<void> | null {
        setPerson(null)
        setLastSignedOut(null)
        secondFactors.reset()
        setActiveOrgSlug(DEFAULT_ACTIVE_ORG)
        setDisplayNames({})
        // Back to the SEEDED outbox, not an empty one — reset restores the world the app described.
        setEmails(seededMail(options.initialMail))
        setInvites([])
        setDynamicPeople([])
        setTeam(EMPTY_TEAM)
        setOrgNames({})
        setTeamError(null)
        setRenameError(null)
        setInvitedViewpoint(null)
        setEvents([])
        setAuditEntries([])
        setFlags(INITIAL_FLAGS)
        setActorHolds({})
        setJobs([])
        setInbound([])
        setEndpoints([])
        setDeliveries([])
        setFailingEndpoints(new Set())
        setNewWebhookSecret(null)
        setNotifications([])
        setSmsMessages([])
        setNotifPrefs({})
        // The clock goes back to its mount time below, so the schedules are reseeded from there: from real now, a
        // boundary between mount and reset would be skipped by the next Advance.
        setSchedules(makeSeedSchedules(new Date(mountedAtMs), teamSchedules))
        setAgreements(makeSeedAgreements())
        setAcceptances(makeSeedAcceptances())
        commitRequests([])
        setErasedPeople([])
        setDirectory([])
        commitTokens([])
        tokenSeq.current = 0
        setClockOffsetMs(0)
        setMailScope('person')
        setMailSeenAt({})
        continuityMap.current.clear()
        // A reset abandons any preset replay still in flight, and settles whoever was waiting on it with
        // false: that world was never finished, so a tour must not start in it as if it had been.
        setReplay(null)
        replayDone.current?.(false)
        replayDone.current = null
        presetRefs.current.clear()
        const appReset = onReset?.()
        setNotices([])
        go('')
        pushNotice(tSimulator('noticeWorldReset'))
        // Any thenable, not only this realm's Promise: an app's world may come from another (an iframe's, a worker's).
        return typeof (appReset as PromiseLike<void> | undefined)?.then === 'function'
            ? Promise.resolve(appReset).then(noop, noop)
            : null
    }

    /**
     * Twin of the server's demo-preset replay (@sssb/kit/server-lib/demo-presets.ts): reset to the seed, then
     * replay the preset's operations through each kind's STATIC half — SSSB's below (the invite core,
     * compose-inbound and so the app's inbound handler twins, the flag store), or the app's from
     * `DemoWorldOptions.presetOperations` — and finally sit down as the preset's viewpoint. The preset is
     * its `extends` chain flattened (`expandPreset`), base first. Resolves true once the world is ready;
     * false for an id no preset has (or one whose chain is broken), or when the replay is abandoned (a
     * reset mid-replay) or reaches a step this world cannot perform.
     *
     * The steps run ONE PER RENDER, from the effect below, rather than in a loop here. Every twin reads
     * the world through this render's closure (the duplicate check reads `invites`, the inbound twin
     * reads the member list, an app twin reads its own rows), so a loop would replay every step against
     * the world as it stood BEFORE the reset. Draining a queue across commits gives each step the world
     * its predecessors left, which is what the server gets for free by writing to disk between steps.
     */
    function applyPreset(id: string): Promise<boolean> {
        const registered = presets.find((candidate) => candidate.id === id)
        const expanded = expandPreset(id, presets)
        if (!registered || !expanded) return Promise.resolve(false)
        // Also clears the named results (presetRefs): a name means a step of THIS replay, never the last.
        const appResetting = resetAll()
        const steps: ReplayStep[] = expanded.operations.map((operation) => ({ step: 'operation', operation }))
        if (expanded.viewpoint !== undefined) steps.push({ step: 'viewpoint', personId: expanded.viewpoint })
        // The notice names the preset that was asked for, not a base it happened to build on.
        steps.push({ step: 'loaded', title: tRoot(registered.titleKey) })
        return new Promise((resolve) => {
            replayDone.current = resolve
            // The replay starts from the app's rows as well as the kit's, so it waits for the app's reset, unless a reset
            // or another load came meanwhile, which settled this one (false) and took the replay over.
            if (appResetting === null) setReplay(steps)
            else
                void appResetting.then(() => {
                    if (replayDone.current === resolve) setReplay(steps)
                })
        })
    }

    /** SSSB's static halves — the twins of @sssb/kit/server-lib/preset-operations.ts. Rebuilt every render on
     *  purpose: each reads the world through this render's closure (see applyPreset). */
    const frameworkPresetOperationHalves = {
        invite: ((args) => {
            const inviter = allPeople.find((p) => p.id === args.by)
            return inviter !== undefined && inviteInto(inviter, args.org, args.email, args.role) ? {} : false
        }) satisfies StaticPresetOperationHandler<InviteArgs>,
        inbound: ((args) => {
            const org = findOrg(args.org)
            if (!org) return false
            const filed = intakeInbound({
                from: args.from,
                tenantSlug: org.tenantSlug,
                orgSlug: args.org,
                handler: args.handler,
                subject: args.subject,
                body: args.body,
            })
            // The row the handler twin opened, if it opened one — a declined email names nothing.
            return filed ? { ref: filed.subjectId } : false
        }) satisfies StaticPresetOperationHandler<InboundArgs>,
        flag: ((args) => {
            if (!Object.hasOwn(INITIAL_FLAGS, args.flag)) return false
            setFlags((prev) => ({ ...prev, [args.flag]: args.enabled }))
            return {}
        }) satisfies StaticPresetOperationHandler<FlagArgs>,
        // Like the server half, no registry check: the world has no actor list to ask, and the seam
        // gate has already held every registered preset to the app's registered actors.
        'actor.hold': ((args) => {
            setActorHolds((prev) => ({ ...prev, [args.actor]: args.held }))
            return {}
        }) satisfies StaticPresetOperationHandler<ActorHoldArgs>,
    }

    /**
     * The ONE static dispatcher, twin of the server's `performPresetOperation`: SSSB's halves composed
     * with the app's (an app entry with SSSB's kind name replaces SSSB's), the step's arguments (all but
     * `op` and `as`), then `as` bound to what it created. False for a kind with no static half, a half
     * that cannot perform the step (or throws — an unresolved name does), and an `as` on a step that
     * created nothing.
     */
    function performPresetOperation(operation: PresetOperation): boolean {
        const halves: Record<string, StaticPresetOperationHandler> = {
            ...frameworkPresetOperationHalves,
            ...appPresetOperationHalves,
        }
        const { op, as, ...args } = operation
        const half = Object.hasOwn(halves, op) ? halves[op] : undefined
        if (!half) return false
        const context: StaticPresetOperationContext = {
            refs: {
                resolve(name) {
                    const bound = presetRefs.current.get(name)
                    if (bound === undefined) throw new Error(`no earlier operation is named "${name}"`)
                    return bound
                },
            },
            findPerson: (personId) => allPeople.find((p) => p.id === personId),
            recordAudit: (entry, scope) => appendAudit(entry, scope.tenantSlug, scope.orgSlug),
            notifyMemberOf,
            framework: frameworkPresetOperationHalves,
        }
        let result: { ref?: string | undefined } | false
        try {
            result = half(args, context)
        } catch {
            return false
        }
        if (result === false) return false
        if (as === undefined) return true
        if (result.ref === undefined) return false
        presetRefs.current.set(as, result.ref)
        return true
    }

    /** Runs one replay step; false when the world cannot perform it — the twin of the server replay
     *  throwing. Only a preset that bypassed the conformance gate can get here. */
    function performReplayStep(step: ReplayStep): boolean {
        switch (step.step) {
            case 'operation':
                return performPresetOperation(step.operation)
            case 'viewpoint':
                if (!allPeople.some((p) => p.id === step.personId)) return false
                selectPerson(`person:${step.personId}`)
                return true
            case 'loaded':
                // The steps' own notices (new mail, inbound filed…) would bury the one that matters.
                setNotices([])
                pushNotice(tSimulator('noticePresetLoaded', { name: step.title }))
                return true
        }
    }

    useEffect(() => {
        if (!replay) return
        // One step per commit (see applyPreset), run off a zero-delay timer: each step's own state updates
        // commit before the next one runs, and the cleanup means an abandoned queue (a reset mid-replay)
        // never fires a stale step. The step reads the world through the render that queued it, so a commit
        // landing between that render and the timer (an actor's tick) is one commit ahead of what the step
        // READS; its writes are functional updates and stay safe. No actor today creates anything a step
        // reads (an invite, a ticket) — if one ever does, hold the actors during a replay.
        const id = setTimeout(() => {
            const [step, ...rest] = replay
            const performed = step === undefined || performReplayStep(step)
            // A step the world cannot perform abandons the rest, like the server replay's throw — and SAYS
            // so: the world underneath is reset-plus-partial, which must not pass for the preset. The name
            // comes from the queue's own closing step.
            const done = !performed || rest.length === 0
            if (!performed) {
                const title = rest.find((pending) => pending.step === 'loaded')
                pushNotice(tSimulator('noticePresetFailed', { name: title?.step === 'loaded' ? title.title : '' }))
            }
            setReplay(done ? null : rest)
            if (done) {
                replayDone.current?.(performed)
                replayDone.current = null
            }
        }, 0)
        return () => clearTimeout(id)
        // Keyed on the queue alone: the step functions are re-created every render by design.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [replay])

    return {
        route,
        person,
        activeOrgSlug,
        setActiveOrgSlug,
        tenant,
        org,
        name,
        allPeople,
        // Orgs this person belongs to (drives the OrgSwitcher) — orgs never span tenants, so this
        // never crosses the person's own ambient site.
        orgsForActivePerson: person
            ? organizations
                  .filter((o) => person.memberships.some((m) => m.orgSlug === o.slug))
                  .map((o) => ({ ...o, name: orgNames[o.slug] ?? o.name }))
            : [],
        roleInOrg,
        signIn,
        verifySignIn,
        pendingSecondFactor,
        secondFactorState: person ? secondFactors.state(person.id) : NO_SECOND_FACTOR,
        // The twin of the server's step-up (`requireRecentSecondFactor`): whether a sensitive action now asks for a
        // second factor, read as it is called, and whether this person has nothing to prove one with.
        stepUpNeeded: (maxAgeMinutes: number): { enrol: boolean } | null => {
            if (person === null || !demoRequiresSecondFactor(requiredSecondFactor, person, staffOrgSlug)) return null
            const passedAt = secondFactors.passedAt(person.id)
            const provable = secondFactors.state(person.id).factors.includes('authenticator')
            if (provable && passedAt !== null && Date.now() - passedAt < (maxAgeMinutes + 1) * 60_000) return null
            return { enrol: !provable }
        },
        secondFactorClient,
        authenticatorCode,
        demoFillSources,
        signOut,
        signedOutPerson: person === null ? (allPeople.find((p) => p.id === lastSignedOut) ?? null) : null,
        awaitsCode: (personId: string) => secondFactors.signInChallenge(personId) !== null,
        saveProfile,

        blockingAgreement,
        advisoryAgreements,
        acceptAgreement,

        logEvent,
        logAudit,
        pushNotice,

        enqueueWebhook,
        notifyAdminsOf,
        notifyMemberOf,

        jobs,
        jobCounts: {
            queued: jobs.filter((job) => job.status === 'queued').length,
            running: jobs.filter((job) => job.status === 'running').length,
            completed: jobs.filter((job) => job.status === 'completed').length,
        },
        startJob,
        serviceDriver,
        builderDriver,

        invites,
        inviteError,
        sendInvite,
        acceptInvite,
        teamError,
        renameError,
        changeMemberRole,
        removeMember,
        revokeInvite,
        renameTeam,
        /** A team's name as a rename left it, else the seed's. */
        orgName: (slug: string) => orgNames[slug] ?? findOrg(slug)?.name ?? slug,

        notifications,
        notifPrefs,
        markNotificationsRead: (ids?: readonly string[]) =>
            setNotifications((prev) =>
                prev.map((n) =>
                    n.recipientPersonId === person?.id && n.readAt === null && (ids === undefined || ids.includes(n.id))
                        ? { ...n, readAt: new Date().toISOString() }
                        : n,
                ),
            ),
        toggleNotifPref: (kind, channel, enabled) => {
            // As the server's route refuses one: nobody may turn such a kind off, so no row is kept for it.
            if (isMandatoryNotificationKind(kind)) return
            const key = `${person?.id ?? ''}:${activeOrgSlug}`
            setNotifPrefs((prev) => {
                const rows = (prev[key] ?? []).filter((r) => !(r.kind === kind && r.channel === channel))
                return { ...prev, [key]: [...rows, { kind, channel, enabled }] }
            })
        },

        endpoints,
        newWebhookSecret,
        dismissNewWebhookSecret: () => setNewWebhookSecret(null),
        createEndpoint: ({ url, eventKinds }) => {
            // Refused where the server's route answers 400, with the same codes: the URL as the server judges it before
            // DNS (`@sssb/kit/core/webhook-url`; the demo has no resolver, so a name is accepted, as a simulated server
            // accepts it), then the kinds, a non-empty set of registered ones.
            const refused = webhookUrlRefusal(url)
            if (refused) throw new DemoWebhookEndpointRefused(refused)
            if (eventKinds.length === 0 || !eventKinds.every(isWebhookEventKind)) {
                throw new DemoWebhookEndpointRefused('invalid-event-kinds')
            }
            const id = crypto.randomUUID()
            const secret = makeWebhookSecret()
            setEndpoints((prev) => [
                { id, tenantSlug: tenant.slug, orgSlug: activeOrgSlug, url, secret, eventKinds, enabled: true },
                ...prev,
            ])
            setNewWebhookSecret(secret)
            logAudit('webhook-endpoint.created', 'WebhookEndpoint', id)
        },
        toggleEndpoint: (id, enabled) => {
            setEndpoints((prev) => prev.map((e) => (e.id === id ? { ...e, enabled } : e)))
            logAudit(enabled ? 'webhook-endpoint.enabled' : 'webhook-endpoint.disabled', 'WebhookEndpoint', id)
        },
        deleteEndpoint: (id) => {
            setEndpoints((prev) => prev.filter((e) => e.id !== id))
            // Deliveries cascade with their endpoint (migration 0010's ON DELETE CASCADE).
            setDeliveries((prev) => prev.filter((d) => d.endpointId !== id))
            logAudit('webhook-endpoint.deleted', 'WebhookEndpoint', id)
        },

        agreements,
        acceptances,
        bumpAgreement,

        notices,
        people: peopleRows,
        viewpoint,
        personEmail,
        selectPerson,
        mail: {
            scoped: scopedEmails,
            all: emails,
            scope: personEmail ? mailScope : 'all',
            setScope: setMailScope,
            allCount: emails.length,
            seenAt: viewpoint ? (mailSeenAt[viewpoint] ?? null) : null,
            markSeen: markMailSeen,
            openLink: openMailLink,
            copyLink: copyMailLink,
            clear: clearMail,
        },
        inbound,
        inboundDomain: DEMO_INBOUND_DOMAIN,
        inboundOrgs: organizations.map((o) => ({ slug: o.slug, name: o.name, tenantSlug: o.tenantSlug })),
        inboundHandlerSlugs: Object.keys(inboundHandlers),
        composeInbound,
        smsMessages,
        events,
        auditEntries,
        directory,
        tokens,
        schedules,
        jobsHeld: flags['jobs-held'] ?? false,
        runPendingJobs,
        clock: {
            offsetMs: clockOffsetMs,
            worldNowIso: new Date(mountedAtMs + clockOffsetMs).toISOString(),
            advance: advanceClock,
            reset: resetClock,
            runDue: runDueSchedulesNow,
        },
        deliveries,
        failingEndpointIds: [...failingEndpoints],
        toggleEndpointFailure: (endpointId, failing) => {
            setFailingEndpoints((prev) => {
                const next = new Set(prev)
                if (failing) next.add(endpointId)
                else next.delete(endpointId)
                return next
            })
            pushNotice(failing ? tSimulator('noticeHookFailOn') : tSimulator('noticeHookFailOff'))
        },
        runDueDeliveriesNow: () => {
            const delivered = runDueDeliveries(mountedAtMs + clockOffsetMs)
            pushNotice(tSimulator('noticeHooksDelivered', { count: delivered }))
        },
        actorHolds,
        featureFlags: Object.keys(INITIAL_FLAGS).map((flag) => ({ flag, enabled: flags[flag] ?? false })),
        setFeatureFlag: (flag, enabled) => setFlags((prev) => ({ ...prev, [flag]: enabled })),
        demoBannerOn: flags['demo-banner'] ?? false,
        resetWorld,
        applyPreset,
        personalData: personalDataTwin,
        personalTokens: personalTokensTwin,
    }
}
