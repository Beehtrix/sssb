'use client'

import { presets } from '@sssb/app-config/presets'
import { usePathname } from 'next/navigation'
import { useTranslations } from 'next-intl'
import type { ReactNode } from 'react'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type {
    SimulatorAgreements,
    SimulatorAudit,
    SimulatorAuthenticatorCode,
    SimulatorEvents,
    SimulatorFlags,
    SimulatorHooks,
    SimulatorInbound,
    SimulatorJobs,
    SimulatorLlm,
    SimulatorMail,
    SimulatorMessages,
    SimulatorSchedules,
    SimulatorSnapshots,
    SimulatorSummary,
} from '../../server-lib/simulator-api'
import { NOTIFICATION_CHANNELS_IN_USE } from '../../core/notifications'
import { resolveWorldStart } from '../../core/presets'
import { sameOriginPath } from '../../core/same-origin-path'
import { useTours } from '../../demo-static/tour/use-tours'
import type { DemoFillAppKinds } from '../demo-fill/app-kinds'
import { DemoFillProvider, nameFromPeople } from '../demo-fill/control'
import { serverDemoFillSources } from '../demo-fill/server-sources'
import { installActorLogFrames } from './actor-log-frames'
import type { ScrubResult } from './errors-app'
import type { InboundComposeInput } from './inbound-app'
import type { DevTickerLike } from './jobs-app'
import { mailLinkTarget } from './mail-link'
import { ScriptNonceProvider } from './script-nonce'
import { type CoachmarkSetting, SimulatorPanel, type SimulatorExtraTab, type SimulatorNotice } from './simulator-panel'

const EMPTY_SUMMARY: SimulatorSummary = { viewpoint: null, signedIn: false, people: [] }
const EMPTY_MAIL: SimulatorMail = { emails: [], mailSeenAt: null, allCount: 0 }
const EMPTY_JOBS: SimulatorJobs = { jobs: [], held: false }
const EMPTY_SCHEDULES: SimulatorSchedules = { schedules: [], clockOffsetMs: 0, worldNow: new Date(0).toISOString() }
const EMPTY_SNAPSHOTS: SimulatorSnapshots = { snapshots: [] }
const EMPTY_FLAGS: SimulatorFlags = { flags: [] }
const EMPTY_AGREEMENTS: SimulatorAgreements = { agreements: [] }
const EMPTY_INBOUND: SimulatorInbound = { inbound: [], orgs: [], people: [], handlers: [], domain: '' }
const EMPTY_MESSAGES: SimulatorMessages = { messages: [] }
const SMS_IN_USE = NOTIFICATION_CHANNELS_IN_USE.includes('sms')
const EMPTY_LLM: SimulatorLlm = { calls: [], fixtures: [], recordCommand: null }
/** The LLM tab is wired once its data answers, so a reload on it stays on it (the panel's `laterTabs`). */
const LATER_TABS = ['llm']
const EMPTY_EVENTS: SimulatorEvents = { events: [] }
const EMPTY_AUDIT: SimulatorAudit = { audit: [] }
const EMPTY_HOOKS: SimulatorHooks = { endpoints: [], deliveries: [], failingEndpointIds: [] }
/** What the app's own `api/simulator/ticker` route answers: the dev ticker's status, which the control shows as it is. */
type TickerStatus = Omit<DevTickerLike, 'onStart' | 'onStop'>

/**
 * What the host shares with an app's own Simulator tab (`extraTabs`): the world's jobs, as the Jobs tab shows them,
 * refreshed while that tab is open. Provisional, as `extraTabs` is, until safeinsights/sssb#152 decides how an app's
 * tabs reach the host.
 */
export interface SimulatorWorld {
    jobs: SimulatorJobs
}

const SimulatorWorldContext = createContext<SimulatorWorld>({ jobs: EMPTY_JOBS })

/** The host's world, for an app's own tab rendered through `SimulatorHost`'s `extraTabs`. */
export function useSimulatorWorld(): SimulatorWorld {
    return useContext(SimulatorWorldContext)
}

const EXPANDED_POLL_MS = 4_000
const COLLAPSED_POLL_MS = 15_000
const NOTICE_MS = 6_000
const MAIL_SCOPE_KEY = 'app-simulator-mail-scope'
/**
 * Left right before a reset, a restore or a preset load reloads the page, so the next mount can say what happened:
 * the panel's own notice, surviving exactly one navigation.
 */
const POST_NOTICE_KEY = 'app-simulator-post-notice'
const API = '/api/simulator'

/** A POST to the server host. Always JSON, even with no body: the server refuses any other content type. */
function post(path: string, body: unknown = {}): Promise<Response> {
    return fetch(`${API}/${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
    })
}

async function getJson<T>(path: string): Promise<T | null> {
    const response = await fetch(`${API}/${path}`)
    return response.ok ? ((await response.json()) as T) : null
}

/** The People tab's readout: the code a person's authenticator app would show now (`second-factor/code`), or none. */
async function authenticatorCode(key: string): Promise<string | null> {
    const body = await getJson<SimulatorAuthenticatorCode>(`second-factor/code?person=${encodeURIComponent(key)}`)
    return typeof body?.code === 'string' ? body.code : null
}

/**
 * Polls overlap, and their answers can arrive out of order: each fetch takes a ticket, and its answer is applied only
 * when no later ticket's answer has been. A slow answer is never shown over a newer one, and, unlike "only the latest
 * request's answer", answers slower than the poll still land.
 */
function useTickets() {
    const counts = useRef({ issued: 0, applied: 0 })
    return useMemo(
        () => ({
            take: () => (counts.current.issued += 1),
            fresh: (ticket: number) => {
                if (ticket <= counts.current.applied) return false
                counts.current.applied = ticket
                return true
            },
        }),
        [],
    )
}

/** What a world-start handler answers once it has started a full reload: nothing runs after it on that document. */
function untilReload(): Promise<never> {
    return new Promise<never>(() => {})
}

type PostNotice = { kind: 'reset' } | { kind: 'restore' | 'preset'; name: string }

function writePostNotice(notice: PostNotice) {
    try {
        window.sessionStorage.setItem(POST_NOTICE_KEY, JSON.stringify(notice))
    } catch {
        // No storage: the reload happens all the same, unannounced.
    }
}

/** The marker a reload left, read once and removed. */
function takePostNotice(): PostNotice | null {
    try {
        const stored = window.sessionStorage.getItem(POST_NOTICE_KEY)
        if (!stored) return null
        window.sessionStorage.removeItem(POST_NOTICE_KEY)
        const parsed = JSON.parse(stored) as { kind?: unknown; name?: unknown }
        if (parsed.kind === 'reset') return { kind: 'reset' }
        if ((parsed.kind === 'restore' || parsed.kind === 'preset') && typeof parsed.name === 'string') {
            return { kind: parsed.kind, name: parsed.name }
        }
        return null
    } catch {
        return null
    }
}

function readStoredScope(): 'person' | 'all' | null {
    try {
        const stored = window.localStorage.getItem(MAIL_SCOPE_KEY)
        return stored === 'person' || stored === 'all' ? stored : null
    } catch {
        return null
    }
}

/**
 * The Simulator on an app's own `pnpm dev`: the panel, fed by the kit's server host
 * (`@sssb/kit/server-lib/simulator-api`, which the app mounts at `src/app/api/simulator/[...path]/route.ts`). The app's
 * locale layout renders it around the page, in simulated mode only and through a dynamic import, so no page of a real
 * build loads it.
 *
 * It wires the tabs that host serves: People (switch to anyone, signed in or not), Mail (each person's inbox, or all
 * of it, with the inbound mail the world sent the app and a form to send more), Messages (every SMS), Events (analytics
 * events, with the audit trail beneath), Jobs with the world clock (run what is queued, move the clock, run what is
 * due), Hooks (every webhook endpoint and delivery, an endpoint made to fail, due deliveries run), LLM (which fixture
 * answered each recent model call, every fixture, the re-record command; only for an app that has either), Errors (an error's
 * event before and after scrubbing), Snapshots (reset the world, save, restore and delete snapshots, flip a feature
 * flag, bump an agreement, load a demo preset) and, when the app registers any, Tours. A reset, a restore and a preset load each reload the page, since every page shows the world
 * they replaced; a tour that starts from one of them resumes itself after the reload. The panel leaves out every tab it
 * is not given.
 *
 * Two parts of the Simulator stay the app's until safeinsights/sssb#152 decides them, and the host only renders what the
 * app hands it. An app's own tabs (the Actors tab) come in as `extraTabs`, the panel's own type; their content reads the
 * world's jobs with `useSimulatorWorld()`. The Jobs tab's dev ticker shows only where the app's own route,
 * `src/app/api/simulator/ticker/route.ts`, answers `ticker` (a static segment, so it wins over the catch-all, which
 * answers 404 there): once it answers 404, the host asks no more while it is mounted. Both are provisional.
 *
 * Polling, never a stream: the summary (the pill's unread badge) on a slow beat while the panel is collapsed, and
 * the open tab's data on a faster one while it is expanded. Every acknowledgement is a notice inside the panel,
 * never the app's own toast.
 */
export function SimulatorHost({
    locale,
    extraTabs,
    coachmark,
    mailFrom,
    nonce,
    demoFill,
    children,
}: {
    locale: string
    /** An app's own Simulator tabs, built by the app (ADR-0006). Provisional until safeinsights/sssb#152. */
    extraTabs?: SimulatorExtraTab[] | undefined
    /**
     * Where the first-visit coachmark sits, `false` for none, or a function of the route answering either, so the app
     * can move it, or turn it off, on the pages where it covers its own layout (`CoachmarkSetting`). The route is the
     * page's pathname as the router holds it (`/en/dashboard`: the locale prefix is in it, the query is not). Left out,
     * the coachmark sits where it always has. The static demo's `DemoShell` takes the same prop, with its hash route.
     * A function cannot cross from a server component into this client one: an app that renders the host from a server
     * layout passes `{ placement }` or `false` there, and wraps the host in a client component to pass a function.
     */
    coachmark?: CoachmarkSetting | undefined
    /**
     * Who the app's email comes from, as `Name <address>` (the sender a real deployment's email port is configured
     * with): the From line of the email card a tour shows (`showEmail`). Left out, the card has no From line. The static
     * demo's `DemoShell` takes the same prop.
     */
    mailFrom?: string | undefined
    /**
     * The request's Content-Security-Policy nonce, from the locale layout (`cspNonce()`,
     * `@sssb/kit/server-lib/csp-nonce`), where the app's proxy sends a policy that allows scripts by nonce: the mail
     * viewer's frame inherits the page's policy, and its link bridge carries the nonce. Left out where there is none.
     */
    nonce?: string | undefined
    /**
     * The app's own kinds of secret for the demo fill (`defineDemoFillKinds`, `@sssb/kit/components/demo-fill/app-kinds`),
     * merged with SSSB's. Functions cannot cross from a server layout: pass them from a `'use client'` glue that renders
     * this host, loaded as the host is, with `import()` behind `isSimulated`. The static demo's `DemoShell` takes the same
     * prop.
     */
    demoFill?: DemoFillAppKinds | undefined
    children: ReactNode
}) {
    const t = useTranslations('simulator')
    // The pathname follows client navigations (a layout does not remount on one). Null outside the App Router.
    const pathname = usePathname() ?? ''
    // A demo preset's title is a key into the app's catalog, from its root.
    const tRoot = useTranslations()
    const [summary, setSummary] = useState<SimulatorSummary>(EMPTY_SUMMARY)
    const [expanded, setExpanded] = useState(false)
    const [activeTab, setActiveTab] = useState('people')
    const [mailScope, setMailScope] = useState<'person' | 'all'>('person')
    const [mail, setMail] = useState<SimulatorMail>(EMPTY_MAIL)
    const [jobsData, setJobsData] = useState<SimulatorJobs>(EMPTY_JOBS)
    const [schedulesData, setSchedulesData] = useState<SimulatorSchedules>(EMPTY_SCHEDULES)
    const [snapshotsData, setSnapshotsData] = useState<SimulatorSnapshots>(EMPTY_SNAPSHOTS)
    const [flagsData, setFlagsData] = useState<SimulatorFlags>(EMPTY_FLAGS)
    const [agreementsData, setAgreementsData] = useState<SimulatorAgreements>(EMPTY_AGREEMENTS)
    const [snapshotsBusy, setSnapshotsBusy] = useState(false)
    const [busySnapshot, setBusySnapshot] = useState<string | null>(null)
    const [busyPreset, setBusyPreset] = useState<string | null>(null)
    const [busyAgreement, setBusyAgreement] = useState<string | null>(null)
    const [inboundData, setInboundData] = useState<SimulatorInbound>(EMPTY_INBOUND)
    const [messagesData, setMessagesData] = useState<SimulatorMessages>(EMPTY_MESSAGES)
    const [llmData, setLlmData] = useState<SimulatorLlm>(EMPTY_LLM)
    const [eventsData, setEventsData] = useState<SimulatorEvents>(EMPTY_EVENTS)
    const [auditData, setAuditData] = useState<SimulatorAudit>(EMPTY_AUDIT)
    const [hooksData, setHooksData] = useState<SimulatorHooks>(EMPTY_HOOKS)
    // Null until the app's ticker route answers, and never asked again once it answers 404 (no such route).
    const [tickerData, setTickerData] = useState<TickerStatus | null>(null)
    const tickerOffered = useRef(true)
    const llmOffered = useRef(true)
    const [notices, setNotices] = useState<SimulatorNotice[]>([])
    const noticeSeq = useRef(0)
    const prevUnread = useRef<Map<string, number> | null>(null)
    const summaryTickets = useTickets()
    const mailTickets = useTickets()
    const jobsTickets = useTickets()
    const schedulesTickets = useTickets()
    // A poll's answer must not overwrite a start or stop's: a start or stop takes its ticket once its POST has been
    // answered, so a poll sent before or during it is older and is dropped.
    const tickerTickets = useTickets()
    const inboundTickets = useTickets()
    const messagesTickets = useTickets()
    const llmTickets = useTickets()
    const eventsTickets = useTickets()
    const auditTickets = useTickets()
    const hooksTickets = useTickets()
    // The Snapshots tab's feeds: two of its actions can be in flight at once (bump one agreement, then another), and
    // the refresh one triggers must not land over the next one's.
    const snapshotsTickets = useTickets()
    const flagsTickets = useTickets()
    const agreementsTickets = useTickets()
    // This host mounts each actor in a frame of its own page, so a tour's actor card hears the frames' logs, and they
    // hear its hold, through the bus's frame transport.
    useEffect(() => installActorLogFrames(), [])
    // The app's tours (`@sssb/app-config/tours`, read by the engine itself). A tour's starting world resolves the same
    // way on every host (`resolveWorldStart`): a reset, a registered demo preset, or here a saved snapshot. Each reloads
    // the page, and the engine's resume marker carries the tour across it.
    const tours = useTours({
        onSnapshot: (snapshot) => {
            const start = resolveWorldStart(snapshot, presets)
            if (start.kind === 'reset') return handleReset()
            if (start.kind === 'preset') return handleLoadPreset(start.preset.id)
            return handleRestoreSnapshot(start.name)
        },
        // The tour stage reads the People tab's own rows and switches through its own path, and its cards read the
        // Mail and Jobs tabs' own routes (every inbox's mail, newest first; the world's jobs, newest first).
        stage: {
            people: () => summary.people,
            viewpoint: () => summary.viewpoint,
            select: handleSelect,
            mail: async () => {
                const body = await getJson<SimulatorMail>('mail?all=1')
                if (!body) throw new Error('mail unavailable')
                return body.emails
            },
            jobs: async () => {
                const body = await getJson<SimulatorJobs>('jobs')
                if (!body) throw new Error('jobs unavailable')
                return body.jobs
            },
            mailFrom,
        },
    })

    const personEmail = summary.people.find((person) => person.key === summary.viewpoint)?.email ?? null
    // Signed out, or no viewpoint yet: there is no one's own inbox to show, so the scope is every inbox.
    const effectiveMailScope: 'person' | 'all' = personEmail ? mailScope : 'all'
    const mailQuery = effectiveMailScope === 'all' ? 'all=1' : `person=${encodeURIComponent(summary.viewpoint ?? '')}`
    // The scope this render shows. An answer for another scope is dropped even when it is the newest to arrive: the
    // summary's first answer turns "all" into one person's inbox, and an action's callback can hold an older render's
    // fetch.
    const shownMailQuery = useRef(mailQuery)
    useEffect(() => {
        shownMailQuery.current = mailQuery
    }, [mailQuery])

    // Whether the host is mounted: a notice pushed after it unmounts (an action's answer arriving late), and the timer that
    // takes a notice down when it fires after (on a page torn down at the end of a test file), set no state of a host that
    // is gone (safeinsights/sssb#1147). A flag, not cleared timers: React's rehearsal of an unmount in development
    // (StrictMode) mounts the host again, and a notice whose timer it cleared would stay up for good.
    const noticesLive = useRef(true)
    useEffect(() => {
        noticesLive.current = true
        return () => {
            noticesLive.current = false
        }
    }, [])
    const pushNotice = useCallback((text: string) => {
        if (!noticesLive.current) return
        const id = (noticeSeq.current += 1)
        setNotices((prev) => [...prev, { id, text }])
        setTimeout(() => {
            if (noticesLive.current) setNotices((prev) => prev.filter((notice) => notice.id !== id))
        }, NOTICE_MS)
    }, [])

    const refresh = useCallback(async () => {
        const ticket = summaryTickets.take()
        const next = await getJson<SimulatorSummary>('summary')
        if (!next || !summaryTickets.fresh(ticket)) return
        setSummary(next)
        // New mail since the last poll gets a notice; the first load has nothing "new".
        if (prevUnread.current) {
            for (const person of next.people) {
                const before = prevUnread.current.get(person.key) ?? 0
                if (person.unreadMail > before) pushNotice(t('noticeNewMail', { email: person.email }))
            }
        }
        prevUnread.current = new Map(next.people.map((person) => [person.key, person.unreadMail]))
    }, [pushNotice, t, summaryTickets])

    const refreshMail = useCallback(async () => {
        const ticket = mailTickets.take()
        const next = await getJson<SimulatorMail>(`mail?${mailQuery}`)
        if (next && mailQuery === shownMailQuery.current && mailTickets.fresh(ticket)) setMail(next)
    }, [mailQuery, mailTickets])

    // Jobs and the schedules beside them, each landing on its own: an app's tab that reads the jobs keeps them fresh
    // even when the schedules cannot answer.
    const refreshJobs = useCallback(async () => {
        const jobsTicket = jobsTickets.take()
        const schedulesTicket = schedulesTickets.take()
        await Promise.all([
            getJson<SimulatorJobs>('jobs').then((next) => {
                if (next && jobsTickets.fresh(jobsTicket)) setJobsData(next)
            }),
            getJson<SimulatorSchedules>('schedules').then((next) => {
                if (next && schedulesTickets.fresh(schedulesTicket)) setSchedulesData(next)
            }),
        ])
    }, [jobsTickets, schedulesTickets])

    // The Snapshots tab is fetched when it opens and after each of its own actions, never polled: its own actions
    // refetch or reload, and a change made elsewhere (an agreement edited on an app page) shows when it next opens.
    const refreshSnapshots = useCallback(async () => {
        const ticket = snapshotsTickets.take()
        const next = await getJson<SimulatorSnapshots>('snapshots')
        if (next && snapshotsTickets.fresh(ticket)) setSnapshotsData(next)
    }, [snapshotsTickets])

    const refreshFlags = useCallback(async () => {
        const ticket = flagsTickets.take()
        const next = await getJson<SimulatorFlags>('flags')
        if (next && flagsTickets.fresh(ticket)) setFlagsData(next)
    }, [flagsTickets])

    const refreshAgreements = useCallback(async () => {
        const ticket = agreementsTickets.take()
        const next = await getJson<SimulatorAgreements>('agreements')
        if (next && agreementsTickets.fresh(ticket)) setAgreementsData(next)
    }, [agreementsTickets])

    const refreshInbound = useCallback(async () => {
        const ticket = inboundTickets.take()
        const next = await getJson<SimulatorInbound>('inbound')
        if (next && inboundTickets.fresh(ticket)) setInboundData(next)
    }, [inboundTickets])

    const refreshMessages = useCallback(async () => {
        const ticket = messagesTickets.take()
        const next = await getJson<SimulatorMessages>('messages')
        if (next && messagesTickets.fresh(ticket)) setMessagesData(next)
    }, [messagesTickets])

    const refreshLlm = useCallback(async () => {
        if (!llmOffered.current) return
        const ticket = llmTickets.take()
        const response = await fetch(`${API}/llm`).catch(() => null)
        // A hosted demo serves no LLM tab (404): asked once, as the ticker is.
        if (response?.status === 404) {
            llmOffered.current = false
            return
        }
        const next = response?.ok ? ((await response.json().catch(() => null)) as SimulatorLlm | null) : null
        if (next && llmTickets.fresh(ticket)) setLlmData(next)
    }, [llmTickets])

    // The audit trail renders on the Events tab, beneath the events, so the two are fetched together; each lands on its
    // own, so one that fails never holds the other back.
    const refreshEvents = useCallback(async () => {
        const eventsTicket = eventsTickets.take()
        const auditTicket = auditTickets.take()
        await Promise.all([
            getJson<SimulatorEvents>('events').then((next) => {
                if (next && eventsTickets.fresh(eventsTicket)) setEventsData(next)
            }),
            getJson<SimulatorAudit>('audit').then((next) => {
                if (next && auditTickets.fresh(auditTicket)) setAuditData(next)
            }),
        ])
    }, [eventsTickets, auditTickets])

    const refreshTicker = useCallback(async () => {
        if (!tickerOffered.current) return
        const ticket = tickerTickets.take()
        const response = await fetch(`${API}/ticker`)
        if (response.status === 404) {
            tickerOffered.current = false
            setTickerData(null)
            return
        }
        if (!response.ok) return
        const next = (await response.json()) as TickerStatus
        if (tickerTickets.fresh(ticket)) setTickerData(next)
    }, [tickerTickets])

    const refreshHooks = useCallback(async () => {
        const ticket = hooksTickets.take()
        const next = await getJson<SimulatorHooks>('webhooks')
        if (next && hooksTickets.fresh(ticket)) setHooksData(next)
    }, [hooksTickets])

    // A boolean, not the array: an app that builds `extraTabs` afresh on each render must not restart the poll.
    const appTabOpen = extraTabs?.some((tab) => tab.id === activeTab) ?? false

    const llmWired = llmData.fixtures.length > 0 || llmData.calls.length > 0

    /** The open tab's own data, when the panel is expanded. */
    const refreshOpenTab = useCallback(() => {
        if (!expanded) return
        if (activeTab === 'mail') {
            void refreshMail()
            // Inbound mail is on the Mail tab, beside the outbound catch-store.
            void refreshInbound()
        }
        if (activeTab === 'messages') void refreshMessages()
        // And while the tab is not wired, on every expanded beat: an app's first call shows it without a reload.
        if (activeTab === 'llm' || !llmWired) void refreshLlm()
        if (activeTab === 'events') void refreshEvents()
        if (activeTab === 'jobs') {
            void refreshJobs()
            void refreshTicker()
        }
        // An app's own tab reads the world's jobs (`useSimulatorWorld`), so they are polled while it is open too.
        if (appTabOpen) void refreshJobs()
        if (activeTab === 'hooks') void refreshHooks()
    }, [
        expanded,
        activeTab,
        appTabOpen,
        refreshMail,
        refreshInbound,
        refreshMessages,
        refreshLlm,
        llmWired,
        refreshEvents,
        refreshJobs,
        refreshTicker,
        refreshHooks,
    ])

    useEffect(() => {
        // Fetch on mount, and restore the remembered mail scope: syncing with external systems (the server, the
        // browser's storage), which is what setting state from an effect is for.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        void refresh()
        // Whether the LLM tab shows at all is its own data's: asked on mount, on each expand, and on every expanded beat
        // while the tab is not wired (`refreshOpenTab`).
        void refreshLlm()
        const storedScope = readStoredScope()
        if (storedScope) setMailScope(storedScope)
        // What the reload before this mount did, if a reset, a restore or a preset load started it.
        const posted = takePostNotice()
        if (posted?.kind === 'reset') pushNotice(t('noticeWorldReset'))
        if (posted?.kind === 'restore') pushNotice(t('noticeSnapshotRestored', { name: posted.name }))
        const preset = posted?.kind === 'preset' ? presets.find((candidate) => candidate.id === posted.name) : undefined
        if (preset) pushNotice(t('noticePresetLoaded', { name: tRoot(preset.titleKey) }))
        // Mount-only.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    useEffect(() => {
        const id = setInterval(
            () => {
                void refresh()
                refreshOpenTab()
            },
            expanded ? EXPANDED_POLL_MS : COLLAPSED_POLL_MS,
        )
        return () => clearInterval(id)
    }, [expanded, refresh, refreshOpenTab])

    useEffect(() => {
        // A tab that opens (or a mail scope that changes) fetches at once rather than on the next poll: the state is
        // set when the server answers, the same external-system sync as the mount effect.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        refreshOpenTab()
    }, [refreshOpenTab])

    useEffect(() => {
        if (!expanded || activeTab !== 'snapshots') return
        // Fetched when the tab opens: the same external-system sync as the mount effect.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        void refreshSnapshots()
        void refreshFlags()
        void refreshAgreements()
    }, [expanded, activeTab, refreshSnapshots, refreshFlags, refreshAgreements])

    /**
     * Switch person. Answers false when the server refused, and on success a promise that never settles: the page is
     * reloading, and a tour's switch (`switchTo`) must not run its next step on the document being replaced.
     */
    function handleSelect(person: string): Promise<boolean> {
        return post('viewpoint', { person, locale }).then(
            async (response) => {
                if (!response.ok) return false
                // The server has switched: from here on the page reloads whatever the answer says, so it never shows
                // the person it no longer is. A full reload, as the theme and the header are per-user server output,
                // and only ever to a path on this origin (the server answers no other; this is the client's check).
                const body = (await response.json().catch(() => null)) as { redirectTo?: unknown } | null
                const path = sameOriginPath(body?.redirectTo)
                if (path) window.location.assign(path)
                else window.location.reload()
                return untilReload()
            },
            // The request never reached the server (it stopped): nothing switched.
            () => false,
        )
    }

    function handleMailSeen() {
        if (!summary.viewpoint) return
        void post('mail/seen', { person: summary.viewpoint }).then((response) => {
            if (response.ok) void refresh()
        })
    }

    function handleScopeChange(scope: 'person' | 'all') {
        setMailScope(scope)
        try {
            window.localStorage.setItem(MAIL_SCOPE_KEY, scope)
        } catch {
            // No storage (a private window, say): the scope lasts for this page only.
        }
    }

    function handleOpenLink(href: string) {
        // Same origin only, and never silently: `mailLinkTarget` says where to go, or why not.
        const target = mailLinkTarget(href, window.location.href)
        if ('path' in target) window.location.assign(target.path)
        else if (target.refused === 'origin') pushNotice(t('noticeLinkOrigin', { origin: target.origin }))
        else pushNotice(t('noticeLinkUnusable', { href }))
    }

    function handleCopyLink(href: string) {
        void navigator.clipboard
            .writeText(href)
            .then(() => pushNotice(t('noticeLinkCopied')))
            .catch(() => pushNotice(t('noticeLinkCopyFailed')))
    }

    function handleClearMail() {
        void post('mail/clear').then((response) => {
            if (!response.ok) return
            void refreshMail()
            void refresh()
            pushNotice(t('noticeMailCleared'))
        })
    }

    /**
     * The ticker's route answers its status on every outcome (with `error` on a refusal), so the control always shows
     * what the server holds, and the notice says what happened to the click. A 404 means the app has no such route.
     */
    async function postTicker(request: { action: 'start'; seconds: number } | { action: 'stop' }) {
        const response = await post('ticker', request).catch(() => null)
        // Taken once the server has answered, so every poll sent before or during this POST is older than it.
        const ticket = tickerTickets.take()
        if (!response) return null
        if (response.status === 404) {
            tickerOffered.current = false
            setTickerData(null)
            return null
        }
        const body = (await response.json().catch(() => null)) as (TickerStatus & { error?: string }) | null
        // A body without the status (a 500 while the route compiles, say) leaves the control as it was.
        if (typeof body?.running !== 'boolean') return null
        // Stored whole, `error` and all (the control ignores it, and the next GET replaces it).
        if (tickerTickets.fresh(ticket)) setTickerData(body)
        return { error: body.error, status: body }
    }

    async function handleStartTicker(seconds: number) {
        const result = await postTicker({ action: 'start', seconds })
        if (!result) return
        if (result.error === 'invalid-interval') {
            pushNotice(t('noticeTickerInvalid', { min: result.status.minSeconds, max: result.status.maxSeconds }))
        } else if (result.error === 'running-elsewhere') {
            pushNotice(t('noticeTickerElsewhere'))
        } else if (result.status.running && result.status.seconds !== null) {
            pushNotice(t('noticeTickerStarted', { seconds: result.status.seconds }))
        }
    }

    async function handleStopTicker() {
        const result = await postTicker({ action: 'stop' })
        if (result && !result.status.running) pushNotice(t('noticeTickerStopped'))
    }

    function handleComposeInbound(input: InboundComposeInput) {
        void post('inbound/compose', input)
            .then(async (response) => {
                if (!response.ok) {
                    // A hosted demo's world holds a bounded number of inbound messages; say so rather than nothing.
                    const body = (await response.json().catch(() => null)) as {
                        error?: unknown
                        limit?: unknown
                    } | null
                    if (body?.error === 'inbound-limit') {
                        pushNotice(t('noticeInboundLimit', { limit: Number(body.limit) }))
                    }
                    return
                }
                const { outcome } = (await response.json()) as { outcome: { status: string } }
                // The new row, and any mail a handler sent in reply (a person's unread badge too).
                await Promise.all([refreshInbound(), refreshMail(), refresh()])
                pushNotice(
                    t('noticeInboundSent', {
                        status: t(`inboundStatus_${outcome.status}` as 'inboundStatus_handled'),
                    }),
                )
            })
            .catch(() => undefined)
    }

    async function handleToggleFail(endpointId: string, failing: boolean) {
        const response = await post('webhooks/fail', { endpointId, failing })
        if (!response.ok) return
        await refreshHooks()
        pushNotice(failing ? t('noticeHookFailOn') : t('noticeHookFailOff'))
    }

    async function handleRunDueDeliveries() {
        const response = await post('webhooks/run-due')
        if (!response.ok) return
        const { deliveries } = (await response.json()) as { deliveries: { delivered: number } }
        await refreshHooks()
        pushNotice(t('noticeHooksDelivered', { count: deliveries.delivered }))
    }

    async function handleServerErrorScenario(): Promise<ScrubResult> {
        const response = await fetch(`${API}/error-scenario`)
        if (!response.ok) throw new Error(`error-scenario answered ${response.status}`)
        return (await response.json()) as ScrubResult
    }

    async function handleRunPending() {
        const response = await post('jobs/run-pending')
        if (!response.ok) return
        const { ran } = (await response.json()) as { ran: number }
        await refreshJobs()
        pushNotice(t('noticeJobsRan', { count: ran }))
    }

    /** After the clock moved or due work ran: the schedules, the jobs a schedule spawned, and any mail they sent. */
    async function afterSchedulesChanged(response: Response, moved: 'advanced' | 'reset' | null) {
        if (!response.ok) return
        const { spawned } = (await response.json()) as { spawned: number }
        await Promise.all([refreshJobs(), refresh()])
        if (spawned > 0) pushNotice(t('noticeScheduleFired', { count: spawned }))
        else if (moved === 'advanced') pushNotice(t('noticeClockAdvanced'))
        else if (moved === 'reset') pushNotice(t('noticeClockReset'))
        else pushNotice(t('noticeNoDue'))
    }

    async function handleAdvanceClock(deltaMs: number) {
        await afterSchedulesChanged(await post('clock', { action: 'advance', deltaMs }), 'advanced')
    }

    async function handleResetClock() {
        await afterSchedulesChanged(await post('clock', { action: 'reset' }), 'reset')
    }

    async function handleRunDue() {
        await afterSchedulesChanged(await post('schedules/run-due'), null)
    }

    // The three world-start handlers (reset, restore, preset) answer a promise a tour's start can await: false when the
    // server refused, and on success one that never settles, because the page is reloading. Awaiting it keeps a tour
    // from showing its first step on a document about to be replaced.
    function handleReset(): Promise<boolean> {
        setSnapshotsBusy(true)
        const failed = () => {
            setSnapshotsBusy(false)
            return false
        }
        return post('reset').then((response) => {
            if (!response.ok) return failed()
            writePostNotice({ kind: 'reset' })
            window.location.assign(`/${locale}`)
            return untilReload()
        }, failed)
    }

    function handleRestoreSnapshot(name: string): Promise<boolean> {
        setBusySnapshot(name)
        const failed = () => {
            setBusySnapshot(null)
            return false
        }
        return post('snapshots/restore', { name }).then((response) => {
            if (!response.ok) return failed()
            writePostNotice({ kind: 'restore', name })
            window.location.assign(`/${locale}`)
            return untilReload()
        }, failed)
    }

    /**
     * The server resets the world, replays the preset and signs this browser in as its viewpoint, then answers where
     * to land: a full reload, as after a restore. A refused or failed load is said, never only un-busied: the server
     * may have reset the world before the step that failed, so this page no longer shows what the world holds. No
     * reload then, so a tour that asked for the preset can still record the miss.
     */
    function handleLoadPreset(id: string): Promise<boolean> {
        setBusyPreset(id)
        const failed = (): false => {
            setBusyPreset(null)
            const preset = presets.find((candidate) => candidate.id === id)
            pushNotice(t('noticePresetFailedStale', { name: preset ? tRoot(preset.titleKey) : id }))
            return false
        }
        return (
            post('presets', { name: id, locale })
                .then(async (response) => {
                    // Only ever to a path on this origin: the server answers no other, and this is the client's own check.
                    const path = response.ok
                        ? sameOriginPath(((await response.json()) as { redirectTo?: unknown }).redirectTo)
                        : null
                    if (!path) return failed()
                    writePostNotice({ kind: 'preset', name: id })
                    window.location.assign(path)
                    return untilReload()
                })
                // A rejected fetch, or an answer that is not JSON (a proxy's error page), is a failed load too.
                .catch(failed)
        )
    }

    /** Says why the server kept a save or a delete from happening, where it says why: the cap, or a hosted demo. */
    async function noticeSnapshotRefusal(response: Response) {
        const body = (await response.json().catch(() => null)) as { error?: unknown; limit?: unknown } | null
        if (body?.error === 'snapshot-limit') pushNotice(t('noticeSnapshotLimit', { limit: Number(body.limit) }))
        else if (body?.error === 'hosted-demo') pushNotice(t('noticeSnapshotsHostedDemo'))
    }

    function handleSaveSnapshot(name: string) {
        setSnapshotsBusy(true)
        void post('snapshots', { name })
            .then(async (response) => {
                if (!response.ok) return noticeSnapshotRefusal(response)
                pushNotice(t('noticeSnapshotSaved', { name }))
                void refreshSnapshots()
            })
            // A rejected fetch (the dev server stopped) must not leave the controls disabled until a reload.
            .catch(() => undefined)
            .finally(() => setSnapshotsBusy(false))
    }

    function handleDeleteSnapshot(name: string) {
        setBusySnapshot(name)
        void post('snapshots/delete', { name })
            .then(async (response) => {
                if (!response.ok) return noticeSnapshotRefusal(response)
                pushNotice(t('noticeSnapshotDeleted', { name }))
                void refreshSnapshots()
            })
            .catch(() => undefined)
            .finally(() => setBusySnapshot(null))
    }

    function handleToggleFlag(flag: string, enabled: boolean) {
        // A full reload: what a flag changes (the demo banner, say) is server output, read again only on a new request.
        void post('flags', { flag, enabled })
            .then((response) => {
                if (response.ok) window.location.reload()
            })
            // The dev server stopped: the switch stays where the server has it.
            .catch(() => undefined)
    }

    function handleBumpAgreement(id: string) {
        setBusyAgreement(id)
        void post('agreements/bump', { agreementId: id })
            .then(async (response) => {
                if (!response.ok) return
                const { version } = (await response.json()) as { version: number }
                pushNotice(t('noticeAgreementBumped', { version }))
                void refreshAgreements()
            })
            .catch(() => undefined)
            .finally(() => setBusyAgreement(null))
    }

    function handleLocaleChange(next: string) {
        if (next === locale) return
        // Swap the leading /<locale> segment and reload the same page: the theme and the header are per-request
        // server output, so a client navigation would not re-render them.
        const { pathname, search, hash } = window.location
        const swapped = pathname.replace(new RegExp(`^/${locale}(?=/|$)`), `/${next}`) + search + hash
        window.location.assign(sameOriginPath(swapped) ?? `/${next}`)
    }

    const world = useMemo<SimulatorWorld>(() => ({ jobs: jobsData }), [jobsData])
    // The demo fill on the page's secret fields (`@sssb/kit/components/demo-fill`): what the simulated person would type,
    // from the route the People tab's readout asks. In the product's pane, so its copy names no panel.
    const fillSources = useMemo(() => serverDemoFillSources(API), [])
    // Who the panel heading names: the person a field names, else the viewpoint, the session's own.
    const fillNameOf = useMemo(() => nameFromPeople(summary.people, summary.viewpoint), [summary])

    return (
        <div style={{ display: 'flex', minHeight: '100vh', alignItems: 'stretch' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
                <DemoFillProvider sources={fillSources} app={demoFill} nameOf={fillNameOf}>
                    {children}
                </DemoFillProvider>
            </div>
            <SimulatorWorldContext.Provider value={world}>
                <ScriptNonceProvider nonce={nonce}>
                    <SimulatorPanel
                        people={summary.people}
                        viewpoint={summary.viewpoint}
                        signedIn={summary.signedIn}
                        onSelect={(person) => void handleSelect(person)}
                        authenticatorCode={authenticatorCode}
                        onRefresh={refresh}
                        onExpandedChange={(value) => {
                            setExpanded(value)
                            if (value) {
                                void refresh()
                                void refreshLlm()
                            }
                        }}
                        onTabChange={setActiveTab}
                        onLocaleChange={handleLocaleChange}
                        notices={notices}
                        mail={{
                            emails: mail.emails,
                            scope: effectiveMailScope,
                            onScopeChange: handleScopeChange,
                            personEmail,
                            mailSeenAt: mail.mailSeenAt,
                            allCount: mail.allCount,
                            onOpenLink: handleOpenLink,
                            onSeen: handleMailSeen,
                            onClear: handleClearMail,
                            onCopyLink: handleCopyLink,
                        }}
                        // Inbound mail is for an app that registers a handler (`@sssb/app-config/inbound-email`): with none,
                        // nothing the form sends could reach the app, so the Mail tab shows no compose form.
                        inbound={
                            inboundData.handlers.length > 0
                                ? {
                                      inbound: inboundData.inbound,
                                      orgs: inboundData.orgs,
                                      people: inboundData.people,
                                      handlers: inboundData.handlers,
                                      domain: inboundData.domain,
                                      onCompose: handleComposeInbound,
                                  }
                                : undefined
                        }
                        // The SMS tab, only for an app that delivers on SMS (safeinsights/sssb#515).
                        messages={SMS_IN_USE ? messagesData.messages : undefined}
                        events={eventsData.events}
                        audit={auditData.audit}
                        hooks={{
                            endpoints: hooksData.endpoints,
                            deliveries: hooksData.deliveries,
                            failingEndpointIds: hooksData.failingEndpointIds,
                            onToggleFail: handleToggleFail,
                            onRunDue: handleRunDueDeliveries,
                        }}
                        // The LLM tab, for an app with an LLM fixture or a call to show: an app with neither has made no
                        // model call in this world (safeinsights/sssb#116).
                        llm={llmWired ? llmData : undefined}
                        laterTabs={LATER_TABS}
                        runServerErrorScenario={handleServerErrorScenario}
                        jobs={{
                            jobs: jobsData.jobs,
                            held: jobsData.held,
                            onRunPending: handleRunPending,
                            schedules: schedulesData.schedules,
                            clock: {
                                offsetMs: schedulesData.clockOffsetMs,
                                worldNow: schedulesData.worldNow,
                                onAdvance: handleAdvanceClock,
                                onReset: handleResetClock,
                                onRunDue: handleRunDue,
                            },
                            ticker: tickerData
                                ? { ...tickerData, onStart: handleStartTicker, onStop: handleStopTicker }
                                : undefined,
                        }}
                        extraTabs={extraTabs}
                        snapshots={{
                            snapshots: snapshotsData.snapshots,
                            onReset: () => void handleReset(),
                            onSave: handleSaveSnapshot,
                            onRestore: (name) => void handleRestoreSnapshot(name),
                            onDelete: handleDeleteSnapshot,
                            busy: snapshotsBusy,
                            busySnapshot,
                            flags: flagsData.flags,
                            onToggleFlag: handleToggleFlag,
                            agreements: agreementsData.agreements,
                            onBumpAgreement: handleBumpAgreement,
                            busyAgreement,
                            onLoadPreset: (id) => void handleLoadPreset(id),
                            busyPreset,
                        }}
                        tours={tours.tab}
                        focus={tours.focus}
                        expandRequest={tours.expandRequest}
                        coachmark={coachmark}
                        route={pathname}
                    />
                </ScriptNonceProvider>
            </SimulatorWorldContext.Provider>
            {tours.overlay}
        </div>
    )
}
