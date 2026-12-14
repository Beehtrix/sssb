import { MantineProvider } from '@mantine/core'
import { loadAppMessages } from '@sssb/app-config/messages'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import type { AppFrameProps } from '../components/app-frame'
import type { NotificationItem } from '../components/notifications/notification-bell'
import { totpCode } from '../core/totp'
import enFramework from '../i18n/messages/en.json'
import { mergeMessages } from '../i18n/messages'
import type { DemoWorldOptions } from './contracts'
import { matchHashRoute } from './hash-route'
import { DemoShell } from './shell'
import { useDemoWorld } from './world'

/**
 * An app's own page frame and pages in the static demo (safeinsights/sssb#514): the frame its server renders wraps
 * every page of a signed-in person, SSSB's screens included, and nothing the server serves outside its protected
 * layout; the app's pages get routes, which a person signing in at one lands on; the bell takes the app's links.
 */

type World = ReturnType<typeof useDemoWorld>

const CREW = 'fixture-crew'
const STEWARD = 'fixture-steward'

/** A sidebar layout: the nav and the team switcher at the side, the rest across the top. */
function SidebarFrame({ appName, homeHref, tenantName, nav, bell, orgSwitcher, userMenu, children }: AppFrameProps) {
    return (
        <div data-testid="frame">
            <aside data-testid="frame-sidebar">
                {nav}
                {orgSwitcher}
            </aside>
            <header data-testid="frame-top">
                <span data-testid="frame-app-name">
                    {homeHref === undefined ? appName : <a href={homeHref}>{appName}</a>}
                </span>
                <span data-testid="active-tenant">{tenantName}</span>
                {bell}
                {userMenu}
            </header>
            <main data-testid="frame-main">{children}</main>
        </div>
    )
}

/** The app's one page: an item by id, with a not-found screen for an id it does not have. */
function itemRoute(route: string): ReactElement | null {
    const match = matchHashRoute('items/:id', route)
    if (!match) return null
    return match.params.id === 'missing' ? (
        <p data-testid="item-missing" />
    ) : (
        <p data-testid={`item-${match.params.id}`} />
    )
}

interface Mount {
    frame?: boolean
    appRoute?: boolean | ((route: string) => ReactElement | null)
    notificationHref?: (item: NotificationItem) => string | null | undefined
    homeHref?: string
    options?: DemoWorldOptions
}

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    window.location.hash = ''
})

async function mount({ frame = true, appRoute = true, notificationHref, homeHref, options = {} }: Mount = {}) {
    const messages = mergeMessages(enFramework, await loadAppMessages('en'))
    const world = {} as { current: World }
    function Harness() {
        // The test reads the world the harness rendered with, as the other shell tests do.
        // eslint-disable-next-line react-hooks/immutability
        world.current = useDemoWorld(options)
        return (
            <DemoShell
                world={world.current}
                locale="en"
                onLocaleChange={() => undefined}
                welcome={<p data-testid="welcome" />}
                nav={<span data-testid="app-nav" />}
                dashboard={() => <p data-testid="dashboard" />}
                extraTabs={[]}
                appName="Fixture"
                {...(frame ? { frame: SidebarFrame } : {})}
                {...(appRoute ? { appRoute: appRoute === true ? itemRoute : appRoute } : {})}
                {...(notificationHref ? { notificationHref } : {})}
                {...(homeHref === undefined ? {} : { homeHref })}
            />
        )
    }
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={messages}>
                <MantineProvider>
                    <Harness />
                </MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => {
        root.unmount()
        container.remove()
    })
    const byId = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
    const there = (testId: string) => byId(testId) !== null
    /** Whether the frame's main area holds this. */
    const framed = (testId: string) =>
        container.querySelector(`[data-testid="frame-main"] [data-testid="${testId}"]`) !== null
    const press = async (testId: string) => {
        const element = byId(testId)
        if (!element) throw new Error(`no ${testId} on the screen`)
        await run(() => element.click())
    }
    /** Answers the sign-in's second step with a code. */
    const pickerCode = async (code: string) => {
        const form = byId('second-factor-step')!
        const field = form.querySelector<HTMLInputElement>('input[name="code"]')!
        await run(() => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, code)
            field.dispatchEvent(new Event('input', { bubbles: true }))
        })
        await run(() => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    }
    return { world, byId, there, framed, press, pickerCode, page: () => container }
}

/** Lets a hash change reach the shell's router. */
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))))
const run = async (change: () => unknown) => {
    await act(async () => void (await change()))
    await settle()
}
const route = (hash: string) =>
    run(() => {
        window.location.hash = hash
        window.dispatchEvent(new HashChangeEvent('hashchange'))
    })

/** Sets up an authenticator for the signed-in person and answers its secret. */
async function enrol(world: { current: World }): Promise<string> {
    let secret = ''
    await run(async () => {
        const started = await world.current.secondFactorClient.startAuthenticator()
        if (started.status !== 'done') throw new Error('could not start')
        secret = started.value.secret
        await world.current.secondFactorClient.confirmAuthenticator(totpCode(secret, Date.now()))
    })
    return secret
}

describe("DemoShell's app frame", () => {
    it('lays every part out in the frame, around the pages of a signed-in person, SSSB screens included', async () => {
        const { world, byId, framed } = await mount()
        await run(() => world.current.signIn(CREW))
        expect(byId('frame-app-name')?.textContent).toBe('Fixture')
        expect(byId('frame-sidebar')?.querySelector('[data-testid="app-nav"]')).not.toBeNull()
        expect(byId('frame-top')?.querySelector('[data-testid="notification-bell"]')).not.toBeNull()
        expect(byId('frame-top')?.querySelector('[data-testid="user-menu"]')).not.toBeNull()
        expect(byId('active-tenant')?.textContent).not.toBe('')
        expect(framed('dashboard')).toBe(true)
        // SSSB's own header is not drawn as well.
        expect(byId('frame')?.parentElement?.querySelector('[data-sssb-app-header]')).toBeNull()
        await route('#/profile')
        expect(framed('your-data')).toBe(true)
        await route('#/org')
        expect(byId('frame')).not.toBeNull()
        await route('#/items/7')
        expect(framed('item-7')).toBe(true)
    })

    it('leaves out what the server serves outside its protected layout', async () => {
        const { world, there } = await mount()
        await run(() => world.current.signIn(CREW))
        for (const outside of ['#/', '#/signin', '#/accept-invite/none', '#/no-such-page']) {
            await route(outside)
            expect(there('frame'), outside).toBe(false)
        }
        // Signed out, nothing is framed.
        await run(() => world.current.signOut())
        await route('#/dashboard')
        expect(there('frame')).toBe(false)
    })

    it('frames the security page once the session counts, and leaves it bare while it is pending', async () => {
        const counted = await mount()
        await run(() => counted.world.current.signIn(CREW))
        await route('#/security')
        expect(counted.framed('security-screen')).toBe(true)
        for (const unmount of unmounts.splice(0)) act(unmount)

        const pending = await mount({ options: { secondFactor: 'all' } })
        await run(() => pending.world.current.signIn(CREW))
        expect(window.location.hash).toBe('#/security')
        expect(pending.there('security-pending-lead')).toBe(true)
        expect(pending.there('frame')).toBe(false)
    })

    it('gives a signed-in person a way back from the security page, as the server does', async () => {
        const { world, byId } = await mount()
        await run(() => world.current.signIn(CREW))
        await route('#/security')
        expect(byId('security-home')?.getAttribute('href')).toBe('#/dashboard')
    })

    it("adds nothing to the app's nav, the operators' entry included", async () => {
        const { world, there } = await mount()
        await run(() => world.current.signIn(STEWARD))
        expect(world.current.personalData.isOperator).toBe(true)
        expect(there('nav-personal-data')).toBe(false)
    })

    it('keeps its own header and adds the entry when the app has no frame', async () => {
        const { world, there } = await mount({ frame: false })
        await run(() => world.current.signIn(STEWARD))
        expect(there('frame')).toBe(false)
        expect(there('active-tenant')).toBe(true)
        expect(there('nav-personal-data')).toBe(true)
        await route('#/security')
        expect(there('active-tenant')).toBe(true)
    })
})

describe("DemoShell's home link (safeinsights/sssb#663)", () => {
    it("hands the frame the welcome route as home, and the app's own address when it gives one", async () => {
        const { world, byId } = await mount()
        await run(() => world.current.signIn(CREW))
        expect(byId('frame-app-name')?.querySelector('a')?.getAttribute('href')).toBe('#/')
        for (const unmount of unmounts.splice(0)) act(unmount)

        const other = await mount({ homeHref: '#/dashboard' })
        await run(() => other.world.current.signIn(CREW))
        expect(other.byId('frame-app-name')?.querySelector('a')?.getAttribute('href')).toBe('#/dashboard')
    })

    it("links the name of the shell's own header home too, when the app has no frame", async () => {
        const { world, page } = await mount({ frame: false })
        await run(() => world.current.signIn(CREW))
        const name = page().querySelector('[data-sssb-app-header] [data-part="appName"] a')
        expect(name?.getAttribute('href')).toBe('#/')
        expect(name?.textContent).toBe('Fixture')
        for (const unmount of unmounts.splice(0)) act(unmount)

        const other = await mount({ frame: false, homeHref: '#/dashboard' })
        await run(() => other.world.current.signIn(CREW))
        expect(other.page().querySelector('[data-sssb-app-header] [data-part="appName"] a')?.getAttribute('href')).toBe(
            '#/dashboard',
        )
    })

    it('leads the name to the welcome route, and the page they were on is still theirs', async () => {
        const { world, byId, there } = await mount()
        await run(() => world.current.signIn(CREW))
        await route('#/org')
        await run(() => byId('frame-app-name')?.querySelector('a')?.click())
        expect(window.location.hash).toBe('#/')
        expect(there('welcome')).toBe(true)
        // Back to the page they were on, as the Simulator's People tab does (safeinsights/sssb#662).
        await run(() => world.current.selectPerson(`person:${STEWARD}`))
        await run(() => world.current.selectPerson(`person:${CREW}`))
        expect(window.location.hash).toBe('#/org')
    })
})

describe("DemoShell's app routes", () => {
    it('renders an app page by its params, and its not-found screen for a missing record', async () => {
        const { world, there } = await mount()
        await run(() => world.current.signIn(CREW))
        await route('#/items/T-7?tab=notes')
        expect(there('item-T-7')).toBe(true)
        await route('#/items/missing')
        expect(there('item-missing')).toBe(true)
        // Not the app's: the welcome screen, as before.
        await route('#/elsewhere')
        expect(there('welcome')).toBe(true)
    })

    it("asks SSSB's routes first, query or not, but for the account pages", async () => {
        const { world, there } = await mount({ frame: false, appRoute: () => <p data-testid="catch-all" /> })
        await run(() => world.current.signIn(CREW))
        for (const hash of ['#/org', '#/org?from=menu']) {
            await route(hash)
            expect(there('member-table'), hash).toBe(true)
            expect(there('catch-all'), hash).toBe(false)
        }
        // `profile` and `security` are the app's to answer first (shell-account.test.tsx).
        await route('#/profile')
        expect(there('catch-all')).toBe(true)
    })

    it('lands a person who signs in at a page on that page, and anywhere else on the dashboard', async () => {
        for (const [asked, shown, hash] of [
            ['#/items/7', 'item-7', '#/items/7'],
            ['#/profile', 'your-data', '#/profile'],
            ['#/elsewhere', 'dashboard', '#/dashboard'],
        ] as const) {
            const { press, there } = await mount()
            await route(asked)
            await press(`person-${CREW}`)
            expect(window.location.hash, asked).toBe(hash)
            expect(there(shown), asked).toBe(true)
            for (const unmount of unmounts.splice(0)) act(unmount)
        }
    })

    it('lands a person who signs in at the sign-in route, or where the app route cannot answer yet, on the dashboard', async () => {
        for (const appRoute of [
            () => <p data-testid="catch-all" />,
            () => {
                throw new Error('reads the signed-in person from the world')
            },
        ]) {
            const { press } = await mount({ appRoute })
            await route('#/signin')
            await press(`person-${CREW}`)
            expect(window.location.hash).toBe('#/dashboard')
            for (const unmount of unmounts.splice(0)) act(unmount)
        }
        // An app route that reads the signed-in person from the world, not from its argument, which it cannot do
        // before the sign-in has finished.
        const held: { world?: { current: World } } = {}
        const { press, world } = await mount({
            appRoute: (asked) =>
                asked === 'reports' ? <p data-testid={`reports-${held.world!.current.person!.id}`} /> : null,
        })
        held.world = world
        await route('#/reports')
        await press(`person-${CREW}`)
        expect(window.location.hash).toBe('#/dashboard')
    })

    it('lands them there after a second step at sign-in too', async () => {
        const { world, press, pickerCode, there } = await mount()
        await run(() => world.current.signIn(CREW))
        const secret = await enrol(world)
        await run(() => world.current.signOut())
        await route('#/items/7')
        await press(`person-${CREW}`)
        expect(there('item-7')).toBe(false)
        await pickerCode(totpCode(secret, Date.now() + 30_000))
        expect(window.location.hash).toBe('#/items/7')
        expect(there('item-7')).toBe(true)
    })

    it('sends a person whose session was pending a second factor back to the page they signed in at', async () => {
        const { world, press, pickerCode, there } = await mount({ options: { secondFactor: 'all' } })
        await route('#/items/7')
        await press(`person-${CREW}`)
        expect(window.location.hash).toBe('#/security')
        const secret = await enrol(world)
        // Signing in again, with the code this time, returns them to where they were going. (The screen was drawn
        // before the factor was set up, so its button still reads "sign out"; it does the same.)
        await press(there('security-sign-in-again') ? 'security-sign-in-again' : 'security-sign-out')
        expect(window.location.hash).toBe('#/items/7')
        await press(`person-${CREW}`)
        await pickerCode(totpCode(secret, Date.now() + 30_000))
        expect(world.current.pendingSecondFactor).toBe(false)
        expect(window.location.hash).toBe('#/items/7')
        expect(there('item-7')).toBe(true)
    })
})

describe("DemoShell's bell", () => {
    async function readyCopyLinks(notificationHref: NonNullable<Mount['notificationHref']>) {
        const { world, page } = await mount({ notificationHref })
        await run(() => world.current.signIn(STEWARD))
        await run(() => world.current.personalData.requestExportFor(CREW))
        await run(() => world.current.signIn(CREW))
        await run(() => page().querySelector<HTMLElement>('[data-testid="notification-bell"]')?.click())
        return [...page().ownerDocument.querySelectorAll<HTMLAnchorElement>('[data-testid="notification-link"]')].map(
            (a) => a.getAttribute('href'),
        )
    }

    it("takes the app's link for a kind, and SSSB's where the app answers undefined", async () => {
        expect(
            await readyCopyLinks((item) => (item.kind === 'personal-data.export-ready' ? '#/mine' : undefined)),
        ).toContain('#/mine')
        for (const unmount of unmounts.splice(0)) act(unmount)
        expect(await readyCopyLinks(() => undefined)).toContain('#/profile')
        for (const unmount of unmounts.splice(0)) act(unmount)
        expect(await readyCopyLinks(() => null)).toEqual([])
    })
})
