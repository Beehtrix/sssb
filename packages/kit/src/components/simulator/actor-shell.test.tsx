import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import { setTourHold } from './actor-log-bus'
import { ActorShell } from './actor-shell'

/**
 * A running tour holds an actor it will show at work until its card is up (safeinsights/sssb#624): the shell skips its
 * autonomous ticks while it is held, says so, and ticks as soon as it is let go rather than at its next interval.
 */

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const unmounts: Array<() => void> = []

afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    setTourHold([])
})

async function mount(tick: () => Promise<void>, intervalMs: number, held?: () => Promise<boolean>) {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider>
                    <ActorShell
                        actor="fixture-tug"
                        tick={tick}
                        startPaused={false}
                        intervalMs={intervalMs}
                        inline
                        {...(held ? { held } : {})}
                    />
                </MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => {
        root.unmount()
        container.remove()
    })
}

const state = () => document.querySelector('[data-testid="actor-status"]')?.getAttribute('data-state')

describe('ActorShell, held by a tour', () => {
    it('skips its ticks while the tour holds it, and ticks at once when it is let go', async () => {
        setTourHold(['fixture-tug'])
        const tick = vi.fn(async () => undefined)
        await mount(tick, 1_000)
        // A whole interval and more: the tick was due, and the hold skipped it.
        await act(() => sleep(1_200))
        expect(tick).not.toHaveBeenCalled()
        expect(state()).toBe('held')
        // Let go: well before the next interval is due.
        await act(async () => {
            setTourHold([])
        })
        await act(() => sleep(150))
        expect(tick).toHaveBeenCalledTimes(1)
    })

    it('does not start a second tick on release while one is asking the world', async () => {
        setTourHold(['fixture-tug'])
        const tick = vi.fn(async () => undefined)
        // The world's answer takes a while, as a server host's request does.
        await mount(tick, 1_000, () => sleep(300).then(() => false))
        // The chain's tick starts at 1,000 ms and asks the world; let go while it waits.
        await act(() => sleep(1_100))
        await act(async () => {
            setTourHold([])
        })
        await act(() => sleep(600))
        expect(tick).toHaveBeenCalledTimes(1)
    })

    it('ticks as usual for an actor the tour does not hold', async () => {
        setTourHold(['fixture-other'])
        const tick = vi.fn(async () => undefined)
        await mount(tick, 100)
        await act(() => sleep(350))
        expect(tick).toHaveBeenCalled()
    })
})

/** Mounts a shell with the props a test gives, and answers a way to render it again with others. */
async function mountWith(
    props: Partial<ComponentProps<typeof ActorShell>> & Pick<ComponentProps<typeof ActorShell>, 'tick'>,
) {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const render = (next: typeof props) =>
        act(async () => {
            root.render(
                <NextIntlClientProvider locale="en" messages={enFramework}>
                    <MantineProvider>
                        <ActorShell actor="fixture-tug" intervalMs={100} inline {...next} />
                    </MantineProvider>
                </NextIntlClientProvider>,
            )
        })
    await render(props)
    unmounts.push(() => {
        root.unmount()
        container.remove()
    })
    const press = (testId: string) =>
        act(async () => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!.click())
    return { render, press }
}

describe('ActorShell, a tick told how it came', () => {
    it("is told manual for a Step, and not for the loop's own", async () => {
        const told: boolean[] = []
        const tick = vi.fn(async (_log: unknown, context: { manual: boolean }) => void told.push(context.manual))
        const { press } = await mountWith({ tick, startPaused: false })
        await act(() => sleep(250))
        expect(told.length).toBeGreaterThan(0)
        expect(told.every((manual) => !manual)).toBe(true)
        await press('actor-toggle')
        told.length = 0
        await press('actor-step')
        await act(() => sleep(20))
        expect(told).toEqual([true])
    })
})

describe("ActorShell, the app's pause", () => {
    it('follows paused as the app sets it, says Paused, and asks the app on Pause and Resume', async () => {
        const tick = vi.fn(async () => undefined)
        const asked: boolean[] = []
        const onPausedChange = (next: boolean) => void asked.push(next)
        const { render, press } = await mountWith({ tick, paused: true, onPausedChange })
        await act(() => sleep(250))
        expect(tick).not.toHaveBeenCalled()
        expect(state()).toBe('paused')

        // Resume asks; the app has not let go yet, so the shell stays paused.
        await press('actor-toggle')
        expect(asked).toEqual([false])
        await act(() => sleep(250))
        expect(tick).not.toHaveBeenCalled()

        // The app lets go: the loop runs.
        await render({ tick, paused: false, onPausedChange })
        await act(() => sleep(250))
        expect(tick).toHaveBeenCalled()
        expect(state()).not.toBe('paused')

        // The app pauses every shell at once: the loop stops, and Step works, as under the shell's own pause.
        await render({ tick, paused: true, onPausedChange })
        const before = tick.mock.calls.length
        await act(() => sleep(250))
        expect(tick.mock.calls.length).toBe(before)
        expect(state()).toBe('paused')
        await press('actor-step')
        await act(() => sleep(20))
        expect(tick.mock.calls.length).toBe(before + 1)
    })

    it("tells the app of the shell's own pause, without the app holding it", async () => {
        const asked: boolean[] = []
        const { press } = await mountWith({
            tick: async () => undefined,
            startPaused: false,
            onPausedChange: (next) => void asked.push(next),
        })
        await press('actor-toggle')
        expect(state()).toBe('paused')
        expect(asked).toEqual([true])
    })
})

describe('ActorShell, paused while the world answers', () => {
    // A server host's `held` is a request: the loop's tick may be waiting on it when the pause comes.
    const slowHeld = () => sleep(200).then(() => false)

    it('runs no loop tick after the app pauses it, while its held() was still answering', async () => {
        const told: boolean[] = []
        const tick = vi.fn(async (_log: unknown, context: { manual: boolean }) => void told.push(context.manual))
        const { render } = await mountWith({ tick, paused: false, held: slowHeld })
        // The timer fired at 100 ms; held() answers at about 300.
        await act(() => sleep(150))
        await render({ tick, paused: true, held: slowHeld })
        await act(() => sleep(400))
        expect(told).toEqual([])
    })

    it('runs only the Step pressed in that window', async () => {
        const told: boolean[] = []
        const tick = vi.fn(async (_log: unknown, context: { manual: boolean }) => void told.push(context.manual))
        const { render, press } = await mountWith({ tick, paused: false, held: slowHeld })
        await act(() => sleep(150))
        await render({ tick, paused: true, held: slowHeld })
        await press('actor-step')
        await act(() => sleep(400))
        expect(told).toEqual([true])
    })
})

describe('ActorShell, an app that stops holding the pause', () => {
    it('runs as it shows, and its Pause pauses', async () => {
        const tick = vi.fn(async () => undefined)
        const asked: boolean[] = []
        const onPausedChange = (next: boolean) => void asked.push(next)
        const { render, press } = await mountWith({ tick, paused: true, onPausedChange })
        // The app leaves the prop out: the shell's own pause, unpaused, holds from here.
        await render({ tick, onPausedChange })
        await act(() => sleep(350))
        expect(state()).not.toBe('paused')
        expect(tick).toHaveBeenCalled()
        await press('actor-toggle')
        expect(asked).toEqual([true])
        expect(state()).toBe('paused')
        const before = tick.mock.calls.length
        await act(() => sleep(300))
        expect(tick.mock.calls.length).toBe(before)
    })
})

describe('ActorShell, presses and resumes that come quickly', () => {
    it('toggles twice for two presses in one task', async () => {
        const asked: boolean[] = []
        await mountWith({ tick: async () => undefined, onPausedChange: (next) => void asked.push(next) })
        const toggle = document.querySelector<HTMLElement>('[data-testid="actor-toggle"]')!
        await act(async () => {
            toggle.click()
            toggle.click()
        })
        expect(asked).toEqual([true, false])
        expect(state()).not.toBe('paused')
    })

    it('runs one loop after a pause and resume while its held() was answering', async () => {
        const tick = vi.fn(async () => undefined)
        // Slower than the interval: a loop ticks once per interval plus answer, about every 350 ms.
        const held = () => sleep(250).then(() => false)
        const { render } = await mountWith({ tick, paused: false, held })
        await act(() => sleep(150))
        await render({ tick, paused: true, held })
        await render({ tick, paused: false, held })
        const before = tick.mock.calls.length
        await act(() => sleep(1_450))
        // One loop: at most 5 in 1,450 ms. Two loops ran about twice that.
        expect(tick.mock.calls.length - before).toBeLessThanOrEqual(5)
    })
})
