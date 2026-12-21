import { findOrg, findTenant, type SeedPerson } from '@sssb/app-config/seed'
import { presets } from '@sssb/app-config/presets'
import { Anchor, Badge, Button, Group, localStorageColorSchemeManager, Stack, Text } from '@mantine/core'
import { useTranslations } from 'next-intl'
import { type ComponentType, type ReactElement, type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { AcceptancesSection } from '../components/agreements/acceptances-section'
import { AgreementAdvisoryBanner } from '../components/agreements/agreement-advisory-banner'
import { AgreementGate } from '../components/agreements/agreement-gate'
import type { AppFrameProps } from '../components/app-frame'
import { AppHeader } from '../components/app-header'
import { AcceptInviteScreen, type AcceptInviteState } from '../components/auth/accept-invite-screen'
import { OrgSwitcher } from '../components/auth/org-switcher'
import { PeoplePicker } from '../components/auth/people-picker'
import { type SecondFactor, SecondFactorStep } from '../components/auth/second-factor-step'
import { SecurityScreen } from '../components/auth/security-screen'
import { checkDemoTokenInput } from './token-twin'
import { useSecondFactorStepUp } from '../components/auth/second-factor-step-up'
import type { DemoFillAppKinds } from '../components/demo-fill/app-kinds'
import { DemoFillProvider, nameFromPeople } from '../components/demo-fill/control'
import { SignInScreen } from '../components/auth/sign-in-screen'
import { UserMenu } from '../components/auth/user-menu'
import { type CoachmarkSetting, SimulatorPanel, type SimulatorExtraTab } from '../components/simulator/simulator-panel'
import type { ScrubResult } from '../components/simulator/errors-app'
import type { HookDeliveryRow, HookEndpointRow } from '../components/simulator/hooks-app'
import { DemoBanner } from '../components/demo-banner'
import { NotificationBell, type NotificationItem } from '../components/notifications/notification-bell'
import { NotificationPrefsSection } from '../components/notifications/notification-prefs-section'
import { OrgScreen, type OrgMember } from '../components/org-screen'
import { PersonalTokensSection } from '../components/personal-tokens/personal-tokens-section'
import { YourDataSection } from '../components/personal-data/your-data-section'
import { ProfileScreen } from '../components/profile-screen'
import { ThemeProvider, type ThemeProviderProps } from '../components/theme-provider'
import type { ScreenLayoutProps } from '../components/parts'
import { WebhookEndpointsCard } from '../components/webhook-endpoints-card'
import { type Locale, LOCALES } from '../core/locale'
import { NOTIFICATION_CHANNELS_IN_USE, unreadCount } from '../core/notifications'
import { resolveWorldStart } from '../core/presets'
import { canManageOrg, grantableRoles } from '../core/roles'
import { WEBHOOK_ENDPOINTS_OFFERED, WEBHOOK_EVENT_KINDS } from '../core/webhook-events'
import { scrubEvent } from '../observability/scrub'
import { getTenantTheme } from '../theme'
import { AUDIT_ROUTE, AuditListRoute } from './audit-list-route'
import { go, matchHashRoute } from './hash-route'
import { PersonalDataHeldNoticeRoute, PersonalDataOperatorsRoute } from './personal-data-screens'
import type { TourEnd } from './tour/running-tour'
import { reloadEndedATour, useTours } from './tour/use-tours'
import type { DemoWorld } from './contracts'

/**
 * The static demo's SHELL: the frame every app-on-SSSB gets for free from `file://` — the header, the
 * framework's own screens (sign-in, accept-invite, profile, team, the blocking access gate), the
 * Simulator panel wired to the whole simulated world, the tour engine that can drive all of it
 * (./tour/), and the routing between them.
 *
 * An app's composition root supplies only the parts that are its own: its landing screen, its nav, its
 * dashboard, and its Simulator tabs. Everything else here is the same code the server host renders —
 * these screens are router-agnostic precisely so this file can exist (ADR-0006).
 */

async function runServerErrorScenario(): Promise<ScrubResult> {
    // Mirrors /api/dev/error's synthetic payload — the static shell has no server, so the
    // "server" scenario just scrubs the same shape entirely in the browser.
    const base = {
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
    return { raw: structuredClone(base), scrubbed: scrubEvent(structuredClone(base)) }
}

/**
 * What an app may ask of the shell's own account screens: what every page screen takes, the layout keys (`ScreenLayout`)
 * and `headingId`, the id of the app's own heading for the page (the screen then renders no `h1`, and the security
 * screen focuses that heading where it would focus its own).
 */
export type DemoShellScreenOptions = ScreenLayoutProps

/**
 * What an app may ask of the shell's security screen: the screen options, and where its link back to the app leads.
 * `homeHref` left out is the dashboard, `#/dashboard`; another address is used as given; `undefined`, given on purpose
 * (`{ homeHref: undefined }`), leaves the link out, as a page does on the server where the app's own header is
 * already above it. The shell mounts no `SecurityScreenContext`, so no `homeHref` from one stands in for it.
 */
export type DemoShellSecurityOptions = DemoShellScreenOptions & { homeHref?: string | undefined }

/**
 * The shell's own account screens, bound to the simulated world, for an app's page to hold (`appRoute`'s third
 * argument). Each returns a new element: render it where the page shows the screen.
 */
export interface DemoShellKit {
    /** The person's security screen, as the shell's `security` route shows it. */
    security: (options?: DemoShellSecurityOptions) => ReactElement
    /** The person's profile, as the shell's `profile` route shows it. */
    profile: (options?: DemoShellScreenOptions) => ReactElement
}

/** What `appRoute` is told beside the route and the person. */
export interface DemoShellAppRouteContext {
    /**
     * The team the person acts in: the active team while the shell renders; at sign-in, the team they will land in,
     * their first, as the demo's sign-in sets it. Scope what the page shows to it.
     */
    activeOrg: string
    /** The shell's own account screens, for a page of the app's that holds one. */
    kit: DemoShellKit
}

/** What the app's signed-out screens, `welcome` and `signedOut`, are told. */
export interface DemoShellSignedOutContext {
    /** The route, the hash without its `#/`, query included, as `appRoute` reads it: `''` on the welcome route. */
    route: string
    /**
     * Signs that person in through the shell's own path: they land on `route` when SSSB or the app's `appRoute` can show
     * it for them, and on the dashboard otherwise, as the server's `signin?returnTo=` does. A person with an
     * authenticator app is not signed in by it: the shell's own code step takes the screen's place, on the same route,
     * and the person lands once the code is taken (its back button returns to this screen).
     */
    signIn: (personId: string) => void
    /**
     * The person who just signed out (the world's `signedOutPerson`), for a "back as …": `null` before anybody has, after
     * a reset, once that person is erased, and for a signed-in person, whom the welcome screen is shown to as well.
     */
    signedOutPerson: SeedPerson | null
}

export interface DemoShellProps {
    world: DemoWorld
    locale: Locale
    onLocaleChange: (locale: Locale) => void
    /**
     * The app's signed-out landing screen — the welcome route, and the fallback for anything unknown. A function is
     * rendered as a component (it may use hooks) and told who just signed out and how to sign somebody in
     * (`DemoShellSignedOutContext`). A reload that ended a tour lands here, whatever route the tour had reached: the
     * world the tour stood on is gone, and nobody is signed in.
     */
    welcome: ReactNode | ((at: DemoShellSignedOutContext) => ReactNode)
    /** The app's primary nav, slotted into the framework header. */
    nav: ReactNode
    /** The app's dashboard. Called ONLY once a person is signed in and no gate blocks them, so it
     *  gets a non-null person rather than having to re-check what the shell already decided. */
    dashboard: (person: SeedPerson) => ReactNode
    /** App-registered Simulator tabs (@sssb/app-config/simulator), composed by the app. */
    extraTabs: SimulatorExtraTab[]
    /** The product's display name for the header. REQUIRED, and passed straight to AppHeader — see the
     *  note there on why the framework catalog no longer carries a default for it. */
    appName: ReactNode
    /**
     * Where the header's product name leads: the shell's own header gets it, and an app `frame` is handed it as its
     * `homeHref`. It defaults to the welcome route, `#/`, the demo's front door, the screen a signed-out visitor starts from; the
     * server's frame leads to the dashboard. A person's page is kept across the visit (safeinsights/sssb#662). Give
     * `#/dashboard` for the same place as the server.
     */
    homeHref?: string
    /** The app's legal links or text for the sign-in and accept-invite screens, as its server pages pass them. */
    legal?: ReactNode
    /**
     * Shows the profile's "Personal API tokens" section over the world's twin of the token store (safeinsights/sssb#986).
     * Off by default: pass it when the app mounts the section and the kit's `personal-token-handlers` routes on its server,
     * so the demo shows what the server does. Without it the profile has no section and the demo no way to mint a token.
     */
    personalTokens?: boolean
    /**
     * The app's whole signed-out screen (safeinsights/sssb#125), for a visitor who is not signed in, on any route but
     * three, which keep what they show without it: the welcome route (`''`, `#/`), `signin` (the shell's picker, with
     * every seeded person: the second-factor code step is seen and tested there), and `accept-invite/…`. Left out,
     * those visitors see the picker, as they always did. `route` is the hash without its `#/`, query included, as
     * `appRoute` reads it. `signIn(personId)` signs that person in through the shell's own path: they land on `route`
     * when SSSB or the app's `appRoute` can show it for them, and on the dashboard otherwise, as the server's
     * `signin?returnTo=` does. A person with an authenticator app is not signed in by it: the shell's own code step
     * takes the screen's place, on the same route, and the person lands on `route` once the code is taken (its back
     * button returns to this screen). `signedOutPerson` is who just signed out (`DemoShellSignedOutContext`). It is
     * rendered as a component, so it may use hooks. The page's chrome is the app's: it is shown without the app's
     * `frame`, which wraps only signed-in pages.
     */
    signedOut?: (at: DemoShellSignedOutContext) => ReactNode
    /**
     * The app's page frame, the same component its server's protected layout renders (`AppFrameProps`). Given one, the
     * shell renders it around every page of a signed-in person, SSSB's own screens included, the security page too, but
     * what the server serves outside its protected layout: the welcome screen (the welcome route, `signin`, and a route
     * that is no page) and `accept-invite/…`. A person whose session is pending a second factor gets the security page
     * without it, as the server's `(account)` layout serves them. It adds nothing to
     * `nav`, which is the app's alone, as on the server (the operators' personal-data entry included). Without one, the
     * shell's own frame (`AppHeader`) is shown as it always was. Pass a component declared at module level: a new
     * function each render remounts the page.
     */
    frame?: ComponentType<AppFrameProps>
    /**
     * The app's own pages: the screen for a route (the hash without its `#/`, query included; `matchHashRoute` reads
     * one), or `null` for a route that is not the app's, which shows the welcome screen. Asked for a signed-in person no
     * gate holds, after SSSB's own routes, so an app cannot shadow them, but for `profile` and `security`, which it is
     * asked for first: its page for either holds the shell's screen (`at.kit`), and `null` shows the shell's own. A
     * person whose session is pending a second factor always gets the shell's bare security page. Its screen is inside
     * `frame`. Answer a not-found screen, not `null`, for a page of yours whose record is missing. `at.activeOrg` is the
     * team the person acts in. It is called while the shell renders, and at sign-in from an event handler, to learn
     * whether the person signing in at a route can land on it, before the world has signed them in: use no hooks in it,
     * decide from what it is given alone, and return an element (the kit's elements built then are thrown away).
     */
    appRoute?: (route: string, person: SeedPerson, at: DemoShellAppRouteContext) => ReactElement | null
    /**
     * Where the shell's own links to the account pages lead, as hash routes (a leading `#/` is optional): the user menu's
     * profile and security, the step-up's "set one up" link, the profile's link to security and the bell's link to a
     * copy that is ready. Left out, they lead to SSSB's `profile` and `security`. Point one at a page of your own that
     * `appRoute` answers. The security page is known by its route's path and the query values it names, so account tabs
     * told apart by a query are different pages. A session pending a second factor is still sent to `security`, the
     * shell's bare page.
     */
    routes?: { profile?: string | undefined; security?: string | undefined }
    /**
     * Where the bell leads for a notification of the app's own kinds: a hash link, `null` for none, or `undefined` to
     * leave the kind to SSSB (a held erasure, a copy that is ready). The server's bell takes the same answer from the
     * app's own glue.
     */
    notificationHref?: (item: NotificationItem) => string | null | undefined
    /**
     * Where the Simulator's first-visit coachmark sits, `false` for none, or a function of the route answering either,
     * so the app can move it, or turn it off, on the pages where it covers its own layout (`CoachmarkSetting`). The
     * route is the hash without its `#/`, query included, as `appRoute` reads it. Left out, the coachmark sits where it
     * always has. The server's Simulator takes the same prop on `SimulatorHost`, with the page's pathname for a route.
     */
    coachmark?: CoachmarkSetting
    /**
     * Who the app's email comes from, as `Name <address>`: the From line of the email card a tour shows (`showEmail`).
     * The static world sends from no configured address, so the app says who its email would come from. Left out, the
     * card has no From line. The server's Simulator takes the same prop on `SimulatorHost`.
     */
    mailFrom?: string | undefined
    /**
     * Props for the shell's `ThemeProvider` beside the theme, which the shell takes from the signed-in person's tenant:
     * the app's own `cssVariablesResolver`, as its locale layout passes one, its `themeFunctions` (the parts of its theme
     * that are functions or class maps, one object for the app's life), a `colorSchemeManager`, a style nonce.
     */
    themeProvider?: Omit<ThemeProviderProps, 'theme' | 'children'> | undefined
    /**
     * The app's own overlays (a toast region, a floating help button), rendered once at the shell's root inside its
     * theme provider, on every screen, signed out included. Keep them below the Simulator's layer (the guide's UI topic
     * names the z-index bands).
     */
    overlays?: ReactNode
    /**
     * The app's own kinds of secret for the demo fill (`defineDemoFillKinds`, `@sssb/kit/components/demo-fill/app-kinds`),
     * merged with SSSB's: their entries read, and their saves write, the app's in-memory world. A server's
     * `SimulatorHost` takes the same prop. Pass a stable value.
     */
    demoFill?: DemoFillAppKinds | undefined
    /**
     * Told once a guided tour ends (safeinsights/sssb#1133): its id, and whether the viewer finished it (`TourEnd`,
     * `@sssb/kit/demo-static/tour/running-tour`). Called after the commit that ends the tour, so the app can carry on with
     * a step of its own: another tour (`startTour`), a person to sign in as, a card of its own. A tour started over a
     * running one ends the running one, unfinished. While a tour runs, `useRunningTour` reads it.
     */
    onTourEnd?: ((end: TourEnd) => void) | undefined
}

/**
 * SSSB's own pages, as `matchHashRoute` patterns: a person signing in at one lands on it. Every page of SSSB's that
 * the shell renders for a signed-in person is here; a page added to the shell is added here too.
 */
const KIT_ROUTES = ['dashboard', 'profile', 'security', 'org', 'personal-data', AUDIT_ROUTE, 'personal-data/held/:id']

/** A route as `routes` gives it, without a leading `#/` or `/` (anchored, so it removes one prefix at most). */
/**
 * Moves to `route` in place of the current history entry, where `go` adds one. `history.replaceState` fires no
 * `hashchange`, so this fires it, as a browser's `location.replace` of the hash would, for the router to hear.
 */
function replaceRoute(route: string) {
    const oldURL = window.location.href
    window.history.replaceState(window.history.state, '', `#/${route}`)
    window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: window.location.href }))
}

const routeOf = (given: string | undefined, fallback: string) => given?.replace(/^#?\/?/, '') || fallback

/** Whether `route` is the page at `address`: its path, and each query value the address names (an account tab, say). */
function isPage(address: string, route: string): boolean {
    const queryAt = address.indexOf('?')
    const match = matchHashRoute(queryAt === -1 ? address : address.slice(0, queryAt), route)
    if (match === null) return false
    const named = new URLSearchParams(queryAt === -1 ? '' : address.slice(queryAt + 1))
    return [...named].every(([key, value]) => match.search.get(key) === value)
}

/** The twin of the age the showcase's endpoint and invitation routes ask for. */
const GRANT_STEP_UP_MINUTES = 10

/** The app's signed-out screen, or its welcome function, rendered as a component of its own so that it may use hooks. */
function SignedOutSlot({
    render,
    at,
}: {
    render: (at: DemoShellSignedOutContext) => ReactNode
    at: DemoShellSignedOutContext
}) {
    return <>{render(at)}</>
}

export function DemoShell({
    world,
    locale,
    onLocaleChange,
    welcome,
    nav,
    dashboard,
    extraTabs,
    appName,
    homeHref = '#/',
    legal,
    personalTokens = false,
    signedOut,
    frame,
    appRoute,
    routes,
    notificationHref,
    coachmark,
    mailFrom,
    themeProvider,
    overlays,
    demoFill,
    onTourEnd,
}: DemoShellProps) {
    const t = useTranslations('shell')
    const tRequests = useTranslations('personalDataRequests')
    const tAuth = useTranslations('auth')
    const tOrg = useTranslations('org')
    const tActivity = useTranslations('auditList')
    // An invitation the step-up refused: the world did not run, so it has no error of its own to show.
    const [inviteRefused, setInviteRefused] = useState(false)
    const { person, tenant, org, activeOrgSlug, name, route } = world
    // The route without its query: SSSB's own routes read no query but the team's activity, which takes it apart itself.
    const path = route.split('?')[0] ?? ''
    const pd = world.personalData
    // A person whose session lacks a required second factor is kept on the security screen, as the server keeps them;
    // a route they ask for meanwhile is where they are going once they have signed in again.
    const pending = person !== null && world.pendingSecondFactor
    // The theme of the signed-in person's tenant, as the server's locale layout renders it (`getTenantTheme` of the
    // session's tenant), and the deployment's while nobody is, a session still owing its second factor included (the
    // server's `auth.getCurrentUser()` answers null for it): switching to a person of another tenant re-themes the page
    // and the Simulator alike (safeinsights/sssb#105).
    const themeTenant = pending ? undefined : person?.tenantSlug
    const theme = useMemo(() => getTenantTheme(themeTenant), [themeTenant])
    // One color scheme manager for this shell's life: Mantine's default is a new one on every render of the provider,
    // which the shell renders with every change to the world, so it would drop and add its storage listener each time;
    // and one per shell, since a manager holds one listener.
    const [colorSchemeManager] = useState(() => localStorageColorSchemeManager())
    const personId = person?.id ?? ''
    const profileRoute = routeOf(routes?.profile, 'profile')
    const securityRoute = routeOf(routes?.security, 'security')
    // The demo has no server to answer a step-up, so the sensitive action's call answers it here.
    const stepUp = useSecondFactorStepUp(world.secondFactorClient, { securityHref: `#/${securityRoute}` })
    // Who the demo fill's heading names: the person a field names, else the viewpoint, the signed-in person.
    const fillNameOf = useMemo(() => nameFromPeople(world.people, world.viewpoint), [world.people, world.viewpoint])
    /** The twin of a route that asks for a recent second factor before it grants something: refused rejects. */
    const steppedUp = async <T,>(action: () => T | Promise<T>): Promise<T> => {
        let done: { value: T } | null = null
        const answered = await stepUp.run(async () => {
            const asked = world.stepUpNeeded(GRANT_STEP_UP_MINUTES)
            if (asked) return Response.json({ error: 'second-factor-step-up', ...asked }, { status: 403 })
            done = { value: await action() }
            return new Response(null, { status: 204 })
        })
        if (!answered.ok || done === null) throw new Error('a recent second factor was not proved')
        return (done as { value: T }).value
    }
    const granting = (grant: () => unknown) => steppedUp(grant).then(() => undefined)
    const [asked, setAsked] = useState({ personId: '', route: 'dashboard' })
    // Where this person was going: never where somebody else was.
    const destination = asked.personId === personId ? asked.route : 'dashboard'
    // Signing in again moves the hash itself, before this effect hears that the person has gone.
    const leaving = useRef(false)
    useEffect(() => {
        if (!pending) return
        leaving.current = false
        // The hash is read as it is now, never from the route: a second change can arrive before the first is heard.
        const requested = () => window.location.hash.replace(/^#\/?/, '')
        const elsewhere = (wanted: string) =>
            matchHashRoute('security', wanted) === null && matchHashRoute('accept-invite/:id', wanted) === null
        // The app's own security page (`routes.security`) is sent to the bare one too, but is not where they were going:
        // the way on from the security page would lead back to it.
        const onTheWay = (wanted: string) => wanted !== '' && !isPage(securityRoute, wanted)
        const keep = () => {
            const wanted = requested()
            if (leaving.current || !elsewhere(wanted)) return
            if (onTheWay(wanted)) setAsked({ personId, route: wanted })
            go('security')
        }
        const first = requested()
        if (elsewhere(first)) {
            // Where they were going when the session turned out to be pending (a route they signed in at, say).
            if (first !== 'dashboard' && onTheWay(first)) setAsked({ personId, route: first })
            go('security')
        }
        window.addEventListener('hashchange', keep)
        return () => window.removeEventListener('hashchange', keep)
    }, [pending, personId, securityRoute])
    // Where a person this session saw pending was going, kept for the security page they pass their factor on. A frame
    // appears around that page once the session counts, which mounts the screen again; this keeps its way on.
    const onSecurityPage = path === 'security' || isPage(securityRoute, route)
    const [passed, setPassed] = useState<{ personId: string; route: string } | null>(null)
    if (pending && (passed?.personId !== personId || passed.route !== destination)) {
        setPassed({ personId, route: destination })
    } else if (!pending && passed !== null && (passed.personId !== personId || !onSecurityPage)) {
        setPassed(null)
    }
    const continueTo =
        !pending && passed !== null && passed.personId === personId && onSecurityPage ? `#/${passed.route}` : undefined
    // A person who signed in again to finish is sent on to where they were going, wherever the sign-in landed them.
    const returning = useRef<{ personId: string; route: string } | null>(null)
    useEffect(() => {
        if (person === null || pending || returning.current === null) return
        if (returning.current.personId === person.id) go(returning.current.route)
        returning.current = null
    }, [person, pending])
    // Scripted walkthroughs. The engine reads the app's registered tours off the seam itself, so an
    // app gets the Tours tab (and the ghost cursor) by registering a tour and nothing else. This host
    // can start a tour from `'reset'` or from any registered demo preset — both are in memory (waiting
    // only for an app's own `onReset` that answers a promise), so unlike the server host the tour never
    // has to survive a reload to start. A SAVED
    // snapshot lives in a server's `.data/`, which this host does not have: answering false records the
    // tour's start as a miss, so a tour that only works on a server fails the `file://` walkthrough gate.
    // The preset a load is replaying for. Static replays run one step per commit, so a load takes several
    // renders; while it does, the Snapshots tab disables the other world rewrites, as the server host does.
    const [busyPreset, setBusyPreset] = useState<string | null>(null)
    // Only the LATEST load may clear it: a second load (or a tour starting from a preset) resets the
    // world, which settles the first load's promise — and that settle must not mark the world idle while
    // the second one is still replaying.
    const loadSeq = useRef(0)
    function loadPreset(id: string): Promise<boolean> {
        const mine = (loadSeq.current += 1)
        setResetting(false)
        setBusyPreset(id)
        return world.applyPreset(id).finally(() => {
            if (loadSeq.current === mine) setBusyPreset(null)
        })
    }
    // A reset whose app rows are still coming back (`onReset` answered a promise): the Snapshots tab shows the world busy,
    // as for a preset's load, and a later load or reset takes the busy state over, as one load does another's.
    const [resetting, setResetting] = useState(false)
    /** Resets the world, the app's rows too: answers whether this reset is still the latest once they are back. */
    function reset(): Promise<boolean> {
        const mine = (loadSeq.current += 1)
        setBusyPreset(null)
        setResetting(true)
        const latest = () => loadSeq.current === mine
        let answered: void | Promise<void>
        try {
            answered = world.resetWorld()
        } catch (error) {
            // An app's `onReset` that throws: the tab is not left busy for good, and the throw is the app's to see.
            if (latest()) setResetting(false)
            throw error
        }
        return Promise.resolve(answered).then(() => {
            if (latest()) setResetting(false)
            return latest()
        })
    }
    // A reload that ended a tour (this world lives in the page, so the engine ends it rather than resume it into a world
    // that is gone) lands on the welcome page, not the tour's address, which would ask a signed-out viewer to sign in.
    // Read while this first renders: the engine's first effect clears the marker it is read from. The landing takes the
    // tour's address's place in the history, so Back does not return to the page the tour had reached.
    const [reloadEnded] = useState(reloadEndedATour)
    useEffect(() => {
        if (reloadEnded) replaceRoute('')
    }, [reloadEnded])

    const tours = useTours({
        // This world lives in the page: a reload rebuilds it from nothing, so a tour must not resume into it (#619).
        worldSurvivesReload: false,
        onSnapshot: async (snapshot) => {
            const start = resolveWorldStart(snapshot, presets)
            // The tour starts once the app's own rows are back too, as from a preset.
            if (start.kind === 'reset') return reset()
            if (start.kind === 'preset') return loadPreset(start.preset.id)
            return false
        },
        // The tour stage reads the People tab's own rows and switches through its own path, in memory here.
        stage: {
            people: () => world.people,
            viewpoint: () => world.viewpoint,
            select: async (key) => {
                if (!world.people.some((row) => row.key === key)) return false
                world.selectPerson(key)
                return true
            },
            // Rebuilt each render, and read by the engine through the latest one: the world as it is now.
            mail: async () => world.mail.all,
            jobs: async () => world.jobs,
            mailFrom,
        },
        onTourEnd,
    })

    /** The shell's own account screens for this person, bound to the world: its routes' screens, and `appRoute`'s kit. */
    const kitFor = (who: SeedPerson): DemoShellKit => ({
        // Keyed by person: the screen starts from the state it is given, so another person gets a screen of their own.
        security: (options = {}) => (
            <SecurityScreen
                key={who.id}
                client={world.secondFactorClient}
                initial={world.secondFactorState}
                homeHref="#/dashboard"
                {...(continueTo === undefined ? {} : { continueTo })}
                {...options}
            />
        ),
        profile: (options = {}) => (
            <ProfileScreen
                initial={{ name, locale }}
                secondFactor={world.secondFactorState}
                onSecurity={() => go(securityRoute)}
                email={who.email}
                locales={[...LOCALES]}
                onSave={async (values) => {
                    world.saveProfile({ name: values.name })
                    onLocaleChange(values.locale as Locale)
                }}
                extraSection={
                    <>
                        <NotificationPrefsSection
                            prefs={world.notifPrefs[`${who.id}:${activeOrgSlug}`] ?? []}
                            onToggle={async (kind, channel, enabled) => world.toggleNotifPref(kind, channel, enabled)}
                        />
                        <AcceptancesSection
                            acceptances={world.acceptances
                                .filter((x) => x.userId === who.id)
                                .map((x) => {
                                    const a = world.agreements.find((ag) => ag.id === x.agreementId)
                                    return {
                                        agreementId: x.agreementId,
                                        title: a?.title ?? x.agreementId,
                                        kind: a?.kind ?? '',
                                        version: x.version,
                                        acceptedAt: x.acceptedAt,
                                    }
                                })
                                .sort((a, b) => b.acceptedAt.localeCompare(a.acceptedAt))}
                        />
                        {pd.selfView ? (
                            <YourDataSection
                                view={pd.selfView}
                                onRequestExport={pd.requestExport}
                                onDownload={pd.downloadExport}
                                onRequestErase={pd.requestErase}
                                onCancelErase={pd.cancelErase}
                            />
                        ) : null}
                        {personalTokens ? (
                            <PersonalTokensSection
                                // Keyed by person, as the security screen is: another person on this route starts fresh.
                                key={who.id}
                                tokens={world.personalTokens.list()}
                                nowMs={world.personalTokens.nowMs()}
                                // A token outlives the session, so a mint asks for a recent second factor, as the server's
                                // does, but only once its label and expiry are fine, which the server checks first.
                                onMint={async (input) => {
                                    const refused = checkDemoTokenInput(input.label, input.expiresInDays)
                                    if (refused) throw new Error(refused)
                                    return steppedUp(() => world.personalTokens.mint(input))
                                }}
                                onRevoke={async (id) => world.personalTokens.revoke(id)}
                            />
                        ) : null}
                    </>
                }
                {...options}
            />
        ),
    })

    /**
     * The route a person signing in at this one lands on: the route itself when the shell renders it (one of SSSB's,
     * or one the app's `appRoute` answers), the twin of the server's `signin?returnTo=`; otherwise the dashboard.
     */
    const returnTo = (personId: string): string | undefined => {
        if (path === '' || path === 'dashboard' || path === 'signin') return undefined
        if (KIT_ROUTES.some((pattern) => matchHashRoute(pattern, route))) return route
        const picked = world.allPeople.find((p) => p.id === personId)
        if (!picked || !appRoute) return undefined
        try {
            // The team the sign-in lands them in: their first, as the world's sign-in sets it.
            const at = { activeOrg: picked.memberships[0]?.orgSlug ?? '', kit: kitFor(picked) }
            return (appRoute(route, picked, at) ?? null) === null ? undefined : route
        } catch {
            // An app route that cannot answer for a person not yet signed in: the dashboard, as for any other route.
            return undefined
        }
    }

    /** The sign-in the app's `signedOut` screen asked a person with an authenticator app for: the code is still to come. */
    const [codeStep, setCodeStep] = useState<{
        personId: string
        route: string
        factors: readonly [SecondFactor, ...SecondFactor[]]
        /** Too many wrong codes: the world refuses every code now, which the step's own error would not say. */
        lockedOut?: boolean
        /** The Simulator's viewpoint when it began: a switch of the People tab's (to an invited person, say) drops it. */
        viewpoint: string | null
    } | null>(null)
    // It belongs to the route it was asked at, and to nobody being signed in: anything else drops it, so it is not shown
    // again by a later visit to the route (a state change while rendering, which React re-renders at once).
    // Nor once the world asks no code of that person (a reset took their authenticator away), nor across a switch.
    if (
        codeStep !== null &&
        (person !== null ||
            codeStep.route !== route ||
            codeStep.viewpoint !== world.viewpoint ||
            !world.awaitsCode(codeStep.personId))
    ) {
        setCodeStep(null)
    }

    const signInScreen = (
        <SignInScreen
            legal={legal}
            body={
                <PeoplePicker
                    people={world.allPeople.map((p) => ({
                        id: p.id,
                        name: p.name,
                        role: p.memberships[0]?.role ?? '',
                        tenantName: findTenant(p.tenantSlug)?.name ?? p.tenantSlug,
                    }))}
                    onPick={(personId) => Promise.resolve(world.signIn(personId, returnTo(personId)))}
                    onVerify={(personId, kind, code) => world.verifySignIn(personId, kind, code, returnTo(personId))}
                />
            }
        />
    )

    /** The context the app's signed-out screens are given: signing in from them takes the code step's path. */
    const signedOutAt: DemoShellSignedOutContext = {
        route,
        signIn: (pickedId) => {
            const challenge = world.signIn(pickedId, returnTo(pickedId))
            const [first, ...rest] = challenge ? challenge.secondFactor : []
            if (first) setCodeStep({ personId: pickedId, route, factors: [first, ...rest], viewpoint: world.viewpoint })
        },
        signedOutPerson: world.signedOutPerson,
    }
    // Built once a render, so a screen is known as the welcome screen by being this element.
    const welcomeScreen =
        typeof welcome === 'function' ? <SignedOutSlot key="welcome" render={welcome} at={signedOutAt} /> : welcome

    const codeStepScreen =
        codeStep === null ? null : (
            <SignInScreen
                legal={legal}
                body={
                    <Stack gap="sm">
                        {codeStep.lockedOut ? (
                            <Text size="sm" c="red.8" role="alert" data-testid="picker-too-many-attempts">
                                {tAuth('pickerTooManyAttempts')}
                            </Text>
                        ) : null}
                        <SecondFactorStep
                            key={codeStep.personId}
                            factors={codeStep.factors}
                            // Whose code the demo fill types: the person being signed in, who has no session yet.
                            person={codeStep.personId}
                            // The simulated world offers an authenticator and backup codes, neither of which is sent.
                            onSend={() => Promise.resolve(false)}
                            onVerify={async (kind, code) => {
                                const result = await world.verifySignIn(
                                    codeStep.personId,
                                    kind,
                                    code,
                                    returnTo(codeStep.personId),
                                )
                                // The step stays, with the notice the picker shows, and the person can go back.
                                if (result === 'too-many-attempts') setCodeStep({ ...codeStep, lockedOut: true })
                                return result === true
                            }}
                            onBack={() => setCodeStep(null)}
                        />
                    </Stack>
                }
            />
        )

    const screen = (() => {
        // A sign-in the welcome screen began, for a person with an authenticator app: their code, on the same route.
        if (path === '') return person === null && codeStepScreen !== null ? codeStepScreen : welcomeScreen

        const accepting = matchHashRoute('accept-invite/:id', route)
        if (accepting) {
            const inviteId = accepting.params.id
            const invite = world.invites.find((i) => i.id === inviteId)
            const inviteOrg = invite ? findOrg(invite.orgSlug) : undefined
            const state: AcceptInviteState =
                invite && inviteOrg
                    ? {
                          kind: 'valid',
                          inviteId: invite.id,
                          orgName: inviteOrg.name,
                          role: invite.role,
                          email: invite.email,
                      }
                    : { kind: 'invalid' }
            return (
                <AcceptInviteScreen
                    state={state}
                    error={null}
                    onAccept={async ({ name: acceptedName }) => {
                        if (state.kind !== 'valid') return
                        world.acceptInvite(state.inviteId, acceptedName)
                    }}
                    onSignIn={() => go('')}
                    legal={legal}
                />
            )
        }

        if (!person) {
            if (!signedOut || path === 'signin') return signInScreen
            if (codeStepScreen !== null) return codeStepScreen
            // Keyed apart from the welcome function's slot: the two are different components, each with its own hooks.
            return <SignedOutSlot key="signed-out" render={signedOut} at={signedOutAt} />
        }
        // Before the gates and every screen of the app's: nothing but the security screen is theirs yet.
        if (pending) {
            return (
                <SecurityScreen
                    key={person.id}
                    client={world.secondFactorClient}
                    initial={world.secondFactorState}
                    pending={{
                        returnTo: `#/${destination}`,
                        signInAgain: () => {
                            leaving.current = true
                            returning.current = { personId: person.id, route: destination }
                            world.signOut()
                            go(destination)
                        },
                    }}
                />
            )
        }
        // A blocking access gate replaces the app with its resolution flow — the same interstitial the
        // real protected layout renders instead of children.
        if (world.blockingAgreement) {
            const gated = world.blockingAgreement
            return (
                <AgreementGate
                    agreement={gated}
                    onAccept={async () => {
                        world.acceptAgreement(gated.id)
                    }}
                />
            )
        }
        // The held notice's page: `personal-data/held/<id>`, for whoever may pause that erasure.
        const held = matchHashRoute('personal-data/held/:id', route)
        if (held) {
            const requestId = held.params.id
            return <PersonalDataHeldNoticeRoute key={requestId} data={pd} requestId={requestId} />
        }
        // The team's activity (`org/activity?…`), for those who may manage the team; anyone else gets the team page,
        // as the server's page sends them.
        const activity = matchHashRoute(AUDIT_ROUTE, route)
        if (activity && canManageOrg(world.roleInOrg(person, activeOrgSlug))) {
            return (
                <AuditListRoute
                    key={`${tenant.slug}/${activeOrgSlug}`}
                    entries={world.auditEntries}
                    members={world.allPeople
                        .filter(
                            (p) =>
                                p.tenantSlug === tenant.slug && p.memberships.some((m) => m.orgSlug === activeOrgSlug),
                        )
                        .map((p) => ({ id: p.id, name: p.name, email: p.email, status: 'active' }))}
                    tenantSlug={tenant.slug}
                    orgSlug={activeOrgSlug}
                    search={activity.search.toString()}
                />
            )
        }
        const kit = kitFor(person)
        const at = { activeOrg: activeOrgSlug, kit }
        switch (activity ? 'org' : path) {
            case 'signin':
                return welcomeScreen
            case 'dashboard':
                return dashboard(person)
            // The app is asked first for the account pages, which its page may hold the shell's screen in.
            case 'security':
                return appRoute?.(route, person, at) ?? kit.security()
            case 'profile':
                return appRoute?.(route, person, at) ?? kit.profile()
            case 'personal-data':
                // The operators' page; anyone else is sent to the dashboard, as the server's page does.
                return pd.isOperator ? <PersonalDataOperatorsRoute data={pd} /> : dashboard(person)
            case 'org': {
                const canManage = canManageOrg(world.roleInOrg(person, activeOrgSlug))
                const members: OrgMember[] = world.allPeople
                    .filter((p) => p.memberships.some((m) => m.orgSlug === activeOrgSlug))
                    .map((p) => ({
                        id: p.id,
                        name: p.name,
                        email: p.email,
                        role: world.roleInOrg(p, activeOrgSlug),
                        status: 'active',
                    }))
                const invitedMembers: OrgMember[] = world.invites
                    .filter((invite) => invite.orgSlug === activeOrgSlug)
                    .map((invite) => ({
                        id: invite.id,
                        name: null,
                        email: invite.email,
                        role: invite.role,
                        status: 'invited' as const,
                    }))
                const viewerRole = world.roleInOrg(person, activeOrgSlug)
                return (
                    <OrgScreen
                        orgName={world.orgName(org.slug)}
                        members={[...members, ...invitedMembers]}
                        roles={[...grantableRoles(viewerRole)]}
                        canManage={canManage}
                        error={world.inviteError ?? (inviteRefused ? tOrg('inviteFailed') : null)}
                        // Team management's twins (safeinsights/sssb#123), refusing what the server's handlers refuse.
                        viewer={{ id: person.id, role: viewerRole }}
                        onChangeRole={(memberId, role) => granting(() => world.changeMemberRole(memberId, role))}
                        onRemove={(memberId) => granting(() => world.removeMember(memberId))}
                        onRevoke={world.revokeInvite}
                        memberError={world.teamError}
                        {...(canManage && { onRename: world.renameTeam, renameError: world.renameError })}
                        onInvite={async (invite) => {
                            setInviteRefused(false)
                            try {
                                await granting(() => world.sendInvite(invite))
                            } catch (error) {
                                setInviteRefused(true)
                                throw error
                            }
                        }}
                    >
                        {canManage ? (
                            <Anchor href={`#/${AUDIT_ROUTE}`} data-testid="org-activity-link">
                                {tActivity('title')}
                            </Anchor>
                        ) : null}
                        {canManage && WEBHOOK_ENDPOINTS_OFFERED ? (
                            <WebhookEndpointsCard
                                endpoints={world.endpoints
                                    .filter((e) => e.tenantSlug === tenant.slug && e.orgSlug === activeOrgSlug)
                                    .map((e) => ({
                                        id: e.id,
                                        url: e.url,
                                        eventKinds: e.eventKinds,
                                        enabled: e.enabled,
                                        createdAt: '',
                                    }))}
                                eventKindOptions={[...WEBHOOK_EVENT_KINDS]}
                                newSecret={world.newWebhookSecret}
                                onDismissSecret={world.dismissNewWebhookSecret}
                                onCreate={(input) => granting(() => world.createEndpoint(input))}
                                onToggle={async (id, enabled) => world.toggleEndpoint(id, enabled)}
                                onDelete={async (id) => world.deleteEndpoint(id)}
                            />
                        ) : null}
                    </OrgScreen>
                )
            }
            default:
                return appRoute?.(route, person, at) ?? welcomeScreen
        }
    })()

    // SSSB's own links on the bell, for the kinds it sends; the app's resolver is asked first.
    const kitNotificationHref = (item: NotificationItem): string | null => {
        if (item.kind === 'personal-data.erasure-held') {
            return `#/personal-data/held/${encodeURIComponent((item.payload as { requestId: string }).requestId)}`
        }
        // A copy that is ready is downloaded from the profile, as the app's own bell links it.
        return item.kind === 'personal-data.export-ready' ? `#/${profileRoute}` : null
    }
    // The pages a frame wraps: a signed-in person's whose session counts. The app's frame leaves out what the server
    // serves outside its protected layout: the welcome screen (the welcome route, sign-in, and a route that is no page, as
    // the server's not-found page is) and accepting an invitation. The security page is framed once the session counts,
    // as the server's `(account)` layout frames it; a pending session gets it bare, never remounted while pending.
    const outsideProtected = screen === welcomeScreen || matchHashRoute('accept-invite/:id', route) !== null
    const framed = person !== null && !pending && (frame === undefined || !outsideProtected)
    const demoBanner = world.demoBannerOn ? <DemoBanner /> : null
    const advisory =
        framed && !world.blockingAgreement && world.advisoryAgreements.length > 0 ? (
            <AgreementAdvisoryBanner agreements={world.advisoryAgreements} />
        ) : null
    // The frame's parts, the same whichever frame shows them.
    const parts =
        framed && person !== null
            ? {
                  appName,
                  homeHref,
                  tenantName: tenant.name,
                  bell: (
                      <NotificationBell
                          items={world.notifications
                              .filter((n) => n.recipientPersonId === person.id)
                              .map((n) => ({
                                  id: n.id,
                                  kind: n.kind,
                                  payload: n.payload,
                                  readAt: n.readAt,
                                  createdAt: n.createdAt,
                              }))}
                          unread={unreadCount(
                              world.notifications
                                  .filter((n) => n.recipientPersonId === person.id)
                                  .map((n) => ({ readAt: n.readAt })),
                          )}
                          onOpen={world.markNotificationsRead}
                          hrefFor={(item) => {
                              const own = notificationHref?.(item)
                              return own === undefined ? kitNotificationHref(item) : own
                          }}
                      />
                  ),
                  nav: frame ? (
                      nav
                  ) : (
                      <>
                          {nav}
                          {pd.isOperator ? (
                              <Button
                                  variant="subtle"
                                  size="xs"
                                  data-testid="nav-personal-data"
                                  onClick={() => go('personal-data')}
                              >
                                  {tRequests('title')}
                              </Button>
                          ) : null}
                      </>
                  ),
                  orgSwitcher: (
                      <OrgSwitcher
                          orgs={world.orgsForActivePerson.map((o) => ({ slug: o.slug, name: o.name }))}
                          activeSlug={activeOrgSlug}
                          onSwitch={world.setActiveOrgSlug}
                      />
                  ),
                  userMenu: (
                      <UserMenu
                          user={{ name, email: person.email }}
                          onProfile={() => go(profileRoute)}
                          onSecurity={() => go(securityRoute)}
                          onSignOut={world.signOut}
                      />
                  ),
              }
            : null
    // Without an app frame the page keeps its place beside the header, as it always had: a pending person who passes
    // their second factor on the security screen keeps the screen, which a wrapper appearing around it would remount.
    const Frame = frame
    const content = Frame ? (
        parts ? (
            <Frame {...parts}>
                {demoBanner}
                {advisory}
                {screen}
            </Frame>
        ) : (
            <>
                {demoBanner}
                {screen}
            </>
        )
    ) : (
        <>
            {parts ? (
                <AppHeader
                    tenantName={parts.tenantName}
                    appName={parts.appName}
                    homeHref={parts.homeHref}
                    bell={parts.bell}
                    nav={parts.nav}
                    controls={
                        <>
                            {parts.orgSwitcher}
                            {parts.userMenu}
                        </>
                    }
                />
            ) : null}
            {demoBanner}
            {advisory}
            {screen}
        </>
    )

    return (
        <ThemeProvider colorSchemeManager={colorSchemeManager} {...themeProvider} theme={theme}>
            <div style={{ display: 'flex', minHeight: '100vh', alignItems: 'stretch' }}>
                {/* The demo fill on the page's secret fields (`@sssb/kit/components/demo-fill`), the step-up's included. */}
                <DemoFillProvider sources={world.demoFillSources} app={demoFill} nameOf={fillNameOf}>
                    {stepUp.dialog}
                    <div style={{ flex: 1, minWidth: 0 }}>
                        {content}
                        <Group justify="center" py="sm">
                            <Badge color="orange" variant="filled" radius="sm" data-testid="demo-badge">
                                {t('staticDemoBadge')}
                            </Badge>
                        </Group>
                    </div>
                </DemoFillProvider>
                <SimulatorPanel
                    people={world.people}
                    viewpoint={world.viewpoint}
                    signedIn={!!person}
                    authenticatorCode={world.authenticatorCode}
                    onSelect={world.selectPerson}
                    onLocaleChange={(next) => onLocaleChange(next as Locale)}
                    notices={world.notices}
                    mail={{
                        emails: world.mail.scoped,
                        scope: world.mail.scope,
                        onScopeChange: world.mail.setScope,
                        personEmail: world.personEmail,
                        mailSeenAt: world.mail.seenAt,
                        allCount: world.mail.allCount,
                        onOpenLink: world.mail.openLink,
                        onSeen: world.mail.markSeen,
                        onClear: world.mail.clear,
                        onCopyLink: world.mail.copyLink,
                    }}
                    inbound={{
                        inbound: world.inbound,
                        orgs: world.inboundOrgs,
                        people: world.allPeople.map((p) => ({ email: p.email, name: p.name })),
                        handlers: world.inboundHandlerSlugs,
                        domain: world.inboundDomain,
                        onCompose: world.composeInbound,
                    }}
                    messages={NOTIFICATION_CHANNELS_IN_USE.includes('sms') ? world.smsMessages : undefined}
                    events={world.events}
                    audit={world.auditEntries}
                    jobs={{
                        jobs: world.jobs,
                        held: world.jobsHeld,
                        onRunPending: world.runPendingJobs,
                        schedules: world.schedules,
                        clock: {
                            offsetMs: world.clock.offsetMs,
                            worldNow: world.clock.worldNowIso,
                            onAdvance: world.clock.advance,
                            onReset: world.clock.reset,
                            onRunDue: world.clock.runDue,
                        },
                    }}
                    hooks={{
                        endpoints: world.endpoints.map((e): HookEndpointRow => ({
                            id: e.id,
                            url: e.url,
                            eventKinds: e.eventKinds,
                            enabled: e.enabled,
                            tenantSlug: e.tenantSlug,
                            orgSlug: e.orgSlug,
                        })),
                        deliveries: world.deliveries.map((d): HookDeliveryRow => {
                            const endpoint = world.endpoints.find((e) => e.id === d.endpointId)
                            return {
                                id: d.id,
                                endpointUrl: endpoint?.url ?? '',
                                eventKind: d.eventKind,
                                status: d.status,
                                attemptCount: d.attemptCount,
                                nextAttemptAt: new Date(d.nextAttemptAtMs).toISOString(),
                                lastError: d.lastError,
                                createdAt: new Date(d.createdAtMs).toISOString(),
                                deliveredAt: d.deliveredAtMs ? new Date(d.deliveredAtMs).toISOString() : null,
                                tenantSlug: d.tenantSlug,
                                orgSlug: d.orgSlug,
                                signature: d.signature,
                                body: d.body,
                            }
                        }),
                        failingEndpointIds: world.failingEndpointIds,
                        onToggleFail: world.toggleEndpointFailure,
                        onRunDue: world.runDueDeliveriesNow,
                    }}
                    extraTabs={extraTabs}
                    runServerErrorScenario={runServerErrorScenario}
                    snapshots={{
                        snapshots: undefined,
                        onReset: () => void reset(),
                        busy: resetting,
                        flags: world.featureFlags,
                        onToggleFlag: world.setFeatureFlag,
                        agreements: world.agreements.map((a) => ({
                            id: a.id,
                            tenantSlug: a.tenantSlug,
                            kind: a.kind,
                            title: a.title,
                            version: a.version,
                            gating: a.gating,
                            currentAcceptances: world.acceptances.filter(
                                (x) => x.agreementId === a.id && x.version >= a.version,
                            ).length,
                            totalAcceptances: world.acceptances.filter((x) => x.agreementId === a.id).length,
                        })),
                        onBumpAgreement: world.bumpAgreement,
                        busyAgreement: null,
                        onLoadPreset: (id) => void loadPreset(id),
                        busyPreset,
                    }}
                    tours={tours.tab}
                    focus={tours.focus}
                    expandRequest={tours.expandRequest}
                    coachmark={coachmark}
                    route={route}
                />
                {tours.overlay}
            </div>
            {overlays}
        </ThemeProvider>
    )
}
