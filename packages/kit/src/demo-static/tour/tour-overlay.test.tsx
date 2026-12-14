import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ReactNode, useEffect, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import { setDriverSpeed } from './pace'
import { CLEARANCE_PROPERTY, Presence, TourOverlay, type TourOverlayProps } from './tour-overlay'

/**
 * What the overlay adds around the cards and the bar (safeinsights/sssb#632, #634): a card fades out kept on screen and
 * inert, and the bar's height is published for an app's own footer while a tour runs.
 */

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const byTestId = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)

let root: Root | null = null

async function render(node: ReactNode) {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    if (!root) {
        const container = document.createElement('div')
        document.body.append(container)
        root = createRoot(container)
    }
    await act(async () => {
        root!.render(
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider>{node}</MantineProvider>
            </NextIntlClientProvider>,
        )
    })
}

afterEach(async () => {
    await act(async () => root?.unmount())
    root = null
    document.body.replaceChildren()
    setDriverSpeed(1)
})

/** A card the way a `TourDialog` is one: a single backdrop element, with the card inside it. */
const Card = ({ label }: { label: string }) => (
    <div data-testid="probe-backdrop">
        <button type="button" data-testid="probe-card">
            {label}
        </button>
    </div>
)

/** A dialog the way `TourDialog` is one: it takes focus when it opens and hands it back where it was when it unmounts. */
function FocusCard({ id }: { id: string }) {
    const ref = useRef<HTMLButtonElement | null>(null)
    useEffect(() => {
        const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
        ref.current?.focus()
        return () => previous?.focus()
    }, [])
    return (
        <div data-testid={`${id}-backdrop`}>
            <div role="dialog">
                <button type="button" ref={ref} data-testid={id} data-autofocus />
            </div>
        </div>
    )
}

describe('Presence', () => {
    it('does not let a dialog that is going take the focus from the one that replaced it', async () => {
        const field = document.createElement('input')
        document.body.append(field)
        field.focus()
        const both = (cast: boolean, card: boolean) => (
            <>
                <Presence value={cast ? true : null}>{() => <FocusCard id="cast" />}</Presence>
                <Presence value={card ? true : null}>{() => <FocusCard id="card" />}</Presence>
            </>
        )
        await render(both(true, false))
        expect(document.activeElement).toBe(byTestId('cast'))
        // The cast goes as the card comes: the card takes focus...
        await render(both(false, true))
        expect(document.activeElement).toBe(byTestId('card'))
        // ...and keeps it when the cast has gone, rather than the field the cast would hand it back to.
        await act(() => sleep(260))
        expect(byTestId('cast')).toBeNull()
        expect(document.activeElement).toBe(byTestId('card'))
    })

    it('keeps a card on screen, inert, while it fades out, then takes it away', async () => {
        await render(<Presence value="one">{(label) => <Card label={label} />}</Presence>)
        expect(byTestId('probe-card')!.textContent).toBe('one')

        await render(<Presence value={null}>{(label: string) => <Card label={label} />}</Presence>)
        // Going: still there, showing what it showed, and out of reach.
        expect(byTestId('probe-card')!.textContent).toBe('one')
        const wrapper = byTestId('probe-backdrop')!.parentElement!
        expect(wrapper.hasAttribute('inert')).toBe(true)
        expect(wrapper.getAttribute('data-leaving')).toBe('true')
        await act(() => sleep(260))
        expect(byTestId('probe-card')).toBeNull()
    })

    it('replaces a card that is going with the next one at once', async () => {
        await render(<Presence value="one">{(label) => <Card label={label} />}</Presence>)
        await render(<Presence value={null}>{(label: string) => <Card label={label} />}</Presence>)
        await render(<Presence value="two">{(label) => <Card label={label} />}</Presence>)
        expect(byTestId('probe-card')!.textContent).toBe('two')
        expect(byTestId('probe-backdrop')!.parentElement!.hasAttribute('inert')).toBe(false)
        await act(() => sleep(260))
        expect(byTestId('probe-card')!.textContent).toBe('two')
    })

    it('gives the focus back to a dialog that returns before it has gone', async () => {
        const one = (on: boolean) => <Presence value={on ? true : null}>{() => <FocusCard id="card" />}</Presence>
        await render(one(true))
        expect(document.activeElement).toBe(byTestId('card'))
        await render(one(false))
        // Inert while it goes: the browser takes the focus out of it.
        ;(document.activeElement as HTMLElement | null)?.blur()
        await render(one(true))
        await act(() => sleep(20))
        expect(document.activeElement).toBe(byTestId('card'))
    })

    it('takes a card away at once where the fade would not be seen (Fast)', async () => {
        setDriverSpeed(0.02)
        await render(<Presence value="one">{(label) => <Card label={label} />}</Presence>)
        await render(<Presence value={null}>{(label: string) => <Card label={label} />}</Presence>)
        expect(byTestId('probe-card')).toBeNull()
    })
})

function overlayProps(overrides: Partial<TourOverlayProps> = {}): TourOverlayProps {
    const none = () => undefined
    return {
        active: true,
        stepIndex: 0,
        total: 2,
        narration: 'narration',
        advancing: false,
        spotlit: false,
        misses: [],
        showProblems: false,
        derailed: false,
        report: null,
        onNext: none,
        canBack: false,
        onBack: none,
        onExit: none,
        onResume: none,
        onDismissReport: none,
        shielded: true,
        onShieldPoint: none,
        guardPrompt: false,
        onGuardContinue: none,
        onGuardLeave: none,
        speed: 'normal',
        onSpeedChange: none,
        cast: null,
        intro: null,
        card: null,
        onStageEscape: none,
        ...overrides,
    }
}

describe('the speed control on the bar (safeinsights/sssb#621)', () => {
    /** A screen `wide` enough for the control, or not: the overlay asks `(min-width: 480px)`. */
    function screen(wide: boolean) {
        const original = window.matchMedia
        window.matchMedia = ((query: string) => ({
            matches: query.includes('min-width') ? wide : false,
            media: query,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
        })) as unknown as typeof window.matchMedia
        return () => {
            window.matchMedia = original
        }
    }

    it('offers Slow, Normal and Fast, Fast under the old switch’s test id, and says which is chosen', async () => {
        const restore = screen(true)
        try {
            const onSpeedChange = vi.fn()
            await render(<TourOverlay {...overlayProps({ speed: 'normal', onSpeedChange })} />)
            expect(byTestId('tour-bar-speed-slow')!.textContent).toBe('Slow')
            expect(byTestId('tour-bar-speed-normal')!.textContent).toBe('Normal')
            expect(byTestId('tour-bar-fast')!.textContent).toBe('Fast')
            const chosen = byTestId('tour-bar-speed')!.querySelector<HTMLInputElement>('input:checked')
            expect(chosen?.value).toBe('normal')
            await act(async () => {
                byTestId('tour-bar-speed')!.querySelector<HTMLInputElement>('input[value="fast"]')!.click()
            })
            expect(onSpeedChange).toHaveBeenCalledWith('fast')
        } finally {
            restore()
        }
    })

    it('leaves it off a phone-sized screen, where Next needs the room', async () => {
        const restore = screen(false)
        try {
            await render(<TourOverlay {...overlayProps()} />)
            expect(byTestId('tour-bar-speed')).toBeNull()
            expect(byTestId('tour-next')).not.toBeNull()
        } finally {
            restore()
        }
    })
})

describe('the overlay', () => {
    it("publishes the bar's height as --sssb-tour-clearance while a tour runs, and takes it away after", async () => {
        const original = HTMLElement.prototype.getBoundingClientRect
        HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
            const height = this.dataset['testid'] === 'tour-bar' ? 76 : 0
            return { top: 0, left: 0, right: 0, bottom: height, width: 0, height, x: 0, y: 0, toJSON: () => ({}) }
        }
        try {
            await render(<TourOverlay {...overlayProps()} />)
            expect(document.documentElement.style.getPropertyValue(CLEARANCE_PROPERTY)).toBe('76px')
            await render(<TourOverlay {...overlayProps({ active: false, shielded: false })} />)
            expect(document.documentElement.style.getPropertyValue(CLEARANCE_PROPERTY)).toBe('')
        } finally {
            HTMLElement.prototype.getBoundingClientRect = original
        }
    })

    it('keeps one light mounted for the whole tour, hidden while nothing is lit', async () => {
        await render(<TourOverlay {...overlayProps()} />)
        const light = byTestId('tour-spotlight')!
        expect(light.style.visibility).toBe('hidden')
        await render(<TourOverlay {...overlayProps({ spotlit: true, stepIndex: 1 })} />)
        await render(<TourOverlay {...overlayProps({ spotlit: false, stepIndex: 1 })} />)
        // The same element across the steps: nothing remounts it, so it can fade and glide from where it was.
        expect(byTestId('tour-spotlight')).toBe(light)
        await render(<TourOverlay {...overlayProps({ active: false, shielded: false })} />)
        expect(byTestId('tour-spotlight')).toBeNull()
    })

    it("fades the guard's prompt out, kept inert, at presentation speed", async () => {
        await render(<TourOverlay {...overlayProps({ guardPrompt: true })} />)
        expect(byTestId('tour-guard')).not.toBeNull()
        await render(<TourOverlay {...overlayProps({ guardPrompt: false })} />)
        expect(byTestId('tour-guard-backdrop')!.parentElement!.hasAttribute('inert')).toBe(true)
        await act(() => sleep(260))
        expect(byTestId('tour-guard')).toBeNull()
    })

    it("names the browser's Back and Forward when they raised the prompt, and the page's clicks otherwise (safeinsights/sssb#665)", async () => {
        const simulator = enFramework.simulator as Record<string, string>
        await render(<TourOverlay {...overlayProps({ guardPrompt: true })} />)
        expect(byTestId('tour-guard-body')!.textContent).toBe(simulator['tourGuardBody'])
        expect(byTestId('tour-guard-body')!.getAttribute('data-reason')).toBe('click')
        await render(<TourOverlay {...overlayProps({ guardPrompt: true, guardReason: 'browser' })} />)
        expect(byTestId('tour-guard-body')!.textContent).toBe(simulator['tourGuardBrowserBody'])
        expect(byTestId('tour-guard-body')!.getAttribute('data-reason')).toBe('browser')
        // The copy points to the bar's own Back and Next, by the words the bar shows.
        expect(simulator['tourGuardBrowserBody']).toContain(simulator['tourBack'])
        expect(simulator['tourGuardBrowserBody']).toContain(simulator['tourNext'])
    })
})
