import { MantineProvider } from '@mantine/core'
import { loadAppMessages } from '@sssb/app-config/messages'
import type { SeedPerson } from '@sssb/app-config/seed'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppFrameProps } from '../components/app-frame'
import enFramework from '../i18n/messages/en.json'
import { mergeMessages } from '../i18n/messages'
import { totpCode } from '../core/totp'
import type { DemoWorldOptions } from './contracts'
import { matchHashRoute } from './hash-route'
import { DemoShell, type DemoShellAppRouteContext, type DemoShellProps } from './shell'
import { useDemoWorld } from './world'

/**
 * The account pages in an app's own layout (safeinsights/sssb#652, with #603's team): `appRoute` is told the team the
 * person acts in and handed the shell's own account screens (`kit`), it is asked first for `profile` and `security`,
 * and `routes` points the shell's links at the app's pages for them, while a pending session stays on the shell's own.
 */

const stepUpArgs = vi.hoisted(() => [] as Array<{ securityHref: string }>)
vi.mock('../components/auth/second-factor-step-up', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../components/auth/second-factor-step-up')>()
    return {
        ...actual,
        useSecondFactorStepUp: (
            client: Parameters<typeof actual.useSecondFactorStepUp>[0],
            options: { securityHref: string },
        ) => {
            stepUpArgs.push(options)
            return actual.useSecondFactorStepUp(client, options)
        },
    }
})

type World = ReturnType<typeof useDemoWorld>
type AppRoute = NonNullable<DemoShellProps['appRoute']>

const CREW = 'fixture-crew'
const STEWARD = 'fixture-steward'
/** In two teams, `depot` first. */
const LEAD = 'fixture-lead'

function Frame({ userMenu, bell, children }: AppFrameProps) {
    return (
        <div data-testid="frame">
            {bell}
            {userMenu}
            <main data-testid="frame-main">{children}</main>
        </div>
    )
}

/** An app that heads its own account pages, holding the shell's screens embedded under its heading. */
const accountPages: AppRoute = (route, _person, { kit }) => {
    if (matchHashRoute('security', route)) {
        return (
            <section data-testid="app-security">
                <h1 id="app-heading" tabIndex={-1}>
                    {route}
                </h1>
                {kit.security({ embedded: true, headingId: 'app-heading' })}
            </section>
        )
    }
    if (matchHashRoute('profile', route)) {
        return <section data-testid="app-profile">{kit.profile({ embedded: true })}</section>
    }
    return null
}

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    window.location.hash = ''
    stepUpArgs.length = 0
})

async function mount({
    appRoute,
    routes,
    options = {},
}: { appRoute?: AppRoute; routes?: DemoShellProps['routes']; options?: DemoWorldOptions } = {}) {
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
                frame={Frame}
                {...(appRoute ? { appRoute } : {})}
                {...(routes ? { routes } : {})}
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
    const byId = (testId: string) => container.ownerDocument.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
    const there = (testId: string) => byId(testId) !== null
    const press = async (testId: string) => {
        const element = byId(testId)
        if (!element) throw new Error(`no ${testId} on the screen`)
        await run(() => element.click())
    }
    return { world, byId, there, press, container }
}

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

/** An `appRoute` that records what it is asked, and answers as `answer` does. */
function recording(answer: AppRoute = () => null) {
    const calls: Array<{ route: string; person: SeedPerson; at: DemoShellAppRouteContext }> = []
    const appRoute: AppRoute = (asked, person, at) => {
        calls.push({ route: asked, person, at })
        return answer(asked, person, at)
    }
    return { appRoute, calls }
}

describe("appRoute's third argument", () => {
    it('tells the team the person acts in while the shell renders, and follows a switch of team', async () => {
        const { appRoute, calls } = recording((asked) => (asked === 'items' ? <p data-testid="items" /> : null))
        const { world } = await mount({ appRoute })
        await run(() => world.current.signIn(LEAD))
        const teams = world.current.orgsForActivePerson.map((org) => org.slug)
        expect(teams.length).toBeGreaterThan(1)
        await route('#/items')
        expect(calls.at(-1)?.at.activeOrg).toBe(world.current.activeOrgSlug)
        const other = teams.find((slug) => slug !== world.current.activeOrgSlug)!
        await run(() => world.current.setActiveOrgSlug(other))
        expect(calls.at(-1)?.route).toBe('items')
        expect(calls.at(-1)?.at.activeOrg).toBe(other)
    })

    it('tells the team the person will land in at sign-in, their first, before the world has signed them in', async () => {
        const { appRoute, calls } = recording((asked) => (asked === 'items' ? <p data-testid="items" /> : null))
        const { world, press } = await mount({ appRoute })
        await route('#/items')
        await press(`person-${STEWARD}`)
        const atSignIn = calls.find((call) => call.person.id === STEWARD)!
        const steward = world.current.allPeople.find((p) => p.id === STEWARD)!
        expect(atSignIn.at.activeOrg).toBe(steward.memberships[0]!.orgSlug)
        expect(window.location.hash).toBe('#/items')
        expect(typeof atSignIn.at.kit.security).toBe('function')
    })
})

describe('the account pages', () => {
    it("are the app's when it answers them, holding the shell's own screens", async () => {
        const { world, byId, there } = await mount({ appRoute: accountPages })
        await run(() => world.current.signIn(CREW))
        await route('#/security')
        const page = byId('app-security')!
        expect(page.closest('[data-testid="frame-main"]')).not.toBeNull()
        // The shell's screen, embedded under the app's heading: one heading, one main.
        expect(page.querySelector('[data-testid="security-screen"]')).not.toBeNull()
        expect(byId('frame-main')!.querySelectorAll('h1')).toHaveLength(1)
        expect(byId('frame-main')!.querySelectorAll('main')).toHaveLength(0)
        expect(there('security-authenticator-status')).toBe(true)
        await route('#/profile')
        expect(byId('app-profile')!.querySelector('[data-testid="profile-name"]')).not.toBeNull()
        expect(there('your-data')).toBe(true)
    })

    it("are the shell's own where the app answers null", async () => {
        const { appRoute, calls } = recording()
        const { world, byId } = await mount({ appRoute })
        await run(() => world.current.signIn(CREW))
        for (const [hash, shown] of [
            ['#/security', 'security-screen'],
            ['#/profile', 'profile-name'],
        ] as const) {
            await route(hash)
            expect(
                calls.some((call) => call.route === hash.slice(2)),
                hash,
            ).toBe(true)
            expect(byId('frame-main')!.querySelector(`[data-testid="${shown}"]`), hash).not.toBeNull()
        }
    })

    it("leave SSSB's other routes to the shell, whatever the app answers", async () => {
        const { world, there } = await mount({ appRoute: () => <p data-testid="catch-all" /> })
        await run(() => world.current.signIn(CREW))
        for (const hash of ['#/dashboard', '#/org']) {
            await route(hash)
            expect(there('catch-all'), hash).toBe(false)
        }
    })

    it("give a pending session the shell's bare security page, whatever the app answers", async () => {
        const { world, there } = await mount({ appRoute: accountPages, options: { secondFactor: 'all' } })
        await run(() => world.current.signIn(CREW))
        expect(window.location.hash).toBe('#/security')
        expect(there('security-pending-lead')).toBe(true)
        expect(there('app-security')).toBe(false)
        expect(there('frame')).toBe(false)
    })
})

describe('routes', () => {
    const routes = { profile: 'account/me', security: 'account/security' }
    /** The app's own account pages at its own addresses, holding the shell's screens. */
    const atOwnAddresses: AppRoute = (asked, _person, { kit }): ReactElement | null => {
        if (asked === routes.security) return <section data-testid="app-security">{kit.security()}</section>
        if (asked === routes.profile) return <section data-testid="app-profile">{kit.profile()}</section>
        return null
    }

    it("point the user menu and the profile's security link at the app's pages", async () => {
        const { world, press, there } = await mount({ appRoute: atOwnAddresses, routes })
        await run(() => world.current.signIn(CREW))
        await press('user-menu')
        await press('menu-profile')
        expect(window.location.hash).toBe(`#/${routes.profile}`)
        expect(there('app-profile')).toBe(true)
        await press('profile-security')
        expect(window.location.hash).toBe(`#/${routes.security}`)
        expect(there('app-security')).toBe(true)
        await route('#/dashboard')
        await press('user-menu')
        await press('menu-security')
        expect(window.location.hash).toBe(`#/${routes.security}`)
    })

    it("point the step-up's link to set a factor up at the app's security page", async () => {
        const { world } = await mount({ appRoute: atOwnAddresses, routes })
        await run(() => world.current.signIn(CREW))
        expect(stepUpArgs.at(-1)?.securityHref).toBe(`#/${routes.security}`)
        for (const unmount of unmounts.splice(0)) act(unmount)
        stepUpArgs.length = 0
        await mount()
        expect(stepUpArgs.at(-1)?.securityHref).toBe('#/security')
    })

    it("point the bell's link to a copy that is ready at the app's profile page", async () => {
        const { world, press, container } = await mount({ appRoute: atOwnAddresses, routes })
        await run(() => world.current.signIn(STEWARD))
        await run(() => world.current.personalData.requestExportFor(CREW))
        await run(() => world.current.signIn(CREW))
        await press('notification-bell')
        const links = [
            ...container.ownerDocument.querySelectorAll<HTMLAnchorElement>('[data-testid="notification-link"]'),
        ].map((a) => a.getAttribute('href'))
        expect(links).toContain(`#/${routes.profile}`)
        expect(links).not.toContain('#/profile')
    })

    it("leave the pending redirect on the shell's own security page", async () => {
        const { world, there } = await mount({ appRoute: atOwnAddresses, routes, options: { secondFactor: 'all' } })
        await run(() => world.current.signIn(CREW))
        expect(window.location.hash).toBe('#/security')
        await route(`#/${routes.security}`)
        expect(window.location.hash).toBe('#/security')
        expect(there('security-pending-lead')).toBe(true)
        expect(there('app-security')).toBe(false)
    })

    it("do not count the app's security page as where a pending person was going", async () => {
        const { world, there, byId } = await mount({
            appRoute: atOwnAddresses,
            routes,
            options: { secondFactor: 'all' },
        })
        await run(() => world.current.signIn(CREW))
        // Asked for the app's own security page while pending: sent to the bare one, which is the same page.
        await route(`#/${routes.security}`)
        expect(window.location.hash).toBe('#/security')
        await run(async () => {
            const started = await world.current.secondFactorClient.startAuthenticator()
            if (started.status !== 'done') throw new Error('could not start')
            await world.current.secondFactorClient.confirmAuthenticator(totpCode(started.value.secret, Date.now()))
        })
        await run(() => world.current.selectPerson(`person:${CREW}`))
        expect(world.current.pendingSecondFactor).toBe(false)
        // The way on leads to the dashboard, never back to the security page the person is on.
        expect(there('security-continue')).toBe(true)
        expect(byId('security-continue')?.getAttribute('href')).toBe('#/dashboard')
    })

    it("lets a page leave out the security screen's link back to the app, or point it elsewhere (safeinsights/sssb#737)", async () => {
        const options: { current: Parameters<DemoShellAppRouteContext['kit']['security']>[0] } = { current: {} }
        const { byId, there, world } = await mount({
            appRoute: (asked, _person, { kit }) =>
                matchHashRoute('security', asked) ? (
                    <section data-testid="app-security">{kit.security(options.current)}</section>
                ) : null,
        })
        await run(() => world.current.signIn(CREW))
        // A page that passes nothing is unchanged: the link leads to the dashboard.
        await route('#/security')
        expect(byId('security-home')?.getAttribute('href')).toBe('#/dashboard')
        // `undefined`, given on purpose, is no link.
        options.current = { embedded: true, homeHref: undefined }
        await route('#/profile')
        await route('#/security')
        expect(there('app-security')).toBe(true)
        expect(there('security-home')).toBe(false)
        // Another address is used as given.
        options.current = { embedded: true, homeHref: '#/elsewhere' }
        await route('#/profile')
        await route('#/security')
        expect(byId('security-home')?.getAttribute('href')).toBe('#/elsewhere')
    })

    it('take an address with a leading #/ and a query, and still know the security page by its path', async () => {
        const given = { security: '#/account/security?tab=factors' }
        const { world, press, there, byId } = await mount({
            appRoute: (asked, _person, { kit }) =>
                matchHashRoute('account/security', asked) ? (
                    <section data-testid="app-security">{kit.security()}</section>
                ) : null,
            routes: given,
            options: { secondFactor: 'all' },
        })
        await run(() => world.current.signIn(CREW))
        expect(there('security-pending-lead')).toBe(true)
        // An app set up, then the Simulator stands in for the sign-in's code: the session counts, still on the page.
        await run(async () => {
            const started = await world.current.secondFactorClient.startAuthenticator()
            if (started.status !== 'done') throw new Error('could not start')
            await world.current.secondFactorClient.confirmAuthenticator(totpCode(started.value.secret, Date.now()))
        })
        await run(() => world.current.selectPerson(`person:${CREW}`))
        expect(world.current.pendingSecondFactor).toBe(false)
        await route('#/security')
        expect(there('security-continue')).toBe(true)
        // The app's own address for the page, query and all, is the security page too: the way on stays.
        await press('user-menu')
        await press('menu-security')
        expect(window.location.hash).toBe('#/account/security?tab=factors')
        expect(byId('app-security')?.querySelector('[data-testid="security-continue"]')).not.toBeNull()
        expect(there('app-security')).toBe(true)
    })

    it('tell account tabs apart by the query the address names', async () => {
        const tabs = { profile: 'account?tab=profile', security: 'account?tab=security' }
        const { world, there, press } = await mount({
            appRoute: (asked, _person, { kit }) => {
                const match = matchHashRoute('account', asked)
                if (!match) return null
                return match.search.get('tab') === 'security' ? (
                    <section data-testid="app-security">{kit.security()}</section>
                ) : (
                    <section data-testid="app-profile">{kit.profile()}</section>
                )
            },
            routes: tabs,
            options: { secondFactor: 'all' },
        })
        await run(() => world.current.signIn(CREW))
        await run(async () => {
            const started = await world.current.secondFactorClient.startAuthenticator()
            if (started.status !== 'done') throw new Error('could not start')
            await world.current.secondFactorClient.confirmAuthenticator(totpCode(started.value.secret, Date.now()))
        })
        await run(() => world.current.selectPerson(`person:${CREW}`))
        expect(there('security-continue')).toBe(true)
        // The profile tab is another page: the way on is forgotten, and the security tab no longer offers it.
        await press('user-menu')
        await press('menu-profile')
        expect(there('app-profile')).toBe(true)
        await press('user-menu')
        await press('menu-security')
        expect(there('app-security')).toBe(true)
        expect(there('security-continue')).toBe(false)
    })
})
