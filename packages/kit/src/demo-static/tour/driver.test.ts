import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TourAction, TourMiss } from './contracts'
import {
    cancelScript,
    CARD_EXIT_CAP_MS,
    CURSOR_ID,
    CURSOR_RING_ID,
    holdCursorFor,
    nextLook,
    pageAtRest,
    requestFastForward,
    runScript,
    withinDeadline,
} from './driver'
import { setDriverSpeed } from './pace'
import type { StageBridge } from './driver'

/**
 * The driver's reach (safeinsights/sssb#618, #634): every action reveals its target the least it takes, and a target the
 * tour bar covers is a miss, its press never made. happy-dom has no layout, so each element says where it is.
 */

function rectOf(top: number, height = 40, left = 100, width = 200): DOMRect {
    return {
        top,
        bottom: top + height,
        left,
        right: left + width,
        width,
        height,
        x: left,
        y: top,
        toJSON: () => ({}),
    } as DOMRect
}

function placed(where: () => DOMRect, attrs: Record<string, string> = {}, tag = 'button'): HTMLElement {
    const el = document.createElement(tag)
    for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value)
    el.getBoundingClientRect = where
    document.body.append(el)
    return el
}

const viewport = () => window.innerHeight
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function setUp() {
    setDriverSpeed(0.02)
    placed(() => rectOf(viewport() - 76, 76, 0, window.innerWidth), { 'data-testid': 'tour-bar' }, 'aside')
    const cursor = placed(() => rectOf(0, 0, 0, 0), { id: CURSOR_ID }, 'div')
    return { cursor }
}

afterEach(() => {
    document.body.replaceChildren()
    setDriverSpeed(1)
})

describe('the press ring', () => {
    /** Press a button with a ring in the page, and give back the keyframes the ring was animated with. */
    async function pressed(reduce: boolean): Promise<Array<Record<string, unknown>>> {
        const original = window.matchMedia
        window.matchMedia = ((query: string) => ({
            matches: reduce && query.includes('reduce'),
            media: query,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
        })) as unknown as typeof window.matchMedia
        try {
            setUp()
            const ring = placed(() => rectOf(0, 0, 0, 0), { id: CURSOR_RING_ID }, 'div')
            const animate = vi.fn(() => ({ finished: Promise.resolve() }))
            ring.animate = animate as unknown as typeof ring.animate
            placed(() => rectOf(300), { id: 'go' })
            await runScript([['click', '#go']], () => undefined)
            return (animate.mock.calls[0] as unknown as [Array<Record<string, unknown>>])[0]
        } finally {
            window.matchMedia = original
        }
    }

    it('grows as it fades, unless the viewer asked for less motion', async () => {
        const frames = await pressed(false)
        expect(frames.some((frame) => 'transform' in frame)).toBe(true)
    })

    it('only fades, with no scale, when the viewer asked for less motion', async () => {
        const frames = await pressed(true)
        expect(frames.length).toBeGreaterThan(1)
        expect(frames.some((frame) => 'transform' in frame)).toBe(false)
    })
})

describe('the driver and the tour bar', () => {
    it('presses a target in view without scrolling it', async () => {
        setUp()
        const target = placed(() => rectOf(300), { id: 'go' })
        const scroll = vi.fn()
        target.scrollIntoView = scroll
        const clicks = vi.fn()
        target.addEventListener('click', clicks)
        const misses: TourMiss[] = []
        await runScript([['click', '#go']], (miss) => misses.push(miss))
        expect(misses).toEqual([])
        expect(clicks).toHaveBeenCalledTimes(1)
        expect(scroll).not.toHaveBeenCalled()
    })

    it('records a target stuck under the bar as a miss, and never presses it', async () => {
        setUp()
        // A sticky footer's button: no scroll takes it out from under the bar.
        const target = placed(() => rectOf(viewport() - 50), { id: 'foot' })
        target.scrollIntoView = vi.fn()
        const clicks = vi.fn()
        target.addEventListener('click', clicks)
        const misses: TourMiss[] = []
        await runScript([['click', '#foot']], (miss) => misses.push(miss))
        expect(misses).toEqual([{ action: 'click', target: '#foot (under the tour bar)' }])
        expect(clicks).not.toHaveBeenCalled()
    })

    it('records an expect whose element the bar covers as a miss: the viewer cannot see it', async () => {
        setUp()
        const footer = placed(() => rectOf(viewport() - 40), { id: 'footer' }, 'div')
        footer.scrollIntoView = vi.fn()
        const misses: TourMiss[] = []
        await runScript([['expect', '#footer']], (miss) => misses.push(miss))
        expect(misses).toEqual([{ action: 'expect', target: '#footer (under the tour bar)' }])
    })

    it("records a target an app's fixed header or footer covers as that, not as the bar (safeinsights/sssb#667)", async () => {
        setUp()
        const barTop = viewport() - 76
        const header = placed(() => rectOf(0, 64, 0, window.innerWidth), {}, 'header')
        header.style.position = 'fixed'
        const footer = placed(() => rectOf(barTop - 56, 56, 0, window.innerWidth), {}, 'footer')
        footer.style.position = 'fixed'
        const original = document.elementsFromPoint
        document.elementsFromPoint = (_x: number, y: number) =>
            y < 64
                ? [header, document.body]
                : y >= barTop - 56 && y < barTop
                  ? [footer, document.body]
                  : [document.body]
        try {
            const top = placed(() => rectOf(10, 30), { id: 'top' })
            top.scrollIntoView = vi.fn()
            const foot = placed(() => rectOf(barTop - 40, 30), { id: 'foot' })
            foot.scrollIntoView = vi.fn()
            const misses: TourMiss[] = []
            await runScript(
                [
                    ['click', '#top'],
                    ['click', '#foot'],
                ],
                (miss) => misses.push(miss),
            )
            expect(misses).toEqual([
                { action: 'click', target: '#top (under a fixed header)' },
                { action: 'click', target: '#foot (under a fixed footer)' },
            ])
        } finally {
            document.elementsFromPoint = original
        }
        // Each covered target is looked at again 4 times, 400 ms apart in real time, before it is a miss.
    }, 10_000)

    it('looks again at a target the bar covers while the page is still growing, and presses it once it is clear', async () => {
        setUp()
        // A page whose lists are still loading: too short to scroll the target clear at first, long enough a moment later.
        let top = viewport() - 50
        let grown = false
        setTimeout(() => (grown = true), 500)
        const target = placed(() => rectOf(top), { id: 'late' })
        target.scrollIntoView = (() => {
            if (grown) top = 300
        }) as typeof target.scrollIntoView
        const clicks = vi.fn()
        target.addEventListener('click', clicks)
        const misses: TourMiss[] = []
        await runScript([['click', '#late']], (miss) => misses.push(miss))
        expect(misses).toEqual([])
        expect(clicks).toHaveBeenCalledTimes(1)
    })

    it('does not press a target the page moved under the bar after it was revealed', async () => {
        const { cursor } = setUp()
        let top = 300
        const target = placed(() => rectOf(top), { id: 'drift' })
        const clicks = vi.fn()
        target.addEventListener('click', clicks)
        // The cursor lands on it, and then the page shifts it down under the bar before the press.
        new MutationObserver(() => {
            if (cursor.style.opacity === '1') top = viewport() - 30
        }).observe(cursor, { attributes: true })
        const misses: TourMiss[] = []
        await runScript([['click', '#drift']], (miss) => misses.push(miss))
        expect(misses).toEqual([{ action: 'click', target: '#drift (under the tour bar)' }])
        expect(clicks).not.toHaveBeenCalled()
    })

    it("presses the tour bar's own Simulator button, which is in the bar", async () => {
        setUp()
        const bar = document.querySelector('[data-testid="tour-bar"]')!
        const button = document.createElement('button')
        button.setAttribute('data-testid', 'tour-simulator')
        button.getBoundingClientRect = () => rectOf(viewport() - 50, 30, 900, 100)
        button.scrollIntoView = vi.fn()
        bar.append(button)
        const clicks = vi.fn()
        button.addEventListener('click', clicks)
        const misses: TourMiss[] = []
        await runScript([['click', '[data-testid="tour-simulator"]']], (miss) => misses.push(miss))
        expect(misses).toEqual([])
        expect(clicks).toHaveBeenCalledTimes(1)
    })

    it('scrolls a target out of view once, clear of the bar', async () => {
        setUp()
        let top = 1200
        const target = placed(() => rectOf(top), { id: 'far' })
        const scroll = vi.fn((options: ScrollIntoViewOptions) => {
            expect(options.block).toBe('nearest')
            top = 400
        })
        target.scrollIntoView = scroll as unknown as typeof target.scrollIntoView
        const clicks = vi.fn()
        target.addEventListener('click', clicks)
        const misses: TourMiss[] = []
        await runScript(
            [
                ['click', '#far'],
                ['click', '#far'],
            ],
            (miss) => misses.push(miss),
        )
        expect(misses).toEqual([])
        expect(scroll).toHaveBeenCalledTimes(1)
        expect(clicks).toHaveBeenCalledTimes(2)
    })
})

describe('the driver and the Simulator panel', () => {
    it('opens a collapsed panel that keeps its element in the page, hidden, before it picks a tab', async () => {
        setUp()
        // Collapsed, with a kept-mounted tab: the panel is in the page but not shown, and the pill is what opens it.
        const panel = placed(() => rectOf(100, 400, 600, 300), { 'data-testid': 'simulator-panel' }, 'div')
        panel.style.display = 'none'
        const tab = placed(() => rectOf(120, 30, 620, 80), { 'data-testid': 'simulator-tab-mail' })
        panel.append(tab)
        const pill = placed(() => rectOf(300, 40, 600, 120), { 'data-testid': 'simulator-pill' })
        pill.addEventListener('click', () => {
            panel.style.display = 'flex'
        })
        const tabClicks = vi.fn()
        tab.addEventListener('click', tabClicks)
        const misses: TourMiss[] = []
        await runScript([['panel', 'mail']], (miss) => misses.push(miss))
        expect(misses).toEqual([])
        expect(panel.style.display).toBe('flex')
        expect(tabClicks).toHaveBeenCalledTimes(1)
    })
})

/** happy-dom's handle on the test DOM's browser, which Vitest's environment puts on the global object. */
type HappyDomGlobal = { happyDOM: { settings: { navigation: { disableChildPageNavigation: boolean } } } }

describe('the driver and a press that loads another document', () => {
    async function pressLink(attrs: Record<string, string>, prevent = false) {
        setUp()
        const link = placed(() => rectOf(300), { id: 'go', ...attrs }, 'a')
        link.textContent = 'go'
        link.addEventListener('click', (event) => {
            if (prevent) event.preventDefault()
        })
        const after = vi.fn()
        placed(() => rectOf(360), { id: 'after' }).addEventListener('click', after)
        const presses: Array<[number, boolean]> = []
        // The test DOM follows a link the page does not take over: in this page it only changes the address, but a
        // `target="_blank"` one's page it loads in a new one, over the network (http://localhost:3000/elsewhere), which
        // this setting stops. The driver only judges whether this page is left.
        const { navigation } = (globalThis as unknown as HappyDomGlobal).happyDOM.settings
        navigation.disableChildPageNavigation = true
        try {
            await runScript(
                [
                    ['click', '#go'],
                    ['click', '#after'],
                ],
                () => undefined,
                { onPress: (index, navigates) => presses.push([index, navigates]) },
            )
        } finally {
            navigation.disableChildPageNavigation = false
        }
        return { presses, after }
    }

    it('says a link to another document leaves it, and runs nothing after it', async () => {
        const { presses, after } = await pressLink({ href: '/elsewhere' })
        expect(presses).toEqual([[0, true]])
        expect(after).not.toHaveBeenCalled()
    })

    it.each([
        ['a link the app takes over', { href: '/elsewhere' }, true],
        ['a hash route', { href: '#/dashboard' }, false],
        ['a link opened elsewhere', { href: '/elsewhere', target: '_blank' }, false],
        ['a download', { href: '/file.zip', download: '' }, false],
    ])('keeps the page for %s, and goes on', async (_what, attrs, prevent) => {
        const { presses, after } = await pressLink(attrs, prevent)
        expect(presses[0]).toEqual([0, false])
        expect(after).toHaveBeenCalledTimes(1)
    })
})

describe('when a press lands (safeinsights/sssb#672)', () => {
    /**
     * Run one click under fake timers, with a ring in the page. Answers when the ring started, when the press landed
     * (both on the fake clock), and when the script ended.
     */
    async function clicked(
        phase: 'script' | 'advance',
        options?: { lands?: 'early' | 'late' },
        speed = 1,
    ): Promise<{ ringAt: number; pressAt: number; endAt: number; ringDuration: number }> {
        document.body.replaceChildren() // one ring, one target: a test may press more than once
        vi.useFakeTimers()
        try {
            setUp()
            setDriverSpeed(speed)
            const ring = placed(() => rectOf(0, 0, 0, 0), { id: CURSOR_RING_ID }, 'div')
            let ringAt = -1
            let ringDuration = 0
            ring.animate = ((_frames: Keyframe[], timing: KeyframeAnimationOptions) => {
                ringAt = Date.now()
                ringDuration = Number(timing.duration)
                return { finished: Promise.resolve() }
            }) as unknown as typeof ring.animate
            const target = placed(() => rectOf(300), { id: 'go' })
            let pressAt = -1
            target.addEventListener('click', () => (pressAt = Date.now()))
            const action: TourAction = options ? ['click', '#go', options] : ['click', '#go']
            let endAt = -1
            const done = runScript([action], () => undefined, { phase }).then(() => (endAt = Date.now()))
            await vi.advanceTimersByTimeAsync(20_000)
            await done
            return { ringAt, pressAt, endAt, ringDuration }
        } finally {
            vi.useRealTimers()
        }
    }

    it('lands a script click a beat after the ring starts, while the ring still plays', async () => {
        const { ringAt, pressAt, ringDuration } = await clicked('script')
        expect(pressAt - ringAt).toBe(120)
        expect(pressAt - ringAt).toBeLessThan(ringDuration)
    })

    it("keeps an advance click's pause: it lands after the ring and the pause before the click", async () => {
        const { ringAt, pressAt } = await clicked('advance')
        expect(pressAt - ringAt).toBe(380 + 700)
    })

    it.each([
        ['script', 'late', 1_080],
        ['advance', 'early', 120],
    ] as const)('lets `lands` override the %s phase: %s lands %i ms after the ring', async (phase, lands, after) => {
        const { ringAt, pressAt } = await clicked(phase, { lands })
        expect(pressAt - ringAt).toBe(after)
    })

    it('leaves each phase to its own default when `lands` names nothing', async () => {
        const script = await clicked('script', {})
        const advance = await clicked('advance', {})
        expect(script.pressAt - script.ringAt).toBe(120)
        expect(advance.pressAt - advance.ringAt).toBe(1_080)
    })

    it('scales both with the speed: Slow and Fast', async () => {
        const slowEarly = await clicked('script', undefined, 1.6)
        expect(slowEarly.pressAt - slowEarly.ringAt).toBeCloseTo(120 * 1.6, 0)
        const slowLate = await clicked('advance', undefined, 1.6)
        expect(slowLate.pressAt - slowLate.ringAt).toBeCloseTo(1_080 * 1.6, 0)
        const fastEarly = await clicked('script', undefined, 0.02)
        expect(fastEarly.pressAt - fastEarly.ringAt).toBeLessThan(5)
        const fastLate = await clicked('advance', undefined, 0.02)
        expect(fastLate.pressAt - fastLate.ringAt).toBeLessThan(40)
    })

    it('counts the rest after a click from the press, whichever way it landed', async () => {
        const early = await clicked('script')
        expect(early.endAt - early.pressAt).toBe(1_100)
        const late = await clicked('advance')
        expect(late.endAt - late.pressAt).toBe(1_100)
    })

    it("makes the Simulator panel's own presses follow the phase: early in a script, late in an advance", async () => {
        for (const [phase, after] of [
            ['script', 120],
            ['advance', 1_080],
        ] as const) {
            document.body.replaceChildren()
            vi.useFakeTimers()
            try {
                setUp()
                setDriverSpeed(1)
                const ring = placed(() => rectOf(0, 0, 0, 0), { id: CURSOR_RING_ID }, 'div')
                let ringAt = -1
                ring.animate = (() => {
                    if (ringAt < 0) ringAt = Date.now() // the pill's ring, not the tab's after it
                    return { finished: Promise.resolve() }
                }) as unknown as typeof ring.animate
                const panel = placed(() => rectOf(100, 400, 600, 300), { 'data-testid': 'simulator-panel' }, 'div')
                panel.style.display = 'none'
                const tab = placed(() => rectOf(120, 30, 620, 80), { 'data-testid': 'simulator-tab-mail' })
                panel.append(tab)
                const pill = placed(() => rectOf(300, 40, 600, 120), { 'data-testid': 'simulator-pill' })
                let pillAt = -1
                pill.addEventListener('click', () => {
                    pillAt = Date.now()
                    panel.style.display = 'flex'
                })
                const done = runScript([['panel', 'mail']], () => undefined, { phase })
                await vi.advanceTimersByTimeAsync(30_000)
                await done
                expect(pillAt - ringAt).toBe(after)
            } finally {
                vi.useRealTimers()
            }
        }
    })
})

describe('typing (safeinsights/sssb#670)', () => {
    function field(): { input: HTMLInputElement; events: string[] } {
        const input = placed(() => rectOf(300), { id: 'name' }, 'input') as HTMLInputElement
        const events: string[] = []
        input.addEventListener('input', () => events.push(input.value))
        input.addEventListener('change', () => events.push(`change:${input.value}`))
        return { input, events }
    }

    it('sets the whole value at once, with one input event, when the tour replays for Back', async () => {
        setUp()
        setDriverSpeed(0.001)
        const { input, events } = field()
        await runScript([['type', '#name', 'Ada Lovelace']], () => undefined)
        expect(events).toEqual(['Ada Lovelace'])
        expect(input.value).toBe('Ada Lovelace')
    })

    it('types a character at a time, one input event each, at Fast, Normal and Slow', async () => {
        for (const speed of [0.02, 1, 1.6]) {
            vi.useFakeTimers()
            try {
                setUp()
                setDriverSpeed(speed)
                const { input, events } = field()
                const done = runScript([['type', '#name', 'Ada']], () => undefined)
                await vi.advanceTimersByTimeAsync(30_000)
                await done
                expect(events).toEqual(['A', 'Ad', 'Ada'])
                expect(input.value).toBe('Ada')
            } finally {
                vi.useRealTimers()
                document.body.replaceChildren()
            }
        }
    })

    it('ends on the same value and the same last event either way', async () => {
        setUp()
        setDriverSpeed(0.001)
        const replay = field()
        await runScript([['type', '#name', 'Ada']], () => undefined)
        document.body.replaceChildren()
        vi.useFakeTimers()
        try {
            setUp()
            setDriverSpeed(1)
            const normal = field()
            const done = runScript([['type', '#name', 'Ada']], () => undefined)
            await vi.advanceTimersByTimeAsync(30_000)
            await done
            expect(replay.events.at(-1)).toBe(normal.events.at(-1))
            expect(replay.input.value).toBe(normal.input.value)
        } finally {
            vi.useRealTimers()
        }
    })

    it('finishes the rest of a field at once when Next is pressed mid-type', async () => {
        vi.useFakeTimers()
        try {
            setUp()
            setDriverSpeed(1)
            const { input, events } = field()
            const done = runScript([['type', '#name', 'Ada Lovelace']], () => undefined)
            // The script reaches the field, and types a few characters.
            await vi.advanceTimersByTimeAsync(350 + 650 + 40 * 3)
            expect(events.length).toBeGreaterThan(0)
            expect(events.length).toBeLessThan('Ada Lovelace'.length)
            const typed = events.length
            requestFastForward()
            await vi.advanceTimersByTimeAsync(30_000)
            await done
            expect(events.length).toBe(typed + 1)
            expect(input.value).toBe('Ada Lovelace')
            expect(events.at(-1)).toBe('Ada Lovelace')
        } finally {
            vi.useRealTimers()
        }
    })
})

describe('the cursor and a card that is leaving (safeinsights/sssb#674)', () => {
    /** Run one click under fake timers, with the cursor held for `held` ms as the script starts. */
    async function pressedAfterHold(held: number): Promise<number> {
        document.body.replaceChildren()
        vi.useFakeTimers()
        try {
            setUp()
            setDriverSpeed(1)
            const target = placed(() => rectOf(300), { id: 'go' })
            let pressAt = -1
            target.addEventListener('click', () => (pressAt = Date.now()))
            const start = Date.now()
            holdCursorFor(held)
            const done = runScript([['click', '#go']], () => undefined)
            await vi.advanceTimersByTimeAsync(20_000)
            await done
            return pressAt - start
        } finally {
            vi.useRealTimers()
        }
    }

    it('sets off only once the card has gone: the script waits out a hold longer than its own first pause', async () => {
        // Without a hold: the script's first pause (350), the cursor's rest on the target (650), the early press (120).
        expect(await pressedAfterHold(0)).toBe(350 + 650 + 120)
        // A card leaving for 900 ms: the cursor waits for it before it moves, then rests and presses as ever.
        expect(await pressedAfterHold(900)).toBe(900 + 650 + 120)
    })

    it('does not wait on a replay, which shows no card fading', async () => {
        document.body.replaceChildren()
        vi.useFakeTimers()
        try {
            setUp()
            setDriverSpeed(0.001)
            const target = placed(() => rectOf(300), { id: 'go' })
            let pressAt = -1
            target.addEventListener('click', () => (pressAt = Date.now()))
            const start = Date.now()
            holdCursorFor(900)
            const done = runScript([['click', '#go']], () => undefined)
            await vi.advanceTimersByTimeAsync(20_000)
            await done
            expect(pressAt - start).toBeLessThan(50)
        } finally {
            vi.useRealTimers()
        }
    })

    it('waits no longer than its cap, whatever a hold asks', async () => {
        // The script's first pause, then the move's wait, capped, then the rest and the press.
        expect(await pressedAfterHold(60_000)).toBe(350 + CARD_EXIT_CAP_MS + 650 + 120)
    })
})

describe("a replay's looks (safeinsights/sssb#768)", () => {
    /** Which settles first: the look, or a timer of `ms`. */
    async function firstOf(look: Promise<void>, ms: number): Promise<'look' | 'timer'> {
        return Promise.race([look.then(() => 'look' as const), sleep(ms).then(() => 'timer' as const)])
    }

    it('ends a look at the page’s next change during a replay, and waits the poll at a viewer’s speed', async () => {
        setDriverSpeed(0.001)
        const replayed = nextLook()
        document.body.append(document.createElement('div'))
        expect(await firstOf(replayed, 30)).toBe('look')

        setDriverSpeed(0.02)
        const watched = nextLook()
        document.body.append(document.createElement('div'))
        expect(await firstOf(watched, 30)).toBe('timer')
        await watched
    })

    it('waits one task more after a change, so what the app scheduled with it has run', async () => {
        setDriverSpeed(0.001)
        let scheduled = false
        const look = nextLook()
        // The app's render: a change, and work it schedules for later in the same task (an effect, a listener).
        document.body.append(document.createElement('div'))
        setTimeout(() => {
            scheduled = true
        }, 0)
        await look
        expect(scheduled).toBe(true)
    })

    it('ends a look during a replay once the read it waits for settles, and answers a read at once', async () => {
        setDriverSpeed(0.001)
        let answer: (value: string) => void = () => undefined
        const read = new Promise<string>((resolve) => {
            answer = resolve
        })
        const look = nextLook(read)
        answer('done')
        expect(await firstOf(look, 30)).toBe('look')
        // A read that has answered already costs no poll.
        expect(
            await firstOf(
                withinDeadline(Promise.resolve(7)).then(() => undefined),
                30,
            ),
        ).toBe('look')
    })

    it('lets each replay look’s observer go as it ends, by the poll or by its read', async () => {
        setDriverSpeed(0.001)
        const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect')
        try {
            await nextLook()
            expect(disconnect).toHaveBeenCalledTimes(1)
            await nextLook(Promise.resolve())
            document.body.append(document.createElement('div'))
            expect(disconnect).toHaveBeenCalledTimes(2)
        } finally {
            disconnect.mockRestore()
        }
    })
})

describe("a replay's step edges wait for the app's motion (safeinsights/sssb#768)", () => {
    const originalGetAnimations = document.getAnimations

    afterEach(() => {
        document.getAnimations = originalGetAnimations
    })

    /** A running animation on `target` that ends when `end` is called (or never, `endTime` Infinity, a spinner's). */
    function motion(target: Element, endTime = 230) {
        let end: () => void = () => undefined
        const animation = {
            playState: 'running' as AnimationPlayState,
            effect: { target, getComputedTiming: () => ({ endTime }) },
            finished: new Promise<void>((resolve) => {
                end = () => {
                    animation.playState = 'finished'
                    resolve()
                }
            }),
        }
        return { animation: animation as unknown as Animation, end: () => end() }
    }

    it("waits for a dialog's exit to end, and no longer", async () => {
        setDriverSpeed(0.001)
        const dialog = placed(() => rectOf(0), {}, 'div')
        const exit = motion(dialog)
        document.getAnimations = () => [exit.animation].filter((each) => each.playState === 'running')
        let rested = false
        const rest = pageAtRest(2_000).then(() => {
            rested = true
        })
        await sleep(100)
        expect(rested).toBe(false)
        exit.end()
        // Four still looks, a frame apart.
        await sleep(150)
        expect(rested).toBe(true)
        await rest
    })

    it('does not take a page for at rest before a closing dialog has started to move', async () => {
        // A Mantine exit starts its transition two frames after the close: the looks span them.
        setDriverSpeed(0.001)
        const dialog = placed(() => rectOf(0), {}, 'div')
        const exit = motion(dialog)
        let started = false
        document.getAnimations = () => (started ? [exit.animation].filter((each) => each.playState === 'running') : [])
        requestAnimationFrame(() => requestAnimationFrame(() => (started = true)))
        let rested = false
        void pageAtRest(2_000).then(() => {
            rested = true
        })
        await sleep(150)
        expect(started).toBe(true)
        expect(rested).toBe(false)
        exit.end()
        await sleep(150)
        expect(rested).toBe(true)
    })

    it("does not wait for the tour's own motion, one that never ends or has long to run, or past its cap", async () => {
        setDriverSpeed(0.001)
        const ring = placed(() => rectOf(0), { id: CURSOR_ID }, 'div')
        const spinner = placed(() => rectOf(0), {}, 'div')
        document.getAnimations = () => [motion(ring).animation, motion(spinner, Infinity).animation]
        const started = Date.now()
        await pageAtRest(2_000)
        expect(Date.now() - started).toBeLessThan(150)

        // A motion with longer to run than the cap (a progress bar's) is not waited for either.
        const progress = placed(() => rectOf(0), {}, 'div')
        document.getAnimations = () => [motion(progress, 10_000).animation]
        const begun = Date.now()
        await pageAtRest(2_000)
        expect(Date.now() - begun).toBeLessThan(150)

        // One the app starts again and again (each short) is waited for up to the cap.
        const stuck = placed(() => rectOf(0), {}, 'div')
        document.getAnimations = () => [motion(stuck, 200).animation]
        const from = Date.now()
        await pageAtRest(150)
        expect(Date.now() - from).toBeGreaterThanOrEqual(140)
        expect(Date.now() - from).toBeLessThan(400)
    })
})

describe('a script cancelled under it (an engine unmounted, a test torn down)', () => {
    it('reports nothing once cancelled, even when the page throws under it', async () => {
        setUp()
        const misses: TourMiss[] = []
        // An expect polls for a target that never comes (8 s to a miss, `EXPECT_TIMEOUT_MS` in ./driver.ts), so it is polling
        // when the cancel lands.
        const run = runScript([['expect', '#never']], (miss) => misses.push(miss))
        await sleep(60)
        cancelScript()
        // The document as a torn-down environment leaves it: every read throws, as `window` and `document` do then.
        const gone = vi.spyOn(document, 'querySelector').mockImplementation(() => {
            throw new ReferenceError('window is not defined')
        })
        try {
            await run
        } finally {
            gone.mockRestore()
        }
        expect(misses).toEqual([])
    })

    it('reports no throw of an action its cancel came in the middle of', async () => {
        setUp()
        const misses: TourMiss[] = []
        // A stage that is cancelled under the action, then throws, as a page torn down mid-action does.
        const stage = {
            openCast: () => {
                cancelScript()
                throw new ReferenceError('window is not defined')
            },
        } as unknown as StageBridge
        await runScript([['switchTo', 'person-a']], (miss) => misses.push(miss), { phase: 'advance', stage })
        expect(misses).toEqual([])
    })

    it.each([
        ['expect', ['expect', '#never'] as TourAction],
        ['expectText', ['expectText', '#never', 'tide'] as TourAction],
    ])('reads the page no more once cancelled while an %s polls', async (_name, action) => {
        setUp()
        const run = runScript([action], () => undefined)
        await sleep(60)
        const reads = vi.spyOn(document, 'querySelector')
        try {
            cancelScript()
            await run
            expect(reads).not.toHaveBeenCalled()
        } finally {
            reads.mockRestore()
        }
    })

    it('waits for no page at rest on a page torn down under the wait', async () => {
        // A Back's replay waits for the page to come to rest; the environment can go meanwhile.
        vi.stubGlobal('document', undefined)
        try {
            await expect(pageAtRest(50)).resolves.toBeUndefined()
        } finally {
            vi.unstubAllGlobals()
        }
    })

    it('still reports an action that throws while it runs', async () => {
        setUp()
        const misses: TourMiss[] = []
        const gone = vi.spyOn(document, 'querySelector').mockImplementation(() => {
            throw new Error('broken page')
        })
        try {
            await runScript([['expect', '#never']], (miss) => misses.push(miss))
        } finally {
            gone.mockRestore()
        }
        expect(misses).toEqual([{ action: 'expect', target: '#never (broken page)' }])
    })
})
