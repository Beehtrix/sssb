'use client'

import {
    Box,
    type FloatingPosition,
    Group,
    SegmentedControl,
    Stack,
    Text,
    UnstyledButton,
    VisuallyHidden,
} from '@mantine/core'
import { useFormatter, useLocale, useTranslations } from 'next-intl'
import type { CSSProperties, KeyboardEvent, PointerEvent, ReactNode } from 'react'
import { useEffect, useRef, useState } from 'react'
// LOCALES is imported relatively (not via '@') so the static-demo vite bundle resolves it the
// same way it resolves the rest of this component tree.
import { LOCALES } from '../../core/locale'
import { PeopleApp, chipStyle, type Person } from './people-app'
import { ErrorsApp, type ScrubResult } from './errors-app'
import { type AuditEntry, EventsApp, type AnalyticsEvent } from './events-app'
import { HooksApp, type HookDeliveryRow, type HookEndpointRow } from './hooks-app'
import { InboundApp, type InboundAppProps } from './inbound-app'
import { type DevTickerLike, JobsApp, type ScheduleRowLike, type WorldClockLike, type WorldJobLike } from './jobs-app'
import { LlmApp, type LlmAppProps } from './llm-app'
import { MailApp, type MailItem } from './mail-app'
import { MessagesApp, type SmsMessageRow } from './messages-app'
import { ToursApp, type ToursAppProps } from './tours-app'
import { tabMount } from './tab-mount'
import { SnapshotsApp, type FeatureFlag, type Snapshot, type SnapshotAgreement } from './snapshots-app'

const COLLAPSED_KEY = 'app-simulator-collapsed'
const WIDTH_KEY = 'app-simulator-width'
const TAB_KEY = 'app-simulator-tab'
const COACH_KEY = 'app-simulator-coach-dismissed'

/** One app-registered tab, composed by the host (label already translated, content already built). */
export interface SimulatorExtraTab {
    id: string
    label: string
    content: ReactNode
    /** Mount the content from page load and never unmount it — shown when its tab is, hidden otherwise
     *  (other tabs, panel collapsed) — for content that RUNS something, like the Actors tab's tick
     *  loops. Unset: the content exists only while its tab is showing. See ./tab-mount. */
    keepMounted?: boolean
}

// Panel width is a continuous drag (the seam on the panel's left edge), clamped to this range;
// the extra `viewport - 360` clamp keeps at least that much room for the main pane.
const MIN_WIDTH = 300
const MAX_WIDTH = 720
const DEFAULT_WIDTH = 360
const WIDTH_STEP = 16

function clampWidth(value: number): number {
    const viewportCap = typeof window === 'undefined' ? MAX_WIDTH : Math.min(MAX_WIDTH, window.innerWidth - 360)
    // Never let the viewport cap push the ceiling below the floor (very narrow screens).
    const max = Math.max(MIN_WIDTH, viewportCap)
    return Math.min(Math.max(value, MIN_WIDTH), max)
}

// Errors is the technical proof screen — it assumes a light page background, so wrap ONLY its tab
// content in a light box rather than reskin it. (Events now carries its own dark skin instead.)
const lightBoxStyle: CSSProperties = { background: '#f8f9fa', color: '#1a1b1e', borderRadius: 8 }

function readStoredCollapsed(): boolean {
    if (typeof window === 'undefined') return true
    const raw = window.localStorage.getItem(COLLAPSED_KEY)
    return raw === null ? true : raw === 'true'
}

function readStoredWidth(): number {
    if (typeof window === 'undefined') return DEFAULT_WIDTH
    // parseInt honours legacy preset values ('360'/'520') as plain numbers; NaN → default.
    const parsed = Number.parseInt(window.localStorage.getItem(WIDTH_KEY) ?? '', 10)
    return Number.isNaN(parsed) ? DEFAULT_WIDTH : clampWidth(parsed)
}

// Validated against core ∪ extra ids (the host's registered tabs) so a persisted app tab survives a
// reload; anything unknown falls back to 'people'.
function readStoredTab(validIds: string[]): string {
    if (typeof window === 'undefined') return 'people'
    const raw = window.localStorage.getItem(TAB_KEY)
    return raw !== null && validIds.includes(raw) ? raw : 'people'
}

function readCoachDismissed(): boolean {
    if (typeof window === 'undefined') return true
    return window.localStorage.getItem(COACH_KEY) === 'true'
}

/**
 * Where the first-visit coachmark sits, as a side of the pill and an alignment along it (Mantine's floating positions:
 * `'top'`, `'top-start'`, `'top-end'`, `'left'`, and so on). The default is `'top-end'`: above the pill, right edges
 * level. The pill is fixed at the viewport's bottom-right corner, 76 px up from the bottom edge, so the sides with room
 * are `top` and `left`; a placement that would put the coachmark off the screen (every `right` one, and a `bottom` one,
 * which has less than 76 px under the pill) is moved back on, over the pill.
 */
export type CoachmarkPlacement = FloatingPosition

/** What the coachmark does: sit at a `placement`. */
export interface CoachmarkOptions {
    placement: CoachmarkPlacement
}

/**
 * An app's say over the Simulator's first-visit coachmark (safeinsights/sssb#544): `{ placement }` moves it, `false`
 * shows none, and a function answers either for the route the viewer is on, so an app can turn it off, or move it, on
 * the pages where it covers the app's own layout. The function is called while the panel renders, so it takes no hooks
 * and does no work. Its `route` is the host's own form: the server host passes the page's pathname as the router holds
 * it (`/en/dashboard`, locale prefix included, no query); the static demo passes the hash without its `#/`, query
 * included (`dashboard`, `tickets/T-7?tab=notes`). Left out, the coachmark is where it always was. Dismissing it, or
 * opening the panel, still ends it for good, wherever it sat.
 */
export type CoachmarkSetting = CoachmarkOptions | false | ((route: string) => CoachmarkOptions | false)

const DEFAULT_COACHMARK_PLACEMENT: CoachmarkPlacement = 'top-end'
/** The space between the pill and a coachmark beside it, and the least it keeps from the viewport's edge. */
const COACHMARK_GAP = 14
const COACHMARK_EDGE = 8

/** Where a coachmark of `box`'s size goes for a placement around the pill, kept on the screen. Pure: it measures nothing. */
function coachmarkPosition(
    placement: CoachmarkPlacement,
    pill: { left: number; top: number; width: number; height: number },
    box: { width: number; height: number },
    view: { width: number; height: number },
): { left: number; top: number } {
    const [side, align] = placement.split('-')
    // Above or below the pill, aligned along its width; otherwise beside it, aligned along its height.
    const stacked = side === 'top' || side === 'bottom'
    const pillRight = pill.left + pill.width
    const pillBottom = pill.top + pill.height
    let left: number
    let top: number
    if (stacked) {
        top = side === 'top' ? pill.top - COACHMARK_GAP - box.height : pillBottom + COACHMARK_GAP
        left =
            align === 'start'
                ? pill.left
                : align === 'end'
                  ? pillRight - box.width
                  : pill.left + (pill.width - box.width) / 2
    } else {
        left = side === 'left' ? pill.left - COACHMARK_GAP - box.width : pillRight + COACHMARK_GAP
        top =
            align === 'start'
                ? pill.top
                : align === 'end'
                  ? pillBottom - box.height
                  : pill.top + (pill.height - box.height) / 2
    }
    const within = (value: number, size: number, room: number) =>
        Math.max(COACHMARK_EDGE, Math.min(value, room - size - COACHMARK_EDGE))
    return { left: within(left, box.width, view.width), top: within(top, box.height, view.height) }
}

/**
 * What a running tour narrows the panel to (safeinsights/sssb#521), from its definition: its cast's people, its tabs,
 * the kinds of work it is about, and whether the pill shows. Everything else is hidden, with a count saying so, and
 * shows again when the tour ends. Each field narrows only its own list; an absent one leaves it whole.
 */
export interface SimulatorFocus {
    /** Person keys (`person:<id>`), in the order the People tab lists them (the person the app shows now stays too). */
    people?: string[]
    /** Tab ids the strip keeps (Tours always stays). */
    tabs?: string[]
    /** Job kinds the Jobs tab lists. */
    jobKinds?: string[]
    /** `hidden`: no pill while the panel is collapsed (the tour bar's Simulator button opens it). */
    pill?: 'hidden'
}

/** A focused list and how many it left out. */
function narrow<T>(items: T[], keep: readonly string[] | undefined, keyOf: (item: T) => string, ordered = false) {
    if (!keep) return { shown: items, hidden: 0 }
    const kept = items.filter((item) => keep.includes(keyOf(item)))
    const shown = ordered ? [...kept].sort((a, b) => keep.indexOf(keyOf(a)) - keep.indexOf(keyOf(b))) : kept
    return { shown, hidden: items.length - kept.length }
}

/** A transient, simulator-owned notification (never the app's real estate — see decision log). */
export interface SimulatorNotice {
    id: number
    text: string
}

export interface MailAppProps {
    emails: MailItem[]
    scope: 'person' | 'all'
    onScopeChange: (scope: 'person' | 'all') => void
    personEmail: string | null
    mailSeenAt?: string | null
    /** Total messages across every inbox — powers the "N in All mail" hint in person scope. */
    allCount?: number
    onOpenLink: (href: string) => void
    onSeen: () => void
    onClear?: () => void
    onCopyLink?: (href: string) => void
}

export interface SnapshotsAppProps {
    snapshots?: Snapshot[] | undefined
    onReset: () => void
    onSave?: (name: string) => void
    onRestore?: (name: string) => void
    onDelete?: (name: string) => void
    busy?: boolean
    busySnapshot?: string | null
    flags?: FeatureFlag[]
    onToggleFlag?: (flag: string, enabled: boolean) => void
    agreements?: SnapshotAgreement[]
    onBumpAgreement?: (id: string) => void
    busyAgreement?: string | null
    onLoadPreset?: (id: string) => void
    busyPreset?: string | null
}

export interface JobsAppProps {
    jobs: WorldJobLike[]
    held: boolean
    onRunPending?: () => void | Promise<void>
    /** Scheduled work — the world's schedules and clock control, both wired by the host. */
    schedules?: ScheduleRowLike[]
    clock?: WorldClockLike
    /** The dev ticker control: wired only by a host whose server offers it (never the static demo). */
    ticker?: DevTickerLike | undefined
}

export interface HooksAppProps {
    endpoints: HookEndpointRow[]
    deliveries: HookDeliveryRow[]
    failingEndpointIds: string[]
    onToggleFail: (endpointId: string, failing: boolean) => void | Promise<void>
    onRunDue: () => void | Promise<void>
}

/**
 * The Simulator panel (ADR-0006 twin lives in @sssb/kit/demo-static): collapsed = a small fixed pill (no
 * layout shift); expanded = a right-docked column with its own dark skin so it reads as "not the
 * product". The column is sticky so it stays docked while long pages scroll. Router-agnostic —
 * navigation happens via `onSelect`/mail's `onOpenLink`, data arrives as props; the host owns fetching and polling
 * (the kit's own server host, ./simulator-host, or the static demo's shell). Tab strip:
 * People / Mail / Messages / Events / Jobs / Hooks / LLM / …host `extraTabs`… / Errors / Snapshots / Tours —
 * `data-testid="simulator-tab-<id>"`, each tab but People present only when the host passes its props. App tabs are
 * registered on the seam (@sssb/app-config/simulator) and composed by the host into `extraTabs`, slotted in between
 * Hooks and Errors so the panel itself knows nothing of app content. Transient
 * feedback stays inside simulator: a notice overlay anchored at the panel's bottom edge when
 * expanded (absolute, so it never shifts the scroll body), a pulsing unread badge on the pill when
 * collapsed — never app-level toasts that could collide with future product ones. The header shows
 * a locale switcher (host-driven, optional) and a chip naming the current viewpoint.
 */
export function SimulatorPanel({
    people,
    viewpoint,
    signedIn,
    onSelect,
    authenticatorCode,
    onRefresh,
    onExpandedChange,
    onTabChange,
    onLocaleChange,
    mail,
    inbound,
    messages,
    events,
    audit,
    jobs,
    hooks,
    llm,
    laterTabs = [],
    extraTabs = [],
    runServerErrorScenario,
    snapshots,
    tours,
    notices = [],
    focus,
    expandRequest,
    coachmark,
    route = '',
}: {
    people: Person[]
    viewpoint: string | null
    signedIn: boolean
    onSelect: (key: string) => void
    /** The current code of a person's authenticator app, for the People tab's readout (`PeopleApp`); stable. */
    authenticatorCode?: ((key: string) => Promise<string | null>) | undefined
    onRefresh?: () => void
    onExpandedChange?: (expanded: boolean) => void
    /** Emits a core id OR an extra-tab id (a plain string) — the host narrows it if it cares. */
    onTabChange?: (tab: string) => void
    /** When provided, the header shows a locale switcher — the host owns what switching does (a
     *  full reload in the real app, in-memory state in the static demo). */
    onLocaleChange?: (locale: string) => void
    // Every tab but People exists only when the host wires it: a host that serves a subset of the subsystems (the
    // kit's own server host, ./simulator-host) leaves the rest out, and their tabs are not shown at all.
    mail?: MailAppProps | undefined
    /** Inbound email: the Mail tab's "compose inbound" affordance + world inbound list. */
    inbound?: InboundAppProps | undefined
    messages?: SmsMessageRow[] | undefined
    events?: AnalyticsEvent[] | undefined
    /** Compliance-grade audit trail, rendered read-only beneath the analytics events. */
    audit?: AuditEntry[] | undefined
    jobs?: JobsAppProps | undefined
    hooks?: HooksAppProps | undefined
    /** The fake llm's recent calls, its fixtures and the re-record command (`LlmApp`). */
    llm?: LlmAppProps | undefined
    /**
     * Tabs the host decides to wire only once its data has answered (the LLM tab, `llm`): a remembered one is kept
     * across a reload rather than falling back to People, and is shown once the host wires it.
     */
    laterTabs?: string[] | undefined
    /** App-registered tabs (@sssb/app-config/simulator), composed by the host. Rendered between Hooks and
     *  Errors — visual order and the `simulator-tab-<id>` testid derive from each tab's id. */
    extraTabs?: SimulatorExtraTab[] | undefined
    runServerErrorScenario?: (() => Promise<ScrubResult>) | undefined
    snapshots?: SnapshotsAppProps | undefined
    /** Scripted walkthroughs (@sssb/kit/demo-static/tour/use-tours). Undefined when the app registers no
     *  tours — the tab then doesn't exist at all, which is the off-switch an adopter gets for free. */
    tours?: ToursAppProps | undefined
    notices?: SimulatorNotice[]
    /** A running tour's focus (`useTours`' `focus`): only its cast, tabs and work show while it runs. */
    focus?: SimulatorFocus | undefined
    /** Each change opens or closes the panel, as the pill or Hide would (the tour bar's Simulator button). */
    expandRequest?: number | undefined
    /** Where the first-visit coachmark sits, or `false` for none, or a function of `route` answering either
     *  (`CoachmarkSetting`). Left out: above the pill, right edges level, on every route. */
    coachmark?: CoachmarkSetting | undefined
    /** The route the viewer is on, for a `coachmark` function, in the host's own form (`CoachmarkSetting` says which). */
    route?: string | undefined
}) {
    const t = useTranslations('simulator')
    const format = useFormatter()
    const locale = useLocale()
    // Collapsed by default: SSR has no localStorage, so starting expanded would flash the column
    // before the persisted value can be read on mount.
    const [collapsed, setCollapsed] = useState(true)
    const [width, setWidth] = useState<number>(DEFAULT_WIDTH)
    const [activeTab, setActiveTab] = useState<string>('people')
    const [coachDismissed, setCoachDismissed] = useState(true)
    // Drag/hover/focus state for the resize seam. dragRef stashes the pointer-down anchor so a
    // move recomputes width relative to where the drag started (not the last frame).
    const [dragging, setDragging] = useState(false)
    const [seamActive, setSeamActive] = useState(false)
    const dragRef = useRef<{ startX: number; startWidth: number } | null>(null)
    // Stamped as data-hydrated on the pill/panel root once this mount effect has run — i.e. once
    // React has attached the click handlers. The SSR'd pill LOOKS clickable before hydration but
    // silently swallows clicks; Playwright waits for the stamp instead of racing that window.
    const [hydrated, setHydrated] = useState(false)
    // Kept-mounted content (actor frames) mounts only once the host page has loaded — see ./tab-mount.
    const [pageLoaded, setPageLoaded] = useState(false)
    useEffect(() => {
        if (document.readyState === 'complete') {
            // Syncing with an external event (the window's load), so setting state here is the point.
            // eslint-disable-next-line react-hooks/set-state-in-effect
            setPageLoaded(true)
            return
        }
        const onLoad = () => setPageLoaded(true)
        window.addEventListener('load', onLoad, { once: true })
        return () => window.removeEventListener('load', onLoad)
    }, [])

    // Host `extraTabs` slot in between Hooks and Errors — where Actors sat when it was hard-coded — so
    // visual order and the `simulator-tab-<id>` testids are preserved as app tabs register.
    const allTabs: { id: string; label: string }[] = [
        { id: 'people', label: t('peopleTab') },
        ...(mail ? [{ id: 'mail', label: t('mailTab') }] : []),
        ...(messages ? [{ id: 'messages', label: t('messagesTab') }] : []),
        ...(events ? [{ id: 'events', label: t('eventsTab') }] : []),
        ...(jobs ? [{ id: 'jobs', label: t('jobsTab') }] : []),
        ...(hooks ? [{ id: 'hooks', label: t('hooksTab') }] : []),
        ...(llm ? [{ id: 'llm', label: t('llmTab') }] : []),
        ...extraTabs.map((tab) => ({ id: tab.id, label: tab.label })),
        ...(runServerErrorScenario ? [{ id: 'errors', label: t('errorsTab') }] : []),
        ...(snapshots ? [{ id: 'snapshots', label: t('snapshotsTab') }] : []),
        // Tours sits beside Snapshots (state and narrative, in that order) and only when the app has any.
        ...(tours ? [{ id: 'tours', label: t('toursTab') }] : []),
    ]
    // A running tour's focus: its tabs (and Tours), its cast, its kinds of work. Each counts what it left out.
    const focusTabs = focus?.tabs ? [...focus.tabs, 'tours'] : undefined
    const { shown: tabs, hidden: hiddenTabs } = narrow(allTabs, focusTabs, (tab) => tab.id)
    // The tab the panel shows: the one chosen, unless a running tour's focus hides it (a tab remembered from before the
    // tour, say). Then the first tab the focus leaves on this host, so the content never belongs to a tab whose button
    // is gone, nor to a tab this host does not have.
    const shownTab = tabs.some((tab) => tab.id === activeTab)
        ? activeTab
        : (tabs.find((tab) => tab.id !== 'tours')?.id ?? tabs[0]?.id ?? 'people')
    const mountState = { activeTab: shownTab, collapsed, pageLoaded }
    // A kept-mounted tab hidden behind the collapsed pill still needs its panel in the DOM, at the
    // SAME tree position it had while expanded — an iframe that moves is an iframe that reloads.
    const keepPanel = !collapsed || extraTabs.some((tab) => tabMount(tab, mountState) === 'hidden')
    // A core tab's content shows only in an expanded panel (the hidden kept-alive panel holds nothing else).
    const showing = (tab: string) => !collapsed && shownTab === tab
    // The person the app shows now stays listed, cast or not: the People tab never hides who you are.
    const focusPeople =
        focus?.people && viewpoint && !focus.people.includes(viewpoint) ? [...focus.people, viewpoint] : focus?.people
    const { shown: shownPeople, hidden: hiddenPeople } = narrow(people, focusPeople, (row) => row.key, true)
    const { shown: shownJobs, hidden: hiddenJobs } = narrow(jobs?.jobs ?? [], focus?.jobKinds, (job) => job.kind)
    const focusOthers = (count: number) =>
        count > 0 ? (
            <Text size="xs" c="gray.6" mt="xs" data-testid="simulator-focus-others">
                {t('focusOthers', { count })}
            </Text>
        ) : null

    const totalUnread = people.reduce((sum, person) => sum + person.unreadMail, 0)
    const badgeRef = useRef<HTMLDivElement | null>(null)
    // Focus follows a toggle (WCAG 2.4.3): the control the user pressed unmounts (the pill) or is hidden with the panel
    // (Hide), so focus goes to the one that replaces it. Only after toggle(): the first render and a collapsed state
    // restored from localStorage never move focus on page load.
    const pillRef = useRef<HTMLButtonElement | null>(null)
    const collapseRef = useRef<HTMLButtonElement | null>(null)
    const focusAfterToggle = useRef(false)
    // The coachmark: what the app's setting says for this route, and (off the default spot) where that puts it.
    const coachSetting = typeof coachmark === 'function' ? coachmark(route) : coachmark
    const coachPlacement = coachSetting === false ? null : (coachSetting?.placement ?? DEFAULT_COACHMARK_PLACEMENT)
    const coachRef = useRef<HTMLElement | null>(null)
    const [coachSpot, setCoachSpot] = useState<{ placement: CoachmarkPlacement; left: number; top: number } | null>(
        null,
    )
    const prevUnread = useRef(totalUnread)

    useEffect(() => {
        // Reading localStorage is an external-system sync (SSR has none), so this legitimately
        // sets state from an effect rather than during render.
        const storedCollapsed = readStoredCollapsed()
        // The tabs this host wires (core and extra): a persisted app tab survives a reload, and one this host
        // does not show falls back to People.
        const storedTab = readStoredTab([...allTabs.map((tab) => tab.id), ...laterTabs])
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setCollapsed(storedCollapsed)
        setWidth(readStoredWidth())
        setActiveTab(storedTab)
        setCoachDismissed(readCoachDismissed())
        setHydrated(true)
        onExpandedChange?.(!storedCollapsed)
        onTabChange?.(storedTab)
        reportedTab.current = storedTab
        // Intentionally mount-only: syncs the caller's poll loop with the persisted state once.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    useEffect(() => {
        // Unmount-mid-drag safety net: pointerdown disables text selection on <body> and pointerup
        // restores it, but if the panel ever unmounts between the two the restore must still run.
        return () => {
            document.body.style.userSelect = ''
        }
    }, [])

    useEffect(() => {
        // Collapsed feedback channel: when new mail lands, the pill's badge pulses (Web Animations
        // API — no global CSS). Expanded feedback goes through the notice strip instead.
        if (totalUnread > prevUnread.current && collapsed) {
            badgeRef.current?.animate(
                [{ transform: 'scale(1)' }, { transform: 'scale(1.35)' }, { transform: 'scale(1)' }],
                { duration: 500, iterations: 3 },
            )
        }
        prevUnread.current = totalUnread
    }, [totalUnread, collapsed])

    // A coachmark off its default spot is placed by measuring the pill (its width moves with its label and badge) and
    // itself, so it is hidden until it has a spot. The default needs none: it keeps the fixed offsets it always had.
    const coachVisible = hydrated && !coachDismissed && collapsed && focus?.pill !== 'hidden' && coachPlacement !== null
    useEffect(() => {
        if (!coachVisible || coachPlacement === null || coachPlacement === DEFAULT_COACHMARK_PLACEMENT) return
        const place = () => {
            const pillEl = pillRef.current
            const box = coachRef.current
            if (!pillEl || !box) return
            // The visible viewport: the root's client box leaves out a scrollbar, which `innerWidth` includes.
            const root = document.documentElement
            const spot = coachmarkPosition(
                coachPlacement,
                pillEl.getBoundingClientRect(),
                box.getBoundingClientRect(),
                { width: root.clientWidth || window.innerWidth, height: root.clientHeight || window.innerHeight },
            )
            setCoachSpot((prev) =>
                prev && prev.placement === coachPlacement && prev.left === spot.left && prev.top === spot.top
                    ? prev
                    : { placement: coachPlacement, ...spot },
            )
        }
        place()
        window.addEventListener('resize', place)
        // A scrollbar appearing after a client navigation moves the fixed pill without a `resize`, and a web font
        // arriving re-wraps the bubble: watch the pill, the bubble and the page's own box.
        const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
        if (pillRef.current) observer?.observe(pillRef.current)
        if (coachRef.current) observer?.observe(coachRef.current)
        observer?.observe(document.documentElement)
        return () => {
            window.removeEventListener('resize', place)
            observer?.disconnect()
        }
    }, [coachVisible, coachPlacement, totalUnread, locale])

    useEffect(() => {
        if (!focusAfterToggle.current) return
        focusAfterToggle.current = false
        ;(collapsed ? pillRef : collapseRef).current?.focus()
    }, [collapsed])

    // The tour bar's Simulator button: a new request opens a collapsed panel and closes an open one. The value it
    // mounts with is not a request.
    const seenRequest = useRef(expandRequest)
    useEffect(() => {
        if (expandRequest === seenRequest.current) return
        seenRequest.current = expandRequest
        toggle(false)
        // Only a new request toggles; `toggle` reads the state it is called with.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [expandRequest])

    // The host polls the tab it was last told about: tell it whenever the one the panel shows changes, a tour's focus
    // moving it away and back included. Null until the mount effect has told it the first time.
    const reportedTab = useRef<string | null>(null)
    useEffect(() => {
        if (reportedTab.current === null || reportedTab.current === shownTab) return
        reportedTab.current = shownTab
        onTabChange?.(shownTab)
        // Only when what shows changes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [shownTab])

    function dismissCoach() {
        setCoachDismissed(true)
        window.localStorage.setItem(COACH_KEY, 'true')
    }

    /** Open or close. `moveFocus` false for the tour bar's button: focus stays on the bar, never in the guarded panel. */
    function toggle(moveFocus = true) {
        const next = !collapsed
        focusAfterToggle.current = moveFocus
        setCollapsed(next)
        window.localStorage.setItem(COLLAPSED_KEY, String(next))
        if (!coachDismissed) dismissCoach()
        onExpandedChange?.(!next)
        if (!next) onRefresh?.()
    }

    function persistWidth(next: number) {
        window.localStorage.setItem(WIDTH_KEY, String(next))
    }

    function onSeamPointerDown(event: PointerEvent<HTMLDivElement>) {
        // preventDefault stops the browser's own text-selection/drag; pointer capture keeps events
        // coming to the seam even as the cursor crosses the mail iframe (the primary drag fix).
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        dragRef.current = { startX: event.clientX, startWidth: width }
        document.body.style.userSelect = 'none'
        setDragging(true)
    }

    function onSeamPointerMove(event: PointerEvent<HTMLDivElement>) {
        if (!dragRef.current) return
        const { startX, startWidth } = dragRef.current
        // The seam is on the panel's LEFT edge, so moving left (smaller clientX) widens the panel.
        setWidth(clampWidth(startWidth + (startX - event.clientX)))
    }

    function endSeamDrag(event: PointerEvent<HTMLDivElement>) {
        if (!dragRef.current) return
        dragRef.current = null
        document.body.style.userSelect = ''
        setDragging(false)
        try {
            event.currentTarget.releasePointerCapture(event.pointerId)
        } catch {
            // capture may already be gone (pointercancel) — nothing to release.
        }
        // Persist the latest committed width without a stale closure over `width`.
        setWidth((current) => {
            persistWidth(current)
            return current
        })
    }

    function onSeamKeyDown(event: KeyboardEvent<HTMLDivElement>) {
        let next: number | null = null
        if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = width + WIDTH_STEP
        else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = width - WIDTH_STEP
        else if (event.key === 'Home') next = MIN_WIDTH
        else if (event.key === 'End') next = MAX_WIDTH
        if (next === null) return
        event.preventDefault()
        const clamped = clampWidth(next)
        setWidth(clamped)
        persistWidth(clamped)
    }

    function resetWidth() {
        setWidth(DEFAULT_WIDTH)
        persistWidth(DEFAULT_WIDTH)
    }

    function selectTab(tab: string) {
        setActiveTab(tab)
        window.localStorage.setItem(TAB_KEY, tab)
        onTabChange?.(tab)
        reportedTab.current = tab
    }

    // A tour told through its own overlays hides the pill; the tour bar's Simulator button is then the way in.
    const pill =
        collapsed && focus?.pill !== 'hidden' ? (
            <>
                {hydrated && !coachDismissed && coachPlacement !== null ? (
                    <Box
                        component="aside"
                        ref={coachRef}
                        aria-label={t('pillLabel')}
                        data-testid="simulator-coachmark"
                        data-placement={coachPlacement}
                        style={{
                            position: 'fixed',
                            ...(coachPlacement === DEFAULT_COACHMARK_PLACEMENT
                                ? { bottom: 132, right: 16 }
                                : coachSpot?.placement === coachPlacement
                                  ? { left: coachSpot.left, top: coachSpot.top, width: 'max-content' }
                                  : { left: 0, top: 0, width: 'max-content', visibility: 'hidden' }),
                            zIndex: 1000,
                            maxWidth: 250,
                            background: '#1a1b1e',
                            color: '#f8f9fa',
                            border: '1px solid #373a40',
                            borderRadius: 10,
                            padding: '10px 12px',
                            boxShadow: '0 2px 10px rgba(0,0,0,0.35)',
                            // Visual-only: the bubble floats over app content, so it must never
                            // swallow the app's clicks — only the dismiss button is interactive
                            // (and opening the pill dismisses it too).
                            pointerEvents: 'none',
                        }}
                    >
                        <Group justify="space-between" wrap="nowrap" align="start" gap="xs">
                            <Text size="xs" c="gray.2">
                                {t('coachmark')}
                            </Text>
                            <UnstyledButton
                                aria-label={t('coachmarkDismissAriaLabel')}
                                data-testid="simulator-coachmark-dismiss"
                                onClick={dismissCoach}
                                style={{
                                    color: '#f8f9fa',
                                    fontSize: 12,
                                    fontWeight: 700,
                                    lineHeight: 1,
                                    pointerEvents: 'auto',
                                }}
                            >
                                {t('coachmarkDismiss')}
                            </UnstyledButton>
                        </Group>
                    </Box>
                ) : null}
                <UnstyledButton
                    ref={pillRef}
                    data-testid="simulator-pill"
                    data-hydrated={hydrated ? 'true' : undefined}
                    onClick={() => toggle()}
                    style={{
                        position: 'fixed',
                        bottom: 76,
                        right: 16,
                        zIndex: 1000,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        background: '#1a1b1e',
                        color: '#f8f9fa',
                        borderRadius: 999,
                        padding: '10px 18px',
                        border: '1px solid #373a40',
                        boxShadow: '0 2px 10px rgba(0,0,0,0.35)',
                    }}
                >
                    {/* Named by its content, never an aria-label (WCAG 2.5.3 Label in Name): the visible
                    "Simulator", then a visually hidden ", 3 unread emails, open the panel" (Chromium
                    computes "Simulator , 3 unread…": the hidden text is absolutely positioned, which it
                    pads with a space). The badge is
                    aria-hidden because the hidden text says its count with a unit; both use the same
                    locale number format, so the digits a voice user sees are the ones in the name. axe
                    4.14 reads label and badge as one word ("Simulator3"), which no aria-label contains. */}
                    <Text size="sm" fw={600} c="gray.0">
                        {t('pillLabel')}
                        <VisuallyHidden>
                            {totalUnread > 0 ? t('pillUnreadSuffix', { count: totalUnread }) : t('pillSuffix')}
                        </VisuallyHidden>
                    </Text>
                    {totalUnread > 0 ? (
                        <Text
                            ref={badgeRef}
                            aria-hidden
                            size="xs"
                            fw={700}
                            style={{ background: '#c92a2a', color: '#fff', borderRadius: 999, padding: '1px 8px' }}
                        >
                            {format.number(totalUnread)}
                        </Text>
                    ) : null}
                </UnstyledButton>
            </>
        ) : null

    // The person the panel is currently "watching" — powers the header chip so it's always clear
    // whose world this is, even before switching tabs.
    const person = people.find((person) => person.key === viewpoint) ?? null

    const panel = keepPanel ? (
        <Box
            component="aside"
            aria-label={t('panelTitle')}
            data-testid="simulator-panel"
            data-hydrated={hydrated ? 'true' : undefined}
            style={{
                width,
                flexShrink: 0,
                // Sticky so the panel stays docked while a long main pane scrolls (the inner
                // content box below is the scroll container for the panel's own overflow). Sticky
                // is a positioned value, so the absolute resize seam anchors to this box.
                position: 'sticky',
                top: 0,
                height: '100vh',
                alignSelf: 'flex-start',
                display: collapsed ? 'none' : 'flex',
                flexDirection: 'column',
                background: '#1a1b1e',
                color: '#f8f9fa',
                borderLeft: '1px solid #373a40',
            }}
        >
            {/* Draggable resize seam on the panel's left edge — a focusable separator so keyboard
                users can size the panel too (arrows step, Home/End jump, double-click resets). */}
            <Box
                role="separator"
                tabIndex={0}
                aria-orientation="vertical"
                aria-label={t('widthLabel')}
                aria-valuenow={width}
                aria-valuemin={MIN_WIDTH}
                aria-valuemax={MAX_WIDTH}
                data-testid="simulator-resize"
                onPointerDown={onSeamPointerDown}
                onPointerMove={onSeamPointerMove}
                onPointerUp={endSeamDrag}
                onPointerCancel={endSeamDrag}
                onKeyDown={onSeamKeyDown}
                onDoubleClick={resetWidth}
                onMouseEnter={() => setSeamActive(true)}
                onMouseLeave={() => setSeamActive(false)}
                onFocus={() => setSeamActive(true)}
                onBlur={() => setSeamActive(false)}
                style={{
                    position: 'absolute',
                    top: 0,
                    bottom: 0,
                    left: -3,
                    width: 7,
                    zIndex: 3,
                    cursor: 'col-resize',
                    touchAction: 'none',
                    background: seamActive || dragging ? 'rgba(77,171,247,0.6)' : 'transparent',
                }}
            />
            <Stack gap="xs" p="sm" style={{ borderBottom: '1px solid #373a40' }}>
                <Group justify="space-between" wrap="nowrap" gap="xs">
                    <Text fw={700} c="gray.0">
                        {t('panelTitle')}
                    </Text>
                    <Group gap="xs" wrap="nowrap">
                        {onLocaleChange && LOCALES.length > 1 ? (
                            <SegmentedControl
                                aria-label={t('localeLabel')}
                                data-testid="simulator-locale"
                                size="xs"
                                value={locale}
                                data={[...LOCALES]}
                                onChange={(value) => onLocaleChange(value)}
                            />
                        ) : null}
                        <UnstyledButton
                            ref={collapseRef}
                            data-testid="simulator-collapse"
                            aria-label={t('collapseAriaLabel')}
                            onClick={() => toggle()}
                            style={{
                                fontSize: 12,
                                fontWeight: 600,
                                color: '#f8f9fa',
                                border: '1px solid #373a40',
                                borderRadius: 6,
                                padding: '4px 10px',
                            }}
                        >
                            {t('collapseButton')}
                        </UnstyledButton>
                    </Group>
                </Group>
                {/* role="group" so the aria-label is permitted (ARIA prohibits naming a generic
                    div — the a11y sweep's axe pass enforces that). */}
                <Group
                    gap="xs"
                    wrap="nowrap"
                    role="group"
                    data-testid="simulator-person"
                    aria-label={t('personChipLabel')}
                    style={{ minWidth: 0 }}
                >
                    <Text size="xs" c="gray.4" truncate>
                        {person ? (person.name ?? person.email) : t('personChipSignedOut')}
                    </Text>
                    {person?.status === 'invited' ? (
                        <Text size="xs" c="gray.3" style={{ ...chipStyle, flexShrink: 0 }}>
                            {t('peopleInvitedBadge')}
                        </Text>
                    ) : null}
                </Group>
            </Stack>
            <Group gap={4} p="xs" wrap="wrap" style={{ borderBottom: '1px solid #373a40' }}>
                {tabs.map((tab) => (
                    <UnstyledButton
                        key={tab.id}
                        data-testid={`simulator-tab-${tab.id}`}
                        onClick={() => selectTab(tab.id)}
                        style={{
                            fontSize: 12,
                            fontWeight: 700,
                            color: '#f8f9fa',
                            background: shownTab === tab.id ? 'rgba(255,255,255,0.12)' : 'transparent',
                            borderRadius: 6,
                            padding: '6px 8px',
                        }}
                    >
                        {tab.label}
                    </UnstyledButton>
                ))}
                {focusOthers(hiddenTabs)}
            </Group>
            {/* The sticky aside is viewport-height, so this box really scrolls — it needs to be
                keyboard-focusable (scrollable-region-focusable) for arrow-key scrolling. While
                dragging the seam, pointerEvents:none lets the capture ride over the mail iframe. Its foot keeps
                clear of a running tour's bar (`--sssb-tour-clearance`, safeinsights/sssb#634), so its last row can
                scroll above the bar rather than sit under it. */}
            <Box
                role="region"
                aria-label={t('panelTitle')}
                tabIndex={0}
                style={{
                    flex: 1,
                    overflowY: 'auto',
                    padding: 'var(--mantine-spacing-sm)',
                    paddingBottom: 'calc(var(--mantine-spacing-sm) + var(--sssb-tour-clearance, 0px))',
                    pointerEvents: dragging ? 'none' : undefined,
                }}
            >
                {showing('people') ? (
                    <>
                        {/* Either/or, never both: signed out, the hint has to explain that picking
                            anyone signs you in; signed in, it explains what clicking a row does. Both
                            carry the same invited-row caveat, because selecting an invited person is a
                            viewpoint change and not a sign-in (see world.ts's `invited:` branch). */}
                        <Text size="xs" c="gray.5" mb="sm">
                            {signedIn ? t('peopleHint') : t('signedOutHint')}
                        </Text>
                        <PeopleApp
                            people={shownPeople}
                            viewpoint={viewpoint}
                            onSelect={onSelect}
                            authenticatorCode={authenticatorCode}
                        />
                        {focusOthers(hiddenPeople)}
                    </>
                ) : null}
                {showing('mail') && mail ? (
                    <Stack gap="lg">
                        {inbound ? <InboundApp {...inbound} /> : null}
                        <MailApp {...mail} />
                    </Stack>
                ) : null}
                {showing('events') && events ? <EventsApp events={events} audit={audit ?? []} /> : null}
                {showing('jobs') && jobs ? (
                    <>
                        <JobsApp {...jobs} jobs={shownJobs} />
                        {focusOthers(hiddenJobs)}
                    </>
                ) : null}
                {showing('messages') && messages ? <MessagesApp messages={messages} /> : null}
                {showing('hooks') && hooks ? <HooksApp {...hooks} /> : null}
                {showing('llm') && llm ? <LlmApp {...llm} /> : null}
                {/* App tabs render their host-built content here (between Hooks and Errors). An ordinary
                    tab's live content (iframe / mounted node) unmounts with it; a keepMounted one is there
                    from page load, stays put, and is only hidden (./tab-mount). */}
                {extraTabs.map((tab) => {
                    const mount = tabMount(tab, mountState)
                    return mount === 'none' ? null : (
                        <Box key={tab.id} style={mount === 'hidden' ? { display: 'none' } : undefined}>
                            {tab.content}
                        </Box>
                    )
                })}
                {showing('errors') && runServerErrorScenario ? (
                    <Box style={lightBoxStyle}>
                        <ErrorsApp runServerScenario={runServerErrorScenario} />
                    </Box>
                ) : null}
                {showing('snapshots') && snapshots ? <SnapshotsApp {...snapshots} /> : null}
                {showing('tours') && tours ? <ToursApp {...tours} /> : null}
            </Box>
            {/* Notices overlay the panel's bottom edge (absolute, not in flow) so a transient
                confirmation never shoves the scroll body — no layout shift when one appears. */}
            {notices.length > 0 ? (
                <Box
                    role="status"
                    p="xs"
                    style={{
                        position: 'absolute',
                        bottom: 0,
                        left: 0,
                        right: 0,
                        zIndex: 2,
                        background: '#1a1b1e',
                        borderTop: '1px solid #373a40',
                    }}
                >
                    {notices.map((notice) => (
                        <Text key={notice.id} size="xs" c="yellow.3" data-testid="simulator-notice">
                            {notice.text}
                        </Text>
                    ))}
                </Box>
            ) : null}
        </Box>
    ) : null

    return (
        <>
            {pill}
            {panel}
        </>
    )
}
