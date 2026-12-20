import { findOrg } from '@sssb/app-config/seed'
import { simulatedPassword } from '../core/simulated-identity'
import { authSettings } from '../adapters/auth-tenancy'
import { refuseNonLocalDevHost } from '../adapters/dev-host'
import { addressedOrigin, publicOrigin } from '../adapters/edge-headers'
import { auth, db, isDemoMode, isSimulated, jobs } from '../adapters/index'
import { bumpWorldAgreement, listWorldAgreements } from '../adapters/fake/agreements'
import { KNOWN_FLAGS, listCapturedEvents, readFlags, setFlag } from '../adapters/fake/analytics'
import { listWorldAuditEvents } from '../adapters/fake/audit'
import { findInvite, listAllPeople, readInvites } from '../adapters/fake/auth'
import { advanceClockMs, readClockOffsetMs, resetClock, worldNow } from '../adapters/fake/clock'
import { type CaughtEmail, clearCaughtEmails, listCaughtEmails } from '../adapters/fake/email'
import { JOBS_HELD_FLAG, listWorldJobs, runPendingJobs } from '../adapters/fake/jobs'
import { listLlmFixtures, listRecentLlmRequests, llmRecordCommand } from '../adapters/fake/llm'
import {
    currentAuthenticatorCode,
    pendingAuthenticatorCode,
    secondFactorStateFor,
    writtenBackupCode,
} from '../adapters/fake/second-factor-store'
import { listCaughtSms } from '../adapters/fake/sms'
import {
    type PersonKey,
    readSimulatorState,
    readViewpointCookie,
    updatePersonState,
    writeViewpointCookie,
} from '../adapters/fake/simulator'
import {
    deleteSnapshot,
    listSnapshots,
    resetWorld,
    restoreSnapshot,
    saveSnapshot,
    SnapshotLimitError,
} from '../adapters/fake/simulator-admin'
import { listCaughtWebhooks, readFailingEndpoints, setEndpointFailing } from '../adapters/fake/webhooks'
import { signInAsWorldControl } from '../adapters/fake/world-sign-in'
import { peopleDirectoryOf } from '../adapters/people-directory'
import type { ScrubResult } from '../components/simulator/errors-app'
import type { AnalyticsEvent, AuditEntry } from '../components/simulator/events-app'
import type { HookDeliveryRow, HookEndpointRow } from '../components/simulator/hooks-app'
import type { InboundEmailRow } from '../components/simulator/inbound-app'
import type { WorldJobLike, ScheduleRowLike } from '../components/simulator/jobs-app'
import type { LlmAppProps, LlmCallRow } from '../components/simulator/llm-app'
import type { MailItem } from '../components/simulator/mail-app'
import type { SmsMessageRow } from '../components/simulator/messages-app'
import type { Person, PersonSighting } from '../components/simulator/people-app'
import type { FeatureFlag, Snapshot, SnapshotAgreement } from '../components/simulator/snapshots-app'
import { DEMO_INBOUND_DOMAIN, formatInboundRecipient, simulatedSenderVerdict } from '../core/inbound-email'
import { isLocale } from '../core/locale'
import { WORLD_START_NAME_PATTERN } from '../core/presets'
import { sameOriginPath } from '../core/same-origin-path'
import { WEBHOOK_SIGNATURE_HEADER } from '../core/webhook-signing'
import { countInboundForWorld, listInboundForWorld } from '../db/inbound-email'
import { runDueRetries } from '../db/jobs'
import { listOrgsForWorld } from '../db/org-lookup'
import { runPersonalDataTick } from './personal-data-tick'
import { notifyRetryEnd, tickPersonalDataDeps } from './scheduled-tick'
import { listSchedulesForWorld, runDueSchedules } from '../db/schedules'
import { listDeliveriesForWorld, listEndpointsForWorld, runDueDeliveries } from '../db/webhooks'
import { inboundHandlers } from '../inbound-email/handlers'
import { intakeInboundEmail } from '../inbound-email/intake'
import { scrubEvent } from '../observability/scrub'
import {
    AuthRequiredError,
    DemoWorldFullError,
    ForbiddenError,
    NotFoundError,
    SecondFactorRequiredError,
    SecondFactorStepUpError,
    stepUpBody,
} from '../ports/errors'
import { refuseCrossSite } from './cross-site'
import { applyDemoPreset } from './demo-presets'
import { SECOND_FACTOR_ROUTES } from './simulated-second-factor'
import { peopleSightings } from './simulator-sightings'
import { dispatchWebhook } from './webhook-dispatch'

/**
 * The Simulator panel's server side, as one handler an app mounts at `src/app/api/simulator/[...path]/route.ts`
 * (`@sssb/kit/components/simulator/simulator-host` is the client that calls it). It serves the tabs a new app uses
 * first: People (`summary`, `viewpoint`, and `second-factor/code`, what a person would type into a second-factor field:
 * the People tab's readout and the demo fill's source), Mail
 * (`mail`, `mail/clear`, `mail/seen`) and Jobs with the world clock (`jobs`, `jobs/run-pending`, `schedules`, `clock`, `schedules/run-due`); and Snapshots, the world's knobs: a reset
 * (`reset`), named snapshots (`snapshots`, `snapshots/restore`, `snapshots/delete`), the feature flags (`flags`), the
 * access-gate agreements (`agreements`, `agreements/bump`) and the app's demo presets (`presets`), which with a reset
 * and a restore are also how a tour starts its world; and the subsystems' tabs, which watch what the world did:
 * Events (`events`, with `audit` beneath it), Messages (`messages`), LLM (`llm`: which fixture answered the fake llm's
 * recent calls, every fixture, the re-record command), inbound mail beside the Mail tab (`inbound`,
 * `inbound/compose`), Hooks (`webhooks`, `webhooks/fail`, `webhooks/run-due`) and Errors (`error-scenario`); and the
 * simulated identity provider's second factor for the signed-in person (`second-factor/*`,
 * ./simulated-second-factor.ts), which is no tab: the security screen's simulated client calls it. Any other
 * path answers 404, so an app that
 * keeps route files of its own under `api/simulator/` still owns them: Next routes a static segment before a
 * catch-all.
 *
 * Simulated mode only. The app's route file should open each handler with `if (!isSimulated) return 404` (the gate the
 * authorization scan's `simulator/` exemption checks, `@sssb/kit/authz/route-policy`, so an app's route without it
 * fails the scan) and import this module only after it, as SSSB's starter does; and this handler opens with the same
 * check, so in a real build it answers 404 however it is reached. Inside a simulated world it is a mode gate, never a
 * role gate: every path works signed out, so switching to a low-privilege person can never strand the operator.
 *
 * BOUNDS (safeinsights/sssb#203). On every simulated server but a hosted demo (a developer's `next dev`, an e2e
 * build) every call, a read too, must be addressed to `localhost`, a name under it or an IP address
 * (`refuseNonLocalDevHost`, @sssb/kit/adapters/dev-host), as the request proxy also asks of every page and route
 * there: a page on a rebound DNS name is same-origin to the browser, so nothing else here would stop it from resetting
 * the world or reading its mail; and a POST there whose `Origin` is not the origin it was addressed to is 403
 * `cross-origin`. A world keeps at most `MAX_SNAPSHOTS` snapshots (a save under a new name past it is 409
 * `snapshot-limit`). A hosted demo (`DEMO_MODE=1`), which anyone who reaches it drives, saves and deletes no snapshot
 * (403 `hosted-demo`) and composes no inbound message past `HOSTED_DEMO_INBOUND_LIMIT` (409 `inbound-limit`): it still
 * resets, restores and loads presets, which its tours start from, and the rest of the world's knobs.
 *
 * Every POST passes the cross-site guard (`refuseCrossSite`, ./cross-site.ts) first: it must say
 * `content-type: application/json`, and a browser's `Sec-Fetch-Site`, when sent, must be `same-origin` or `none`. These
 * calls sign a browser in as anyone (as the app's own dev sign-in route does) and empty the mail catch-store, and a
 * page on another origin can send a simple POST (text/plain, no preflight) to a developer's localhost or to a hosted
 * simulated demo; asking for JSON makes such a request preflight, and the preflight fails because nothing here sends
 * `Access-Control-Allow-Origin`. The host always sends JSON. The authorization scan cannot see this guard (the app's
 * route loads this module with `import()`), so the cross-site guard's `simulator/[...path]/route.ts` entry
 * (`MUTATION_GUARD` in @sssb/kit/authz/route-policy) exempts that one route file from it while it opens with the
 * simulated-mode 404.
 */

/** Next's context for a `[...path]` route: the segments after `/api/simulator/`. */
export interface SimulatorRouteContext {
    params: Promise<{ path: string[] }>
}

/** GET `summary`: the People tab, and every inbox's unread count for the pill's badge. */
export interface SimulatorSummary {
    viewpoint: string | null
    signedIn: boolean
    people: Person[]
}

/** GET `mail`: one person's inbox (`?person=<key>`) or every caught email (`?all=1`). */
export interface SimulatorMail {
    emails: MailItem[]
    mailSeenAt: string | null
    /** Every inbox's total, so a person's empty inbox can hint at mail elsewhere. */
    allCount: number
}

/** GET `jobs`: every job in every tenant, and whether the `jobs-held` knob holds them queued. */
export interface SimulatorJobs {
    jobs: WorldJobLike[]
    held: boolean
}

/** GET `schedules`: every schedule in every tenant, and the world clock. */
export interface SimulatorSchedules {
    schedules: ScheduleRowLike[]
    clockOffsetMs: number
    worldNow: string
}

/** GET `snapshots`: every saved snapshot, newest first. */
export interface SimulatorSnapshots {
    snapshots: Snapshot[]
}

/** GET `flags`: every known feature flag, the framework's and the app's, and whether it is on. */
export interface SimulatorFlags {
    flags: FeatureFlag[]
}

/** GET `agreements`: every agreement in every tenant, with how many acceptances are at its current version. */
export interface SimulatorAgreements {
    agreements: SnapshotAgreement[]
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The most `inbound/compose` takes, in characters: an address's limit, a long subject line, a long email's text. */
const COMPOSE_LIMITS = { address: 320, subject: 1_000, body: 100_000 }
/** The most inbound messages a hosted demo's world holds before `inbound/compose` refuses another (409). */
export const HOSTED_DEMO_INBOUND_LIMIT = 200

/** GET `events`: every analytics event the world captured. The flags are on `flags`: the Snapshots tab owns them. */
export interface SimulatorEvents {
    events: AnalyticsEvent[]
}

/** GET `audit`: every tenant's audit trail, newest first, shown beneath the events. */
export interface SimulatorAudit {
    audit: AuditEntry[]
}

/** GET `messages`: every SMS the world caught. */
export interface SimulatorMessages {
    messages: SmsMessageRow[]
}

/** GET `inbound`: every inbound email, and what the compose form offers: orgs, people, the handlers and the domain. */
export interface SimulatorInbound {
    inbound: InboundEmailRow[]
    orgs: { slug: string; name: string; tenantSlug: string }[]
    people: { email: string; name: string }[]
    handlers: string[]
    domain: string
}

/** GET `llm`: the fake llm's recent calls, newest first, with what answered each; every fixture; the re-record command. */
export type SimulatorLlm = LlmAppProps

/** How many of the newest calls the LLM tab shows. */
const LLM_CALLS_SHOWN = 20
/** How long a caught call may go unanswered before the LLM tab stops calling it pending: replay answers at once. */
const LLM_PENDING_MS = 30_000

/** GET `webhooks`: every endpoint and delivery in the world, each delivery with what was signed and sent. */
export interface SimulatorHooks {
    endpoints: HookEndpointRow[]
    deliveries: HookDeliveryRow[]
    failingEndpointIds: string[]
}

/** A clock move is capped at a year per call: a demo control, not a time machine. */
const MAX_ADVANCE_MS = 366 * 86_400_000
/** And the world at a century ahead in all, so repeated moves never leave the range a `Date` can hold. */
const MAX_OFFSET_MS = 100 * 366 * 86_400_000

type Handler = (request: Request) => Promise<Response>

const ROUTES: Readonly<Record<string, Readonly<{ GET?: Handler; POST?: Handler }>>> = {
    summary: { GET: summary },
    viewpoint: { POST: viewpoint },
    mail: { GET: mail },
    'mail/clear': { POST: clearMail },
    'mail/seen': { POST: mailSeen },
    jobs: { GET: worldJobs },
    'jobs/run-pending': { POST: runPending },
    schedules: { GET: schedules },
    clock: { POST: clock },
    'schedules/run-due': { POST: runDue },
    reset: { POST: reset },
    snapshots: { GET: snapshots, POST: snapshotSave },
    'snapshots/restore': { POST: snapshotRestore },
    'snapshots/delete': { POST: snapshotDelete },
    flags: { GET: flags, POST: flagSet },
    agreements: { GET: agreements },
    'agreements/bump': { POST: agreementBump },
    presets: { POST: presetLoad },
    events: { GET: events },
    audit: { GET: audit },
    messages: { GET: messages },
    llm: { GET: llm },
    inbound: { GET: inbound },
    'inbound/compose': { POST: inboundCompose },
    webhooks: { GET: webhooks },
    'webhooks/fail': { POST: webhookFail },
    'webhooks/run-due': { POST: webhookRunDue },
    'error-scenario': { GET: errorScenario },
    'second-factor/code': { GET: authenticatorCode },
    // The signed-in person's own second factor, which the simulated client calls (./simulated-second-factor.ts).
    ...SECOND_FACTOR_ROUTES,
}

/** The one handler behind `src/app/api/simulator/[...path]/route.ts`: GET and POST both call it. */
export async function simulatorApi(request: Request, context: SimulatorRouteContext): Promise<Response> {
    if (!isSimulated) return new Response(null, { status: 404 })
    // Every simulated server but a hosted demo is addressed at a local name (@sssb/kit/adapters/dev-host).
    if (!isDemoMode) {
        const refusedHost = refuseNonLocalDevHost(request)
        if (refusedHost) return refusedHost
    }
    const { path } = await context.params
    const key = path.join('/')
    const route = Object.hasOwn(ROUTES, key) ? ROUTES[key] : undefined
    if (!route) return new Response(null, { status: 404 })
    const method = request.method === 'GET' || request.method === 'POST' ? request.method : undefined
    const handler = method ? route[method] : undefined
    if (!handler) {
        return new Response(null, { status: 405, headers: { allow: Object.keys(route).join(', ') } })
    }
    const refused = refuseCrossSite(request) ?? (method === 'POST' && !isDemoMode ? refuseForeignOrigin(request) : null)
    if (refused) return refused
    try {
        return await handler(request)
    } catch (error) {
        // A hosted demo's world at its size bound (@sssb/kit/adapters/fake/world-budget), as `mapPortError` answers it.
        if (error instanceof DemoWorldFullError) return Response.json({ error: 'demo-world-full' }, { status: 507 })
        if (error instanceof SnapshotLimitError) {
            return Response.json({ error: 'snapshot-limit', limit: error.limit }, { status: 409 })
        }
        // Before AuthRequiredError, which it extends: a client sends this person to the security page, not to sign in.
        if (error instanceof SecondFactorRequiredError) {
            return Response.json({ error: 'second-factor-required' }, { status: 401 })
        }
        if (error instanceof AuthRequiredError) return Response.json({ error: 'unauthorized' }, { status: 401 })
        // Before ForbiddenError, which it extends: a client asks for a code and tries again, or sends a person with no
        // factor set up to the security page (`enrol`).
        if (error instanceof SecondFactorStepUpError) {
            return Response.json(stepUpBody(error), { status: 403 })
        }
        if (error instanceof ForbiddenError) return Response.json({ error: 'forbidden' }, { status: 403 })
        if (error instanceof NotFoundError) return Response.json({ error: 'not found' }, { status: 404 })
        throw error
    }
}

/**
 * A POST whose `Origin` is not the origin the call was addressed to: 403 `cross-origin`. Asked only where the host guard
 * is (every simulated server but a hosted demo), since there `Host` is what the browser addressed, with no proxy in
 * front to rewrite it (`addressedOrigin`, @sssb/kit/adapters/edge-headers): the origin must name its host and port.
 * `Origin: null` (a sandboxed frame, a `data:` page) names no origin, and is refused too. A call with no `Origin`
 * (curl, a test's request) passes: the cross-site guard has already asked a browser what it can. This holds where
 * `Sec-Fetch-Site` is not sent: plain HTTP to a dev server by its network address, an older browser.
 */
function refuseForeignOrigin(request: Request): Response | null {
    const origin = request.headers.get('origin')
    if (origin === null) return null
    // Host and port, never the scheme: the server's idea of it (`request.url`'s) is wrong behind a local TLS proxy, and a
    // page on the other scheme of the same host and port is served by this same listener. Both sides go through `URL`,
    // which drops a scheme's default port, as a browser's Origin never carries it.
    const addressed = addressedOrigin(request)
    try {
        const from = new URL(origin)
        if (addressed !== null && from.origin === origin && from.host === new URL(addressed).host) return null
    } catch {
        // `null`, or an origin that does not parse, names no host.
    }
    return Response.json({ error: 'cross-origin' }, { status: 403 })
}

/** A hosted demo (`DEMO_MODE=1`) keeps the snapshots it was deployed with: none saved, none deleted, by anyone. */
function refuseOnHostedDemo(): Response | null {
    return isDemoMode ? Response.json({ error: 'hosted-demo' }, { status: 403 }) : null
}

/** The body as a plain object, or null when it is not one (absent, not JSON, an array, a scalar). */
async function jsonObject(request: Request): Promise<Record<string, unknown> | null> {
    const body: unknown = await request.json().catch(() => null)
    return typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null
}

function badRequest(error: string): Response {
    return Response.json({ error }, { status: 400 })
}

async function summary(): Promise<Response> {
    const user = await auth.getCurrentUser()
    const viewpoint: PersonKey | null = user ? (`person:${user.id}` as PersonKey) : await readViewpointCookie()
    const state = readSimulatorState()
    const emails = listCaughtEmails()

    function unreadFor(key: PersonKey, email: string): number {
        const mailSeenAt = state.people[key]?.mailSeenAt
        return emails.filter((item) => item.to === email && (!mailSeenAt || item.at > mailSeenAt)).length
    }

    // Seeded people and those who accepted an invite are accounts; a pending invite is a People row too, with no
    // account yet, read live from the invite store.
    const everyone = listAllPeople()
    // After `getCurrentUser` above, which records the signed-in person, so a sighting it has just written shows here.
    // A readout beside the rows: a directory that cannot be read leaves them without it, never the panel without them.
    const seen = await peopleSightings(db, peopleDirectoryOf(db), authSettings().orgSource, everyone).catch(
        (error: unknown) => {
            console.error('[simulator] the people directory could not be read', error)
            return new Map<string, PersonSighting[]>()
        },
    )
    const accounts: Person[] = everyone.map((person) => {
        const key: PersonKey = `person:${person.id}`
        return {
            key,
            name: person.name,
            email: person.email,
            role: person.memberships[0]?.role ?? '',
            orgs: person.memberships,
            tenantSlug: person.tenantSlug,
            status: 'active',
            hasAccount: true,
            unreadMail: unreadFor(key, person.email),
            authenticator: secondFactorStateFor(person.id).factors.includes('authenticator'),
            lastSeen: seen.get(person.id) ?? [],
        }
    })
    const invited: Person[] = readInvites().map((invite) => {
        const key: PersonKey = `invited:${invite.id}`
        return {
            key,
            name: null,
            email: invite.email,
            role: invite.role,
            orgs: [{ orgSlug: invite.orgSlug, role: invite.role }],
            tenantSlug: findOrg(invite.orgSlug)?.tenantSlug ?? '',
            status: 'invited',
            hasAccount: false,
            unreadMail: unreadFor(key, invite.email),
        }
    })
    const body: SimulatorSummary = { viewpoint, signedIn: !!user, people: [...accounts, ...invited] }
    return Response.json(body)
}

/** POST `viewpoint` `{ person, locale }`: become that person, and answer where the page should land. */
async function viewpoint(request: Request): Promise<Response> {
    const body = await jsonObject(request)
    const person = body?.['person']
    const locale = body?.['locale']
    if (typeof locale !== 'string' || !isLocale(locale)) {
        return badRequest('unknown locale')
    }
    if (typeof person !== 'string') return badRequest('unsupported person key')

    if (person.startsWith('invited:')) {
        // An invited person has no account yet, so becoming them is a viewpoint change, not a sign-in: the page goes
        // signed out (the welcome page) while the panel follows their inbox.
        if (!findInvite(person.slice('invited:'.length))) return badRequest('unknown invite')
        await auth.signOut()
        await writeViewpointCookie(person as PersonKey)
        return Response.json({ redirectTo: `/${locale}` })
    }
    if (!person.startsWith('person:')) return badRequest('unsupported person key')

    const personId = person.slice('person:'.length)
    if (!listAllPeople().some((candidate) => candidate.id === personId)) return badRequest('unknown person')
    // The world's own control, not a sign-in: no second factor is asked (../adapters/fake/world-sign-in.ts). It
    // restores the person's remembered tenant and writes the viewpoint cookie.
    await signInAsWorldControl(personId)
    // `lastPath` is recorded from a page-view beacon's body, so it is caller data, and the client navigates to it.
    const lastPath = sameOriginPath(readSimulatorState().people[person as PersonKey]?.lastPath)
    return Response.json({ redirectTo: lastPath ?? `/${locale}/dashboard` })
}

/** GET `second-factor/code`: what `authenticatorCode` answers. */
export interface SimulatorAuthenticatorCode {
    code: string | null
}

/**
 * What `second-factor/code` types: the app's current code, a written-down backup code, a set-up's first code, or the
 * account's simulated password (for the reverification step).
 */
export type SimulatorCodeKind = 'authenticator' | 'backup' | 'setup' | 'password'

/** The session's own person: signed in, or signed in but for a second factor the deployment requires. */
async function sessionPersonId(): Promise<string | null> {
    const user = await auth.getCurrentUser()
    if (user) return user.id
    return (await auth.pendingSecondFactor?.())?.id ?? null
}

/**
 * GET `second-factor/code?kind=&person=`: what a simulated person would type into a second-factor field, `null` when
 * they have nothing to type. `kind` is `authenticator` (the default: the code their app shows now, which the fake
 * takes, `currentAuthenticatorCode`), `backup` (a backup code they wrote down and have not spent, `writtenBackupCode`)
 * or `setup` (the code their app shows for the secret they are setting up, `pendingAuthenticatorCode`), or `password`
 * (their account's simulated password, `simulatedPassword`, which the reverification step before a set-up asks for).
 *
 * `person=person:<id>` names whose: the People tab's readout, and the demo fill on a sign-in's code step, where the
 * person being signed in has no session yet. That is THE SIMULATED WORLD'S OWN CONTROL, as `viewpoint` ("become this
 * person") is, which already signs the operator in as anyone with no code at all. Without `person` it is the session's
 * own person, and nobody when signed out: the demo fill on the security screen and the step-up. A set-up, and the
 * reverification before one, are only ever the session's own, so `setup` and `password` take no `person`.
 */
async function authenticatorCode(request: Request): Promise<Response> {
    const params = new URL(request.url).searchParams
    const kind = params.get('kind') ?? 'authenticator'
    if (kind !== 'authenticator' && kind !== 'backup' && kind !== 'setup' && kind !== 'password')
        return badRequest('unsupported kind')
    const person = params.get('person')
    let personId: string | null
    if (person === null) {
        personId = await sessionPersonId()
    } else {
        if (kind === 'setup' || kind === 'password') return badRequest("a set-up is the session's own")
        if (!person.startsWith('person:')) return badRequest('unsupported person key')
        personId = person.slice('person:'.length)
        if (!listAllPeople().some((candidate) => candidate.id === personId)) return badRequest('unknown person')
    }
    const code =
        personId === null
            ? null
            : kind === 'password'
              ? simulatedPassword(personId)
              : kind === 'backup'
                ? writtenBackupCode(personId)
                : kind === 'setup'
                  ? pendingAuthenticatorCode(personId)
                  : currentAuthenticatorCode(personId)
    const body: SimulatorAuthenticatorCode = { code }
    return Response.json(body)
}

function toMailItems(emails: CaughtEmail[]): MailItem[] {
    return emails.map(({ id, to, subject, at, html }) => ({ id, to, subject, at, html }))
}

/** The address behind a People key, of either kind. */
function personEmail(key: string): string | null {
    if (key.startsWith('person:')) {
        return listAllPeople().find((person) => person.id === key.slice('person:'.length))?.email ?? null
    }
    if (key.startsWith('invited:')) return findInvite(key.slice('invited:'.length))?.email ?? null
    return null
}

async function mail(request: Request): Promise<Response> {
    const params = new URL(request.url).searchParams
    const person = params.get('person')
    const caught = listCaughtEmails()
    let body: SimulatorMail
    if (params.get('all') === '1' || !person) {
        body = { emails: toMailItems(caught), mailSeenAt: null, allCount: caught.length }
    } else {
        const email = personEmail(person)
        body = {
            emails: email ? toMailItems(caught.filter((item) => item.to === email)) : [],
            mailSeenAt: email ? (readSimulatorState().people[person as PersonKey]?.mailSeenAt ?? null) : null,
            allCount: caught.length,
        }
    }
    return Response.json(body)
}

/** POST `mail/clear`: empties the mail catch-store, so a long session stays legible without a world reset. */
async function clearMail(): Promise<Response> {
    clearCaughtEmails()
    return new Response(null, { status: 204 })
}

/** POST `mail/seen` `{ person }`: marks that person's inbox read, which clears their unread badge. */
async function mailSeen(request: Request): Promise<Response> {
    const person = (await jsonObject(request))?.['person']
    if (typeof person !== 'string' || !(person.startsWith('person:') || person.startsWith('invited:'))) {
        return badRequest('unsupported person key')
    }
    // Only someone in the world: the key is written to the state file every poll reads.
    if (!personEmail(person)) return badRequest('unknown person')
    updatePersonState(person as PersonKey, { mailSeenAt: new Date().toISOString() })
    return Response.json({ ok: true })
}

async function worldJobs(): Promise<Response> {
    const body: SimulatorJobs = { jobs: await listWorldJobs(), held: readFlags()[JOBS_HELD_FLAG] === true }
    return Response.json(body)
}

/** POST `jobs/run-pending`: runs every queued job in every tenant, held or not, and says how many ran. */
async function runPending(): Promise<Response> {
    return Response.json({ ran: await runPendingJobs() })
}

async function schedules(): Promise<Response> {
    const body: SimulatorSchedules = {
        schedules: await listSchedulesForWorld(db),
        clockOffsetMs: readClockOffsetMs(),
        worldNow: worldNow().toISOString(),
    }
    return Response.json(body)
}

/**
 * Due schedules, due job retries and due webhook deliveries, then the due erasures and copies and the replay after a
 * restore, run at the world's "now": what moving the clock past a schedule's next run, a retry's backoff or an
 * erasure's hold makes happen at once.
 */
async function runDueAtWorldNow() {
    const now = worldNow()
    const { spawned, failed } = await runDueSchedules(db, jobs, now)
    const retries = await runDueRetries(db, jobs, now, undefined, notifyRetryEnd)
    const deliveries = await runDueDeliveries(db, now, dispatchWebhook)
    // Due erasures, the replay after a restore, then due copies, through the one function the scheduled tick runs, so a
    // simulated world keeps the tick's order (safeinsights/sssb#388): moving the clock past a hold is what lets a demo show
    // a person erased (safeinsights/sssb#101).
    const personal = await runPersonalDataTick(db, now, tickPersonalDataDeps())
    return {
        spawned,
        failed,
        retries,
        deliveries,
        personalData: personal.erasures,
        erasureReplay: personal.erasureReplay,
        personalDataExports: personal.exports,
    }
}

/** POST `clock` `{ action: 'advance', deltaMs }` or `{ action: 'reset' }`, then runs what is due. */
async function clock(request: Request): Promise<Response> {
    const body = await jsonObject(request)
    if (!body) return badRequest('invalid-payload')
    if (body['action'] === 'reset') {
        resetClock()
    } else if (body['action'] === 'advance') {
        const deltaMs = body['deltaMs']
        if (typeof deltaMs !== 'number' || !Number.isFinite(deltaMs) || deltaMs <= 0 || deltaMs > MAX_ADVANCE_MS) {
            return badRequest('invalid-delta')
        }
        if (readClockOffsetMs() + deltaMs > MAX_OFFSET_MS) return badRequest('invalid-delta')
        advanceClockMs(deltaMs)
    } else {
        return badRequest('invalid-action')
    }
    return Response.json({ ok: true, clockOffsetMs: readClockOffsetMs(), ...(await runDueAtWorldNow()) })
}

/** POST `schedules/run-due`: runs what is due without moving the clock. */
async function runDue(): Promise<Response> {
    return Response.json({ ok: true, ...(await runDueAtWorldNow()) })
}

/** POST `reset`: wipes the world back to the seed. The host reloads the page after it: every page shows the old world. */
async function reset(): Promise<Response> {
    await resetWorld()
    return new Response(null, { status: 204 })
}

async function snapshots(): Promise<Response> {
    const body: SimulatorSnapshots = { snapshots: listSnapshots() }
    return Response.json(body)
}

/** The `name` of a snapshot call's body, or null when it has none. Its shape is the snapshot store's to judge. */
async function snapshotName(request: Request): Promise<string | null> {
    const name = (await jsonObject(request))?.['name']
    return typeof name === 'string' ? name : null
}

/**
 * POST `snapshots` `{ name }`: saves (or overwrites) a named snapshot of the world. A name the store refuses, one
 * outside the world-start pattern or one a reset or a registered preset already means, answers 403; so does every save
 * on a hosted demo (`hosted-demo`). A new name while the world keeps `MAX_SNAPSHOTS` answers 409 `snapshot-limit`.
 */
async function snapshotSave(request: Request): Promise<Response> {
    const refused = refuseOnHostedDemo()
    if (refused) return refused
    const name = await snapshotName(request)
    if (name === null) return badRequest('name is required')
    await saveSnapshot(name)
    return new Response(null, { status: 204 })
}

/** POST `snapshots/restore` `{ name }`: puts the saved world back; 404 when there is no snapshot of that name. */
async function snapshotRestore(request: Request): Promise<Response> {
    const name = await snapshotName(request)
    if (name === null) return badRequest('name is required')
    await restoreSnapshot(name)
    return new Response(null, { status: 204 })
}

/** POST `snapshots/delete` `{ name }`: 404 when there is no snapshot of that name; 403 on a hosted demo. */
async function snapshotDelete(request: Request): Promise<Response> {
    const refused = refuseOnHostedDemo()
    if (refused) return refused
    const name = await snapshotName(request)
    if (name === null) return badRequest('name is required')
    await deleteSnapshot(name)
    return new Response(null, { status: 204 })
}

async function flags(): Promise<Response> {
    const stored = readFlags()
    const body: SimulatorFlags = { flags: KNOWN_FLAGS.map((flag) => ({ flag, enabled: stored[flag] ?? false })) }
    return Response.json(body)
}

/** POST `flags` `{ flag, enabled }`: turns one known flag on or off. The host reloads after it: the flags reach pages. */
async function flagSet(request: Request): Promise<Response> {
    const body = await jsonObject(request)
    const flag = body?.['flag']
    const enabled = body?.['enabled']
    if (typeof flag !== 'string' || !KNOWN_FLAGS.includes(flag) || typeof enabled !== 'boolean') {
        return badRequest('invalid flag')
    }
    setFlag(flag, enabled)
    return Response.json({ ok: true })
}

async function agreements(): Promise<Response> {
    const body: SimulatorAgreements = { agreements: await listWorldAgreements() }
    return Response.json(body)
}

/**
 * POST `agreements/bump` `{ agreementId }`: a new version of one agreement, through the same tenant-scoped write a
 * real admin's would take, so everyone whose acceptance is now stale meets the gate on their next page.
 */
async function agreementBump(request: Request): Promise<Response> {
    const agreementId = (await jsonObject(request))?.['agreementId']
    // An agreement's id is a uuid: anything else could only fail the database's cast.
    if (typeof agreementId !== 'string' || !UUID_PATTERN.test(agreementId)) return badRequest('invalid-agreement')
    const result = await bumpWorldAgreement(agreementId)
    if (!result) return Response.json({ error: 'unknown agreement' }, { status: 404 })
    return Response.json({ version: result.version })
}

/**
 * POST `presets` `{ name, locale }`: resets the world, replays the app's demo preset of that id and signs this browser
 * in as its viewpoint (`@sssb/kit/server-lib/demo-presets`), then answers where the page should land: the dashboard
 * when the preset signs someone in, the welcome page when it does not. 404 for an id the app does not register.
 */
async function presetLoad(request: Request): Promise<Response> {
    const body = await jsonObject(request)
    const name = body?.['name']
    const locale = body?.['locale']
    // The shape a saved snapshot's name takes, checked before the registry is asked.
    if (typeof name !== 'string' || !WORLD_START_NAME_PATTERN.test(name)) return badRequest('invalid name')
    if (typeof locale !== 'string' || !isLocale(locale)) {
        return badRequest('unknown locale')
    }
    const { signedIn } = await applyDemoPreset(name, { baseUrl: publicOrigin(request) })
    return Response.json({ redirectTo: signedIn ? `/${locale}/dashboard` : `/${locale}` })
}

async function events(): Promise<Response> {
    const body: SimulatorEvents = { events: listCapturedEvents() }
    return Response.json(body)
}

async function audit(): Promise<Response> {
    const body: SimulatorAudit = { audit: await listWorldAuditEvents() }
    return Response.json(body)
}

async function messages(): Promise<Response> {
    const body: SimulatorMessages = { messages: listCaughtSms() }
    return Response.json(body)
}

/**
 * GET `llm`: the newest caught calls and the app's fixtures. 404 on a hosted demo, which shows no LLM tab: its visitors
 * are anyone, and what one asked the assistant is no other's to read (safeinsights/sssb#829; the fake adapter keeps no
 * catch there either). The panel wires the tab only once this answers, so the 404 is how it stays absent.
 */
async function llm(): Promise<Response> {
    if (isDemoMode) return new Response(null, { status: 404 })
    const now = Date.now()
    const calls = listRecentLlmRequests(LLM_CALLS_SHOWN).map((caught): LlmCallRow => ({
        id: caught.id,
        at: caught.at,
        purpose: caught.purpose,
        call: caught.call ?? null,
        question:
            (Array.isArray(caught.messages) ? [...caught.messages] : [])
                .reverse()
                .find((message) => message?.role === 'user')?.content ?? null,
        answer: caught.answer ?? null,
        pending: !caught.answer && caught.call !== undefined && now - Date.parse(caught.at) < LLM_PENDING_MS,
    }))
    const body: SimulatorLlm = { calls, fixtures: listLlmFixtures(), recordCommand: llmRecordCommand() }
    return Response.json(body)
}

async function inbound(): Promise<Response> {
    const body: SimulatorInbound = {
        inbound: await listInboundForWorld(db),
        orgs: await listOrgsForWorld(db),
        people: listAllPeople().map((person) => ({ email: person.email, name: person.name })),
        handlers: Object.keys(inboundHandlers),
        domain: DEMO_INBOUND_DOMAIN,
    }
    return Response.json(body)
}

/** The trimmed string at `key`, or '' when there is none. */
function trimmed(body: Record<string, unknown> | null, key: string): string {
    const value = body?.[key]
    return typeof value === 'string' ? value.trim() : ''
}

/**
 * POST `inbound/compose` `{ from, tenantSlug, orgSlug, handler, subject, body, senderAuthenticated? }`: the world emails
 * the app. It is
 * addressed to the tenant's org's handler on the demo domain and taken in by `intakeInboundEmail`, the same intake the real inbound webhook calls,
 * so it reaches the app's registered handlers through their registry and no other way. The outcome says what intake did
 * with it (`handled`, `unmatched` or `failed`); a reply the handler sends lands in the Mail tab.
 */
async function inboundCompose(request: Request): Promise<Response> {
    const body = await jsonObject(request)
    const from = trimmed(body, 'from')
    const tenantSlug = trimmed(body, 'tenantSlug')
    const orgSlug = trimmed(body, 'orgSlug')
    const handler = trimmed(body, 'handler')
    if (!from || !tenantSlug || !orgSlug || !handler) return badRequest('invalid-payload')
    const subject = body?.['subject']
    const text = body?.['body']
    // Signed by its own domain unless the compose says it is not (`senderAuthenticated: false`), as a domain that does
    // not sign its mail is: then there is no verdict, and intake treats the sender as unauthenticated.
    const authenticated = body?.['senderAuthenticated'] !== false
    // A demo's message, not a mailbox's: bounded, since each one is a row, a handler run and often a reply.
    const oversized =
        from.length > COMPOSE_LIMITS.address ||
        tenantSlug.length + orgSlug.length + handler.length > COMPOSE_LIMITS.address ||
        (typeof subject === 'string' && subject.length > COMPOSE_LIMITS.subject) ||
        (typeof text === 'string' && text.length > COMPOSE_LIMITS.body)
    if (oversized) return badRequest('too-large')
    const compose = () =>
        intakeInboundEmail(db, auth, {
            to: formatInboundRecipient({ tenantSlug, orgSlug, handler, domain: DEMO_INBOUND_DOMAIN }),
            from,
            // The simulated world's mail is signed by its sender's domain unless composed as not: the same intake,
            // verdict and all.
            senderVerdict: authenticated ? simulatedSenderVerdict(from) : null,
            subject: typeof subject === 'string' ? subject : '',
            bodyText: typeof text === 'string' ? text : '',
        })
    if (!isDemoMode) return Response.json({ ok: true, outcome: await compose() })
    // A hosted demo's visitors are anyone: bounded, as its snapshots are, until a reset empties the world again. Counted
    // and composed one call at a time, so a burst of calls cannot all count below the limit before any of them stores.
    return demoComposeQueue.run(async () => {
        if ((await countInboundForWorld(db)) >= HOSTED_DEMO_INBOUND_LIMIT) {
            return Response.json({ error: 'inbound-limit', limit: HOSTED_DEMO_INBOUND_LIMIT }, { status: 409 })
        }
        return Response.json({ ok: true, outcome: await compose() })
    })
}

/** Runs one call at a time, in call order: a hosted demo's `inbound/compose`, its count and its write together. */
const demoComposeQueue = (() => {
    let tail: Promise<unknown> = Promise.resolve()
    return {
        run<T>(fn: () => Promise<T>): Promise<T> {
            const next = tail.then(fn, fn)
            tail = next.catch(() => undefined)
            return next
        },
    }
})()

async function webhooks(): Promise<Response> {
    const caught = new Map(listCaughtWebhooks().map((webhook) => [webhook.deliveryId, webhook]))
    const deliveries = (await listDeliveriesForWorld(db)).map((delivery) => {
        const sent = caught.get(delivery.id)
        return { ...delivery, signature: sent?.headers[WEBHOOK_SIGNATURE_HEADER] ?? null, body: sent?.body ?? null }
    })
    const body: SimulatorHooks = {
        endpoints: await listEndpointsForWorld(db),
        deliveries,
        failingEndpointIds: [...readFailingEndpoints()],
    }
    return Response.json(body)
}

/** POST `webhooks/fail` `{ endpointId, failing }`: makes one endpoint answer every delivery with a failure, or stop. */
async function webhookFail(request: Request): Promise<Response> {
    const body = await jsonObject(request)
    const endpointId = body?.['endpointId']
    const failing = body?.['failing']
    // An endpoint's id is a uuid: the fake store keeps whatever it is given, and every Hooks poll reads it back.
    if (typeof endpointId !== 'string' || !UUID_PATTERN.test(endpointId) || typeof failing !== 'boolean') {
        return badRequest('invalid-request')
    }
    setEndpointFailing(endpointId, failing)
    return Response.json({ ok: true, failing })
}

/** POST `webhooks/run-due`: delivers what is due at the world's "now", retries included, without moving the clock. */
async function webhookRunDue(): Promise<Response> {
    return Response.json({ ok: true, deliveries: await runDueDeliveries(db, worldNow(), dispatchWebhook) })
}

/**
 * GET `error-scenario`: a server error's event before and after `scrubEvent`, the scrubbing the error reporter applies,
 * so the Errors tab can show what never leaves the server without a reporter configured. The values are placeholders
 * shaped like what a request carries.
 */
async function errorScenario(): Promise<Response> {
    const event = {
        message: 'Test error (server) from Simulator',
        request: {
            headers: {
                cookie: 'session=SECRET_COOKIE_VALUE',
                authorization: 'Bearer SECRET_TOKEN',
                'x-api-key': 'SECRET_API_KEY',
                'user-agent': 'DevErrorsDemo/1.0',
            },
            cookies: { session: 'SECRET_COOKIE_VALUE' },
            query_string: 'token=SECRET_QUERY',
        },
        user: { id: 'user_123', email: 'user@example.com', ip_address: '203.0.113.7' },
    }
    const body: ScrubResult = { raw: structuredClone(event), scrubbed: scrubEvent(structuredClone(event)) }
    return Response.json(body)
}
