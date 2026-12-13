import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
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
    for (const unmount of unmounts.splice(0)) unmount()
    setTourHold([])
})

async function mount(tick: () => Promise<void>, intervalMs: number) {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider>
                    <ActorShell actor="fixture-actor" tick={tick} startPaused={false} intervalMs={intervalMs} inline />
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
        setTourHold(['fixture-actor'])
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

    it('ticks as usual for an actor the tour does not hold', async () => {
        setTourHold(['fixture-other'])
        const tick = vi.fn(async () => undefined)
        await mount(tick, 100)
        await act(() => sleep(350))
        expect(tick).toHaveBeenCalled()
    })
})
