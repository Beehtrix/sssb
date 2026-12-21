import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { publishActorLog } from '../../components/simulator/actor-log-bus'
import type { WorldJobLike } from '../../components/simulator/jobs-app'
import type { MailItem } from '../../components/simulator/mail-app'
import enFramework from '../../i18n/messages/en.json'
import * as driver from './driver'
import { setDriverSpeed } from './pace'
import { cycleTourFocus, isOwnPlace, useTours, type ToursHandle } from './use-tours'

/**
 * Exit while a step's advance script runs ends the tour: the pending Next must not re-open it on the next step. And
 * one engine drives the cursor per page: a host remounted mid-tour (a provider keyed by person above `DemoShell`)
 * hands the tour to the new mount, and the old one drives nothing after it unmounts (safeinsights/sssb#516).
 */

// The real driver, its entry point watched: which script each engine hands it, and when.
vi.mock('./driver', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./driver')>()
    return { ...actual, runScript: vi.fn(actual.runScript) }
})

vi.mock('@sssb/app-config/tours', () => ({
    tours: [
        {
            id: 'probe',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                { textKey: 'probe.one', advance: [['pause', 400]] },
                { textKey: 'probe.two', script: [['pause', 300]] },
            ],
        },
        {
            id: 'staged',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            snapshot: 'reset',
            steps: [{ textKey: 'probe.one', script: [['pause', 200]] }],
        },
        {
            // The click guard's tour: the first step's advance clicks the app's button, the second's script does.
            id: 'guarded',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                { textKey: 'probe.one', advance: [['click', '[data-testid="app-go"]']] },
                { textKey: 'probe.two', script: [['click', '[data-testid="app-go"]']] },
            ],
        },
        {
            // Misses on two steps: two on the first, one on the second, none on the third.
            id: 'missy',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                {
                    textKey: 'probe.one',
                    script: [
                        ['click', '#nope-a'],
                        ['click', '#nope-b'],
                    ],
                },
                { textKey: 'probe.two', script: [['click', '#nope-c']] },
                { textKey: 'probe.one' },
            ],
        },
        {
            // A lit step, then another: moving on cancels the spotlight's halo animation.
            id: 'lit',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [{ textKey: 'probe.one', spotlight: '[data-testid="app-go"]' }, { textKey: 'probe.two' }],
        },
        {
            // A step that waits, then clicks: the prompt must hold the click until the viewer continues.
            id: 'paused',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                {
                    textKey: 'probe.one',
                    script: [
                        ['pause', 150_000],
                        ['click', '[data-testid="app-go"]'],
                    ],
                },
            ],
        },
        {
            // The cast switcher: a switch in advance (right), then one in an entry script (a miss), then one to a
            // person outside the cast (a miss).
            id: 'cast',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            cast: [
                { person: 'person-a', roleKey: 'probe.role', showEmail: true },
                { person: 'person-b', roleKey: 'probe.role' },
            ],
            tabs: ['people'],
            hideSimulator: true,
            steps: [
                { textKey: 'probe.one', advance: [['switchTo', 'person-a']] },
                { textKey: 'probe.two', script: [['switchTo', 'person-b']], advance: [['switchTo', 'person-z']] },
                { textKey: 'probe.one' },
            ],
        },
        {
            // The email card: the first step's Next sends the mail (the app's button), the second shows it, and its
            // own Next presses the app's other button, which notes whether the card was still up.
            id: 'card-email',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                { textKey: 'probe.one', advance: [['click', '[data-testid="app-send"]']] },
                {
                    textKey: 'probe.two',
                    script: [['showEmail', { to: 'person-a', subject: 'REF-7' }]],
                    advance: [['click', '[data-testid="app-check"]']],
                },
                { textKey: 'probe.one' },
            ],
        },
        {
            // A first step with no advance, then a card: Next on the first step moves the resume marker before its read.
            id: 'card-plain',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                { textKey: 'probe.one' },
                { textKey: 'probe.two', script: [['showEmail', { to: 'person-a', subject: 'REF-7' }]] },
                { textKey: 'probe.one' },
            ],
        },
        {
            // The first step's baseline is read from the world the start built, not the one before it.
            id: 'card-staged',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            snapshot: 'reset',
            steps: [
                { textKey: 'probe.one', advance: [['pause', 100]] },
                { textKey: 'probe.two', script: [['showEmail', { to: 'person-a' }]] },
            ],
        },
        {
            // An advance shows the email its own click sent, on a step that also lights a spotlight (lifted by Next).
            id: 'card-advance',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                {
                    textKey: 'probe.one',
                    spotlight: '[data-testid="app-send"]',
                    advance: [
                        ['click', '[data-testid="app-send"]'],
                        ['showEmail', { to: 'person-a' }],
                        ['pause', 5_000],
                    ],
                },
                { textKey: 'probe.two' },
            ],
        },
        {
            id: 'card-job',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                { textKey: 'probe.one', advance: [['click', '[data-testid="app-send"]']] },
                { textKey: 'probe.two', script: [['showJob', 'fixture-sweep']] },
            ],
        },
        {
            id: 'card-actor',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                { textKey: 'probe.one', advance: [['click', '[data-testid="app-send"]']] },
                { textKey: 'probe.two', script: [['showActor', { actor: 'fixture-actor', titleKey: 'probe.actor' }]] },
            ],
        },
    ],
}))

const messages = {
    ...enFramework,
    probe: { title: 'Probe', summary: 'Probe', one: 'One', two: 'Two', role: 'Has a part', actor: 'Fixture actor' },
}

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    window.sessionStorage.clear()
    window.localStorage.removeItem('app-simulator-tour-problems')
    vi.mocked(driver.runScript).mockClear()
})

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('useTours', () => {
    it('stays ended when Exit is pressed while a step advances', async () => {
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        const handle = {} as { current: ToursHandle }
        function Probe() {
            handle.current = useTours()
            return <>{handle.current.overlay}</>
        }
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        await act(async () => {
            root.render(
                <NextIntlClientProvider locale="en" messages={messages}>
                    <MantineProvider>
                        <Probe />
                    </MantineProvider>
                </NextIntlClientProvider>,
            )
        })
        unmounts.push(() => root.unmount())
        const button = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)

        await act(async () => {
            handle.current.tab!.onStart('probe')
        })
        expect(button('tour-exit')).not.toBeNull()
        await act(async () => {
            button('tour-next')!.click()
            await sleep(100)
        })
        await act(async () => {
            button('tour-exit')!.click()
        })
        await act(() => sleep(1_000))
        expect(button('tour-exit')).toBeNull()
        expect(handle.current.tab!.activeId).toBeNull()
    })
})

describe('useTours, unmounted while a step script runs (safeinsights/sssb#1147)', () => {
    it('records nothing from the script after it unmounts, even when the page throws under it', async () => {
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        const handle = {} as { current: ToursHandle }
        function Probe() {
            handle.current = useTours()
            return <>{handle.current.overlay}</>
        }
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        await act(async () => {
            root.render(
                <NextIntlClientProvider locale="en" messages={messages}>
                    <MantineProvider>
                        <Probe />
                    </MantineProvider>
                </NextIntlClientProvider>,
            )
        })
        // The first step's script clicks `#nope-a`, which never comes: it polls for it, up to 2.5 s, before its miss.
        await act(async () => {
            handle.current.tab!.onStart('missy')
        })
        await act(() => sleep(600))
        expect(driver.isDriving()).toBe(true)
        // What the marker holds as the engine goes: a stalled event loop may have let the script miss already, which is the
        // engine's own miss. Nothing after the unmount may add to it.
        const marker = () =>
            (JSON.parse(window.sessionStorage.getItem('app-simulator-tour') ?? '{}') as { misses?: unknown[] })
                .misses ?? []
        const before = marker()
        act(() => root.unmount())
        container.remove()
        // The environment torn down under the script, as at the end of a test file: every read of the page throws.
        const gone = vi.spyOn(document, 'querySelector').mockImplementation(() => {
            throw new ReferenceError('window is not defined')
        })
        try {
            await sleep(400)
        } finally {
            gone.mockRestore()
        }
        await sleep(100)
        expect(marker()).toEqual(before)
        expect(driver.isDriving()).toBe(false)
    })
})

describe('useTours, remounted mid-tour', () => {
    const button = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
    const secondStepScript = () =>
        vi
            .mocked(driver.runScript)
            .mock.calls.filter(([script]) => script?.length === 1 && script[0]![0] === 'pause' && script[0]![1] === 300)

    it('leaves one engine driving the cursor: the new mount resumes the step, the old one drives nothing more', async () => {
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        const handle = {} as { current: ToursHandle }
        const remount = {} as { current: () => void }
        function Probe() {
            handle.current = useTours()
            return <>{handle.current.overlay}</>
        }
        // The host as an adopter keys it: a new key per person, so switching person remounts everything below.
        function Host() {
            const [person, setPerson] = useState(0)
            remount.current = () => setPerson((n) => n + 1)
            return <Probe key={person} />
        }
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        await act(async () => {
            root.render(
                <NextIntlClientProvider locale="en" messages={messages}>
                    <MantineProvider>
                        <Host />
                    </MantineProvider>
                </NextIntlClientProvider>,
            )
        })
        unmounts.push(() => root.unmount())

        await act(async () => {
            handle.current.tab!.onStart('probe')
        })
        // Next: the first step's advance script runs (400 ms), and the remount lands in the middle of it.
        await act(async () => {
            button('tour-next')!.click()
            await sleep(450)
        })
        await act(async () => {
            remount.current()
        })
        await act(() => sleep(1_500))

        // The new mount resumed the second step, once; the old engine's pending Next started nothing.
        expect(secondStepScript()).toHaveLength(1)
        expect(document.querySelectorAll('[data-testid="tour-exit"]')).toHaveLength(1)
        expect(handle.current.tab!.activeId).toBe('probe')
        expect(driver.isDriving()).toBe(false)
    })
})

describe('useTours, a second engine mounted beside a running one', () => {
    it('takes the page over: the first engine stops and shows no tour', async () => {
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        const first = {} as { current: ToursHandle }
        const second = {} as { current: ToursHandle }
        const show = {} as { current: () => void }
        function Probe({ into }: { into: { current: ToursHandle } }) {
            into.current = useTours()
            return <>{into.current.overlay}</>
        }
        function Host() {
            const [both, setBoth] = useState(false)
            show.current = () => setBoth(true)
            return (
                <>
                    <Probe into={first} />
                    {both ? <Probe into={second} /> : null}
                </>
            )
        }
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        await act(async () => {
            root.render(
                <NextIntlClientProvider locale="en" messages={messages}>
                    <MantineProvider>
                        <Host />
                    </MantineProvider>
                </NextIntlClientProvider>,
            )
        })
        unmounts.push(() => root.unmount())

        await act(async () => {
            first.current.tab!.onStart('probe')
        })
        await act(async () => {
            show.current()
        })
        await act(() => sleep(500))
        expect(first.current.tab!.activeId).toBeNull()
        expect(second.current.tab!.activeId).toBe('probe')
        expect(document.querySelectorAll('[data-testid="tour-exit"]')).toHaveLength(1)

        // The idled engine's own Start claims the page back, and stops the other: still one tour on the page.
        await act(async () => {
            first.current.tab!.onStart('probe')
        })
        await act(() => sleep(100))
        expect(first.current.tab!.activeId).toBe('probe')
        expect(second.current.tab!.activeId).toBeNull()
        expect(document.querySelectorAll('[data-testid="tour-exit"]')).toHaveLength(1)
    })
})

describe("useTours, remounted while the host builds a tour's world", () => {
    it("resumes the first step only once the world is built, and carries the host's miss", async () => {
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        // The bar names the miss only for an author who asked to see problems.
        window.localStorage.setItem('app-simulator-tour-problems', 'true')
        const handle = {} as { current: ToursHandle }
        const remount = {} as { current: () => void }
        const built = {} as { current: (produced: boolean) => void }
        const onSnapshot = () =>
            new Promise<boolean>((resolve) => {
                built.current = resolve
            })
        function Probe() {
            handle.current = useTours({ onSnapshot })
            return <>{handle.current.overlay}</>
        }
        function Host() {
            const [person, setPerson] = useState(0)
            remount.current = () => setPerson((n) => n + 1)
            return <Probe key={person} />
        }
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        await act(async () => {
            root.render(
                <NextIntlClientProvider locale="en" messages={messages}>
                    <MantineProvider>
                        <Host />
                    </MantineProvider>
                </NextIntlClientProvider>,
            )
        })
        unmounts.push(() => root.unmount())
        const stepScript = () =>
            vi
                .mocked(driver.runScript)
                .mock.calls.filter(([script]) => script?.[0]?.[0] === 'pause' && script[0][1] === 200)

        await act(async () => {
            handle.current.tab!.onStart('staged')
        })
        // The host is still building the world (a preset that signs someone in remounts it on the way).
        await act(async () => {
            remount.current()
        })
        await act(() => sleep(100))
        expect(stepScript()).toHaveLength(0)

        // The host could not build it: the new engine begins the step, once, and its bar names the miss.
        await act(async () => {
            built.current(false)
        })
        await act(() => sleep(100))
        expect(stepScript()).toHaveLength(1)
        expect(handle.current.tab!.activeId).toBe('staged')
        expect(document.querySelectorAll('[data-testid="tour-miss"]')).toHaveLength(1)
    })
})

describe("useTours, started again while the host builds the first start's world", () => {
    it('runs the latest start alone: the first neither begins the step nor reports its miss', async () => {
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        window.localStorage.setItem('app-simulator-tour-problems', 'true')
        const handle = {} as { current: ToursHandle }
        const builds: Array<(produced: boolean) => void> = []
        const onSnapshot = () => new Promise<boolean>((resolve) => builds.push(resolve))
        function Probe() {
            handle.current = useTours({ onSnapshot })
            return <>{handle.current.overlay}</>
        }
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        await act(async () => {
            root.render(
                <NextIntlClientProvider locale="en" messages={messages}>
                    <MantineProvider>
                        <Probe />
                    </MantineProvider>
                </NextIntlClientProvider>,
            )
        })
        unmounts.push(() => root.unmount())
        const stepScript = () =>
            vi
                .mocked(driver.runScript)
                .mock.calls.filter(([script]) => script?.[0]?.[0] === 'pause' && script[0][1] === 200)

        await act(async () => {
            handle.current.tab!.onStart('staged')
        })
        await act(async () => {
            handle.current.tab!.onStart('staged')
        })
        // The second start's reset ends the first's build unfinished; then the second's world is built.
        await act(async () => {
            builds[0]!(false)
        })
        await act(() => sleep(100))
        expect(stepScript()).toHaveLength(0)
        await act(async () => {
            builds[1]!(true)
        })
        await act(() => sleep(100))
        expect(stepScript()).toHaveLength(1)
        expect(document.querySelectorAll('[data-testid="tour-miss"]')).toHaveLength(0)
    })
})

describe('useTours, the click guard (safeinsights/sssb#520)', () => {
    const byTestId = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
    const step = () => byTestId('tour-progress')?.getAttribute('data-step') ?? null

    /** The app under the tour: a button that counts its clicks, and a document listener a click-outside would use. */
    async function mountGuarded(options: { reducedMotion?: boolean; tour?: string } = {}) {
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        // Fast, as the Tours tab's speed control would leave it: the engine reads the preference when it mounts.
        window.localStorage.setItem('app-simulator-tour-fast', 'true')
        const original = window.matchMedia
        window.matchMedia = ((query: string) => ({
            matches: options.reducedMotion === true && query.includes('reduce'),
            media: query,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
        })) as unknown as typeof window.matchMedia
        const appClicks = vi.fn()
        const documentClicks = vi.fn()
        document.addEventListener('mousedown', documentClicks)
        const handle = {} as { current: ToursHandle }
        function Probe() {
            handle.current = useTours()
            return (
                <>
                    <button type="button" data-testid="app-go" onClick={appClicks} />
                    {handle.current.overlay}
                </>
            )
        }
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        await act(async () => {
            root.render(
                <NextIntlClientProvider locale="en" messages={messages}>
                    <MantineProvider>
                        <Probe />
                    </MantineProvider>
                </NextIntlClientProvider>,
            )
        })
        unmounts.push(() => {
            root.unmount()
            container.remove()
            document.removeEventListener('mousedown', documentClicks)
            window.matchMedia = original
            window.localStorage.removeItem('app-simulator-tour-fast')
            setDriverSpeed(1)
        })
        await act(async () => {
            handle.current.tab!.onStart(options.tour ?? 'guarded')
        })
        await act(() => sleep(100))
        return { appClicks, documentClicks, handle }
    }

    /** A viewer's click: it lands on whatever is on top at that point, which while a tour runs is the shield. */
    async function viewerClick(at: { x: number; y: number } = { x: 40, y: 40 }) {
        const shield = byTestId('tour-shield')!
        await act(async () => {
            shield.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: at.x, clientY: at.y }))
            shield.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: at.x, clientY: at.y }))
        })
    }

    async function press(key: string, target: EventTarget = document.body) {
        await act(async () => {
            target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
        })
    }

    it('takes a stray click on the shield, keeps it from the app, and asks whether to leave', async () => {
        const { appClicks, documentClicks } = await mountGuarded()
        expect(byTestId('tour-shield')).not.toBeNull()
        await viewerClick()
        expect(byTestId('tour-guard')).not.toBeNull()
        expect(byTestId('tour-guard')!.getAttribute('role')).toBe('dialog')
        // No document listener (a menu's click-outside) heard it, and the story did not move. (That the app hears
        // nothing is the browser test's to show: here the click is dispatched on the shield itself.)
        expect(appClicks).not.toHaveBeenCalled()
        expect(documentClicks).not.toHaveBeenCalled()
        expect(step()).toBe('1')

        // Continue closes the prompt and the tour carries on where it was.
        await act(async () => {
            byTestId('tour-guard-continue')!.click()
        })
        expect(byTestId('tour-guard')).toBeNull()
        expect(step()).toBe('1')
    })

    it("counts a click on the step's advance target as Next, and the ghost makes the click", async () => {
        const { appClicks } = await mountGuarded()
        const original = document.elementsFromPoint
        document.elementsFromPoint = () => [byTestId('tour-shield')!, byTestId('app-go')!, document.body]
        try {
            await viewerClick()
            await act(() => sleep(400))
        } finally {
            document.elementsFromPoint = original
        }
        expect(byTestId('tour-guard')).toBeNull()
        // The advance's click (the ghost's) and the second step's script click: never the viewer's own.
        expect(step()).toBe('2')
        await act(() => sleep(400))
        expect(appClicks).toHaveBeenCalledTimes(2)
    })

    it('lets the driver click through the shield', async () => {
        const { appClicks } = await mountGuarded()
        await act(async () => {
            byTestId('tour-next')!.click()
        })
        await act(() => sleep(600))
        expect(appClicks).toHaveBeenCalledTimes(2)
        expect(byTestId('tour-guard')).toBeNull()
    })

    it('makes Enter Next and Esc the prompt, and Leave ends the tour', async () => {
        await mountGuarded()
        await press('Enter')
        await act(() => sleep(400))
        expect(step()).toBe('2')

        await press('Escape')
        expect(byTestId('tour-guard')).not.toBeNull()
        // Esc inside the prompt is Continue.
        await press('Escape', byTestId('tour-guard')!)
        expect(byTestId('tour-guard')).toBeNull()

        await press('Escape')
        await act(async () => {
            byTestId('tour-guard-leave')!.click()
        })
        expect(byTestId('tour-bar')).toBeNull()
        expect(byTestId('tour-report')).not.toBeNull()
    })

    it("holds a key that would type into the app's field, and lets a browser shortcut through", async () => {
        await mountGuarded()
        const field = document.createElement('input')
        document.body.append(field)
        try {
            const typed = new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true })
            const reload = new KeyboardEvent('keydown', { key: 'r', metaKey: true, bubbles: true, cancelable: true })
            await act(async () => {
                field.dispatchEvent(typed)
                field.dispatchEvent(reload)
            })
            expect(typed.defaultPrevented).toBe(true)
            expect(reload.defaultPrevented).toBe(false)
        } finally {
            field.remove()
        }
    })

    it('holds what a modified key, a paste or a drop would write into a field', async () => {
        await mountGuarded()
        const field = document.createElement('input')
        document.body.append(field)
        try {
            const events = [
                new InputEvent('beforeinput', { inputType: 'insertFromPaste', bubbles: true, cancelable: true }),
                new Event('paste', { bubbles: true, cancelable: true }),
                new Event('cut', { bubbles: true, cancelable: true }),
                new Event('drop', { bubbles: true, cancelable: true }),
            ]
            await act(async () => {
                for (const event of events) field.dispatchEvent(event)
            })
            expect(events.map((event) => event.defaultPrevented)).toEqual([true, true, true, true])
        } finally {
            field.remove()
        }
    })

    it("holds a held Enter's repeats, an Enter under the prompt, and an arrow on a control", async () => {
        await mountGuarded()
        const repeat = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true })
        await act(async () => {
            document.body.dispatchEvent(repeat)
        })
        await act(() => sleep(400))
        expect(repeat.defaultPrevented).toBe(true)
        expect(step()).toBe('1')

        await press('Escape')
        expect(byTestId('tour-guard')).not.toBeNull()
        await press('Enter')
        await act(() => sleep(400))
        expect(step()).toBe('1')
        await act(async () => {
            byTestId('tour-guard-continue')!.click()
        })

        const tab = document.createElement('button')
        tab.setAttribute('role', 'tab')
        document.body.append(tab)
        try {
            const arrow = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })
            const scroll = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
            const up = new KeyboardEvent('keyup', { key: ' ', bubbles: true, cancelable: true })
            // A modified Space presses a button as Space does, and Alt+Down opens a control: neither is a shortcut.
            const modifiedSpace = new KeyboardEvent('keydown', {
                key: ' ',
                ctrlKey: true,
                bubbles: true,
                cancelable: true,
            })
            const modifiedSpaceUp = new KeyboardEvent('keyup', {
                key: ' ',
                altKey: true,
                bubbles: true,
                cancelable: true,
            })
            const altDown = new KeyboardEvent('keydown', {
                key: 'ArrowDown',
                altKey: true,
                bubbles: true,
                cancelable: true,
            })
            const zoom = new KeyboardEvent('keydown', { key: '=', metaKey: true, bubbles: true, cancelable: true })
            await act(async () => {
                tab.dispatchEvent(arrow)
                tab.dispatchEvent(up)
                tab.dispatchEvent(modifiedSpace)
                tab.dispatchEvent(modifiedSpaceUp)
                tab.dispatchEvent(altDown)
                tab.dispatchEvent(zoom)
                document.body.dispatchEvent(scroll)
            })
            expect(arrow.defaultPrevented).toBe(true)
            expect(up.defaultPrevented).toBe(true)
            expect(modifiedSpace.defaultPrevented).toBe(true)
            expect(modifiedSpaceUp.defaultPrevented).toBe(true)
            expect(altDown.defaultPrevented).toBe(true)
            expect(zoom.defaultPrevented).toBe(false)
            expect(scroll.defaultPrevented).toBe(false)
        } finally {
            tab.remove()
        }
    })

    it('makes every frame on the page inert while the tour runs, and restores only the ones it made so', async () => {
        // srcdoc: happy-dom refuses to load a frame from a URL (about:blank too), with an unlabelled error
        const emptyFrame = () => Object.assign(document.createElement('iframe'), { srcdoc: '' })
        const already = emptyFrame()
        already.setAttribute('inert', '')
        const frame = emptyFrame()
        document.body.append(already, frame)
        try {
            await mountGuarded()
            const late = emptyFrame()
            document.body.append(late)
            await act(() => sleep(20))
            expect(frame.hasAttribute('inert')).toBe(true)
            expect(late.hasAttribute('inert')).toBe(true)
            await act(async () => {
                byTestId('tour-exit')!.click()
            })
            expect(frame.hasAttribute('inert')).toBe(false)
            expect(late.hasAttribute('inert')).toBe(false)
            expect(already.hasAttribute('inert')).toBe(true)
            late.remove()
        } finally {
            already.remove()
            frame.remove()
        }
    })

    it("hides the app from assistive technology while the tour runs, the tour's own controls outside it, and shows it again after (#581)", async () => {
        const hidden = document.createElement('main')
        hidden.setAttribute('aria-hidden', 'false')
        const root = document.createElement('div')
        document.body.append(hidden, root)
        try {
            await mountGuarded()
            const app = byTestId('app-go')!
            expect(app.getAttribute('aria-hidden')).toBe('true')
            // The bar, and everything it sits in, stays reachable.
            for (
                let node: Element | null = byTestId('tour-bar');
                node && node !== document.body;
                node = node.parentElement
            )
                expect(node.getAttribute('aria-hidden')).not.toBe('true')
            // An `aria-hidden="false"` the page wrote is hidden too, and put back as it was; a node it adds later is hidden.
            expect(hidden.getAttribute('aria-hidden')).toBe('true')
            const late = document.createElement('section')
            document.body.append(late)
            await act(() => sleep(20))
            expect(late.getAttribute('aria-hidden')).toBe('true')
            await act(async () => {
                byTestId('tour-exit')!.click()
            })
            expect(app.hasAttribute('aria-hidden')).toBe(false)
            expect(late.hasAttribute('aria-hidden')).toBe(false)
            expect(hidden.getAttribute('aria-hidden')).toBe('false')
            late.remove()
        } finally {
            hidden.remove()
            root.remove()
        }
    })

    it('holds an accesskey chord the page declares, and lets other Alt chords through (#581)', async () => {
        await mountGuarded()
        const target = document.createElement('button')
        target.setAttribute('accesskey', 's x')
        document.body.append(target)
        try {
            const chord = (key: string, code: string, altKey = true) =>
                new KeyboardEvent('keydown', { key, code, altKey, bubbles: true, cancelable: true })
            const declared = chord('s', 'KeyS')
            const secondOfTwo = chord('x', 'KeyX')
            // A Mac's Option+S writes another character: the physical key still says which was pressed.
            const optioned = chord('ß', 'KeyS')
            const undeclared = chord('q', 'KeyQ')
            const plain = chord('s', 'KeyS', false)
            // Focus on one of the tour's own controls does not let it through, and Cmd+Option is the browser's.
            const fromControl = chord('s', 'KeyS')
            const withMeta = new KeyboardEvent('keydown', {
                key: 's',
                code: 'KeyS',
                altKey: true,
                metaKey: true,
                bubbles: true,
                cancelable: true,
            })
            await act(async () => {
                for (const event of [declared, secondOfTwo, optioned, undeclared, plain])
                    document.body.dispatchEvent(event)
                byTestId('tour-next')!.dispatchEvent(fromControl)
                document.body.dispatchEvent(withMeta)
            })
            expect(fromControl.defaultPrevented).toBe(true)
            // 's' with Cmd+Option is not an accesskey chord, and is a modified key: the browser's, so it passes.
            expect(withMeta.defaultPrevented).toBe(false)
            expect([declared, secondOfTwo, optioned].map((event) => event.defaultPrevented)).toEqual([true, true, true])
            expect(undeclared.defaultPrevented).toBe(false)
            // 's' alone is a typed letter, held by the guard as any key that would type into the app.
            expect(plain.defaultPrevented).toBe(true)
        } finally {
            target.remove()
        }
    })

    it("cancels a spotlight's halo, as the step moves on, without an unhandled rejection", async () => {
        // Cancelling an animation rejects its `finished` promise; the tour must expect that, in every host.
        const unhandled: unknown[] = []
        const onUnhandled = (reason: unknown) => unhandled.push(reason)
        process.on('unhandledRejection', onUnhandled)
        try {
            await mountGuarded({ tour: 'lit' })
            // The dim layer is up for the whole tour (#616): the step's light is its `data-shown`.
            const shown = () => byTestId('tour-spotlight')?.getAttribute('data-shown') === 'true'
            for (let tries = 0; tries < 100 && !shown(); tries += 1) await act(() => sleep(20))
            expect(shown()).toBe(true)
            await act(async () => {
                byTestId('tour-next')!.click()
            })
            for (let tries = 0; tries < 100 && step() !== '2'; tries += 1) await act(() => sleep(20))
            await act(() => sleep(50))
            expect(step()).toBe('2')
            expect(unhandled).toEqual([])
        } finally {
            process.off('unhandledRejection', onUnhandled)
        }
    })

    it('pauses the ghost while the prompt asks, and lets it go on after Continue', async () => {
        const { appClicks } = await mountGuarded({ tour: 'paused' })
        // Fast scales the pause to 3 s. The prompt opens at once, and is still up well past the pause's end: only the
        // pause can be holding the click then.
        await viewerClick()
        expect(driver.isDriverPaused()).toBe(true)
        await act(() => sleep(4_500))
        expect(appClicks).not.toHaveBeenCalled()
        await act(async () => {
            byTestId('tour-guard-continue')!.click()
        })
        expect(driver.isDriverPaused()).toBe(false)
        await act(() => sleep(1_500))
        expect(appClicks).toHaveBeenCalledTimes(1)
    })

    it("keeps a press on the bar from the document, where a menu's click-outside listens", async () => {
        const { documentClicks } = await mountGuarded()
        await act(async () => {
            byTestId('tour-back')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
        })
        expect(documentClicks).not.toHaveBeenCalled()
    })

    it('writes a miss into the resume marker as it is recorded', async () => {
        await mountGuarded()
        // The first step's advance clicks the app's button; take its hook away first, so the click misses. A miss of an
        // advance belongs to the step whose Next ran it. (The second step's script then misses the same button, as its
        // own: that one comes later, and is not what this waits for.)
        byTestId('app-go')!.setAttribute('data-testid', 'app-gone')
        await act(async () => {
            byTestId('tour-next')!.click()
        })
        const stored = () =>
            (JSON.parse(window.sessionStorage.getItem('app-simulator-tour') ?? '{}') as { misses?: unknown[] })
                .misses ?? []
        const deadline = Date.now() + 8_000
        while (stored().length === 0 && Date.now() < deadline) await act(() => sleep(50))
        expect(stored()).toContainEqual({ action: 'click', target: '[data-testid="app-go"]', step: 0 })
    })

    it('drops the blur under reduced motion and keeps the dim', async () => {
        await mountGuarded({ reducedMotion: true })
        await viewerClick()
        // The one stage backdrop dims behind the prompt (safeinsights/sssb#674): the prompt's own layer paints nothing.
        const backdrop = byTestId('tour-stage-backdrop')!
        expect(backdrop.getAttribute('data-kind')).toBe('dialog')
        expect(backdrop.getAttribute('data-reduced-motion')).toBe('true')
        expect(backdrop.style.backdropFilter).toBe('')
        expect(backdrop.style.background).not.toBe('')
    })

    it('blurs the page behind the prompt otherwise', async () => {
        await mountGuarded()
        await viewerClick()
        expect(byTestId('tour-stage-backdrop')!.style.backdropFilter).toContain('blur')
    })

    it('shows no shield and no prompt once the tour has ended', async () => {
        await mountGuarded()
        await act(async () => {
            byTestId('tour-exit')!.click()
        })
        expect(byTestId('tour-shield')).toBeNull()
        await press('Escape')
        expect(byTestId('tour-guard')).toBeNull()
    })
})

describe('useTours, misses across a reload', () => {
    it('carries the misses the resume marker holds into the resumed run', async () => {
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        window.localStorage.setItem('app-simulator-tour-problems', 'true')
        window.sessionStorage.setItem(
            'app-simulator-tour',
            JSON.stringify({
                tourId: 'probe',
                idx: 1,
                misses: [
                    { action: 'click', target: '#gone', step: 1 },
                    // Another step's: carried, counted, and not the bar's to show on this one.
                    { action: 'click', target: '#elsewhere', step: 0 },
                ],
            }),
        )
        function Probe() {
            return <>{useTours().overlay}</>
        }
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        await act(async () => {
            root.render(
                <NextIntlClientProvider locale="en" messages={messages}>
                    <MantineProvider>
                        <Probe />
                    </MantineProvider>
                </NextIntlClientProvider>,
            )
        })
        unmounts.push(() => root.unmount())
        await act(() => sleep(50))
        expect(document.querySelectorAll('[data-testid="tour-miss"]')).toHaveLength(1)
        // And both stay in the marker for the next reload.
        const marker = JSON.parse(window.sessionStorage.getItem('app-simulator-tour')!) as { misses: unknown[] }
        expect(marker.misses).toHaveLength(2)
    })
})

describe('useTours, the guard while a start builds its world', () => {
    it('raises the shield and holds keys before the first step, with no prompt to answer yet', async () => {
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        const handle = {} as { current: ToursHandle }
        const built = {} as { current: (produced: boolean) => void }
        const onSnapshot = () =>
            new Promise<boolean>((resolve) => {
                built.current = resolve
            })
        function Probe() {
            handle.current = useTours({ onSnapshot })
            return (
                <>
                    <button type="button" data-testid="app-go" />
                    {handle.current.overlay}
                </>
            )
        }
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        await act(async () => {
            root.render(
                <NextIntlClientProvider locale="en" messages={messages}>
                    <MantineProvider>
                        <Probe />
                    </MantineProvider>
                </NextIntlClientProvider>,
            )
        })
        unmounts.push(() => root.unmount())
        const shield = () => document.querySelector('[data-testid="tour-shield"]')

        await act(async () => {
            handle.current.tab!.onStart('staged')
        })
        expect(shield()).not.toBeNull()
        // No bar yet, and the app is already out of assistive technology's reach (#581).
        expect(document.querySelector('[data-testid="tour-bar"]')).toBeNull()
        expect(document.querySelector('[data-testid="app-go"]')!.getAttribute('aria-hidden')).toBe('true')
        const typed = new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true })
        await act(async () => {
            document.body.dispatchEvent(typed)
            shield()!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
        })
        expect(typed.defaultPrevented).toBe(true)
        expect(document.querySelector('[data-testid="tour-guard"]')).toBeNull()

        await act(async () => {
            built.current(true)
        })
        await act(() => sleep(100))
        expect(document.querySelector('[data-testid="tour-bar"]')).not.toBeNull()
        expect(shield()).not.toBeNull()
    })
})

describe('useTours, the cast switcher (safeinsights/sssb#522) and the focus (#521)', () => {
    const byTestId = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
    const step = () => byTestId('tour-progress')?.getAttribute('data-step') ?? null
    const missTargets = () => [...document.querySelectorAll('[data-testid="tour-miss"]')].map((n) => n.textContent)
    /** Wait for the world rather than for a clock: a loaded machine runs the driver's timers late. */
    async function until(done: () => boolean, ms = 8_000) {
        const deadline = Date.now() + ms
        while (!done() && Date.now() < deadline) await act(() => sleep(25))
    }

    const row = (id: string, name: string) => ({
        key: `person:${id}`,
        name,
        email: `${id}@example.test`,
        role: 'member',
        tenantSlug: 'harbor',
        status: 'active' as const,
        hasAccount: true,
        unreadMail: 0,
    })

    async function mountCast(select: (key: string) => Promise<boolean>) {
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        window.localStorage.setItem('app-simulator-tour-fast', 'true')
        window.localStorage.setItem('app-simulator-tour-problems', 'true')
        const people = [row('person-a', 'Ada'), row('person-b', 'Bo')]
        const handle = {} as { current: ToursHandle }
        function Probe() {
            handle.current = useTours({ stage: { people: () => people, viewpoint: () => 'person:person-b', select } })
            return <>{handle.current.overlay}</>
        }
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        await act(async () => {
            root.render(
                <NextIntlClientProvider locale="en" messages={messages}>
                    <MantineProvider>
                        <Probe />
                    </MantineProvider>
                </NextIntlClientProvider>,
            )
        })
        unmounts.push(() => {
            root.unmount()
            container.remove()
            window.localStorage.removeItem('app-simulator-tour-fast')
        })
        await act(async () => {
            handle.current.tab!.onStart('cast')
        })
        await act(() => sleep(100))
        return handle
    }

    it("switches through the host's own path when the cursor picks the tile, and shows the world's people", async () => {
        const select = vi.fn(async () => true)
        const seen: Array<string | null> = []
        await mountCast(select)
        await act(async () => {
            byTestId('tour-next')!.click()
        })
        // The stage is up while the cursor glides to the tile: the cast, as the world has them.
        await until(() => byTestId('tour-stage-cast') !== null)
        seen.push(byTestId('tour-cast-person-a')?.textContent ?? null)
        seen.push(byTestId('tour-cast-person-b')?.getAttribute('data-current') ?? null)
        // A stage card holds no focus (safeinsights/sssb#664): the bar's Next takes it, once the advance that put the
        // switcher up lets it, never the card.
        await act(() => sleep(200))
        seen.push(byTestId('tour-stage-cast')?.contains(document.activeElement) ? 'in the card' : 'not in the card')
        await until(() => step() === '2' && byTestId('tour-stage-cast') === null)
        expect(seen[0]).toContain('Ada')
        expect(seen[0]).toContain('Has a part')
        expect(seen[1]).toBe('true')
        expect(seen[2]).toBe('not in the card')
        expect(select).toHaveBeenCalledExactlyOnceWith('person:person-a')
        expect(step()).toBe('2')
        expect(byTestId('tour-stage-cast')).toBeNull()
    })

    it('records a miss, and switches nothing, for a switch in an entry script or to someone outside the cast', async () => {
        const select = vi.fn(async () => true)
        await mountCast(select)
        await act(async () => {
            byTestId('tour-next')!.click()
        })
        await until(() => missTargets().length > 0)
        select.mockClear()
        // Step 2's entry script switches: a miss. Its advance switches to someone outside the cast: a miss.
        expect(missTargets()).toEqual([expect.stringContaining('person-b (only in advance)')])
        await act(async () => {
            byTestId('tour-next')!.click()
        })
        await until(() => missTargets().length > 1)
        await until(() => byTestId('tour-next')?.getAttribute('data-loading') !== 'true')
        expect(missTargets()).toContainEqual(expect.stringContaining('person-z (not in the cast)'))
        expect(select).not.toHaveBeenCalled()
        // A switch that did not happen holds the step, whatever the reason.
        expect(step()).toBe('2')
    })

    it('stays on the step when the host refuses the switch, records the miss, and takes the stage down', async () => {
        await mountCast(async () => false)
        await act(async () => {
            byTestId('tour-next')!.click()
        })
        await until(() => missTargets().length > 0 && byTestId('tour-stage-cast') === null)
        await until(() => byTestId('tour-next')?.getAttribute('data-loading') !== 'true')
        expect(missTargets()).toContainEqual(expect.stringContaining('person-a (the switch was refused)'))
        // The next step is about someone the viewer has not become: the story stays, and a reload resumes here.
        expect(step()).toBe('1')
        expect(JSON.parse(window.sessionStorage.getItem('app-simulator-tour')!)).toMatchObject({ idx: 0 })
    })

    it('lets go of a switch still under way when the viewer leaves, so nothing waits on it', async () => {
        // The server host's switch never answers once it has reloaded the page; here it never answers at all.
        const select = vi.fn(() => new Promise<boolean>(() => {}))
        await mountCast(select)
        await act(async () => {
            byTestId('tour-next')!.click()
        })
        await until(() => select.mock.calls.length > 0)
        await act(async () => {
            byTestId('tour-exit')!.click()
        })
        await until(() => !driver.isDriving())
        expect(driver.isDriving()).toBe(false)
        expect(byTestId('tour-stage-cast')).toBeNull()
        expect(missTargets()).toEqual([])
    })

    it("narrows the panel to the tour's cast and tabs, hides the pill, and opens it from the bar", async () => {
        const handle = await mountCast(async () => true)
        expect(handle.current.focus).toEqual({
            people: ['person:person-a', 'person:person-b'],
            tabs: ['people'],
            pill: 'hidden',
        })
        const before = handle.current.expandRequest
        await act(async () => {
            byTestId('tour-simulator')!.click()
        })
        expect(handle.current.expandRequest).toBe(before + 1)
        await act(async () => {
            byTestId('tour-exit')!.click()
        })
        expect(handle.current.focus).toBeUndefined()
        expect(byTestId('tour-simulator')).toBeNull()
    })
})

describe("useTours, the stage's cards (safeinsights/sssb#522)", () => {
    const byTestId = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
    const step = () => byTestId('tour-progress')?.getAttribute('data-step') ?? null
    const missTargets = () => [...document.querySelectorAll('[data-testid="tour-miss"]')].map((n) => n.textContent)
    /** Wait for the world rather than for a clock: a loaded machine runs the driver's timers late. */
    async function until(done: () => boolean, ms = 12_000) {
        const deadline = Date.now() + ms
        while (!done() && Date.now() < deadline) await act(() => sleep(25))
    }

    const person = {
        key: 'person:person-a',
        name: 'Ada',
        email: 'ada@example.test',
        role: 'member',
        tenantSlug: 'harbor',
        status: 'active' as const,
        hasAccount: true,
        unreadMail: 0,
    }
    const email = (id: string, to: string, subject: string): MailItem => ({
        id,
        to,
        subject,
        at: '2026-12-11T10:00:00.000Z',
        html: `<p>${subject}</p>`,
    })
    const job = (id: string, status: string): WorldJobLike => ({
        id,
        kind: 'fixture-sweep',
        status,
        tenantSlug: 'harbor',
        orgSlug: 'depot',
        createdAt: '2026-12-11T10:00:00.000Z',
        timeline: [{ status, at: '2026-12-11T10:00:00.000Z' }],
    })

    /**
     * The app under the tour, and the world the host's stage reads: its mail and its jobs, newest first. `onSend` is
     * what the app's button does (the first step's Next presses it); `onCheck` the other one's.
     */
    async function mountCards(
        tourId: string,
        world: {
            mail?: MailItem[]
            jobs?: WorldJobLike[]
            onSend?: () => void
            onCheck?: () => void
            /** The host's mail read, in place of the list (a host that never answers). */
            readMail?: () => Promise<MailItem[]>
            /** Resume from the marker already in storage, as after a reload, rather than start the tour. */
            resume?: boolean
        },
    ) {
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        window.localStorage.setItem('app-simulator-tour-fast', 'true')
        window.localStorage.setItem('app-simulator-tour-problems', 'true')
        const mail = world.mail ?? []
        const jobs = world.jobs ?? []
        const handle = {} as { current: ToursHandle }
        function Probe() {
            handle.current = useTours({
                stage: {
                    people: () => [person],
                    viewpoint: () => person.key,
                    select: async () => true,
                    mail: world.readMail ?? (async () => [...mail]),
                    jobs: async () => jobs.map((row) => ({ ...row })),
                },
            })
            return (
                <>
                    <button type="button" data-testid="app-send" onClick={world.onSend} />
                    <button type="button" data-testid="app-check" onClick={world.onCheck} />
                    {handle.current.overlay}
                </>
            )
        }
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        await act(async () => {
            root.render(
                <NextIntlClientProvider locale="en" messages={messages}>
                    <MantineProvider>
                        <Probe />
                    </MantineProvider>
                </NextIntlClientProvider>,
            )
        })
        unmounts.push(() => {
            root.unmount()
            container.remove()
            window.localStorage.removeItem('app-simulator-tour-fast')
            setDriverSpeed(1)
        })
        if (world.resume) return { mail, jobs, handle }
        await act(async () => {
            handle.current.tab!.onStart(tourId)
        })
        await until(() => step() === '1' && !driver.isDriving())
        return { mail, jobs, handle }
    }

    async function next() {
        await act(async () => {
            byTestId('tour-next')!.click()
        })
    }

    it("shows the email the step's own Next sent, keeps it up until Next, and takes it down before the advance", async () => {
        const cardUpDuringAdvance: boolean[] = []
        const world = {
            mail: [email('m-seed', 'someone@example.test', 'Welcome')],
            onSend: () => world.mail.unshift(email('m-sent', 'ada@example.test', 'REF-7 assigned to you')),
            onCheck: () => cardUpDuringAdvance.push(byTestId('tour-stage-email') !== null),
        }
        await mountCards('card-email', world)
        await next()
        await until(() => byTestId('tour-stage-email') !== null)
        expect(byTestId('tour-stage-email')!.textContent).toContain('REF-7 assigned to you')
        expect(byTestId('tour-stage-email')!.textContent).toContain('ada@example.test')
        // The body is the caught email itself, in a frame that runs none of its scripts and takes no pointer or focus.
        const body = byTestId('tour-stage-email-body') as HTMLIFrameElement
        expect(body.getAttribute('sandbox')).toBe('allow-scripts')
        expect(body.tabIndex).toBe(-1)
        expect(body.style.pointerEvents).toBe('none')
        // The script has ended; the card stays for the step.
        await until(() => !driver.isDriving())
        await act(() => sleep(300))
        expect(byTestId('tour-stage-email')).not.toBeNull()
        // The baseline the Next took is in the resume marker, so a reload keeps it.
        expect(JSON.parse(window.sessionStorage.getItem('app-simulator-tour')!)).toMatchObject({
            idx: 1,
            baselines: { 1: { mail: 'm-seed' } },
        })

        // The bar's Next with a card up: the card is down before the advance presses the app's button.
        await act(async () => {
            byTestId('tour-next')!.click()
        })
        await until(() => step() === '3')
        expect(cardUpDuringAdvance).toEqual([false])
        expect(byTestId('tour-stage-email')).toBeNull()
        expect(missTargets()).toEqual([])
    })

    it('never shows an email that was there before the Next, however well it matches', async () => {
        // The world already holds the very email the step asks for; the Next sends nothing new.
        await mountCards('card-email', { mail: [email('m-old', 'ada@example.test', 'REF-7 assigned to you')] })
        await next()
        await until(() => missTargets().length > 0)
        expect(missTargets()).toEqual([expect.stringContaining('person-a — REF-7 (never arrived)')])
        expect(byTestId('tour-stage-email')).toBeNull()
    }, 30_000)

    it('records an email that never arrives as a miss, and shows no card', async () => {
        // The Next sends mail, to someone else.
        const world = {
            mail: [] as MailItem[],
            onSend: () => world.mail.unshift(email('m-other', 'bo@example.test', 'REF-7 assigned to you')),
        }
        await mountCards('card-email', world)
        await next()
        await until(() => missTargets().length > 0)
        expect(missTargets()).toEqual([expect.stringContaining('person-a — REF-7 (never arrived)')])
        expect(byTestId('tour-stage-email')).toBeNull()
    }, 30_000)

    it('follows the job it pinned: its status as it changes, never a newer job of the kind', async () => {
        // The Next starts the job, and a retry of the kind lands above it at once: the card is the Next's own job.
        const world = {
            jobs: [job('j-old', 'completed')],
            onSend: () => world.jobs.unshift(job('j-retry', 'running'), job('j-mine', 'queued')),
        }
        await mountCards('card-job', world)
        await next()
        const card = () => byTestId('tour-stage-job')
        await until(() => card() !== null)
        expect(card()!.getAttribute('data-status')).toBe('queued')
        // The status is said in the Jobs tab's words (the attribute stays the raw value), and the kind as it is (#582).
        expect(card()!.textContent).toContain('StatusQueued')
        expect(card()!.textContent).not.toContain('queued')
        expect(card()!.textContent).toContain('fixture-sweep')
        // The job runs on, and a newer one of the kind starts above it: the card stays with its own.
        await act(async () => {
            world.jobs[1] = { ...job('j-mine', 'completed') }
            world.jobs.unshift(job('j-newer', 'failed'))
        })
        await until(() => card()?.getAttribute('data-status') === 'completed')
        await act(() => sleep(1_200))
        expect(card()!.getAttribute('data-status')).toBe('completed')
        expect(byTestId('job-timeline-entry-completed')).not.toBeNull()
        expect(missTargets()).toEqual([])
        // The world loses the job (a reset): the card comes down rather than show a status that is gone.
        await act(async () => {
            world.jobs.splice(0, world.jobs.length, job('j-old', 'completed'))
        })
        await until(() => card() === null)
        expect(byTestId('tour-stage-job-card')).toBeNull()
    })

    it("keeps a job's card up when a full page of newer jobs pushes it off the host's list", async () => {
        const world = { jobs: [job('j-old', 'completed')], onSend: () => world.jobs.unshift(job('j-mine', 'running')) }
        await mountCards('card-job', world)
        await next()
        const card = () => byTestId('tour-stage-job')
        await until(() => card() !== null)
        // Fifty newer jobs arrive, and the host lists only the newest fifty: the read says nothing about the job.
        await act(async () => {
            world.jobs.splice(
                0,
                world.jobs.length,
                ...Array.from({ length: 50 }, (_, index) => ({ ...job(`j-other-${index}`, 'queued'), kind: 'other' })),
            )
        })
        await act(() => sleep(1_500))
        expect(card()!.getAttribute('data-status')).toBe('running')
    })

    it('shows only the entries its actor logs after the card opens (an untagged actor: its noted ones), with the title from the app', async () => {
        await mountCards('card-actor', {})
        publishActorLog('fixture-actor', { at: '2026-12-11T10:00:00.000Z', line: 'GET /before' })
        await next()
        await until(() => byTestId('tour-stage-actor') !== null)
        expect(byTestId('tour-stage-actor')!.textContent).toContain('Fixture actor')
        expect(byTestId('tour-stage-actor-waiting')).not.toBeNull()
        await act(async () => {
            publishActorLog('fixture-actor', {
                at: '2026-12-11T10:00:01.000Z',
                line: 'POST /claim',
                note: 'Claimed it',
            })
            publishActorLog('fixture-other', {
                at: '2026-12-11T10:00:01.000Z',
                line: 'GET /elsewhere',
                note: 'Elsewhere',
            })
            // A poll with no note: an actor that tags nothing shows only its noted entries (safeinsights/sssb#624).
            publishActorLog('fixture-actor', { at: '2026-12-11T10:00:02.000Z', line: 'GET /poll' })
            publishActorLog('fixture-actor', {
                at: '2026-12-11T10:00:03.000Z',
                line: 'POST /complete',
                note: 'Completed it',
            })
        })
        const entries = () =>
            [...document.querySelectorAll('[data-testid="tour-stage-actor-entry"]')].map((n) => n.textContent)
        expect(entries()).toEqual(['Claimed it', 'Completed it'])
        expect(byTestId('tour-stage-actor-waiting')).toBeNull()
        // Leaving the tour takes the card down.
        await act(async () => {
            byTestId('tour-exit')!.click()
        })
        expect(byTestId('tour-stage-actor')).toBeNull()
    })

    it("resumes with the step's baseline from the marker, an empty list's included", async () => {
        // As after a server reload on step 2: the list was empty when its Next was pressed, so every row is new.
        window.sessionStorage.setItem(
            'app-simulator-tour',
            JSON.stringify({ tourId: 'card-email', idx: 1, misses: [], baselines: { 1: { mail: null, jobs: null } } }),
        )
        await mountCards('card-email', {
            mail: [email('m-sent', 'ada@example.test', 'REF-7 assigned to you')],
            resume: true,
        })
        await until(() => byTestId('tour-stage-email') !== null || missTargets().length > 0)
        expect(missTargets()).toEqual([])
        expect(byTestId('tour-stage-email')!.textContent).toContain('REF-7 assigned to you')
    })

    it('misses, rather than hangs or guesses, when the host never answers a read', async () => {
        await mountCards('card-email', { readMail: () => new Promise<MailItem[]>(() => {}) })
        await next()
        await until(() => missTargets().length > 0, 25_000)
        expect(step()).toBe('2')
        expect(missTargets()).toEqual([expect.stringContaining("person-a — REF-7 (the step's baseline is unknown)")])
        expect(byTestId('tour-stage-email')).toBeNull()
    }, 40_000)

    it('moves the resume marker on before a step with no advance reads its baseline, so a reload keeps the Next', async () => {
        // The first read answers; every later one never does, as a host does while it reloads.
        let reads = 0
        await mountCards('card-plain', {
            readMail: () => (reads++ === 0 ? Promise.resolve([]) : new Promise<MailItem[]>(() => {})),
        })
        await until(() => reads > 0)
        await next()
        await until(() => reads > 1)
        expect(JSON.parse(window.sessionStorage.getItem('app-simulator-tour')!)).toMatchObject({ idx: 1 })
    })

    it("reads the first step's baseline from the world the start built, not the one before it", async () => {
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        window.localStorage.setItem('app-simulator-tour-fast', 'true')
        const handle = {} as { current: ToursHandle }
        // A host like the static one: its world is React state, and a reset only sets it.
        function Probe() {
            const [mail, setMail] = useState([email('m-before', 'someone@example.test', 'Old')])
            handle.current = useTours({
                onSnapshot: () => {
                    setMail([email('m-reset', 'someone@example.test', 'Seeded')])
                    return true
                },
                stage: {
                    people: () => [person],
                    viewpoint: () => person.key,
                    select: async () => true,
                    mail: async () => mail,
                    jobs: async () => [],
                },
            })
            return <>{handle.current.overlay}</>
        }
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        await act(async () => {
            root.render(
                <NextIntlClientProvider locale="en" messages={messages}>
                    <MantineProvider>
                        <Probe />
                    </MantineProvider>
                </NextIntlClientProvider>,
            )
        })
        unmounts.push(() => {
            root.unmount()
            container.remove()
            window.localStorage.removeItem('app-simulator-tour-fast')
            setDriverSpeed(1)
        })
        // Started outside `act`, as a real click is: React renders the reset on its own schedule, after the start's
        // promise chain has reached the first step (inside `act` the render would come first and prove nothing).
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false
        try {
            handle.current.tab!.onStart('card-staged')
            await sleep(300)
        } finally {
            ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        }
        const marker = () =>
            JSON.parse(window.sessionStorage.getItem('app-simulator-tour') ?? '{}') as {
                baselines?: Record<string, { mail?: string | null }>
            }
        await until(() => marker().baselines?.['0'] !== undefined)
        expect(marker().baselines?.['0']).toEqual({ mail: 'm-reset', jobs: null })
    })

    it("shows an advance's own card on a step with a spotlight, and takes it down when the advance ends", async () => {
        const world = {
            mail: [] as MailItem[],
            onSend: () => world.mail.unshift(email('m-sent', 'ada@example.test', 'REF-7 assigned to you')),
        }
        await mountCards('card-advance', world)
        await next()
        await until(() => byTestId('tour-stage-email') !== null || missTargets().length > 0)
        expect(missTargets()).toEqual([])
        expect(byTestId('tour-stage-email')).not.toBeNull()
        await until(() => step() === '2')
        expect(byTestId('tour-stage-email')).toBeNull()
    })
})

describe('useTours, what a miss shows and what the bar is (safeinsights/sssb#615, #625, #626)', () => {
    const byTestId = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
    const all = (testId: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)]
    const step = () => byTestId('tour-progress')?.getAttribute('data-step') ?? null
    const stepMisses = () => byTestId('tour-bar')?.getAttribute('data-step-misses') ?? null
    async function until(done: () => boolean, ms = 12_000) {
        const deadline = Date.now() + ms
        while (!done() && Date.now() < deadline) await act(() => sleep(25))
    }

    async function mountTour(tourId: string) {
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        window.localStorage.setItem('app-simulator-tour-fast', 'true')
        const handle = {} as { current: ToursHandle }
        function Probe() {
            handle.current = useTours()
            return (
                <>
                    <button type="button" data-testid="app-go" />
                    {handle.current.overlay}
                </>
            )
        }
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        await act(async () => {
            root.render(
                <NextIntlClientProvider locale="en" messages={messages}>
                    <MantineProvider>
                        <Probe />
                    </MantineProvider>
                </NextIntlClientProvider>,
            )
        })
        unmounts.push(() => {
            root.unmount()
            container.remove()
            window.localStorage.removeItem('app-simulator-tour-fast')
            setDriverSpeed(1)
        })
        await act(async () => {
            handle.current.tab!.onStart(tourId)
        })
        return handle
    }

    it('hides misses from the viewer by default, scopes them to the step, and always counts them', async () => {
        const handle = await mountTour('missy')
        expect(handle.current.tab!.showProblems).toBe(false)
        await until(() => stepMisses() === '2')
        // Counted for CI, named to no one.
        expect(stepMisses()).toBe('2')
        expect(all('tour-miss')).toHaveLength(0)

        // The next step has one of its own: the first step's two are not the bar's to count now.
        await act(async () => {
            byTestId('tour-next')!.click()
        })
        await until(() => step() === '2' && stepMisses() === '1')
        expect(stepMisses()).toBe('1')
        expect(all('tour-miss')).toHaveLength(0)
        // Named, with its step, in an attribute no viewer sees (#767): a spec's failed count can say what missed.
        expect(byTestId('tour-bar')!.getAttribute('data-miss-list')).toBe('step 2: click #nope-c')

        // An author who turns problems on sees the step's own, and the preference is kept.
        await act(async () => {
            handle.current.tab!.onShowProblemsChange(true)
        })
        expect(all('tour-miss').map((node) => node.textContent)).toEqual(['Not found (click): #nope-c'])
        expect(window.localStorage.getItem('app-simulator-tour-problems')).toBe('true')

        // The report counts all three, and lists them only while problems are shown.
        await act(async () => {
            byTestId('tour-exit')!.click()
        })
        expect(byTestId('tour-report')!.getAttribute('data-misses')).toBe('3')
        expect(all('tour-report-miss')).toHaveLength(3)
        await act(async () => {
            handle.current.tab!.onShowProblemsChange(false)
        })
        expect(byTestId('tour-report')!.getAttribute('data-misses')).toBe('3')
        expect(all('tour-report-miss')).toHaveLength(0)
        expect(byTestId('tour-report')!.getAttribute('data-miss-list')).toBe(
            ['step 1: click #nope-a', 'step 1: click #nope-b', 'step 2: click #nope-c'].join('\n'),
        )
        expect(byTestId('tour-report')!.textContent).toContain('Tour finished: 2 steps.')
        expect(byTestId('tour-report')!.textContent).not.toContain('missing')
    }, 40_000)

    it('keeps the bar one height, with its hints in a strip above it and every colour a token', async () => {
        await mountTour('lit')
        await until(() => step() === '1' && byTestId('tour-spotlight')?.getAttribute('data-shown') === 'true')
        const bar = byTestId('tour-bar')!
        expect(bar.style.height).toBe('var(--sssb-tour-bar-height, 76px)')
        expect(bar.style.background).toContain('var(--sssb-tour-bar-bg, #1a1b1e)')
        expect(bar.style.color).toBe('var(--sssb-tour-bar-fg, #f8f9fa)')
        expect(byTestId('tour-spotlight')!.style.background).toContain('var(--sssb-tour-scrim, rgba(16,30,42,0.66))')
        expect(byTestId('tour-strip')).toBeNull()

        // The viewer wanders off: the hint is in the strip, never in the narration's box, and the bar is as it was. Past
        // the poll after the step's script ended, so the move is the viewer's, never the tour's own (#527).
        await act(() => sleep(900))
        window.location.hash = '#elsewhere'
        await until(() => byTestId('tour-derailed') !== null)
        const hint = byTestId('tour-derailed')!
        expect(hint.closest('[data-testid="tour-strip"]')).not.toBeNull()
        expect(byTestId('tour-narration')!.parentElement!.contains(hint)).toBe(false)
        expect(byTestId('tour-strip')!.style.bottom).toBe('100%')
        expect(byTestId('tour-strip')!.style.position).toBe('absolute')
        expect(bar.style.height).toBe('var(--sssb-tour-bar-height, 76px)')
        window.location.hash = ''
    })

    it('keeps the page clear under the bar by its measured height, else the same token', async () => {
        await mountTour('lit')
        await until(() => step() === '1')
        expect(document.body.style.paddingBottom).toBe(
            'calc(var(--sssb-tour-clearance, var(--sssb-tour-bar-height, 76px)) + 24px)',
        )
        await act(async () => {
            byTestId('tour-exit')!.click()
        })
        // The tour ended with nothing holding the focus: the report's Dismiss takes it, never the page.
        expect(document.activeElement?.getAttribute('data-testid')).toBe('tour-report-dismiss')
        await act(async () => {
            byTestId('tour-report-dismiss')!.click()
        })
        expect(document.body.style.paddingBottom).toBe('')
    })
})

describe('useTours, the cast switcher keeps its tiles the same (safeinsights/sssb#617)', () => {
    const byTestId = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
    async function until(done: () => boolean, ms = 8_000) {
        const deadline = Date.now() + ms
        while (!done() && Date.now() < deadline) await act(() => sleep(25))
    }

    it('has the current-person line on every tile, hidden where it does not apply, and breaks an address at @ and dots', async () => {
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        window.localStorage.setItem('app-simulator-tour-fast', 'true')
        const row = (id: string) => ({
            key: `person:${id}`,
            name: id,
            email: `${id}.longname@example.test`,
            role: 'member',
            tenantSlug: 'harbor',
            status: 'active' as const,
            hasAccount: true,
            unreadMail: 0,
        })
        const people = [row('person-a'), row('person-b')]
        const handle = {} as { current: ToursHandle }
        function Probe() {
            handle.current = useTours({
                stage: { people: () => people, viewpoint: () => 'person:person-b', select: async () => true },
            })
            return <>{handle.current.overlay}</>
        }
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        await act(async () => {
            root.render(
                <NextIntlClientProvider locale="en" messages={messages}>
                    <MantineProvider>
                        <Probe />
                    </MantineProvider>
                </NextIntlClientProvider>,
            )
        })
        unmounts.push(() => {
            root.unmount()
            container.remove()
            window.localStorage.removeItem('app-simulator-tour-fast')
            setDriverSpeed(1)
        })
        await act(async () => {
            handle.current.tab!.onStart('cast')
        })
        await act(() => sleep(100))
        await act(async () => {
            byTestId('tour-next')!.click()
        })
        await until(() => byTestId('tour-cast-person-a') !== null)

        const a = byTestId('tour-cast-now-person-a')!
        const b = byTestId('tour-cast-now-person-b')!
        // The line is there on both tiles; only the current person's shows.
        expect(a.textContent).toBe('Now')
        expect(b.textContent).toBe('Now')
        expect(a.style.visibility).toBe('hidden')
        expect(b.style.visibility).toBe('visible')
        // Every tile is set to its row's height, whoever is current (the e2e spec measures it).
        for (const person of ['person-a', 'person-b'])
            expect(byTestId(`tour-cast-${person}`)!.style.height).toBe('100%')
        // An address shows only where the tour asks for it (safeinsights/sssb#679), and reads as itself there, with a place
        // to break before the @ and each dot, and never one mid-word.
        expect(byTestId('tour-cast-person-b')!.textContent).not.toContain('@')
        const email = [...byTestId('tour-cast-person-a')!.querySelectorAll('p')].find((node) =>
            node.textContent?.includes('@'),
        )!
        expect(email.textContent).toBe('person-a.longname@example.test')
        expect(email.querySelectorAll('wbr')).toHaveLength(3)
        expect(email.style.overflowWrap).toBe('anywhere')
        expect(email.style.wordBreak).toBe('')
    })
})

describe('isOwnPlace', () => {
    it("takes back from the marker only a place on this page's own origin and scheme, never one Back must not follow", () => {
        const here = window.location
        expect(isOwnPlace(here.href)).toBe(true)
        expect(isOwnPlace(`${here.origin}/somewhere#/route`)).toBe(true)
        expect(isOwnPlace('javascript:alert(1)')).toBe(false)
        expect(isOwnPlace('https://elsewhere.example.test/')).toBe(false)
        expect(isOwnPlace('data:text/html,<p>')).toBe(false)
        expect(isOwnPlace('not a url')).toBe(false)
    })
})

describe('cycleTourFocus', () => {
    it("moves Tab among the tour's own controls, wrapping, never into the app; a dialog's own trap is left be", () => {
        document.body.innerHTML = `
            <button id="app">app</button>
            <aside data-tour-control><button id="back">back</button><button id="off" disabled>off</button><button id="next">next</button></aside>`
        const id = () => (document.activeElement as HTMLElement | null)?.id ?? null
        expect(cycleTourFocus(false)).toBe(true)
        expect(id()).toBe('back')
        cycleTourFocus(false)
        expect(id()).toBe('next')
        cycleTourFocus(false)
        expect(id()).toBe('back')
        cycleTourFocus(true)
        expect(id()).toBe('next')
        document.body.insertAdjacentHTML(
            'beforeend',
            '<div data-tour-control><div role="dialog" aria-modal="true"><button id="go">go</button></div></div>',
        )
        // With the prompt up (a modal dialog), Tab from outside it goes into it; inside it, its own trap decides.
        cycleTourFocus(false)
        expect(id()).toBe('go')
        expect(cycleTourFocus(false)).toBe(false)
        document.body.replaceChildren()
    })

    it("moves Tab between a stage card's scroll region and the bar: a stage card is no modal (safeinsights/sssb#664)", () => {
        // The card comes before the bar in the overlay, as it does on the page.
        document.body.innerHTML = `
            <button id="app">app</button>
            <div data-tour-control><div role="dialog" id="card" tabindex="0"><p>text</p></div></div>
            <aside data-tour-control><button id="back">back</button><button id="next">next</button></aside>`
        const id = () => (document.activeElement as HTMLElement | null)?.id ?? null
        document.getElementById('next')!.focus()
        const seen: Array<string | null> = []
        for (let i = 0; i < 4; i += 1) {
            expect(cycleTourFocus(false)).toBe(true)
            seen.push(id())
        }
        expect(seen).toEqual(['card', 'back', 'next', 'card'])
        cycleTourFocus(true)
        expect(id()).toBe('next')
        document.body.replaceChildren()
    })
})

describe('cycleTourFocus, what counts as a stop', () => {
    it('skips what Tab skips: tabindex -1, hidden inputs and controls, and every radio of a group but its checked one', () => {
        document.body.innerHTML = `
            <aside data-tour-control>
                <button id="a">a</button>
                <button id="skip" tabindex="-1">skip</button>
                <input type="hidden" id="h" />
                <button id="gone" style="display: none">gone</button>
                <input type="radio" name="speed" id="slow" />
                <input type="radio" name="speed" id="normal" checked />
                <input type="radio" name="speed" id="fast" />
                <button id="b">b</button>
            </aside>`
        const id = () => (document.activeElement as HTMLElement | null)?.id ?? null
        const seen: Array<string | null> = []
        for (let i = 0; i < 4; i += 1) {
            cycleTourFocus(false)
            seen.push(id())
        }
        expect(seen).toEqual(['a', 'normal', 'b', 'a'])
        document.body.replaceChildren()
    })
})
