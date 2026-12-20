import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MailItem } from '../../components/simulator/mail-app'
import type { Person } from '../../components/simulator/people-app'
import enFramework from '../../i18n/messages/en.json'
import { heldByTour } from '../../components/simulator/actor-log-bus'
import * as driver from './driver'
import { driverSpeed, setDriverSpeed } from './pace'
import { useTours, type ToursHandle } from './use-tours'

/**
 * A tour's life around its steps: Back (safeinsights/sssb#614), a reload on a host whose world lives in the page
 * (#619), a start that builds its world (#580), a remount part-way through a script (#567), a repeated Next's windows
 * (#578), and an engine letting go (#582), with frames kept inert while the app's own controls stay drivable (R6).
 */

/**
 * These tests drive the engine in real time (the driver's waits, a host's people arriving 1.5 to 2 s late, the replay's
 * pacing), so a case is a handful of seconds alone and a few times that once the CPU is shared: 3.1 s alone against
 * 11.7 s on `main`'s push run (V8 coverage on, 2026-12-19, safeinsights/sssb#1107), against
 * Vitest's 20 s default. The cost is the wait, not code to trim, so the limit is the file's own: 60 s, over three times
 * the slowest case seen. It is the default for a case that names no limit of its own; the cases below that do (30 to 40
 * s, an explicit limit always wins) keep theirs.
 */
vi.setConfig({ testTimeout: 60_000 })

// The real driver, its entry point watched: which script the engine hands it.
vi.mock('./driver', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./driver')>()
    return { ...actual, runScript: vi.fn(actual.runScript) }
})

/**
 * A light that never settles while the test holds it (#711): a step that lights first stays in its wait for the light
 * until `release` is called. Hoisted: the spotlight mock uses it.
 */
const lightGate = vi.hoisted(() => ({
    held: null as Promise<void> | null,
    release: () => undefined as void,
    /** A cap of the test's own for every wait on a light, in place of the engine's. */
    capMs: null as number | null,
}))

vi.mock('./spotlight', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./spotlight')>()
    return {
        ...actual,
        lightSettled: vi.fn(
            (selector: string, capMs: number) =>
                lightGate.held ?? actual.lightSettled(selector, lightGate.capMs ?? capMs),
        ),
    }
})

/** Hold every light-first step in its wait for the light, until the returned release. */
function holdLight(): () => void {
    let release: () => void = () => undefined
    lightGate.held = new Promise<void>((resolve) => {
        release = resolve
    })
    lightGate.release = () => {
        lightGate.held = null
        release()
    }
    cleanups.push(() => lightGate.release())
    return () => lightGate.release()
}

/** What the `long-type` tour types: long enough that a Back lands while it is still typing. Hoisted: the tours mock uses it. */
const { LONG_TEXT } = vi.hoisted(() => ({
    LONG_TEXT: 'The label printer feeds a blank label for every order, on both machines, since this morning.',
}))

const click = (testId: string) => ['click', `[data-testid="${testId}"]`] as ['click', string]

vi.mock('@sssb/app-config/tours', () => ({
    tours: [
        {
            // The first step's Next starts the page unloading (a server host's reload); the next step's script then runs on
            // the outgoing page and finds nothing. The third step's script finds nothing either.
            id: 'unload-miss',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                { textKey: 'probe.one', advance: [['click', '[data-testid="app-send"]']] },
                { textKey: 'probe.two', script: [['click', '[data-testid="app-not-there"]']] },
                { textKey: 'probe.one', script: [['click', '[data-testid="app-not-there-either"]']] },
            ],
        },
        {
            // A start world, and a later step that shows an actor at work: its actor is held from the start.
            id: 'actor-hold',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            snapshot: 'reset',
            steps: [
                { textKey: 'probe.one' },
                { textKey: 'probe.two', script: [['showActor', { actor: 'probe-actor', titleKey: 'probe.title' }]] },
            ],
        },
        {
            // No start world, and its second step shows an actor at work: Back into that step stays off.
            id: 'light-actor',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                { textKey: 'probe.one', script: [['click', '[data-testid="app-hash-a"]']] },
                { textKey: 'probe.two', script: [['showActor', { actor: 'probe-actor', titleKey: 'probe.title' }]] },
                { textKey: 'probe.one' },
            ],
        },
        {
            // Light Back: no step changes the world on Next; each script moves the hash route.
            id: 'light',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                { textKey: 'probe.one', script: [['click', '[data-testid="app-hash-a"]']] },
                { textKey: 'probe.two', script: [['click', '[data-testid="app-hash-b"]']] },
            ],
        },
        {
            // One step, lit: its Next ends the run (safeinsights/sssb#767).
            id: 'lit-last',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [{ textKey: 'probe.one', spotlight: '[data-testid="app-go"]' }],
        },
        {
            // Replay Back: each of the first two steps changes the world on Next.
            id: 'replay',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            snapshot: 'reset',
            steps: [
                {
                    textKey: 'probe.one',
                    script: [['click', '[data-testid="app-go"]']],
                    advance: [['click', '[data-testid="app-send"]']],
                },
                { textKey: 'probe.two', advance: [['click', '[data-testid="app-check"]']] },
                { textKey: 'probe.one' },
            ],
        },
        {
            // A card on the step Back replays to: the first step's Next sends it, the second step shows it.
            id: 'replay-card',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            snapshot: 'reset',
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
            // No start world to build again: Back is off across the first step's advance, on beyond it.
            id: 'no-start',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                { textKey: 'probe.one', advance: [['click', '[data-testid="app-go"]']] },
                { textKey: 'probe.two' },
                { textKey: 'probe.one' },
            ],
        },
        {
            // #578: the first two steps send mail on Next; the third shows the first step's kind of email.
            id: 'chain',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                { textKey: 'probe.one', advance: [['click', '[data-testid="app-send"]']] },
                { textKey: 'probe.two', advance: [['click', '[data-testid="app-check"]']] },
                { textKey: 'probe.one', script: [['showEmail', { to: 'person-a', subject: 'REF-E' }]] },
            ],
        },
        {
            // #567: a script of three actions, to be remounted part-way through.
            id: 'progress',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                {
                    textKey: 'probe.one',
                    script: [
                        ['click', '[data-testid="app-go"]'],
                        ['pause', 600],
                        ['click', '[data-testid="app-check"]'],
                    ],
                },
            ],
        },
        {
            id: 'staged',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            snapshot: 'reset',
            steps: [{ textKey: 'probe.one', script: [['pause', 100]] }],
        },
        {
            id: 'guarded',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [{ textKey: 'probe.one', advance: [['click', '[data-testid="app-go"]']] }, { textKey: 'probe.two' }],
        },
        {
            // A replay through a switch: the first step's Next becomes person-a.
            id: 'replay-switch',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            snapshot: 'reset',
            cast: [{ person: 'person-a', roleKey: 'probe.role' }],
            steps: [
                {
                    textKey: 'probe.one',
                    script: [['click', '[data-testid="app-go"]']],
                    advance: [['switchTo', 'person-a']],
                },
                { textKey: 'probe.two' },
                { textKey: 'probe.one' },
            ],
        },
        {
            // A resumed replay carried on mid-script: the script waits between its two presses.
            id: 'replay-progress',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            snapshot: 'reset',
            steps: [
                {
                    textKey: 'probe.one',
                    script: [
                        ['click', '[data-testid="app-go"]'],
                        ['expect', '[data-testid="never-there"]'],
                        ['click', '[data-testid="app-check"]'],
                    ],
                    advance: [['click', '[data-testid="app-send"]']],
                },
                { textKey: 'probe.two' },
            ],
        },
        {
            // An opening page on a start world: Back from the first step comes back to it, the world built again.
            id: 'intro-replay',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            snapshot: 'reset',
            intro: { textKey: 'probe.one' },
            steps: [{ textKey: 'probe.one', script: [['click', '[data-testid="app-go"]']] }, { textKey: 'probe.two' }],
        },
        {
            // A script whose first press is a link: to another document, or one the app takes over.
            id: 'linking',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                {
                    textKey: 'probe.one',
                    script: [
                        ['click', '[data-testid="app-link"]'],
                        ['click', '[data-testid="app-check"]'],
                    ],
                },
            ],
        },
        {
            // #1004: a lit step whose script presses a link, and a Next whose advance takes its time.
            id: 'linking-lit',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                {
                    textKey: 'probe.one',
                    spotlight: '[data-testid="app-go"]',
                    script: [
                        ['click', '[data-testid="app-link"]'],
                        ['click', '[data-testid="app-check"]'],
                    ],
                    advance: [['expect', '[data-testid="app-never"]']],
                },
                { textKey: 'probe.two' },
            ],
        },
        {
            // #723: Back replays a step whose script presses a link to another document, as the ticket tour's step 4 does on
            // a server host.
            id: 'replay-link',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            snapshot: 'reset',
            steps: [
                {
                    textKey: 'probe.one',
                    script: [
                        ['click', '[data-testid="app-link"]'],
                        ['click', '[data-testid="app-check"]'],
                    ],
                },
                { textKey: 'probe.two' },
            ],
        },
        {
            // #760: the first step's Next presses what loads another document (a form's submit); the next step has a script.
            id: 'advance-leaving',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                { textKey: 'probe.one', advance: [['click', '[data-testid="app-send"]']] },
                { textKey: 'probe.two', script: [['click', '[data-testid="app-check"]']] },
                { textKey: 'probe.one' },
            ],
        },
        {
            // #760: as `advance-leaving`, and the next step's script presses nothing.
            id: 'advance-then-look',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                { textKey: 'probe.one', advance: [['click', '[data-testid="app-send"]']] },
                { textKey: 'probe.two', script: [['move', '[data-testid="app-check"]']] },
                { textKey: 'probe.one' },
            ],
        },
        {
            // #714: a press that is no link starts a move to another document (a form's submit), and the script goes on.
            id: 'submitting',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                {
                    textKey: 'probe.one',
                    script: [
                        ['click', '[data-testid="app-send"]'],
                        ['click', '[data-testid="app-check"]'],
                    ],
                },
                { textKey: 'probe.two' },
            ],
        },
        {
            id: 'soft-linking',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                {
                    textKey: 'probe.one',
                    script: [
                        ['click', '[data-testid="app-soft-link"]'],
                        ['click', '[data-testid="app-check"]'],
                    ],
                },
            ],
        },
        {
            // #567: the script's first press moves the route and remounts the engine before the action finishes.
            id: 'remounting',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                {
                    textKey: 'probe.one',
                    script: [
                        ['click', '[data-testid="app-nav"]'],
                        ['click', '[data-testid="app-check"]'],
                    ],
                },
            ],
        },
        {
            id: 'cast',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            cast: [{ person: 'person-a', roleKey: 'probe.role' }],
            steps: [{ textKey: 'probe.one', advance: [['switchTo', 'person-a']] }, { textKey: 'probe.two' }],
        },
        {
            // #920: each step settles once its script has run and its light has a verdict, a miss included.
            id: 'settling',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                { textKey: 'probe.one', script: [['click', '[data-testid="app-go"]']] },
                { textKey: 'probe.two', script: [['click', '[data-testid="app-not-there"]']] },
                { textKey: 'probe.one', spotlight: '[data-testid="app-not-there-either"]' },
                { textKey: 'probe.two', spotlight: '[data-testid="app-go"]' },
            ],
        },
        {
            id: 'unlit-recover',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [{ textKey: 'probe.one', script: [['click', '[data-testid="app-go"]']] }, { textKey: 'probe.two' }],
        },
        {
            id: 'lit-recover',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                {
                    textKey: 'probe.one',
                    spotlight: '[data-testid="app-around-frame"]',
                    script: [['click', '[data-testid="app-go"]']],
                },
                { textKey: 'probe.two' },
            ],
        },
        {
            // #665: a long `type` the browser's Back lands in the middle of. No start world: recovery goes to the step's
            // place and enters it again.
            id: 'long-type',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                {
                    textKey: 'probe.one',
                    script: [['type', '[data-testid="app-field"]', LONG_TEXT]],
                    advance: [['click', '[data-testid="app-send"]']],
                },
                { textKey: 'probe.two' },
            ],
        },
    ],
}))

const messages = {
    ...enFramework,
    probe: { title: 'Probe', summary: 'Probe', one: 'One', two: 'Two', role: 'Has a part' },
}

const person: Person = {
    key: 'person:person-a',
    name: 'Ada',
    email: 'ada@example.test',
    role: 'member',
    tenantSlug: 'harbor',
    status: 'active',
    hasAccount: true,
    unreadMail: 0,
}

const email = (id: string, subject: string): MailItem => ({
    id,
    to: 'ada@example.test',
    subject,
    at: '2026-12-12T10:00:00.000Z',
    html: `<p>${subject}</p>`,
})

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const byTestId = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
const step = () => byTestId('tour-progress')?.getAttribute('data-step') ?? null
const stepMisses = () => byTestId('tour-bar')?.getAttribute('data-step-misses') ?? null
const missTargets = () => [...document.querySelectorAll('[data-testid="tour-miss"]')].map((node) => node.textContent)
const marker = () =>
    JSON.parse(window.sessionStorage.getItem('app-simulator-tour') ?? 'null') as {
        idx: number
        replay?: { to: number }
        ran?: { idx: number; done: number; pressed?: boolean; navigated?: boolean }
        misses?: Array<{ step: number; action: string; target: string }>
        place?: string
    } | null

/** Wait for the world rather than for a clock: a loaded machine runs the driver's timers late. */
async function until(done: () => boolean, ms = 12_000) {
    const deadline = Date.now() + ms
    while (!done() && Date.now() < deadline) await act(() => sleep(25))
}

interface Mounted {
    handle: { current: ToursHandle }
    counts: { go: number; send: number; check: number; nav: number; link: number }
    unmount: () => void
}

const cleanups: Array<() => void> = []
afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup()
    window.sessionStorage.clear()
    window.localStorage.removeItem('app-simulator-tour-fast')
    window.localStorage.removeItem('app-simulator-tour-problems')
    setDriverSpeed(1)
    vi.mocked(driver.runScript).mockClear()
    if (window.location.hash) window.location.hash = ''
})

/**
 * The app under a tour and a host around it. The app's buttons count their presses (`onSend`, `onCheck` add to that);
 * `app-hash-a` and `app-hash-b` move the hash route. `fast` runs at the CI walkthrough's speed.
 */
async function mount(
    options: {
        onSnapshot?: (snapshot: string) => void | boolean | Promise<void | boolean>
        select?: (key: string) => Promise<boolean>
        mail?: MailItem[]
        onSend?: () => void
        onCheck?: () => void
        worldSurvivesReload?: boolean
        frame?: 'plain' | 'app-inert'
        fast?: boolean
        /** The host's people arrive this long after it mounts (a server host's, with its first summary). */
        peopleAfter?: number
        /**
         * A press on `app-link` starts the page unloading inside the press, as a browser does for a link to another
         * document: `beforeunload` is dispatched before the click returns.
         */
        linkUnloads?: boolean
        /** Called inside a press on `app-link`, as the browser's `navigate` for its document fires then. */
        onLink?: () => void
    } = {},
): Promise<Mounted> {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    if (options.fast !== false) window.localStorage.setItem('app-simulator-tour-fast', 'true')
    window.localStorage.setItem('app-simulator-tour-problems', 'true')
    const counts = { go: 0, send: 0, check: 0, nav: 0, link: 0 }
    const handle = {} as { current: ToursHandle }
    const mail = options.mail ?? []
    const mountedAt = Date.now()
    function Probe() {
        // `app-nav` moves the hash route and remounts the engine, as a host keyed by its route would.
        const [generation, setGeneration] = useState(0)
        return (
            <Engine
                key={generation}
                onNav={() => {
                    window.location.hash = '#/x'
                    setGeneration((value) => value + 1)
                }}
            />
        )
    }
    function Engine({ onNav }: { onNav: () => void }) {
        handle.current = useTours({
            ...(options.onSnapshot ? { onSnapshot: options.onSnapshot } : {}),
            ...(options.worldSurvivesReload === undefined ? {} : { worldSurvivesReload: options.worldSurvivesReload }),
            stage: {
                people: () => (Date.now() - mountedAt >= (options.peopleAfter ?? 0) ? [person] : []),
                viewpoint: () => null,
                select: options.select ?? (async () => true),
                mail: async () => [...mail],
                jobs: async () => [],
            },
        })
        return (
            <>
                <div data-testid="app-around-frame">
                    <button type="button" data-testid="app-go" onClick={() => (counts.go += 1)} />
                    {options.frame ? (
                        <iframe
                            title="frame"
                            data-testid="app-frame"
                            // srcDoc: happy-dom refuses to load a frame from a URL (about:blank too), with an unlabelled error
                            srcDoc=""
                            {...(options.frame === 'app-inert' ? { inert: true } : {})}
                        />
                    ) : null}
                </div>
                <button
                    type="button"
                    data-testid="app-send"
                    onClick={() => {
                        counts.send += 1
                        options.onSend?.()
                    }}
                />
                <button
                    type="button"
                    data-testid="app-check"
                    onClick={() => {
                        counts.check += 1
                        options.onCheck?.()
                    }}
                />
                {/* A link to another document, and one the app takes over (as a client-side router does). */}
                <a
                    data-testid="app-link"
                    href="https://elsewhere.example.test/"
                    onClick={() => {
                        counts.link += 1
                        options.onLink?.()
                        if (options.linkUnloads) window.dispatchEvent(new Event('beforeunload'))
                    }}
                >
                    {messages.probe.one}
                </a>
                <a
                    data-testid="app-soft-link"
                    href="https://soft.example.test/"
                    onClick={(event) => {
                        event.preventDefault()
                        counts.link += 1
                    }}
                >
                    {messages.probe.two}
                </a>
                <input data-testid="app-field" aria-label="field" />
                <button type="button" data-testid="app-hash-a" onClick={() => (window.location.hash = '#/a')} />
                <button type="button" data-testid="app-hash-b" onClick={() => (window.location.hash = '#/b')} />
                <button
                    type="button"
                    data-testid="app-nav"
                    onClick={() => {
                        counts.nav += 1
                        onNav()
                    }}
                />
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
    let mounted = true
    const unmount = () => {
        if (!mounted) return
        mounted = false
        act(() => root.unmount())
        container.remove()
    }
    cleanups.push(unmount)
    return { handle, counts, unmount }
}

async function start(mounted: Mounted, tourId: string) {
    await act(async () => {
        mounted.handle.current.tab!.onStart(tourId)
    })
    await until(() => step() === '1' && !driver.isDriving())
}

async function press(testId: string) {
    await act(async () => {
        byTestId(testId)!.click()
    })
}

/** The scripts the driver was handed since the last clear, each by its first action and phase. */
const scriptsRun = () =>
    vi.mocked(driver.runScript).mock.calls.map(([script, , runOptions]) => ({
        first: script?.[0] ?? null,
        phase: runOptions?.phase ?? 'script',
    }))

describe('useTours, Back (safeinsights/sssb#614)', () => {
    it('returns to a step whose Next changed nothing where it began, and runs only its script again', async () => {
        window.location.hash = '#/start'
        const mounted = await mount()
        await start(mounted, 'light')
        await until(() => window.location.hash === '#/a' && !driver.isDriving())
        await press('tour-next')
        await until(() => step() === '2' && window.location.hash === '#/b' && !driver.isDriving())

        const visited: string[] = []
        const onHash = () => visited.push(window.location.hash)
        window.addEventListener('hashchange', onHash)
        cleanups.push(() => window.removeEventListener('hashchange', onHash))
        vi.mocked(driver.runScript).mockClear()
        await press('tour-back')
        await until(() => step() === '1' && window.location.hash === '#/a' && !driver.isDriving())

        // Back to where the step began, then the step's own script (which moves on to its place again), and nothing else.
        expect(visited).toEqual(['#/start', '#/a'])
        expect(scriptsRun()).toEqual([{ first: click('app-hash-a'), phase: 'script' }])
        expect(byTestId('tour-replay-veil')).toBeNull()
        expect(missTargets()).toEqual([])
    })

    it("builds the tour's start world again and replays to the step, under the veil", async () => {
        let snapshots = 0
        const mounted = await mount({
            onSnapshot: () => {
                snapshots += 1
                mounted.counts.go = 0
                mounted.counts.send = 0
                mounted.counts.check = 0
                return true
            },
        })
        await start(mounted, 'replay')
        await press('tour-next')
        await until(() => step() === '2' && !driver.isDriving())
        await press('tour-next')
        await until(() => step() === '3' && !driver.isDriving())
        expect(mounted.counts).toMatchObject({ go: 1, send: 1, check: 1 })

        await press('tour-back')
        // The veil is up from the press, and Back is locked until it lifts.
        expect(byTestId('tour-replay-veil')).not.toBeNull()
        expect(byTestId('tour-back')!.hasAttribute('disabled')).toBe(true)
        expect(marker()).toMatchObject({ replay: { to: 1 } })
        await until(() => byTestId('tour-replay-veil') === null && step() === '2' && !driver.isDriving())

        // The world was built again, and the first step replayed on it (its script, then its Next's advance); the step
        // Back returned to has begun, and its own Next has not run.
        expect(snapshots).toBe(2)
        expect(mounted.counts).toMatchObject({ go: 1, send: 1, check: 0 })
        expect(marker()).toMatchObject({ idx: 1 })
        expect(marker()?.replay).toBeUndefined()
        expect(missTargets()).toEqual([])
        // And the story goes on from there as it did the first time.
        await press('tour-next')
        await until(() => step() === '3' && !driver.isDriving())
        expect(mounted.counts.check).toBe(1)
    })

    it("shows the step's own card again after the replay, never a row a later step made", async () => {
        const mail: MailItem[] = [email('m-seed', 'Welcome')]
        let sends = 0
        const mounted = await mount({
            mail,
            onSnapshot: () => {
                mail.splice(0, mail.length, email('m-seed', 'Welcome'))
                return true
            },
            onSend: () => {
                sends += 1
                mail.unshift(email(`m-sent-${sends}`, 'REF-7 assigned to you'))
            },
            // The step's own Next sends another that matches as well.
            onCheck: () => mail.unshift(email('m-later', 'REF-7 reopened')),
        })
        await start(mounted, 'replay-card')
        await press('tour-next')
        await until(() => byTestId('tour-stage-email') !== null)
        await press('tour-next')
        await until(() => step() === '3' && !driver.isDriving())

        await press('tour-back')
        await until(
            () => step() === '2' && byTestId('tour-replay-veil') === null && byTestId('tour-stage-email') !== null,
        )
        expect(byTestId('tour-stage-email')!.textContent).toContain('REF-7 assigned to you')
        expect(byTestId('tour-stage-email')!.textContent).not.toContain('REF-7 reopened')
        expect(sends).toBe(2)
        expect(missTargets()).toEqual([])
    })

    it('is off across a Next that changed the world, for a tour with no start world to build again', async () => {
        const mounted = await mount()
        await start(mounted, 'no-start')
        await press('tour-next')
        await until(() => step() === '2' && !driver.isDriving())
        expect(byTestId('tour-back')!.hasAttribute('disabled')).toBe(true)
        // The step before step 3 changed nothing on its Next: Back to it is light, so it is on.
        await press('tour-next')
        await until(() => step() === '3' && !driver.isDriving())
        expect(byTestId('tour-back')!.hasAttribute('disabled')).toBe(false)
        await press('tour-back')
        await until(() => step() === '2' && !driver.isDriving())
        expect(mounted.counts.go).toBe(1)
    })

    it('carries on a replay a reload interrupted, from the step it reached, without building the world again', async () => {
        // As a server host leaves it after the replay's first switch reloaded the page: step 2 is the replay's next.
        window.sessionStorage.setItem(
            'app-simulator-tour',
            JSON.stringify({ tourId: 'replay', idx: 1, misses: [], baselines: {}, replay: { to: 2 } }),
        )
        const onSnapshot = vi.fn(() => true)
        const mounted = await mount({ onSnapshot })
        await until(() => step() === '3' && byTestId('tour-replay-veil') === null && !driver.isDriving())
        expect(onSnapshot).not.toHaveBeenCalled()
        expect(mounted.counts).toMatchObject({ go: 0, send: 0, check: 1 })
        expect(marker()).toMatchObject({ idx: 2 })
        expect(marker()?.replay).toBeUndefined()
    })

    it('ends a replay whose start fails on the first step, with the miss', async () => {
        let builds = 0
        const mounted = await mount({ onSnapshot: () => (builds += 1) === 1 })
        await start(mounted, 'replay')
        await press('tour-next')
        await until(() => step() === '2' && !driver.isDriving())
        await press('tour-next')
        await until(() => step() === '3' && !driver.isDriving())
        await press('tour-back')
        await until(() => step() === '1' && byTestId('tour-replay-veil') === null && !driver.isDriving())
        expect(stepMisses()).toBe('1')
        expect(missTargets()).toEqual([expect.stringContaining('reset')])
    })
})

describe('useTours, the replay at the page’s pace (safeinsights/sssb#767, #768)', () => {
    it("waits for the app's own motion at a replayed step's edge before it goes on", async () => {
        // The app's motion: 300 ms of it from every press on `app-send` (a dialog's exit, say), never ending early.
        let endsAt = 0
        const original = document.getAnimations
        document.getAnimations = () => {
            const target = byTestId('app-send')
            if (!target || Date.now() >= endsAt) return []
            const exit = {
                playState: 'running',
                effect: { target, getComputedTiming: () => ({ endTime: 300 }) },
                finished: new Promise(() => undefined),
            }
            return [exit as unknown as Animation]
        }
        cleanups.push(() => {
            document.getAnimations = original
        })
        // A host whose world lives in the page, as the static demo's: no grace after a replayed Next for a reload.
        const mounted = await mount({
            worldSurvivesReload: false,
            onSnapshot: () => true,
            onSend: () => {
                endsAt = Date.now() + 300
            },
        })
        await start(mounted, 'replay')
        await press('tour-next')
        await until(() => step() === '2' && !driver.isDriving())
        await press('tour-next')
        await until(() => step() === '3' && !driver.isDriving())

        await press('tour-back')
        // The replay presses `app-send` again in the first step's Next. It hands over to the step Back returns to (its
        // marker no longer carries the replay) only once that press's motion has ended.
        const pressedAt = endsAt
        await until(() => endsAt !== pressedAt, 6_000)
        await until(() => marker()?.replay === undefined, 6_000)
        expect(marker()).toMatchObject({ idx: 1 })
        expect(Date.now()).toBeGreaterThanOrEqual(endsAt)
        await until(() => byTestId('tour-replay-veil') === null && step() === '2' && !driver.isDriving())
        expect(missTargets()).toEqual([])
    })

    it("puts the last step's covered target in the report when Next ends the run during the light's looks", async () => {
        const mounted = await mount()
        const target = byTestId('app-go')!
        target.getBoundingClientRect = () =>
            ({ top: 120, left: 60, bottom: 160, right: 260, width: 200, height: 40, x: 60, y: 120 }) as DOMRect
        const cover = document.createElement('div')
        document.body.append(cover)
        const original = document.elementsFromPoint
        const originalAnimations = document.getAnimations
        document.elementsFromPoint = () => [cover, target]
        // The app moves the cover while the light comes up, so the light looks on rather than judging at once.
        let moving = true
        document.getAnimations = () =>
            moving
                ? [
                      {
                          playState: 'running',
                          effect: { target: cover, getComputedTiming: () => ({ endTime: 230 }) },
                          finished: new Promise(() => undefined),
                      } as unknown as Animation,
                  ]
                : []
        cleanups.push(() => {
            document.elementsFromPoint = original
            document.getAnimations = originalAnimations
            cover.remove()
        })
        await start(mounted, 'lit-last')
        await until(() => byTestId('tour-spotlight')?.getAttribute('data-shown') === 'true', 3_000)
        expect(byTestId('tour-bar')?.getAttribute('data-step-misses')).toBe('0')
        // The motion stops and the run ends in the same moment, before the light's next look: the report it ends with
        // names the miss all the same.
        await act(async () => {
            moving = false
            byTestId('tour-next')!.click()
        })
        expect(byTestId('tour-report')?.getAttribute('data-miss-list')).toBe(
            'step 1: spotlight [data-testid="app-go"] (covered)',
        )
    })
})

describe('useTours, a replay and what runs around it (safeinsights/sssb#614)', () => {
    it("shows no derail hint while a replay's own build moves the page", async () => {
        let builds = 0
        const mounted = await mount({
            onSnapshot: async () => {
                builds += 1
                if (builds === 1) return true
                // The build lands on the home route, a while later, as a host's reset does.
                window.location.hash = '#/home'
                await sleep(900)
                return true
            },
        })
        await start(mounted, 'replay')
        await press('tour-next')
        await until(() => step() === '2' && !driver.isDriving())
        await press('tour-next')
        await until(() => step() === '3' && !driver.isDriving())
        // The viewer reads for a while first: the guard's quiet time is long past.
        await act(() => sleep(1_500))
        await press('tour-back')
        let hinted = false
        const deadline = Date.now() + 12_000
        while (byTestId('tour-replay-veil') !== null && Date.now() < deadline) {
            if (byTestId('tour-derailed') || byTestId('tour-resume')) hinted = true
            await act(() => sleep(25))
        }
        await until(() => step() === '2' && !driver.isDriving())
        expect(hinted).toBe(false)
        expect(byTestId('tour-derailed')).toBeNull()
        expect(missTargets()).toEqual([])
    }, 30_000)

    it("gives the viewer's speed back when a replay lands, and when Exit ends one", async () => {
        let builds = 0
        const mounted = await mount({
            onSnapshot: async () => {
                builds += 1
                if (builds === 3) await sleep(10_000)
                return true
            },
        })
        await start(mounted, 'replay')
        await press('tour-next')
        await until(() => step() === '2' && !driver.isDriving())
        await press('tour-next')
        await until(() => step() === '3' && !driver.isDriving())
        await press('tour-back')
        await until(() => byTestId('tour-replay-veil') === null && step() === '2' && !driver.isDriving())
        expect(driverSpeed()).toBe(0.02)
        await press('tour-next')
        await until(() => step() === '3' && !driver.isDriving())
        await press('tour-back')
        expect(driverSpeed()).toBe(0.001)
        await press('tour-exit')
        expect(driverSpeed()).toBe(0.02)
    }, 30_000)

    it('waits for a host that has just reloaded to have its people before a replayed switch', async () => {
        window.sessionStorage.setItem(
            'app-simulator-tour',
            JSON.stringify({ tourId: 'replay-switch', idx: 0, misses: [], baselines: {}, replay: { to: 1 } }),
        )
        const select = vi.fn(async () => true)
        await mount({ select, peopleAfter: 1_500, onSnapshot: () => true })
        await until(() => step() === '2' && byTestId('tour-replay-veil') === null && !driver.isDriving())
        expect(select).toHaveBeenCalledWith('person:person-a')
        expect(missTargets()).toEqual([])
    })

    it('stops a replay on the step whose switch does not happen, with the miss', async () => {
        let selects = 0
        const mounted = await mount({ onSnapshot: () => true, select: async () => (selects += 1) === 1 })
        await start(mounted, 'replay-switch')
        await press('tour-next')
        await until(() => step() === '2' && !driver.isDriving())
        await press('tour-next')
        await until(() => step() === '3' && !driver.isDriving())
        await press('tour-back')
        await until(() => step() === '1' && byTestId('tour-replay-veil') === null && !driver.isDriving())
        expect(stepMisses()).toBe('1')
        expect(missTargets()).toEqual([expect.stringContaining('person-a (the switch was refused)')])
    })

    it('is off across a Next that changed the world once the run failed to build its start', async () => {
        const mounted = await mount({ onSnapshot: () => false })
        await start(mounted, 'replay')
        await press('tour-next')
        await until(() => step() === '2' && !driver.isDriving())
        expect(byTestId('tour-back')!.hasAttribute('disabled')).toBe(true)
    })
})

describe('useTours, round two of the replay (safeinsights/sssb#614)', () => {
    it("waits for a host's people before Next's switch, and opens no scene once Next is pressed", async () => {
        const select = vi.fn(async () => true)
        const mounted = await mount({ select, peopleAfter: 2_000 })
        await act(async () => {
            mounted.handle.current.tab!.onStart('cast')
        })
        await until(() => step() === '1')
        await press('tour-next')
        await until(() => step() === '2' && !driver.isDriving(), 15_000)
        expect(select).toHaveBeenCalledWith('person:person-a')
        expect(missTargets()).toEqual([])
        expect(byTestId('tour-stage-cast')).toBeNull()
    }, 30_000)

    it("keeps a resumed replay's progress, so a second remount does not press again what the first carried on after", async () => {
        // The page load's own id, from a marker an engine writes on it.
        const probe = await mount()
        await start(probe, 'no-start')
        const pageLoad = (JSON.parse(window.sessionStorage.getItem('app-simulator-tour')!) as { pageLoad: string })
            .pageLoad
        probe.unmount()
        window.sessionStorage.setItem(
            'app-simulator-tour',
            JSON.stringify({
                tourId: 'replay-progress',
                idx: 0,
                misses: [],
                baselines: {},
                replay: { to: 1 },
                pageLoad,
                ran: { idx: 0, done: 1, at: window.location.href, pressed: true },
            }),
        )
        const second = await mount({ onSnapshot: () => true })
        await act(() => sleep(400))
        expect(marker()?.ran).toMatchObject({ idx: 0, done: 1 })
        second.unmount()
        const third = await mount({ onSnapshot: () => true })
        await until(() => step() === '2' && byTestId('tour-replay-veil') === null && !driver.isDriving(), 20_000)
        expect(second.counts.go + third.counts.go).toBe(0)
        expect(third.counts.check).toBe(1)
    }, 30_000)

    it("does not run a step's script again when the replay stops on its refused switch", async () => {
        let selects = 0
        const mounted = await mount({ onSnapshot: () => true, select: async () => (selects += 1) === 1 })
        await start(mounted, 'replay-switch')
        await press('tour-next')
        await until(() => step() === '2' && !driver.isDriving())
        await press('tour-next')
        await until(() => step() === '3' && !driver.isDriving())
        expect(mounted.counts.go).toBe(1)
        await press('tour-back')
        await until(() => step() === '1' && byTestId('tour-replay-veil') === null && !driver.isDriving())
        await act(() => sleep(300))
        // Once on the first pass, once in the replay, and not again as the replay stops there.
        expect(mounted.counts.go).toBe(2)
    })

    it('builds the start world again when Back returns to the opening page', async () => {
        let builds = 0
        const mounted = await mount({ onSnapshot: () => ((builds += 1), true) })
        await act(async () => {
            mounted.handle.current.tab!.onStart('intro-replay')
        })
        await until(() => byTestId('tour-intro') !== null)
        expect(builds).toBe(1)
        await press('tour-next')
        await until(() => step() === '1' && !driver.isDriving())
        await press('tour-back')
        await until(() => byTestId('tour-intro') !== null && byTestId('tour-replay-veil') === null)
        expect(builds).toBe(2)
        expect(marker()).toMatchObject({ idx: 0, intro: true })
    })

    it('stops a replay dead once the page starts to unload, on a host that reloads', async () => {
        const mounted = await mount({ onSnapshot: () => true })
        await start(mounted, 'replay')
        await press('tour-next')
        await until(() => step() === '2' && !driver.isDriving())
        await press('tour-next')
        await until(() => step() === '3' && !driver.isDriving())
        await press('tour-back')
        // The replayed advance has been made; its click's request is reloading the page.
        await until(() => mounted.counts.send === 2)
        await act(async () => {
            window.dispatchEvent(new Event('beforeunload'))
            window.dispatchEvent(new Event('pagehide'))
        })
        await act(() => sleep(2_500))
        // Nothing more ran on the document being replaced; the marker says where the new page carries on.
        expect(byTestId('tour-replay-veil')).not.toBeNull()
        expect(marker()).toMatchObject({ idx: 1, replay: { to: 1 } })
        expect(mounted.counts.check).toBe(1)
    }, 30_000)
})

describe("useTours, the bar's driving signal (safeinsights/sssb#711)", () => {
    const driving = () => byTestId('tour-bar')?.getAttribute('data-driving') ?? null

    it("is on through a step's wait for its light and its script, and off once they are done", async () => {
        const release = holdLight()
        const mounted = await mount()
        await act(async () => {
            mounted.handle.current.tab!.onStart('lit-recover')
        })
        await until(() => step() === '1')
        await act(() => sleep(300))
        // Waiting for its light: nothing moves yet, but the step's run is not over.
        expect(mounted.counts.go).toBe(0)
        expect(driving()).toBe('true')
        release()
        await until(() => mounted.counts.go === 1 && !driver.isDriving())
        await until(() => driving() === null)
        expect(driving()).toBeNull()
    }, 30_000)

    it("is on while Next's advance runs, and while Back replays", async () => {
        const seen: Array<string | null> = []
        const mounted = await mount({ onSnapshot: () => true, onSend: () => seen.push(driving()) })
        await start(mounted, 'replay')
        await until(() => driving() === null)
        await press('tour-next')
        await until(() => step() === '2' && !driver.isDriving())
        // The advance's press saw the bar driving.
        expect(seen).toEqual(['true'])
        await until(() => driving() === null)
        await press('tour-next')
        await until(() => step() === '3' && !driver.isDriving())
        await until(() => driving() === null)
        await press('tour-back')
        await until(() => byTestId('tour-replay-veil') !== null)
        expect(driving()).toBe('true')
        await until(() => byTestId('tour-replay-veil') === null && step() === '2' && !driver.isDriving())
        await until(() => driving() === null)
        expect(driving()).toBeNull()
    }, 30_000)

    it('is off once Exit ends a step that was still waiting for its light, for the next tour too', async () => {
        const release = holdLight()
        const mounted = await mount()
        await act(async () => {
            mounted.handle.current.tab!.onStart('lit-recover')
        })
        await until(() => driving() === 'true')
        await press('tour-exit')
        expect(mounted.counts.go).toBe(0)
        // The bar is gone with the tour, so the next tour's bar is what shows it: an opening page drives nothing, while
        // the step Exit left is still waiting for its light, its entry not yet unwound.
        await act(async () => {
            mounted.handle.current.tab!.onStart('intro-replay')
        })
        await until(() => byTestId('tour-intro') !== null)
        expect(driving()).toBeNull()
        release()
    }, 30_000)
})

describe("useTours, the bar's settled signal (safeinsights/sssb#920)", () => {
    const settled = () => byTestId('tour-bar')?.getAttribute('data-step-settled') ?? null

    /** Wait for the bar to say `n` has settled, noting the misses it counted then and whether it ever said so too soon. */
    async function settleOn(n: number) {
        const early: Array<string | null> = []
        await until(() => {
            if (step() === String(n) && settled() !== String(n)) early.push(stepMisses())
            return step() === String(n) && settled() === String(n)
        }, 20_000)
        return { misses: stepMisses(), settled: settled(), early }
    }

    it("names a step only once its script has run and its light has a verdict, with the step's misses all in", async () => {
        // Every wait on a light far longer than the test: a light that misses settles its step only by giving up.
        lightGate.capMs = 600_000
        cleanups.push(() => (lightGate.capMs = null))
        const mounted = await mount()
        await act(async () => {
            mounted.handle.current.tab!.onStart('settling')
        })
        // Step 1: its script presses the app's button, and then it has settled, nothing missed.
        expect(await settleOn(1)).toMatchObject({ misses: '0', settled: '1' })
        expect(mounted.counts.go).toBe(1)
        // Step 2: its script looks for a target that never comes. The bar reads 0 misses while it looks, and settles only
        // with the miss counted: the read #920 lacked.
        await press('tour-next')
        const two = await settleOn(2)
        expect(two).toMatchObject({ misses: '1', settled: '2' })
        expect(two.early.length).toBeGreaterThan(0)
        expect(two.early.every((count) => count === '0')).toBe(true)
        // Step 3: its light looks for a target that never comes, and settles with that miss.
        await press('tour-next')
        expect(await settleOn(3)).toMatchObject({ misses: '1', settled: '3' })
        // Step 4: lit on a target that is there.
        await press('tour-next')
        expect(await settleOn(4)).toMatchObject({ misses: '0', settled: '4' })
    }, 60_000)

    it("is absent while a step's light holds its script", async () => {
        const release = holdLight()
        const mounted = await mount()
        await act(async () => {
            mounted.handle.current.tab!.onStart('lit-recover')
        })
        await until(() => step() === '1')
        await act(() => sleep(300))
        expect(settled()).toBeNull()
        release()
        await until(() => settled() === '1')
        expect(mounted.counts.go).toBe(1)
        expect(settled()).toBe('1')
    }, 30_000)

    it("is absent while Next's advance runs, and names the next step once it has settled", async () => {
        const seen: Array<string | null> = []
        const mounted = await mount({ onSnapshot: () => true, onSend: () => seen.push(settled()) })
        await start(mounted, 'replay')
        await until(() => settled() === '1')
        await press('tour-next')
        await until(() => settled() === '2')
        // The advance's press saw the bar unsettled.
        expect(seen).toEqual([null])
    }, 30_000)

    it('is gone once the run ends', async () => {
        const mounted = await mount()
        await start(mounted, 'unlit-recover')
        await until(() => settled() === '1')
        await press('tour-exit')
        await until(() => byTestId('tour-bar') === null)
        expect(byTestId('tour-report')).not.toBeNull()
        expect(document.querySelector('[data-step-settled]')).toBeNull()
    }, 30_000)
})

describe('useTours, a replay through a link to another document (safeinsights/sssb#723)', () => {
    // As a server host leaves it after Back's build reloaded the page: the replay carries on from step 1, whose script
    // presses a link to another document.
    const resumedReplay = (ran?: object) =>
        window.sessionStorage.setItem(
            'app-simulator-tour',
            JSON.stringify({
                tourId: 'replay-link',
                idx: 0,
                misses: [],
                baselines: {},
                pageLoad: 'the-page-before',
                replay: { to: 1 },
                ...(ran ? { ran } : {}),
            }),
        )

    it("records the link's press before the replay stops for the unload it starts", async () => {
        resumedReplay()
        const mounted = await mount({ linkUnloads: true })
        await until(() => mounted.counts.link === 1)
        await act(() => sleep(300))
        // The new page carries on after the press only if the marker says it loaded that page; without the record, it
        // would run the script from the top, press the link again, and so on for ever.
        expect(marker()).toMatchObject({
            idx: 0,
            replay: { to: 1 },
            ran: { idx: 0, done: 1, pressed: true, navigated: true },
        })
        expect(mounted.counts.check).toBe(0)
    })

    it('carries on after the press on the page the link opened, and lands on its step', async () => {
        resumedReplay({ idx: 0, done: 1, at: 'http://elsewhere.example.test/', pressed: true, navigated: true })
        const mounted = await mount({ linkUnloads: true })
        await until(() => step() === '2' && marker()?.replay === undefined && !driver.isDriving(), 15_000)
        expect(mounted.counts.link).toBe(0)
        expect(mounted.counts.check).toBe(1)
        expect(byTestId('tour-replay-veil')).toBeNull()
    }, 30_000)
})

describe('useTours, a press that reloads the page (safeinsights/sssb#567)', () => {
    it('carries on after it on the new page, rather than pressing it again and reloading again', async () => {
        // As a server host leaves it when a script's link loads a new document: the press had landed, its action had not
        // finished, and the page that resumes is another page load.
        window.sessionStorage.setItem(
            'app-simulator-tour',
            JSON.stringify({
                tourId: 'progress',
                idx: 0,
                misses: [],
                pageLoad: 'the-page-before',
                ran: { idx: 0, done: 1, at: 'http://elsewhere.example.test/', pressed: true, navigated: true },
            }),
        )
        const mounted = await mount()
        await until(() => mounted.counts.check === 1 && !driver.isDriving(), 15_000)
        expect(mounted.counts.go).toBe(0)
    }, 30_000)

    it('records a press on a link to another document, and stops the script there', async () => {
        const mounted = await mount()
        await act(async () => {
            mounted.handle.current.tab!.onStart('linking')
        })
        await until(() => marker()?.ran?.navigated === true)
        await act(() => sleep(300))
        expect(mounted.counts.link).toBe(1)
        // The rest of the script belongs to the page the link opens, and the record stays as the press left it.
        expect(mounted.counts.check).toBe(0)
        expect(marker()?.ran).toMatchObject({ idx: 0, done: 1, pressed: true, navigated: true })
        // The document is leaving: the bar still says the tour is driving, so nothing reads this page as at rest.
        expect(byTestId('tour-bar')?.getAttribute('data-driving')).toBe('true')
    })

    it.each([
        ['a host whose world lives in the page', {}],
        ["a server host, after the link's beforeunload", { worldSurvivesReload: true, linkUnloads: true }],
    ])(
        "names the press as the step's miss once its page stays, and settles the step, on %s (#1004)",
        async (_host, options) => {
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
            cleanups.push(() => vi.useRealTimers())
            const mounted = await mount(options)
            await act(async () => {
                mounted.handle.current.tab!.onStart('linking')
            })
            await until(() => marker()?.ran?.navigated === true)
            await act(() => sleep(300))
            // Still waiting for the link's document: neither settled nor a miss yet.
            const settled = () => byTestId('tour-bar')?.getAttribute('data-step-settled') ?? null
            expect(settled()).toBeNull()
            expect(stepMisses()).toBe('0')
            // The wait for a slow page runs out with the page still here.
            await act(async () => {
                vi.advanceTimersByTime(46_000)
            })
            await until(() => settled() === '1')
            expect(stepMisses()).toBe('1')
            expect(byTestId('tour-bar')?.getAttribute('data-miss-list')).toBe(
                'step 1: click [data-testid="app-link"] (its page never left; 1 later action(s) not run)',
            )
            // The actions after the press are reported, not run.
            expect(mounted.counts.check).toBe(0)
            expect(byTestId('tour-bar')?.getAttribute('data-driving') ?? null).toBeNull()
        },
    )

    /** Start `tourId`, wait for its first step's press on the link, then let the wait for the link's document run out. */
    async function stayAfterLink(tourId: string, options: Parameters<typeof mount>[0] = {}) {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
        cleanups.push(() => vi.useRealTimers())
        const mounted = await mount(options)
        await act(async () => {
            mounted.handle.current.tab!.onStart(tourId)
        })
        await until(() => marker()?.ran?.navigated === true)
        await act(() => sleep(300))
        return mounted
    }
    const settledOn = () => byTestId('tour-bar')?.getAttribute('data-step-settled') ?? null
    const runOut = () =>
        act(async () => {
            vi.advanceTimersByTime(46_000)
        })

    // A cold route on a loaded machine can take longer than the wait the bar gives a leaving page (`OWN_MOVE_UNLOAD_MS`):
    // the step is not judged on the old page until the walk's own step timeout is nearly out (`tour-walk.ts`, 60 s).
    it('waits longer than the bar does before it calls the press a miss, so a slow page is no miss (#1004)', async () => {
        await stayAfterLink('linking')
        await act(async () => {
            vi.advanceTimersByTime(20_000)
        })
        await act(() => sleep(300))
        // The bar is at rest, as it was before the verdict came in: the step is neither settled nor missed yet.
        expect(byTestId('tour-bar')?.getAttribute('data-driving') ?? null).toBeNull()
        expect(settledOn()).toBeNull()
        expect(stepMisses()).toBe('0')
        await runOut()
        await until(() => settledOn() === '1')
        expect(stepMisses()).toBe('1')
    })

    it("asks for a lit step's light once its page stays, and settles the step on the light's verdict (#1004)", async () => {
        const mounted = await stayAfterLink('linking-lit')
        expect(byTestId('tour-spotlight')?.getAttribute('data-lit') ?? null).toBeNull()
        await runOut()
        await until(() => settledOn() === '1')
        expect(byTestId('tour-spotlight')?.getAttribute('data-lit')).toBe('true')
        expect(stepMisses()).toBe('1')
        expect(mounted.counts.check).toBe(0)
    })

    it('records nothing for the press when Next was pressed during the wait (#1004)', async () => {
        await stayAfterLink('linking-lit')
        // The advance waits for a target that never comes: it is still running when the wait for the link runs out.
        await press('tour-next')
        await runOut()
        await act(() => sleep(300))
        expect(stepMisses()).toBe('0')
        expect(byTestId('tour-bar')?.getAttribute('data-miss-list') ?? '').not.toContain('its page never left')
        expect(byTestId('tour-spotlight')?.getAttribute('data-lit') ?? null).toBeNull()
        // Exit ends the advance still waiting: the driver is the page's, and nothing of it may drive on into the next test.
        await press('tour-exit')
        await until(() => !driver.isDriving())
        expect(driver.isDriving()).toBe(false)
    })

    /**
     * A Navigation API whose `navigate` fires inside the link's press, as a browser's does for the link's document, and
     * one more move the test makes itself (the viewer's reload).
     */
    function linkNavigation() {
        const listeners = new Set<(event: unknown) => void>()
        Object.defineProperty(window, 'navigation', {
            value: {
                addEventListener: (_type: string, listener: (event: unknown) => void) => void listeners.add(listener),
                removeEventListener: (_type: string, listener: (event: unknown) => void) =>
                    void listeners.delete(listener),
            },
            configurable: true,
            writable: true,
        })
        cleanups.push(() => {
            delete (window as { navigation?: unknown }).navigation
        })
        const fire = (navigationType: 'push' | 'reload', userInitiated: boolean) => {
            for (const listener of listeners)
                listener({
                    navigationType,
                    userInitiated,
                    cancelable: false,
                    destination: { url: 'https://elsewhere.example.test/', key: null },
                    preventDefault: () => undefined,
                })
        }
        return { onLink: () => fire('push', false), viewerReload: () => act(() => fire('reload', true)) }
    }

    it('takes the miss back, and carries on after the press, when the page goes after all (#1004)', async () => {
        const { onLink } = linkNavigation()
        await stayAfterLink('linking', { onLink })
        await runOut()
        await until(() => settledOn() === '1')
        expect(marker()?.misses).toHaveLength(1)
        expect(marker()?.place).toBeDefined()
        // The press's document comes late: the page goes.
        await act(async () => {
            window.dispatchEvent(new Event('pagehide'))
        })
        expect(marker()?.misses).toEqual([])
        expect(marker()?.place).toBeUndefined()
        expect(marker()?.ran).toMatchObject({ idx: 0, done: 1, navigated: true })
    })

    it('keeps the miss and the place when the page goes by another move, the viewer’s reload (#1004)', async () => {
        const { onLink, viewerReload } = linkNavigation()
        await stayAfterLink('linking', { onLink })
        await runOut()
        await until(() => settledOn() === '1')
        viewerReload()
        await act(async () => {
            window.dispatchEvent(new Event('pagehide'))
        })
        expect(marker()?.misses).toHaveLength(1)
        expect(marker()?.place).toBeDefined()
    })

    it("lets the wait for the link's document go when the engine unmounts, so no state is set after it (#785)", async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
        cleanups.push(() => vi.useRealTimers())
        const mounted = await mount()
        await act(async () => {
            mounted.handle.current.tab!.onStart('linking')
        })
        await until(() => marker()?.ran?.navigated === true)
        expect(marker()?.ran?.navigated).toBe(true)
        await act(() => sleep(300))
        mounted.unmount()
        // A test environment torn down, as a file's end does: an update React is asked for now reads a window that is gone.
        vi.stubGlobal('window', undefined)
        try {
            expect(() => vi.advanceTimersByTime(20_000)).not.toThrow()
        } finally {
            vi.unstubAllGlobals()
        }
    })

    it('sets no state after an entry it cut short by unmounting ends (#785)', async () => {
        // The path the issue's stack names: the entry's own end (`clear` in its `finally`), not the wait for an unload.
        const errors: unknown[] = []
        const onError = (error: unknown) => errors.push(error)
        process.on('unhandledRejection', onError)
        cleanups.push(() => process.off('unhandledRejection', onError))
        const mounted = await mount()
        await start(mounted, 'advance-leaving')
        await until(() => step() === '1' && !driver.isDriving())
        expect(step()).toBe('1')
        expect(driver.isDriving()).toBe(false)
        await press('tour-next')
        await until(() => step() === '2')
        expect(step()).toBe('2')
        mounted.unmount()
        vi.stubGlobal('window', undefined)
        try {
            await new Promise((resolve) => setTimeout(resolve, 3_000))
        } finally {
            vi.unstubAllGlobals()
        }
        await new Promise((resolve) => setTimeout(resolve, 50))
        expect(errors).toEqual([])
    }, 30_000)

    it('goes on after a link the app takes over, which stays in the page', async () => {
        const mounted = await mount()
        await act(async () => {
            mounted.handle.current.tab!.onStart('soft-linking')
        })
        await until(() => mounted.counts.check === 1 && !driver.isDriving())
        expect(mounted.counts.link).toBe(1)
        expect(marker()?.ran).not.toHaveProperty('navigated')
    })

    it('runs the script from the top on a new page after a press that did not unload it', async () => {
        window.sessionStorage.setItem(
            'app-simulator-tour',
            JSON.stringify({
                tourId: 'progress',
                idx: 0,
                misses: [],
                pageLoad: 'the-page-before',
                ran: { idx: 0, done: 1, at: window.location.href, pressed: true },
            }),
        )
        const mounted = await mount()
        await until(() => mounted.counts.check === 1 && !driver.isDriving(), 15_000)
        expect(mounted.counts.go).toBe(1)
    }, 30_000)

    it('runs the script from the top after a reload that no press of its own made', async () => {
        window.sessionStorage.setItem(
            'app-simulator-tour',
            JSON.stringify({
                tourId: 'progress',
                idx: 0,
                misses: [],
                pageLoad: 'the-page-before',
                ran: { idx: 0, done: 1, at: window.location.href },
            }),
        )
        const mounted = await mount()
        await until(() => mounted.counts.check === 1 && !driver.isDriving(), 15_000)
        expect(mounted.counts.go).toBe(1)
    }, 30_000)
})

describe('useTours, a press that remounts the engine (safeinsights/sssb#567)', () => {
    it('is made once: the remount carries on after it, wherever it moved the page', async () => {
        const mounted = await mount()
        await act(async () => {
            mounted.handle.current.tab!.onStart('remounting')
        })
        await until(() => mounted.counts.check === 1 && !driver.isDriving(), 15_000)
        await act(() => sleep(300))
        expect(mounted.counts.nav).toBe(1)
        expect(mounted.counts.check).toBe(1)
    }, 30_000)
})

describe('useTours, a reload on a host whose world lives in the page (safeinsights/sssb#619)', () => {
    it('ends the tour with a notice rather than resuming its step in the new world', async () => {
        window.sessionStorage.setItem(
            'app-simulator-tour',
            JSON.stringify({ tourId: 'no-start', idx: 1, misses: [], pageLoad: 'an-earlier-load' }),
        )
        await mount({ worldSurvivesReload: false })
        await act(() => sleep(100))
        expect(byTestId('tour-bar')).toBeNull()
        expect(marker()).toBeNull()
        expect(byTestId('tour-reload-notice')).not.toBeNull()
        await press('tour-reload-notice-dismiss')
        expect(byTestId('tour-reload-notice')).toBeNull()
    })

    it('still resumes after a remount on the same page', async () => {
        const first = await mount({ worldSurvivesReload: false })
        await start(first, 'no-start')
        await press('tour-next')
        await until(() => step() === '2' && !driver.isDriving())
        first.unmount()
        await mount({ worldSurvivesReload: false })
        await until(() => step() === '2' && !driver.isDriving())
        expect(byTestId('tour-reload-notice')).toBeNull()
    })

    it('resumes a server host after its reload, as before', async () => {
        window.sessionStorage.setItem(
            'app-simulator-tour',
            JSON.stringify({ tourId: 'no-start', idx: 1, misses: [], pageLoad: 'an-earlier-load' }),
        )
        await mount()
        await until(() => step() === '2' && !driver.isDriving())
        expect(byTestId('tour-reload-notice')).toBeNull()
    })

    it('asks before a reload only while a tour runs there', async () => {
        const asks = () => {
            const event = new Event('beforeunload', { cancelable: true })
            window.dispatchEvent(event)
            return event.defaultPrevented
        }
        const mounted = await mount({ worldSurvivesReload: false })
        expect(asks()).toBe(false)
        await start(mounted, 'no-start')
        expect(asks()).toBe(true)
        await press('tour-exit')
        expect(asks()).toBe(false)
        mounted.unmount()

        // A host whose world outlives a reload never asks: it reloads itself on a restore or a switch.
        const server = await mount()
        await start(server, 'no-start')
        expect(asks()).toBe(false)
    })
})

describe('useTours, a start building its world (safeinsights/sssb#580)', () => {
    it('says it is preparing, with an Exit that abandons the start', async () => {
        const mounted = await mount({ onSnapshot: () => new Promise<boolean>(() => {}) })
        await act(async () => {
            mounted.handle.current.tab!.onStart('staged')
        })
        expect(byTestId('tour-preparing')).not.toBeNull()
        expect(byTestId('tour-bar')).toBeNull()
        // Esc offers to leave here too.
        await act(async () => {
            document.body.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
            )
        })
        expect(byTestId('tour-guard')).not.toBeNull()
        await press('tour-guard-continue')
        await press('tour-preparing-exit')
        expect(byTestId('tour-preparing')).toBeNull()
        expect(byTestId('tour-shield')).toBeNull()
        expect(byTestId('tour-report')).toBeNull()
        expect(marker()).toBeNull()
        expect(mounted.handle.current.tab!.activeId).toBeNull()
    })

    it('gives up on a start whose host never answers, and goes on with the miss', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
        try {
            const mounted = await mount({ onSnapshot: () => new Promise<boolean>(() => {}) })
            await act(async () => {
                mounted.handle.current.tab!.onStart('staged')
            })
            await act(async () => {
                await vi.advanceTimersByTimeAsync(89_000)
            })
            expect(byTestId('tour-preparing')).not.toBeNull()
            await act(async () => {
                await vi.advanceTimersByTimeAsync(2_000)
            })
            expect(byTestId('tour-preparing')).toBeNull()
            expect(step()).toBe('1')
            expect(stepMisses()).toBe('1')
            expect(missTargets()).toEqual([expect.stringContaining('reset (no answer)')])
        } finally {
            vi.useRealTimers()
        }
    })
})

describe('useTours, a remount part-way through a script (safeinsights/sssb#567)', () => {
    it('carries on after the actions it had run, on the page and the place they left', async () => {
        const first = await mount({ fast: false })
        await act(async () => {
            first.handle.current.tab!.onStart('progress')
        })
        await until(() => first.counts.go === 1 && marker()?.ran?.done === 1 && !marker()?.ran?.pressed, 15_000)
        first.unmount()
        const second = await mount({ fast: false })
        await until(() => second.counts.check === 1 && !driver.isDriving(), 15_000)
        expect(second.counts.go).toBe(0)
        expect(first.counts.check).toBe(0)
        expect(marker()).toMatchObject({ idx: 0, ran: { idx: 0, done: 3 } })
    }, 40_000)

    it('runs it from the top again once the page has moved since', async () => {
        const first = await mount({ fast: false })
        await act(async () => {
            first.handle.current.tab!.onStart('progress')
        })
        await until(() => first.counts.go === 1 && marker()?.ran?.done === 1 && !marker()?.ran?.pressed, 15_000)
        first.unmount()
        window.location.hash = '#/elsewhere'
        const second = await mount({ fast: false })
        await until(() => second.counts.check === 1 && !driver.isDriving(), 15_000)
        expect(second.counts.go).toBe(1)
    }, 40_000)
})

describe("useTours, a repeated Next's window (safeinsights/sssb#578)", () => {
    it("never shows a row an earlier step's second Next made as a later step's own", async () => {
        // The first pass is done: step 1's Next took the baseline T0 and sent E1, step 2's took E1 and sent F1. The tour
        // stands on step 1 again, with that pass's later baselines still in its marker.
        const mail = [email('m-f1', 'REF-F first'), email('m-e1', 'REF-E first'), email('m-t0', 'Welcome')]
        window.sessionStorage.setItem(
            'app-simulator-tour',
            JSON.stringify({
                tourId: 'chain',
                idx: 0,
                misses: [],
                baselines: {
                    0: { mail: null, jobs: null },
                    1: { mail: 'm-t0', jobs: null },
                    2: { mail: 'm-e1', jobs: null },
                },
            }),
        )
        await mount({
            mail,
            // Step 1's Next sends its email again; step 2's sends nothing the second time.
            onSend: () => mail.unshift(email('m-e2', 'REF-E second')),
        })
        await until(() => step() === '1' && !driver.isDriving())
        await press('tour-next')
        await until(() => step() === '2' && !driver.isDriving())
        await press('tour-next')
        await until(() => step() === '3' && missTargets().length > 0, 20_000)
        // Step 3's window starts after step 2's second Next, so step 1's second email is not its own.
        expect(missTargets()).toEqual([expect.stringContaining('person-a — REF-E (never arrived)')])
        expect(byTestId('tour-stage-email')).toBeNull()
    }, 30_000)
})

describe('useTours, an engine letting go (safeinsights/sssb#582), and frames (R6)', () => {
    it('answers a switch still under way when it unmounts, so the script waiting on it ends', async () => {
        let asked = false
        const mounted = await mount({
            select: () => {
                asked = true
                return new Promise<boolean>(() => {})
            },
        })
        await start(mounted, 'cast')
        await press('tour-next')
        await until(() => asked)
        expect(driver.isDriving()).toBe(true)
        mounted.unmount()
        await until(() => !driver.isDriving(), 2_000)
        expect(driver.isDriving()).toBe(false)
    })

    it('keeps a frame inert while another engine still guards it', async () => {
        const first = await mount({ frame: 'plain' })
        await start(first, 'guarded')
        const frame = byTestId('app-frame')!
        expect(frame.hasAttribute('inert')).toBe(true)
        // A second engine takes the page over and runs a tour; the first, idled, lets go of the frame.
        const second = await mount()
        await start(second, 'guarded')
        await act(() => sleep(50))
        expect(frame.hasAttribute('inert')).toBe(true)
        await press('tour-exit')
        await act(() => sleep(50))
        expect(frame.hasAttribute('inert')).toBe(false)
    })

    it("keeps every frame inert while a tour runs, and the driver still presses the app's own controls around it", async () => {
        const mounted = await mount({ frame: 'plain' })
        await start(mounted, 'guarded')
        const frame = byTestId('app-frame')!
        expect(frame.hasAttribute('inert')).toBe(true)
        expect(byTestId('app-go')!.closest('[inert]')).toBeNull()
        await press('tour-next')
        await until(() => step() === '2' && !driver.isDriving())
        expect(mounted.counts.go).toBe(1)
        expect(frame.hasAttribute('inert')).toBe(true)
        await press('tour-exit')
        expect(frame.hasAttribute('inert')).toBe(false)
    })

    it('leaves a frame the app made inert itself inert after the tour', async () => {
        const mounted = await mount({ frame: 'app-inert' })
        await start(mounted, 'guarded')
        await press('tour-exit')
        expect(byTestId('app-frame')!.hasAttribute('inert')).toBe(true)
    })
})

describe('useTours, the branch review', () => {
    it("drops what misses on a page a Next's press started unloading, until the viewer presses Next again", async () => {
        const mounted = await mount({ onSend: () => window.dispatchEvent(new Event('beforeunload')) })
        await start(mounted, 'unload-miss')
        await press('tour-next')
        // Step 2's script runs on the outgoing page, and its click finds nothing: not the tour's miss.
        await until(() => step() === '2' && !driver.isDriving())
        expect(stepMisses()).toBe('0')
        expect(marker()).not.toHaveProperty('misses.0')
        // No unload came, and the viewer pressed Next: the page is the tour's again, and step 3's miss counts.
        await press('tour-next')
        await until(() => step() === '3' && !driver.isDriving())
        expect(stepMisses()).toBe('1')
    }, 30_000)

    it('keeps Back off into a step that showed an actor at work, for a tour with no start world', async () => {
        const mounted = await mount()
        await start(mounted, 'light-actor')
        await press('tour-next')
        await until(() => step() === '2' && !driver.isDriving())
        await press('tour-next')
        await until(() => step() === '3' && !driver.isDriving())
        expect(byTestId('tour-back')!.hasAttribute('disabled')).toBe(true)
        expect(mounted.counts.go).toBe(0)
    })

    it('clears a marker that names a step its tour no longer has, and resumes nothing', async () => {
        window.sessionStorage.setItem('app-simulator-tour', JSON.stringify({ tourId: 'light', idx: 9 }))
        await mount()
        await act(() => sleep(200))
        expect(step()).toBeNull()
        expect(marker()).toBeNull()
    })

    it("stops a running tour's script and bar when another start takes over, while its world builds", async () => {
        let build: (made: boolean) => void = () => undefined
        const mounted = await mount({
            onSnapshot: () =>
                new Promise<boolean>((resolve) => {
                    build = resolve
                }),
        })
        await start(mounted, 'light')
        await act(async () => {
            mounted.handle.current.tab!.onStart('replay')
        })
        // The first tour's bar and Next are gone: only the start's "Preparing…" shows while the world builds, and a
        // reader hears it from the one region that is always there.
        expect(byTestId('tour-next')).toBeNull()
        expect(byTestId('tour-preparing')).not.toBeNull()
        expect(byTestId('tour-announce')?.textContent).toBe(enFramework.simulator.tourPreparing)
        expect(driver.isDriving()).toBe(false)
        await act(async () => build(true))
        await until(() => step() === '1' && !driver.isDriving())
        expect(JSON.parse(window.sessionStorage.getItem('app-simulator-tour')!)).toMatchObject({ tourId: 'replay' })
    })

    it("sets an app's accesskey aside while a tour runs, and gives it back after", async () => {
        const keyed = document.createElement('button')
        keyed.setAttribute('accesskey', 's')
        document.body.append(keyed)
        cleanups.push(() => keyed.remove())
        const mounted = await mount()
        await start(mounted, 'light')
        expect(keyed.hasAttribute('accesskey')).toBe(false)
        // The app sets a key again mid-tour (a prop change): that one is set aside too, and is the one given back.
        await act(async () => {
            keyed.setAttribute('accesskey', 't')
        })
        expect(keyed.hasAttribute('accesskey')).toBe(false)
        await press('tour-exit')
        expect(keyed.getAttribute('accesskey')).toBe('t')
    })

    it("lets the tour's actors work again when Exit abandons a start still building", async () => {
        const mounted = await mount({ onSnapshot: () => new Promise<boolean>(() => undefined) })
        await act(async () => {
            mounted.handle.current.tab!.onStart('actor-hold')
        })
        expect(heldByTour('probe-actor')).toBe(true)
        await press('tour-preparing-exit')
        expect(heldByTour('probe-actor')).toBe(false)
    })

    it("keeps the tour's actors held while a remounted engine waits on a start still building", async () => {
        let build: (made: boolean) => void = () => undefined
        const mounted = await mount({
            onSnapshot: () =>
                new Promise<boolean>((resolve) => {
                    build = resolve
                }),
        })
        await act(async () => {
            mounted.handle.current.tab!.onStart('actor-hold')
        })
        expect(heldByTour('probe-actor')).toBe(true)
        // The host remounts while the world builds; the engine that mounts takes the start over and keeps the hold.
        await press('app-nav')
        await act(() => sleep(100))
        expect(heldByTour('probe-actor')).toBe(true)
        await act(async () => build(true))
    })
})

describe("useTours, the browser's Back, Forward and address bar (safeinsights/sssb#665)", () => {
    type Listener = (event: {
        navigationType: string
        userInitiated: boolean
        cancelable: boolean
        destination: { url: string; key?: string | null }
        downloadRequest?: string | null
        preventDefault: () => void
    }) => void

    /** A Navigation API on the window for the test's length: a `navigate` the test fires, and its two ways to move. */
    function installNavigation() {
        const listeners = new Set<Listener>()
        const navigation = {
            addEventListener: (_type: string, listener: Listener) => void listeners.add(listener),
            removeEventListener: (_type: string, listener: Listener) => void listeners.delete(listener),
            traverseTo: vi.fn(),
            navigate: vi.fn(),
        }
        Object.defineProperty(window, 'navigation', { value: navigation, configurable: true, writable: true })
        cleanups.push(() => {
            delete (window as { navigation?: unknown }).navigation
        })
        /** The browser's Back to the entry before (or the app's own `history.back()`): answers whether the page cancelled it. */
        const back = (cancelable = true, userInitiated = true) => {
            let prevented = false
            act(() => {
                for (const listener of listeners)
                    listener({
                        navigationType: 'traverse',
                        userInitiated,
                        cancelable,
                        destination: { url: `${window.location.origin}/#/before`, key: 'entry-before' },
                        preventDefault: () => {
                            prevented = true
                        },
                    })
            })
            return prevented
        }
        /** A move to another document the browser starts (a link, an assign, a form, a redirect), or its Back to one. */
        const leave = (navigationType: 'push' | 'traverse' | 'reload', { download = null as string | null } = {}) =>
            act(() => {
                for (const listener of listeners)
                    listener({
                        navigationType,
                        userInitiated: navigationType === 'traverse',
                        cancelable: false,
                        destination: { url: 'https://elsewhere.example.test/next', key: null },
                        downloadRequest: download,
                        preventDefault: () => undefined,
                    })
            })
        return { navigation, back, leave }
    }

    it("holds the browser's Back mid-tour and asks, in words that name it, and Continue stays on the step", async () => {
        const { navigation, back } = installNavigation()
        const mounted = await mount()
        await start(mounted, 'light')
        await until(() => window.location.hash === '#/a' && !driver.isDriving())
        expect(back()).toBe(true)
        await until(() => byTestId('tour-guard') !== null)
        expect(byTestId('tour-guard-body')!.getAttribute('data-reason')).toBe('browser')
        await press('tour-guard-continue')
        await until(() => byTestId('tour-guard-backdrop') === null)
        expect(step()).toBe('1')
        expect(window.location.hash).toBe('#/a')
        expect(navigation.traverseTo).not.toHaveBeenCalled()
        expect(byTestId('tour-derailed')).toBeNull()
    })

    it('leaves the tour, then makes the move the viewer asked for, on Leave the tour', async () => {
        const { navigation, back } = installNavigation()
        const mounted = await mount()
        await start(mounted, 'light')
        await until(() => !driver.isDriving())
        back()
        await until(() => byTestId('tour-guard') !== null)
        await press('tour-guard-leave')
        expect(byTestId('tour-bar')).toBeNull()
        expect(byTestId('tour-report')).not.toBeNull()
        expect(navigation.traverseTo).toHaveBeenCalledWith('entry-before')
        // With the tour over, the browser's Back is the browser's again.
        expect(back()).toBe(false)
    })

    it('holds a Back that lands during a long type, and the script waits under the prompt', async () => {
        const { back } = installNavigation()
        const mounted = await mount({ fast: false })
        await act(async () => {
            mounted.handle.current.tab!.onStart('long-type')
        })
        const field = () => byTestId('app-field') as HTMLInputElement
        await until(() => step() === '1' && field().value.length > 3)
        expect(driver.isDriving()).toBe(true)
        expect(back()).toBe(true)
        await until(() => byTestId('tour-guard') !== null)
        const typed = field().value.length
        await act(() => sleep(400))
        // Held where it was: the prompt pauses the ghost.
        expect(field().value.length).toBe(typed)
        expect(typed).toBeLessThan(LONG_TEXT.length)
    }, 30_000)

    it('derails at once on a Back it could not hold during a long type, and stops the script there', async () => {
        const { back } = installNavigation()
        const mounted = await mount({ fast: false })
        await act(async () => {
            mounted.handle.current.tab!.onStart('long-type')
        })
        const field = () => byTestId('app-field') as HTMLInputElement
        await until(() => step() === '1' && field().value.length > 3)
        expect(back(false)).toBe(false)
        window.location.hash = '#/before'
        await until(() => byTestId('tour-derailed') !== null && !driver.isDriving(), 3_000)
        expect(byTestId('tour-derailed')).not.toBeNull()
        expect(driver.isDriving()).toBe(false)
        const typed = field().value.length
        await act(() => sleep(400))
        // The script stopped where the Back found it, and nothing it would have done on the wrong page is a miss.
        expect(field().value.length).toBe(typed)
        expect(typed).toBeLessThan(LONG_TEXT.length)
        expect(stepMisses()).toBe('0')
        expect(mounted.counts.send).toBe(0)
    }, 30_000)

    it("replays to the current step on Next while derailed, and never runs the step's advance", async () => {
        let snapshots = 0
        const mounted = await mount({
            onSnapshot: () => {
                snapshots += 1
                mounted.counts.go = 0
                mounted.counts.send = 0
                mounted.counts.check = 0
                return true
            },
        })
        await start(mounted, 'replay')
        await press('tour-next')
        await until(() => step() === '2' && !driver.isDriving())
        // The viewer reads a while, then the browser's Back moves the page (no Navigation API here: the guard's poll).
        await act(() => sleep(900))
        window.location.hash = '#/somewhere-else'
        await until(() => byTestId('tour-derailed') !== null)

        vi.mocked(driver.runScript).mockClear()
        await press('tour-next')
        await until(
            () => byTestId('tour-replay-veil') === null && step() === '2' && !driver.isDriving() && snapshots === 2,
        )
        // The start world again, the first step replayed on it (its script and its advance), and step 2 entered: its own
        // advance never ran, on the wrong page or the right one.
        expect(snapshots).toBe(2)
        expect(mounted.counts).toMatchObject({ go: 1, send: 1, check: 0 })
        expect(byTestId('tour-derailed')).toBeNull()
        expect(scriptsRun().filter((run) => run.phase === 'advance')).toEqual([
            { first: click('app-send'), phase: 'advance' },
        ])
        expect(missTargets()).toEqual([])
    }, 30_000)

    it('recovers the same way on Back to the tour', async () => {
        let snapshots = 0
        const mounted = await mount({
            onSnapshot: () => {
                snapshots += 1
                mounted.counts.send = 0
                mounted.counts.check = 0
                return true
            },
        })
        await start(mounted, 'replay')
        await press('tour-next')
        await until(() => step() === '2' && !driver.isDriving())
        await act(() => sleep(900))
        window.location.hash = '#/somewhere-else'
        await until(() => byTestId('tour-resume') !== null)
        await press('tour-resume')
        await until(
            () => byTestId('tour-replay-veil') === null && step() === '2' && !driver.isDriving() && snapshots === 2,
        )
        // A replay, as Next's: the start world again, step 1's advance replayed on it, and step 2's own never run.
        expect(snapshots).toBe(2)
        expect(mounted.counts).toMatchObject({ send: 1, check: 0 })
        expect(byTestId('tour-derailed')).toBeNull()
    }, 30_000)

    it("goes to the step's place and enters it again on Next while derailed, for a tour that cannot replay", async () => {
        window.location.hash = '#/start'
        const mounted = await mount()
        await start(mounted, 'no-start')
        await act(() => sleep(900))
        window.location.hash = '#/somewhere-else'
        await until(() => byTestId('tour-derailed') !== null)
        await press('tour-next')
        await until(() => byTestId('tour-derailed') === null && !driver.isDriving())
        // Back where the step began, on the same step, and its Next's advance (a press of app-go) never ran.
        expect(window.location.hash).toBe('#/start')
        expect(step()).toBe('1')
        expect(mounted.counts.go).toBe(0)
        // The viewer's next Next is an ordinary one again.
        await press('tour-next')
        await until(() => step() === '2' && !driver.isDriving())
        expect(mounted.counts.go).toBe(1)
    }, 30_000)

    it('comes up derailed on a remount whose page is not where its step left it, and runs nothing there', async () => {
        const first = await mount()
        await start(first, 'light')
        await until(() => window.location.hash === '#/a' && !driver.isDriving())
        expect(marker()).toMatchObject({ idx: 0, place: expect.stringContaining('#/a') })
        // A server host's Back loads the page before: the engine mounts again there.
        first.unmount()
        window.location.hash = '#/before'
        vi.mocked(driver.runScript).mockClear()
        await mount()
        await until(() => step() === '1' && byTestId('tour-derailed') !== null)
        await act(() => sleep(200))
        expect(scriptsRun()).toEqual([])
        expect(window.location.hash).toBe('#/before')
        // And Next brings the story back: the step's place, then its script.
        await press('tour-next')
        await until(() => window.location.hash === '#/a' && byTestId('tour-derailed') === null && !driver.isDriving())
        expect(step()).toBe('1')
    }, 30_000)

    it("writes no place into a replay's marker, so the reload of its build does not come up derailed", async () => {
        let builds = 0
        // The replay's build does not finish while the test reads the marker, as the host would be reloading. It is
        // settled when the test ends: the driver keeps a start in flight across mounts, and the next test's start waits on it.
        let finish: (built: boolean) => void = () => undefined
        cleanups.push(() => finish(false))
        const mounted = await mount({
            onSnapshot: () =>
                (builds += 1) === 1
                    ? true
                    : new Promise<boolean>((resolve) => {
                          finish = resolve
                      }),
        })
        await start(mounted, 'replay')
        expect(marker()).toMatchObject({ idx: 0, place: expect.any(String) })
        await act(() => sleep(900))
        window.location.hash = '#/somewhere-else'
        await until(() => byTestId('tour-derailed') !== null)
        await press('tour-next')
        await until(() => builds === 2)
        expect(marker()).toMatchObject({ idx: 0, replay: { to: 0 } })
        expect(marker()).not.toHaveProperty('place')
    })

    it('takes up where the tour got to on later pages when the browser brings this page back from its cache', async () => {
        const mounted = await mount()
        await start(mounted, 'light')
        await until(() => window.location.hash === '#/a' && !driver.isDriving())
        // The tour went on to step 2 on a later page, whose script left it at #/b; the browser's Back restores this one.
        window.sessionStorage.setItem(
            'app-simulator-tour',
            JSON.stringify({
                tourId: 'light',
                idx: 1,
                misses: [],
                pageLoad: 'a-later-load',
                place: `${window.location.origin}${window.location.pathname}#/b`,
            }),
        )
        vi.mocked(driver.runScript).mockClear()
        await act(async () => {
            window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
        })
        await until(() => step() === '2' && byTestId('tour-derailed') !== null)
        expect(scriptsRun()).toEqual([])
        // A tour that has ended since ends here too, with no report.
        window.sessionStorage.removeItem('app-simulator-tour')
        await act(async () => {
            window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
        })
        expect(byTestId('tour-bar')).toBeNull()
        expect(byTestId('tour-report')).toBeNull()
    })

    it('takes the tour up on a page the cache brings back from before the tour started (#714)', async () => {
        await mount()
        expect(byTestId('tour-bar')).toBeNull()
        // The tour started on a later page and got to step 2 there, whose script left it at #/b; the browser's Back
        // brings back this page, left idle before the tour began.
        window.sessionStorage.setItem(
            'app-simulator-tour',
            JSON.stringify({
                tourId: 'light',
                idx: 1,
                misses: [],
                pageLoad: 'a-later-load',
                place: `${window.location.origin}${window.location.pathname}#/b`,
            }),
        )
        await act(async () => {
            window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
        })
        await until(() => step() === '2' && byTestId('tour-derailed') !== null)
        expect(step()).toBe('2')
    })

    it("leaves another page load's tour alone on a static host's idle page back from the cache (#714)", async () => {
        await mount({ worldSurvivesReload: false })
        const stored = JSON.stringify({ tourId: 'light', idx: 1, misses: [], pageLoad: 'a-later-load' })
        window.sessionStorage.setItem('app-simulator-tour', stored)
        await act(async () => {
            window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
        })
        await act(() => sleep(200))
        expect(byTestId('tour-bar')).toBeNull()
        expect(window.sessionStorage.getItem('app-simulator-tour')).toBe(stored)
    })

    it('stays idle on a page the cache brings back when no tour is under way (#714)', async () => {
        await mount()
        await act(async () => {
            window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
        })
        await act(() => sleep(200))
        expect(byTestId('tour-bar')).toBeNull()
        expect(byTestId('tour-report')).toBeNull()
    })

    it("ends the tour with the reload notice when a static host's page comes back from the cache under another load's marker", async () => {
        const mounted = await mount({ worldSurvivesReload: false })
        await start(mounted, 'light')
        await until(() => window.location.hash === '#/a' && !driver.isDriving())
        window.sessionStorage.setItem(
            'app-simulator-tour',
            JSON.stringify({ tourId: 'light', idx: 1, misses: [], pageLoad: 'a-later-load' }),
        )
        await act(async () => {
            window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
        })
        expect(byTestId('tour-bar')).toBeNull()
        expect(byTestId('tour-reload-notice')).not.toBeNull()
        expect(marker()).toBeNull()
    })

    it("keeps the step's place where the tour's own late move left it, so a remount there resumes", async () => {
        const mounted = await mount()
        await start(mounted, 'light')
        await until(() => window.location.hash === '#/a' && !driver.isDriving())
        // A route the step's own click changes a render later (#527): within one poll of the script's end.
        window.location.hash = '#/a-later'
        await until(() => (marker() as { place?: string } | null)?.place?.endsWith('#/a-later') === true, 3_000)
        expect(byTestId('tour-derailed')).toBeNull()
        mounted.unmount()
        await mount()
        await until(() => step() === '1' && !driver.isDriving())
        await act(() => sleep(200))
        expect(byTestId('tour-derailed')).toBeNull()
    })

    it('resumes as before on a remount where its step left the page', async () => {
        const first = await mount()
        await start(first, 'light')
        await until(() => window.location.hash === '#/a' && !driver.isDriving())
        first.unmount()
        await mount()
        await until(() => step() === '1' && !driver.isDriving())
        await act(() => sleep(200))
        expect(byTestId('tour-derailed')).toBeNull()
    })
    it('recovers into a step that lights first without coming up derailed again, and its next Next advances', async () => {
        const { back } = installNavigation()
        window.location.hash = '#/start'
        window.localStorage.setItem('app-simulator-tour-fast', 'slow')
        const mounted = await mount({ fast: false })
        await start(mounted, 'lit-recover')
        await until(() => mounted.counts.go === 1 && !driver.isDriving())
        await act(() => sleep(900))
        // A browser Back the page could not hold: the tour derails.
        expect(back(false)).toBe(false)
        window.location.hash = '#/before'
        await until(() => byTestId('tour-derailed') !== null)
        await act(() => sleep(900))
        // Next recovers: back to the step's place, its light waited for, its script run again.
        await press('tour-next')
        await until(() => mounted.counts.go === 2 && !driver.isDriving(), 15_000)
        await act(() => sleep(900))
        expect(window.location.hash).toBe('#/start')
        expect(byTestId('tour-derailed')).toBeNull()
        // So the next Next advances, rather than recovering again.
        await press('tour-next')
        await until(() => step() === '2', 15_000)
        expect(mounted.counts.go).toBe(2)
    }, 40_000)

    it("absorbs the app's late move during a step's wait for its light, and the script runs there (#711)", async () => {
        installNavigation()
        window.location.hash = '#/start'
        const release = holdLight()
        const mounted = await mount()
        await start(mounted, 'lit-recover')
        // The step has entered and waits for its light; its script has not started. Past the window after the step's entry
        // in which any move counts as the tour's own (#527), so only the wait itself can make this one the tour's.
        await act(() => sleep(1_000))
        expect(mounted.counts.go).toBe(0)
        // A route change the app makes late (an advance's own move landing after the driver stopped).
        window.location.hash = '#/late'
        await act(() => sleep(1_000))
        expect(byTestId('tour-derailed')).toBeNull()
        release()
        await until(() => mounted.counts.go === 1 && !driver.isDriving())
        expect(byTestId('tour-derailed')).toBeNull()
        expect(window.location.hash).toBe('#/late')
    }, 30_000)

    it('still derails on a move during the wait for the light in a browser with no navigation guard (#711)', async () => {
        // No Navigation API: the location poll is the only guard, so it cannot tell the app's move from the viewer's Back.
        window.location.hash = '#/start'
        holdLight()
        const mounted = await mount()
        await start(mounted, 'lit-recover')
        await act(() => sleep(1_000))
        window.location.hash = '#/elsewhere'
        await until(() => byTestId('tour-derailed') !== null)
        expect(mounted.counts.go).toBe(0)
    }, 30_000)

    const place = () => (marker() as { place?: string } | null)?.place

    it("lets the page a step's own late move loads carry on, rather than come up derailed (#714)", async () => {
        const { leave } = installNavigation()
        const mounted = await mount()
        await start(mounted, 'light')
        await until(() => place() !== undefined)
        // The script's last press loads another document a moment after the script ended (a redirect, a late assign).
        leave('push')
        await act(async () => {
            window.dispatchEvent(new Event('pagehide'))
        })
        // The page that loads finds no place to be derailed from, and the step's script already run through to it.
        expect(place()).toBeUndefined()
        expect(marker()).toMatchObject({ idx: 0, ran: { idx: 0, done: 1, navigated: true } })
        expect(mounted.counts.go).toBe(0)
    }, 30_000)

    it("keeps the step's place for the browser's Back to another document, and for a move long after the script (#714)", async () => {
        const { leave } = installNavigation()
        const mounted = await mount()
        await start(mounted, 'light')
        await until(() => place() !== undefined)
        const settled = place()
        // A reload is not the step's own move: its page runs the step again, as before.
        leave('reload')
        await act(async () => {
            window.dispatchEvent(new Event('pagehide'))
        })
        expect(place()).toBe(settled)
        leave('traverse')
        await act(async () => {
            window.dispatchEvent(new Event('pagehide'))
        })
        expect(place()).toBe(settled)
        // A move the viewer makes later (an address typed, a bookmark) is not the step's own.
        await act(() => sleep(1_000))
        leave('push')
        await act(async () => {
            window.dispatchEvent(new Event('pagehide'))
        })
        expect(place()).toBe(settled)
        expect(mounted.counts.go).toBe(0)
    }, 30_000)

    it("judges each move again: one the viewer starts after the step's own keeps the place (#714)", async () => {
        const { leave } = installNavigation()
        const mounted = await mount()
        await start(mounted, 'light')
        await until(() => place() !== undefined)
        const settled = place()
        // The step's own move starts but does not unload (a download, a 204), and the viewer then leaves themselves.
        leave('push')
        leave('traverse')
        await act(async () => {
            window.dispatchEvent(new Event('pagehide'))
        })
        expect(place()).toBe(settled)
        expect(mounted.counts.go).toBe(0)
    }, 30_000)

    it('records how far the script had got when a press that is no link starts the move (#714)', async () => {
        const { leave } = installNavigation()
        const mounted = await mount({ onSend: () => leave('push') })
        await start(mounted, 'submitting')
        await until(() => mounted.counts.check === 1 && place() !== undefined)
        await act(async () => {
            window.dispatchEvent(new Event('pagehide'))
        })
        // The submit was the script's first action: the page that loads runs the rest, as after a link's press.
        expect(place()).toBeUndefined()
        expect(marker()).toMatchObject({ idx: 0, ran: { idx: 0, done: 1, navigated: true } })
    }, 30_000)

    it("enters the next step on the page an advance's press loads, rather than come up derailed there (#760)", async () => {
        const { leave } = installNavigation()
        window.location.hash = '#/form'
        const first = await mount({ onSend: () => leave('push') })
        await start(first, 'advance-leaving')
        await until(() => step() === '1' && !driver.isDriving())
        await press('tour-next')
        await until(() => first.counts.send === 1)
        // The outgoing page does not enter the next step, so its script never presses here and leaves no place behind.
        await act(() => sleep(1_000))
        expect(first.counts.check).toBe(0)
        expect(byTestId('tour-bar')?.hasAttribute('data-driving')).toBe(true)
        await act(async () => {
            window.dispatchEvent(new Event('pagehide'))
        })
        expect(marker()).toMatchObject({ idx: 1 })
        expect(place()).toBeUndefined()
        // The document the submit loaded: the engine mounts there and enters the step.
        first.unmount()
        window.location.hash = '#/answer'
        const second = await mount()
        await until(() => second.counts.check === 1 && !driver.isDriving())
        expect(step()).toBe('2')
        expect(byTestId('tour-derailed')).toBeNull()
    }, 30_000)

    it("enters the next step on the same page once an advance's move never unloads it (#760)", async () => {
        const { leave } = installNavigation()
        const mounted = await mount({ onSend: () => leave('push') })
        await start(mounted, 'advance-leaving')
        await until(() => step() === '1' && !driver.isDriving())
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
        cleanups.push(() => vi.useRealTimers())
        await press('tour-next')
        await until(() => mounted.counts.send === 1)
        await act(() => sleep(200))
        expect(mounted.counts.check).toBe(0)
        // A 204 or a download: the page stays, and the step is entered on it once the wait for the unload is out.
        // The unload wait may register only after the first jump on a slow runner: keep advancing until the step is entered.
        const deadline = Date.now() + 20_000
        while (mounted.counts.check !== 1 && Date.now() < deadline) {
            await act(async () => {
                vi.advanceTimersByTime(15_000)
            })
            await act(() => sleep(50))
        }
        await until(() => mounted.counts.check === 1 && !driver.isDriving())
        expect(mounted.counts.check).toBe(1)
        expect(step()).toBe('2')
        expect(byTestId('tour-derailed')).toBeNull()
    }, 30_000)

    it("enters the next step afresh on the page an advance's late move loads (#760)", async () => {
        const { leave } = installNavigation()
        window.location.hash = '#/form'
        const first = await mount()
        await start(first, 'advance-then-look')
        await until(() => step() === '1' && !driver.isDriving())
        await press('tour-next')
        // The next step's script (a look, no press) has ended on this page, and the late-move window has gone by.
        await until(() => step() === '2' && place() !== undefined && !driver.isDriving())
        await act(() => sleep(600))
        // The advance's press loads another document only now (a handler that awaited a request, then assigned).
        leave('push')
        await act(async () => {
            window.dispatchEvent(new Event('pagehide'))
        })
        expect(marker()).toMatchObject({ idx: 1 })
        expect(place()).toBeUndefined()
        expect(marker()?.ran).toBeUndefined()
        first.unmount()
        window.location.hash = '#/answer'
        vi.mocked(driver.runScript).mockClear()
        await mount()
        await until(() => scriptsRun().length > 0 && !driver.isDriving())
        expect(scriptsRun()).toEqual([{ first: ['move', '[data-testid="app-check"]'], phase: 'script' }])
        expect(step()).toBe('2')
        expect(byTestId('tour-derailed')).toBeNull()
    }, 30_000)

    it("still counts a move the next step's own press starts as that step's, after an advance (#760, #714)", async () => {
        const { leave } = installNavigation()
        const mounted = await mount({ onCheck: () => leave('push') })
        await start(mounted, 'advance-leaving')
        await until(() => step() === '1' && !driver.isDriving())
        await press('tour-next')
        await until(() => mounted.counts.check === 1 && place() !== undefined)
        await act(async () => {
            window.dispatchEvent(new Event('pagehide'))
        })
        // The press was the step's script's first action: the page that loads runs the rest, as after a link's press.
        expect(place()).toBeUndefined()
        expect(marker()).toMatchObject({ idx: 1, ran: { idx: 1, done: 1, navigated: true } })
    }, 30_000)

    it("does not hold the next step for a download an advance's press starts (#760)", async () => {
        const { leave } = installNavigation()
        const mounted = await mount({ onSend: () => leave('push', { download: 'report.csv' }) })
        await start(mounted, 'advance-leaving')
        await until(() => step() === '1' && !driver.isDriving())
        await press('tour-next')
        await until(() => mounted.counts.check === 1, 5_000)
        expect(step()).toBe('2')
    }, 30_000)

    it('recovers the same way into a step with no light (control)', async () => {
        const { back } = installNavigation()
        window.location.hash = '#/start'
        window.localStorage.setItem('app-simulator-tour-fast', 'slow')
        const mounted = await mount({ fast: false })
        await start(mounted, 'unlit-recover')
        await until(() => mounted.counts.go === 1 && !driver.isDriving())
        await act(() => sleep(900))
        expect(back(false)).toBe(false)
        window.location.hash = '#/before'
        await until(() => byTestId('tour-derailed') !== null)
        await act(() => sleep(900))
        await press('tour-next')
        await until(() => mounted.counts.go === 2 && !driver.isDriving(), 15_000)
        await act(() => sleep(900))
        expect(window.location.hash).toBe('#/start')
        expect(byTestId('tour-derailed')).toBeNull()
    }, 40_000)

    it("keeps the step's place when a Back it could not hold lands just after the script ends", async () => {
        const { back } = installNavigation()
        const mounted = await mount()
        await start(mounted, 'light')
        await until(() => window.location.hash === '#/a' && !driver.isDriving())
        expect(back(false)).toBe(false)
        window.location.hash = '#/before'
        await until(() => byTestId('tour-derailed') !== null)
        await act(() => sleep(1000))
        expect((marker() as { place?: string }).place).toMatch(/#\/a$/)
        mounted.unmount()
        await mount()
        await until(() => step() === '1')
        await act(() => sleep(300))
        expect(byTestId('tour-derailed')).not.toBeNull()
    }, 30_000)

    it("does not run a step's script on another page after a remount that came before the script ended", async () => {
        const at = (hash: string) => `${window.location.origin}${window.location.pathname}${hash}`
        window.location.hash = '#/before'
        // The marker as a step's entry script leaves it before it ends: where the step began, and no place yet.
        window.sessionStorage.setItem(
            'app-simulator-tour',
            JSON.stringify({
                tourId: 'light',
                idx: 1,
                misses: [],
                pageLoad: 'a-later-load',
                entries: { '0': at('#/before'), '1': at('#/a') },
                ran: { idx: 1, done: 0, at: at('#/a') },
            }),
        )
        vi.mocked(driver.runScript).mockClear()
        await mount()
        await until(() => step() === '2')
        await act(() => sleep(600))
        expect(scriptsRun()).toEqual([])
        expect(byTestId('tour-derailed')).not.toBeNull()
    }, 30_000)

    it("lets the app's own traverse pass when it lands a moment after the tour moved the page", async () => {
        const { back } = installNavigation()
        const mounted = await mount()
        await start(mounted, 'light')
        await until(() => window.location.hash === '#/a' && !driver.isDriving())
        // The app's "back" control, which the step's last click pressed, lands a render after the script ended.
        expect(back(true, false)).toBe(false)
        expect(byTestId('tour-guard')).toBeNull()
        // Long after, nothing of the tour moving the page: the same traverse is held as the viewer's.
        await act(() => sleep(900))
        expect(back(true, false)).toBe(true)
    }, 30_000)

    /** The marker a step's entry script leaves before it ends, on another page load: where steps began, no place yet. */
    function midScriptMarker() {
        const at = (hash: string) => `${window.location.origin}${window.location.pathname}${hash}`
        window.sessionStorage.setItem(
            'app-simulator-tour',
            JSON.stringify({
                tourId: 'light',
                idx: 1,
                misses: [],
                pageLoad: 'a-later-load',
                entries: { '0': at('#/home'), '1': at('#/a') },
                ran: { idx: 1, done: 0, at: at('#/a') },
            }),
        )
    }

    it("comes up derailed on a page the browser's Back loaded mid-script, wherever that page is", async () => {
        // The page the previous step's script ended on: no step began there.
        window.location.hash = '#/a-list'
        midScriptMarker()
        Object.defineProperty(window, 'navigation', {
            value: {
                addEventListener: () => undefined,
                removeEventListener: () => undefined,
                activation: { navigationType: 'traverse' },
            },
            configurable: true,
            writable: true,
        })
        cleanups.push(() => {
            delete (window as { navigation?: unknown }).navigation
        })
        vi.mocked(driver.runScript).mockClear()
        await mount()
        await until(() => step() === '2')
        await act(() => sleep(600))
        expect(scriptsRun()).toEqual([])
        expect(byTestId('tour-derailed')).not.toBeNull()
    }, 30_000)

    it('runs the script from the top on a page that moved for another reason (a reload elsewhere, #567)', async () => {
        window.location.hash = '#/a-list'
        midScriptMarker()
        Object.defineProperty(window, 'navigation', {
            value: {
                addEventListener: () => undefined,
                removeEventListener: () => undefined,
                activation: { navigationType: 'reload' },
            },
            configurable: true,
            writable: true,
        })
        cleanups.push(() => {
            delete (window as { navigation?: unknown }).navigation
        })
        vi.mocked(driver.runScript).mockClear()
        await mount()
        await until(() => step() === '2' && scriptsRun().length > 0)
        expect(step()).toBe('2')
        expect(scriptsRun().length).toBeGreaterThan(0)
        expect(byTestId('tour-derailed')).toBeNull()
    }, 30_000)

    it('comes up derailed on a page brought back from the cache mid-script, wherever that page is', async () => {
        // A host whose world survives a reload, as a server's does: the other page load's marker is still this world's.
        const mounted = await mount({ worldSurvivesReload: true })
        await start(mounted, 'light')
        await until(() => window.location.hash === '#/a' && !driver.isDriving())
        // Step 2's script had begun elsewhere and not ended, as the tour left it on the pages after this one.
        window.location.hash = '#/a-list'
        midScriptMarker()
        vi.mocked(driver.runScript).mockClear()
        await act(async () => {
            window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
        })
        await until(() => step() === '2')
        await act(() => sleep(600))
        expect(scriptsRun()).toEqual([])
        expect(byTestId('tour-derailed')).not.toBeNull()
    }, 30_000)

    it("resumes as before when the cache brings back the very page the step's script began on", async () => {
        const mounted = await mount({ worldSurvivesReload: true })
        await start(mounted, 'light')
        await until(() => window.location.hash === '#/a' && !driver.isDriving())
        // Step 2 began here, on #/a, and its script had not ended: back on that page, it runs from the top here.
        midScriptMarker()
        vi.mocked(driver.runScript).mockClear()
        await act(async () => {
            window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
        })
        await until(() => step() === '2' && scriptsRun().length > 0)
        expect(step()).toBe('2')
        expect(scriptsRun().length).toBeGreaterThan(0)
        expect(byTestId('tour-derailed')).toBeNull()
    }, 30_000)

    it("finishes a replay whose build reloaded onto the first step's page, rather than derail it", async () => {
        const at = (hash: string) => `${window.location.origin}${window.location.pathname}${hash}`
        // A replay to step 2 that has got there, its last page load on the page where step 1 began (a start world's page).
        window.location.hash = '#/home'
        window.sessionStorage.setItem(
            'app-simulator-tour',
            JSON.stringify({
                tourId: 'light',
                idx: 1,
                misses: [],
                pageLoad: 'a-later-load',
                entries: { '0': at('#/home'), '1': at('#/a') },
                replay: { to: 1 },
            }),
        )
        vi.mocked(driver.runScript).mockClear()
        await mount({ worldSurvivesReload: true })
        await until(() => step() === '2' && scriptsRun().length > 0)
        expect(step()).toBe('2')
        expect(scriptsRun().length).toBeGreaterThan(0)
        expect(byTestId('tour-derailed')).toBeNull()
    }, 30_000)
})
