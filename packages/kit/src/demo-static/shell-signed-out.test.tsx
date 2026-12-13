import { MantineProvider } from '@mantine/core'
import { loadAppMessages } from '@sssb/app-config/messages'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ReactElement, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { totpCode } from '../core/totp'
import enFramework from '../i18n/messages/en.json'
import { mergeMessages } from '../i18n/messages'
import { matchHashRoute } from './hash-route'
import { DemoShell, type DemoShellProps } from './shell'
import { useDemoWorld } from './world'

/**
 * The signed-out screen an app supplies (safeinsights/sssb#125): `DemoShell`'s `signedOut` is shown for a signed-out
 * visitor on any route but the welcome route, `signin` and `accept-invite/…`, which keep what they show without it.
 * Its `signIn` lands the person on the route when the shell can show it, on the dashboard otherwise, and gives a
 * person with an authenticator app the shell's own code step in its place.
 */

type World = ReturnType<typeof useDemoWorld>
type SignedOut = NonNullable<DemoShellProps['signedOut']>

const CREW = 'fixture-crew'

/** The app's one page: an item by id. */
function itemRoute(route: string): ReactElement | null {
    const match = matchHashRoute('items/:id', route)
    return match ? <p data-testid={`item-${match.params.id}`} /> : null
}

/** An app's own sign-in screen: a button per person it offers, and what route it was asked at. */
const appScreen: SignedOut = ({ route, signIn }) => (
    <div data-testid="app-signed-out" data-route={route}>
        <button type="button" data-testid="app-sign-in" onClick={() => signIn(CREW)} />
    </div>
)

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    window.location.hash = ''
})

async function mount({ signedOut, appRoute = itemRoute }: { signedOut?: SignedOut; appRoute?: typeof itemRoute } = {}) {
    const messages = mergeMessages(enFramework, await loadAppMessages('en'))
    const world = {} as { current: World }
    function Harness() {
        // The test reads the world the harness rendered with, as the other shell tests do.
        world.current = useDemoWorld()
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
                appRoute={appRoute}
                {...(signedOut ? { signedOut } : {})}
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
    const press = async (testId: string) => {
        const element = byId(testId)
        if (!element) throw new Error(`no ${testId} on the screen`)
        await run(() => element.click())
    }
    const pickerCode = async (code: string) => {
        const form = byId('second-factor-step')!
        const field = form.querySelector<HTMLInputElement>('input[name="code"]')!
        await run(() => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, code)
            field.dispatchEvent(new Event('input', { bubbles: true }))
        })
        await run(() => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    }
    return { world, byId, there, press, pickerCode }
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

/** Gives the crew an authenticator app, and signs them out again; answers its secret. */
async function withAuthenticator(world: { current: World }): Promise<string> {
    await run(() => world.current.signIn(CREW))
    let secret = ''
    await run(async () => {
        const started = await world.current.secondFactorClient.startAuthenticator()
        if (started.status !== 'done') throw new Error('could not start')
        secret = started.value.secret
        await world.current.secondFactorClient.confirmAuthenticator(totpCode(secret, Date.now()))
    })
    await run(() => world.current.signOut())
    return secret
}

describe("DemoShell's signed-out screen", () => {
    it('leaves every route as it was when the app gives none: the shell picker, with every person', async () => {
        const { there, byId } = await mount()
        for (const hash of ['#/items/7', '#/profile', '#/dashboard', '#/no-such-page']) {
            await route(hash)
            expect(there(`person-${CREW}`), hash).toBe(true)
            expect(there('app-signed-out'), hash).toBe(false)
        }
        expect(byId(`person-${CREW}`)).not.toBeNull()
    })

    it('shows the app’s screen on an app route and on a kit route, with the route it was asked at', async () => {
        const { there, byId } = await mount({ signedOut: appScreen })
        for (const hash of ['#/items/7', '#/profile', '#/dashboard', '#/no-such-page', '#/items/7?tab=notes']) {
            await route(hash)
            expect(there('app-signed-out'), hash).toBe(true)
            expect(byId('app-signed-out')?.getAttribute('data-route'), hash).toBe(hash.replace('#/', ''))
            // Instead of the picker, not beside it.
            expect(there(`person-${CREW}`), hash).toBe(false)
        }
    })

    it('keeps the welcome route, the sign-in route and accepting an invitation as they were', async () => {
        const { there } = await mount({ signedOut: appScreen })
        await route('#/')
        expect(there('welcome')).toBe(true)
        expect(there('app-signed-out')).toBe(false)
        // The sign-in route keeps the full picker, where the code step is seen and tested.
        await route('#/signin')
        expect(there(`person-${CREW}`)).toBe(true)
        expect(there('app-signed-out')).toBe(false)
        await route('#/signin?x=1')
        expect(there(`person-${CREW}`)).toBe(true)
        await route('#/accept-invite/none')
        expect(there('app-signed-out')).toBe(false)
        expect(there(`person-${CREW}`)).toBe(false)
        expect(there('welcome')).toBe(false)
    })

    it('lands a person who signs in on the route when the shell can show it', async () => {
        for (const [asked, shown] of [
            ['#/items/7', 'item-7'],
            ['#/profile', 'your-data'],
        ] as const) {
            const { press, there } = await mount({ signedOut: appScreen })
            await route(asked)
            await press('app-sign-in')
            expect(window.location.hash, asked).toBe(asked)
            expect(there(shown), asked).toBe(true)
            expect(there('app-signed-out'), asked).toBe(false)
            for (const unmount of unmounts.splice(0)) act(unmount)
        }
    })

    it('lands them on the dashboard for a route nobody renders', async () => {
        const { press, there } = await mount({ signedOut: appScreen })
        await route('#/no-such-page')
        await press('app-sign-in')
        expect(window.location.hash).toBe('#/dashboard')
        expect(there('dashboard')).toBe(true)
    })

    it('lets the app’s screen keep state of its own, which a hook in it needs', async () => {
        // The hook is called in the function the app gives, so it needs the shell to render that function as a component.
        const counting: SignedOut = () => {
            // eslint-disable-next-line react-hooks/rules-of-hooks
            const [n, setN] = useState(0)
            return (
                <button type="button" data-testid="count" onClick={() => setN(n + 1)}>
                    {n}
                </button>
            )
        }
        const { world, byId, press, there } = await mount({ signedOut: counting })
        await route('#/items/7')
        await press('count')
        await press('count')
        expect(byId('count')?.textContent).toBe('2')
        // Signing in takes the screen away: the shell's own hooks must not change under it.
        await run(() => world.current.signIn(CREW))
        expect(there('dashboard')).toBe(true)
    })

    it('shows the shell’s own code step in place for a person with an authenticator app, and lands them on the route', async () => {
        const { world, press, pickerCode, there, byId } = await mount({ signedOut: appScreen })
        const secret = await withAuthenticator(world)
        await route('#/items/7')
        await press('app-sign-in')
        // Not signed in yet, on the same route, and the code step takes the app's screen's place.
        expect(world.current.person).toBeNull()
        expect(window.location.hash).toBe('#/items/7')
        expect(there('second-factor-step')).toBe(true)
        expect(there('app-signed-out')).toBe(false)
        expect(byId('second-factor-step')?.querySelector('input[name="code"]')).not.toBeNull()
        await pickerCode(totpCode(secret, Date.now() + 30_000))
        expect(world.current.person?.id).toBe(CREW)
        expect(window.location.hash).toBe('#/items/7')
        expect(there('item-7')).toBe(true)
    })

    it('stays on the step for a wrong code, and goes back to the app’s screen from it', async () => {
        const { world, press, pickerCode, there } = await mount({ signedOut: appScreen })
        await withAuthenticator(world)
        await route('#/items/7')
        await press('app-sign-in')
        await pickerCode('000000')
        expect(world.current.person).toBeNull()
        expect(there('second-factor-step')).toBe(true)
        await press('second-factor-back')
        expect(there('second-factor-step')).toBe(false)
        expect(there('app-signed-out')).toBe(true)
    })

    it('says so when too many wrong codes lock the person out, even for the right code after', async () => {
        const { world, press, pickerCode, there } = await mount({ signedOut: appScreen })
        const secret = await withAuthenticator(world)
        await route('#/items/7')
        await press('app-sign-in')
        for (let wrong = 0; wrong < 6; wrong += 1) await pickerCode('000000')
        expect(there('picker-too-many-attempts')).toBe(true)
        expect(there('second-factor-step')).toBe(true)
        await pickerCode(totpCode(secret, Date.now() + 30_000))
        expect(world.current.person).toBeNull()
        expect(there('picker-too-many-attempts')).toBe(true)
    })

    it('drops the code step when the route changes, rather than showing it again later', async () => {
        const { world, press, there } = await mount({ signedOut: appScreen })
        await withAuthenticator(world)
        await route('#/items/7')
        await press('app-sign-in')
        await route('#/profile')
        expect(there('second-factor-step')).toBe(false)
        expect(there('app-signed-out')).toBe(true)
        await route('#/items/7')
        expect(there('second-factor-step')).toBe(false)
        expect(there('app-signed-out')).toBe(true)
    })
})
