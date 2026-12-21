import { MantineProvider } from '@mantine/core'
import { loadAppMessages } from '@sssb/app-config/messages'
import { NextIntlClientProvider } from 'next-intl'
import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { totpCode } from '../core/totp'
import type { DemoWorldOptions } from './contracts'
import enFramework from '../i18n/messages/en.json'
import { mergeMessages } from '../i18n/messages'
import { DemoShell, type DemoShellProps } from './shell'
import { useDemoWorld } from './world'

/**
 * The static demo's world seams an app with a demo of its own needs (safeinsights/sssb#1139): reading notices one by
 * one, the person who just signed out on the app's signed-out screens, a reset that waits for the app's own world, and
 * the welcome page after a reload that ended a tour.
 */

type World = ReturnType<typeof useDemoWorld>

// The fixture registers no tours: a reload's tour is one the app registers, so a test registers one here.
const registered: { tours: unknown[] } = { tours: [] }
vi.mock('@sssb/app-config/tours', () => ({
    get tours() {
        return registered.tours
    },
}))
const WALK = { id: 'fixture-walk', titleKey: 'fixture.walk', summaryKey: 'fixture.walkSummary', steps: [] }

const DAY_MS = 86_400_000
type Welcome = DemoShellProps['welcome']

const LIMITED = 'fixture-limited'

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    window.location.hash = ''
    window.sessionStorage.clear()
    window.localStorage.clear()
    registered.tours = []
})

async function mount({
    welcome = <p data-testid="welcome" />,
    signedOut,
    options = {},
}: {
    welcome?: Welcome
    signedOut?: DemoShellProps['signedOut']
    options?: DemoWorldOptions
} = {}) {
    const messages = mergeMessages(enFramework, await loadAppMessages('en'))
    const world = {} as { current: World }
    function Harness() {
        world.current = useDemoWorld(options)
        return (
            <DemoShell
                world={world.current}
                locale="en"
                onLocaleChange={() => undefined}
                welcome={welcome}
                nav={<span data-testid="app-nav" />}
                dashboard={() => <p data-testid="dashboard" />}
                extraTabs={[]}
                appName="Fixture"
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
    await settle()
    unmounts.push(() => {
        root.unmount()
        container.remove()
    })
    const byId = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
    return { world, byId }
}

/** Lets a hash change reach the shell's router. */
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))))
const run = async (change: () => unknown) => {
    await act(async () => void (await change()))
    await settle()
}

/** The app's welcome page, as a function: who signed out, and a "back as" that signs them in again. */
const backAs: Welcome = ({ signedOutPerson, signIn }) => (
    <div data-testid="welcome" data-signed-out={signedOutPerson?.id ?? ''}>
        {signedOutPerson ? (
            <button type="button" data-testid="back-as" onClick={() => signIn(signedOutPerson.id)} />
        ) : null}
    </div>
)

describe('markNotificationsRead', () => {
    it("reads the notices it names, the person's own alone, and every one without ids", async () => {
        const { world } = await mount()
        await run(() => world.current.signIn(LIMITED))
        // A team with no admin tells the person who started a job: two notices of their own.
        await run(() => world.current.startJob('export-dockets'))
        await run(() => world.current.startJob('export-dockets'))
        const own = () => world.current.notifications.filter((n) => n.recipientPersonId === LIMITED)
        expect(own()).toHaveLength(2)
        const [first, second] = own()

        await run(() => world.current.markNotificationsRead([first!.id, 'not-a-notice']))
        expect(own().find((n) => n.id === first!.id)?.readAt).not.toBeNull()
        expect(own().find((n) => n.id === second!.id)?.readAt).toBeNull()

        await run(() => world.current.markNotificationsRead())
        expect(own().every((n) => n.readAt !== null)).toBe(true)
    })

    it("passes over a notice of somebody else's", async () => {
        const { world } = await mount()
        await run(() => world.current.signIn(LIMITED))
        await run(() => world.current.startJob('export-dockets'))
        const theirs = world.current.notifications.find((n) => n.recipientPersonId === LIMITED)!
        await run(() => world.current.signOut())
        await run(() => world.current.signIn('fixture-lead'))
        await run(() => world.current.markNotificationsRead([theirs.id]))
        expect(world.current.notifications.find((n) => n.id === theirs.id)?.readAt).toBeNull()
    })
})

describe('who just signed out', () => {
    it('is told to a welcome function, which can sign them in again', async () => {
        const { world, byId } = await mount({ welcome: backAs })
        expect(byId('welcome')?.dataset['signedOut']).toBe('')
        await run(() => world.current.signIn(LIMITED))
        await run(() => world.current.signOut())
        expect(world.current.signedOutPerson?.id).toBe(LIMITED)
        expect(byId('welcome')?.dataset['signedOut']).toBe(LIMITED)

        await run(() => byId('back-as')!.click())
        expect(world.current.person?.id).toBe(LIMITED)
        // Nobody has just signed out while somebody is signed in.
        expect(world.current.signedOutPerson).toBeNull()
        expect(byId('dashboard')).not.toBeNull()
    })

    it("is told to the app's signed-out screen, and forgotten on a reset", async () => {
        const seen: (string | null)[] = []
        const { world } = await mount({
            signedOut: ({ signedOutPerson }) => {
                seen.push(signedOutPerson?.id ?? null)
                return <p data-testid="app-signed-out" />
            },
        })
        await run(() => world.current.signIn(LIMITED))
        await run(() => world.current.signOut())
        await run(() => {
            window.location.hash = '#/somewhere'
            window.dispatchEvent(new HashChangeEvent('hashchange'))
        })
        expect(seen.at(-1)).toBe(LIMITED)

        await run(() => world.current.resetWorld())
        expect(world.current.signedOutPerson).toBeNull()
    })
})

describe('who just signed out, once they are gone', () => {
    it('is nobody once erased', async () => {
        const { world } = await mount({ welcome: backAs })
        await run(() => world.current.signIn('fixture-steward'))
        await run(() => world.current.personalData.requestEraseFor('fixture-crew'))
        await run(() => world.current.signOut())
        await run(() => world.current.signIn('fixture-crew'))
        await run(() => world.current.signOut())
        expect(world.current.signedOutPerson?.id).toBe('fixture-crew')
        // The erasure runs on the world clock, while nobody is signed in.
        await run(() => world.current.clock.advance(60 * DAY_MS))
        expect(world.current.allPeople.map((p) => p.id)).not.toContain('fixture-crew')
        expect(world.current.signedOutPerson).toBeNull()
    })
})

describe("a reset that waits for the app's own world", () => {
    it("answers once the app's onReset has settled, and answers nothing for a synchronous one", async () => {
        let release: () => void = () => undefined
        const { world } = await mount({
            options: { onReset: () => new Promise<void>((resolve) => (release = resolve)) },
        })
        let settled = false
        await run(() => {
            void Promise.resolve(world.current.resetWorld()).then(() => (settled = true))
        })
        expect(settled).toBe(false)
        await run(() => release())
        expect(settled).toBe(true)

        const plain = await mount({ options: { onReset: () => undefined } })
        let answer: unknown = 'unset'
        await run(() => {
            answer = plain.world.current.resetWorld()
        })
        expect(answer).toBeUndefined()
    })

    it("leaves the Snapshots tab usable when the app's reset throws", async () => {
        let fail = true
        window.localStorage.setItem('app-simulator-collapsed', 'false')
        window.localStorage.setItem('app-simulator-tab', 'snapshots')
        const { byId } = await mount({
            options: {
                onReset: () => {
                    if (fail) throw new Error('the app failed')
                },
            },
        })
        expect(byId('snapshots-reset')?.hasAttribute('disabled')).toBe(false)
        await run(() => byId('snapshots-reset')!.click())
        await run(() => {
            try {
                byId('snapshots-reset-confirm')!.click()
            } catch {
                // the app's throw, which is the app's to see
            }
        })
        fail = false
        await settle()
        expect(byId('snapshots-reset')?.hasAttribute('disabled')).toBe(false)
    })

    it("settles when the app's reset rejects", async () => {
        const { world } = await mount({ options: { onReset: () => Promise.reject(new Error('the app failed')) } })
        let settled = false
        await run(() => Promise.resolve(world.current.resetWorld()).then(() => (settled = true)))
        expect(settled).toBe(true)
    })
})

describe('a reload that ended a tour', () => {
    it("lands on the welcome page, not the tour's address", async () => {
        registered.tours = [WALK]
        // A tour another page load left mid-way, at a page that asks a signed-out visitor to sign in.
        window.sessionStorage.setItem(
            'app-simulator-tour',
            JSON.stringify({ tourId: 'fixture-walk', idx: 2, pageLoad: 'gone' }),
        )
        window.location.hash = '#/dashboard'
        const entries = window.history.length
        const { byId } = await mount()
        expect(window.location.hash).toBe('#/')
        expect(byId('welcome')).not.toBeNull()
        // In place of the tour's address, not after it: Back does not return to the page the tour had reached.
        expect(window.history.length).toBe(entries)
    })

    it('keeps the route under a marker of a tour the app no longer registers', async () => {
        // The engine leaves such a marker where it is: it must not send every later visit to the welcome page.
        window.sessionStorage.setItem(
            'app-simulator-tour',
            JSON.stringify({ tourId: 'gone', idx: 0, pageLoad: 'gone' }),
        )
        window.location.hash = '#/somewhere?x=1'
        await mount()
        expect(window.location.hash).toBe('#/somewhere?x=1')
    })

    it('keeps the route of a page load no tour ended', async () => {
        window.location.hash = '#/dashboard'
        const { byId } = await mount()
        expect(window.location.hash).toBe('#/dashboard')
        // Nobody is signed in, so the shell's own picker asks who.
        expect(byId('welcome')).toBeNull()
    })
})

describe("a welcome function's signIn", () => {
    it('gives a person with an authenticator app the code step on the welcome route, and signs them in with it', async () => {
        const { world, byId } = await mount({ welcome: backAs })
        await run(() => world.current.signIn(LIMITED))
        let secret = ''
        await run(async () => {
            const started = await world.current.secondFactorClient.startAuthenticator()
            if (started.status !== 'done') throw new Error('could not start')
            secret = started.value.secret
            await world.current.secondFactorClient.confirmAuthenticator(totpCode(secret, Date.now()))
        })
        await run(() => world.current.signOut())
        expect(window.location.hash).toBe('#/')

        await run(() => byId('back-as')!.click())
        // Not signed in yet: the code step stands where the welcome page was.
        expect(world.current.person).toBeNull()
        expect(byId('second-factor-step')).not.toBeNull()
        expect(byId('welcome')).toBeNull()

        const form = byId('second-factor-step')!
        const field = form.querySelector<HTMLInputElement>('input[name="code"]')!
        await run(() => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
                field,
                // The next window's code: the one confirmed at enrolment is spent.
                totpCode(secret, Date.now() + 30_000),
            )
            field.dispatchEvent(new Event('input', { bubbles: true }))
        })
        await run(() => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
        expect(world.current.person?.id).toBe(LIMITED)
    })

    it('drops the code step when the world is reset under it', async () => {
        const { world, byId } = await mount({ welcome: backAs })
        await run(() => world.current.signIn(LIMITED))
        await run(async () => {
            const started = await world.current.secondFactorClient.startAuthenticator()
            if (started.status !== 'done') throw new Error('could not start')
            await world.current.secondFactorClient.confirmAuthenticator(totpCode(started.value.secret, Date.now()))
        })
        await run(() => world.current.signOut())
        await run(() => byId('back-as')!.click())
        expect(byId('second-factor-step')).not.toBeNull()
        await run(() => world.current.resetWorld())
        expect(byId('second-factor-step')).toBeNull()
        expect(byId('welcome')).not.toBeNull()
    })
})

describe('a welcome function', () => {
    it('is rendered as a component, so it may use hooks', async () => {
        function Greeting() {
            const [said] = useState('hello')
            return <p data-testid="welcome" data-said={said} />
        }
        const { byId } = await mount({ welcome: () => <Greeting /> })
        expect(byId('welcome')?.dataset['said']).toBe('hello')
    })
})

describe("the world's notice once the demo has gone (safeinsights/sssb#1147)", () => {
    it('sets no state when its timer fires after the world unmounts, nor for a notice pushed after', async () => {
        const { world } = await mount()
        const set = vi.spyOn(globalThis, 'setTimeout')
        try {
            // A reset says so in a notice, which a timer takes down 6 s later.
            await run(() => world.current.resetWorld())
            const fire = set.mock.calls.find((call) => call[1] === 6_000)?.[0] as (() => void) | undefined
            expect(fire).toBeDefined()
            const gone = world.current
            for (const unmount of unmounts.splice(0)) act(unmount)
            // An answer that arrives late pushes a notice of its own: nothing is set, and no timer is armed for it.
            const before = set.mock.calls.length
            gone.pushNotice('late')
            expect(set.mock.calls.slice(before).filter((call) => call[1] === 6_000)).toEqual([])
            // The timer fires on the page a test file's end tore down, where `window` is gone.
            vi.stubGlobal('window', undefined)
            try {
                expect(() => fire!()).not.toThrow()
            } finally {
                vi.unstubAllGlobals()
            }
        } finally {
            set.mockRestore()
        }
    })
})
