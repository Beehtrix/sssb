import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ReactNode, useEffect, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import { setDriverSpeed } from './pace'
import {
    CLEARANCE_PROPERTY,
    Presence,
    RING_EDGE_INNER,
    RING_EDGE_OUTER,
    TourOverlay,
    type TourOverlayProps,
} from './tour-overlay'
import { TOUR_TOKEN_DEFAULTS } from './tokens'
import { type CastStageView, DOUBLE_PRESS_MS, type StageCardView, type TourIntroView } from './tour-stage'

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

/**
 * A modal dialog the way `TourDialog` is one outside a stage (the guard's prompt): it takes focus when it opens and hands it
 * back where it was when it unmounts.
 */
function FocusCard({ id }: { id: string }) {
    const ref = useRef<HTMLButtonElement | null>(null)
    useEffect(() => {
        const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
        ref.current?.focus()
        return () => previous?.focus()
    }, [])
    return (
        <div data-testid={`${id}-backdrop`}>
            <div role="dialog" aria-modal="true">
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

describe('a derail on the bar', () => {
    it('puts the focus on "Back to the tour" when a derail took it away, and on Next once recovered', async () => {
        await render(<TourOverlay {...overlayProps()} />)
        act(() => (document.activeElement as HTMLElement | null)?.blur())
        await render(<TourOverlay {...overlayProps({ derailed: true })} />)
        expect(document.activeElement).toBe(byTestId('tour-resume'))
        act(() => (document.activeElement as HTMLElement | null)?.blur())
        await render(<TourOverlay {...overlayProps({ derailed: false })} />)
        expect(document.activeElement).toBe(byTestId('tour-next'))
    })

    it('leaves the focus where it is when the viewer has it somewhere', async () => {
        await render(<TourOverlay {...overlayProps()} />)
        const next = byTestId('tour-next')!
        act(() => next.focus())
        expect(document.activeElement).toBe(next)
        await render(<TourOverlay {...overlayProps({ derailed: true })} />)
        expect(document.activeElement).toBe(next)
    })

    it('says the derail in the live region, as it says a replay', async () => {
        await render(<TourOverlay {...overlayProps({ derailed: true })} />)
        expect(byTestId('tour-announce')!.textContent).toBe(enFramework.simulator.tourDerailedHint)
    })

    it("names the guard prompt's body as what the dialog is about", async () => {
        await render(<TourOverlay {...overlayProps({ guardPrompt: true })} />)
        const dialog = byTestId('tour-guard')!
        const body = byTestId('tour-guard-body')!
        expect(dialog.getAttribute('aria-describedby')).toBe(body.id)
        expect(body.id).not.toBe('')
    })
})

describe("the bar's buttons on a pointer press", () => {
    /** A mousedown on `node` as a pointer makes it: answers whether the default (the focus move) was cancelled. */
    function pressOn(node: Element) {
        const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
        act(() => {
            node.dispatchEvent(event)
        })
        return event.defaultPrevented
    }

    it('take no focus, so a menu a script has open keeps it, and still click', async () => {
        const onNext = vi.fn()
        // The app's menu, open and focused, as the ghost left it a moment before Next is pressed.
        const menu = document.createElement('input')
        document.body.append(menu)
        try {
            await render(<TourOverlay {...overlayProps({ onNext })} />)
            act(() => menu.focus())
            const next = byTestId('tour-next')!
            expect(pressOn(next)).toBe(true)
            await act(async () => next.click())
            expect(onNext).toHaveBeenCalledTimes(1)
            expect(document.activeElement).toBe(menu)
        } finally {
            menu.remove()
        }
    })

    it("leave the bar's own fields to take focus on a press", async () => {
        const original = window.matchMedia
        window.matchMedia = ((query: string) => ({
            matches: query.includes('min-width'),
            media: query,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
        })) as unknown as typeof window.matchMedia
        try {
            await render(<TourOverlay {...overlayProps()} />)
            const field = byTestId('tour-bar-speed')!.querySelector<HTMLInputElement>('input[value="fast"]')!
            expect(pressOn(field)).toBe(false)
        } finally {
            window.matchMedia = original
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

describe('the bar alone moves a tour (safeinsights/sssb#664)', () => {
    const intro: TourIntroView = { title: 'The tour', summary: 'What it is', text: 'Its text', steps: 2, cast: [] }
    const cast: CastStageView = {
        tiles: [{ person: 'person-a', name: 'Ada', email: 'ada@example.test', role: 'Runs the desk', current: false }],
        target: 'person-a',
        heading: 'You start as Ada',
        scene: { reason: 'Ada runs the desk.', waiting: true },
    }
    const job: StageCardView = {
        variant: 'job',
        job: {
            id: 'job-1',
            kind: 'fixture-sweep',
            status: 'running',
            tenantSlug: 'harbor',
            orgSlug: null,
            createdAt: '2026-12-14T00:00:00.000Z',
            timeline: [],
        },
    }
    const actor: StageCardView = { variant: 'actor', title: 'An actor', entries: [], job: null, outside: null }
    /** Every stage card, by the test id of its dialog, with the props that put it up. */
    const stages: Array<[string, Partial<TourOverlayProps>]> = [
        ['tour-intro', { intro, stepIndex: -1 }],
        ['tour-stage-cast', { cast }],
        ['tour-stage-job-card', { card: job }],
        ['tour-stage-actor', { card: actor }],
    ]

    /** A pointer press as a viewer makes it: down at one point, up (the click) at another. */
    function press(node: Element, from = { x: 10, y: 10 }, to = from, detail = 1) {
        act(() => {
            node.dispatchEvent(
                new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: from.x, clientY: from.y }),
            )
            node.dispatchEvent(
                new MouseEvent('click', { bubbles: true, cancelable: true, clientX: to.x, clientY: to.y, detail }),
            )
        })
    }

    /** Past the wait a press on a card makes before it asks, for a second press of a double. */
    const pastDoublePress = () => act(() => sleep(DOUBLE_PRESS_MS + 50))

    function key(node: Element, name: string) {
        act(() => {
            node.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }))
        })
    }

    it.each(stages)('puts no button in %s', async (testId, props) => {
        await render(<TourOverlay {...overlayProps(props)} />)
        const dialog = byTestId(testId)!
        expect(dialog).not.toBeNull()
        expect(dialog.querySelectorAll('button, [role="button"]')).toHaveLength(0)
        expect(byTestId(`${testId}-actions`)).toBeNull()
    })

    it.each(stages)('makes %s no modal: no aria-modal, and the focus goes to the bar’s Next', async (testId, props) => {
        await render(<TourOverlay {...overlayProps(props)} />)
        expect(byTestId(testId)!.hasAttribute('aria-modal')).toBe(false)
        expect(document.activeElement).toBe(byTestId('tour-next'))
    })

    it.each(stages)('asks on a press on %s, and on its backdrop', async (testId, props) => {
        const onStageEscape = vi.fn()
        await render(<TourOverlay {...overlayProps({ ...props, onStageEscape })} />)
        press(byTestId(testId)!)
        await pastDoublePress()
        expect(onStageEscape).toHaveBeenCalledTimes(1)
        // The backdrop holds no text to select: it asks at once.
        press(byTestId(`${testId}-backdrop`)!)
        expect(onStageEscape).toHaveBeenCalledTimes(2)
    })

    it('does not ask on a press that ends a text selection, or on a drag across the card', async () => {
        const onStageEscape = vi.fn()
        await render(<TourOverlay {...overlayProps({ intro, stepIndex: -1, onStageEscape })} />)
        const text = byTestId('tour-intro-text')!
        // A drag: the press went down at one place and came up at another (a selection, a touch scroll).
        press(text, { x: 10, y: 10 }, { x: 80, y: 12 })
        await pastDoublePress()
        expect(onStageEscape).not.toHaveBeenCalled()
        // A double press that selects a word: its first press waits, and the second cancels the ask.
        press(text)
        press(text, undefined, undefined, 2)
        const range = document.createRange()
        range.selectNodeContents(text)
        window.getSelection()!.removeAllRanges()
        window.getSelection()!.addRange(range)
        await pastDoublePress()
        expect(onStageEscape).not.toHaveBeenCalled()
        // A shift-press that ends a selection: the pointer stayed put, and the selection is the press's.
        press(text)
        await pastDoublePress()
        expect(onStageEscape).not.toHaveBeenCalled()
        window.getSelection()!.removeAllRanges()
        press(text)
        await pastDoublePress()
        expect(onStageEscape).toHaveBeenCalledTimes(1)
    })

    it("drops a card press's pending ask once Next, an advance or the prompt has come since", async () => {
        const onStageEscape = vi.fn()
        const props = { card: actor, onStageEscape }
        await render(<TourOverlay {...overlayProps(props)} />)
        // Next pressed while the press waits for a second one.
        press(byTestId('tour-stage-actor')!)
        act(() => byTestId('tour-next')!.click())
        await pastDoublePress()
        // An advance under way (Next from the page's own Enter, which the overlay never sees).
        press(byTestId('tour-stage-actor')!)
        await render(<TourOverlay {...overlayProps({ ...props, advancing: true })} />)
        await pastDoublePress()
        await render(<TourOverlay {...overlayProps(props)} />)
        // The prompt raised another way meanwhile (the browser's Back): its reason stays its own.
        press(byTestId('tour-stage-actor')!)
        await render(<TourOverlay {...overlayProps({ ...props, guardPrompt: true })} />)
        await pastDoublePress()
        expect(onStageEscape).not.toHaveBeenCalled()
    })

    it('asks once for a press on the card and then one on the backdrop', async () => {
        const onStageEscape = vi.fn()
        await render(<TourOverlay {...overlayProps({ card: actor, onStageEscape })} />)
        press(byTestId('tour-stage-actor')!)
        press(byTestId('tour-stage-actor-backdrop')!)
        expect(onStageEscape).toHaveBeenCalledTimes(1)
        await pastDoublePress()
        expect(onStageEscape).toHaveBeenCalledTimes(1)
    })

    it('moves nothing while the prompt is up: neither Next nor Enter on the card', async () => {
        const onNext = vi.fn()
        await render(<TourOverlay {...overlayProps({ card: actor, guardPrompt: true, onNext })} />)
        act(() => byTestId('tour-next')!.click())
        key(byTestId('tour-stage-actor')!, 'Enter')
        expect(onNext).not.toHaveBeenCalled()
    })

    it('puts the focus in a prompt raised again while it fades, not on Next behind it', async () => {
        await render(<TourOverlay {...overlayProps({ card: actor, guardPrompt: true })} />)
        act(() => byTestId('tour-guard-continue')!.focus())
        // Continue: the prompt fades, inert, and the overlay gives Next the focus.
        await render(<TourOverlay {...overlayProps({ card: actor, guardPrompt: false })} />)
        expect(document.activeElement).toBe(byTestId('tour-next'))
        // A second Esc on the bar before the fade is over raises it again: the same dialog, back.
        await render(<TourOverlay {...overlayProps({ card: actor, guardPrompt: true })} />)
        await act(() => sleep(20))
        expect(byTestId('tour-guard')!.contains(document.activeElement)).toBe(true)
    })

    it('ignores a held Esc on the bar: one press, one prompt', async () => {
        const onStageEscape = vi.fn()
        await render(<TourOverlay {...overlayProps({ intro, stepIndex: -1, onStageEscape })} />)
        act(() => {
            byTestId('tour-next')!.dispatchEvent(
                new KeyboardEvent('keydown', { key: 'Escape', repeat: true, bubbles: true, cancelable: true }),
            )
        })
        expect(onStageEscape).not.toHaveBeenCalled()
    })

    it('reclaims the focus after a press that never got its release (a context menu, the window left)', async () => {
        await render(<TourOverlay {...overlayProps({ intro, stepIndex: -1 })} />)
        const next = byTestId('tour-next')!
        act(() => {
            byTestId('tour-intro-text')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
            next.blur()
            byTestId('tour-intro-text')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))
        })
        await act(() => sleep(20))
        expect(document.activeElement).toBe(next)
        act(() => {
            byTestId('tour-intro-text')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
            next.blur()
            window.dispatchEvent(new Event('blur'))
        })
        await act(() => sleep(20))
        expect(document.activeElement).toBe(next)
    })

    it('keeps the guard prompt a modal over a card, and gives the focus back to Next when it closes', async () => {
        await render(<TourOverlay {...overlayProps({ intro, stepIndex: -1 })} />)
        expect(document.activeElement).toBe(byTestId('tour-next'))
        await render(<TourOverlay {...overlayProps({ intro, stepIndex: -1, guardPrompt: true })} />)
        expect(byTestId('tour-guard')!.getAttribute('aria-modal')).toBe('true')
        // happy-dom has no layout, so Mantine's trap finds nothing to focus: take the focus as it does in a browser.
        act(() => byTestId('tour-guard-continue')!.focus())
        await render(<TourOverlay {...overlayProps({ intro, stepIndex: -1, guardPrompt: false })} />)
        await act(() => sleep(260))
        expect(document.activeElement).toBe(byTestId('tour-next'))
    })

    it('gives the focus to Next when the prompt closes, though a press on the card had taken it to the page', async () => {
        await render(<TourOverlay {...overlayProps({ intro, stepIndex: -1 })} />)
        // A press on a card that does not scroll takes the focus to the page (the card is no stop), then asks.
        act(() => (document.activeElement as HTMLElement | null)?.blur())
        await render(<TourOverlay {...overlayProps({ intro, stepIndex: -1, guardPrompt: true })} />)
        act(() => byTestId('tour-guard-continue')!.focus())
        await render(<TourOverlay {...overlayProps({ intro, stepIndex: -1, guardPrompt: false })} />)
        await act(() => sleep(260))
        expect(document.activeElement).toBe(byTestId('tour-next'))
    })

    it('takes the focus back to Next when it falls to the page while a card is up, once the press is over', async () => {
        await render(<TourOverlay {...overlayProps({ intro, stepIndex: -1 })} />)
        const next = byTestId('tour-next')!
        expect(document.activeElement).toBe(next)
        // A drag across the card's text: the press went down (the focus fell to the page), and does not ask.
        act(() => {
            byTestId('tour-intro-text')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
            next.blur()
        })
        await act(() => sleep(20))
        // Not while the pointer is down: the selection the viewer is making is theirs.
        expect(document.activeElement).not.toBe(next)
        act(() => {
            byTestId('tour-intro-text')!.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }))
        })
        await act(() => sleep(20))
        expect(document.activeElement).toBe(next)
        // A script that blurred a field it had focused (the ghost's typing done) leaves the focus on the page too.
        const field = document.createElement('input')
        document.body.append(field)
        act(() => field.focus())
        act(() => field.blur())
        await act(() => sleep(20))
        expect(document.activeElement).toBe(next)
    })

    it('leaves the focus on a control of the bar when a card comes up', async () => {
        await render(<TourOverlay {...overlayProps()} />)
        const exit = byTestId('tour-exit')!
        act(() => exit.focus())
        await render(<TourOverlay {...overlayProps({ card: job })} />)
        expect(document.activeElement).toBe(exit)
    })

    it('gives the focus to Next, not to the card a press had focused, when the prompt over it closes', async () => {
        await render(<TourOverlay {...overlayProps({ card: actor })} />)
        // The actor's log is a scroll region the press focused, then the press asked.
        const log = byTestId('tour-stage-actor-log')!
        act(() => log.focus())
        await render(<TourOverlay {...overlayProps({ card: actor, guardPrompt: true })} />)
        act(() => byTestId('tour-guard-continue')!.focus())
        await render(<TourOverlay {...overlayProps({ card: actor, guardPrompt: false })} />)
        await act(() => sleep(260))
        expect(document.activeElement).toBe(byTestId('tour-next'))
    })

    it("describes Next by the card's heading and its text", async () => {
        await render(<TourOverlay {...overlayProps({ intro, stepIndex: -1 })} />)
        const ids = byTestId('tour-next')!.getAttribute('aria-describedby')!.split(' ')
        expect(ids).toHaveLength(2)
        const [heading, body] = ids.map((id) => document.getElementById(id))
        expect(heading!.textContent).toBe('The tour')
        expect(body!.textContent).toContain('Its text')
        expect(byTestId('tour-intro')!.contains(heading!)).toBe(true)
        // No card, no description.
        await render(<TourOverlay {...overlayProps()} />)
        await act(() => sleep(260))
        expect(byTestId('tour-next')!.hasAttribute('aria-describedby')).toBe(false)
    })

    it('takes Enter on a card as Next, and Esc on the card or on the bar as the prompt', async () => {
        const onNext = vi.fn()
        const onStageEscape = vi.fn()
        await render(<TourOverlay {...overlayProps({ intro, stepIndex: -1, onNext, onStageEscape })} />)
        key(byTestId('tour-intro')!, 'Enter')
        expect(onNext).toHaveBeenCalledTimes(1)
        key(byTestId('tour-intro')!, 'Escape')
        expect(onStageEscape).toHaveBeenCalledTimes(1)
        key(byTestId('tour-next')!, 'Escape')
        expect(onStageEscape).toHaveBeenCalledTimes(2)
        // While an advance runs, Enter moves nothing, as Next itself does not.
        await render(
            <TourOverlay {...overlayProps({ intro, stepIndex: -1, onNext, onStageEscape, advancing: true })} />,
        )
        key(byTestId('tour-intro')!, 'Enter')
        expect(onNext).toHaveBeenCalledTimes(1)
    })

    it('puts the card in the Tab order only when it scrolls', async () => {
        await render(<TourOverlay {...overlayProps({ intro, stepIndex: -1 })} />)
        expect(byTestId('tour-intro-panel')!.getAttribute('tabindex')).not.toBe('0')
        await render(<TourOverlay {...overlayProps()} />)
        await act(() => sleep(260))
        const scrollHeight = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight')
        const clientHeight = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')
        // happy-dom has no layout: a card taller than its box, as a browser would measure it.
        Object.defineProperty(Element.prototype, 'scrollHeight', { configurable: true, get: () => 900 })
        Object.defineProperty(Element.prototype, 'clientHeight', { configurable: true, get: () => 400 })
        try {
            await render(<TourOverlay {...overlayProps({ intro, stepIndex: -1 })} />)
            expect(byTestId('tour-intro-panel')!.getAttribute('tabindex')).toBe('0')
        } finally {
            if (scrollHeight) Object.defineProperty(Element.prototype, 'scrollHeight', scrollHeight)
            if (clientHeight) Object.defineProperty(Element.prototype, 'clientHeight', clientHeight)
        }
    })

    it('says what comes next on the bar, at the width of the longest label, so Back never moves', async () => {
        const labels = ['Start', 'Next', 'Send the request', 'Finish']
        await render(<TourOverlay {...overlayProps({ nextLabel: 'Send the request', nextLabels: labels })} />)
        const next = byTestId('tour-next')!
        expect(next.textContent).toBe('Send the request')
        // The sizer holds every label, out of sight and out of reach: Next is as wide as the widest.
        const sizer = byTestId('tour-next-sizer')!
        for (const label of labels) expect(sizer.textContent).toContain(label)
        expect(sizer.getAttribute('aria-hidden')).toBe('true')
        expect(sizer.querySelectorAll('button')).toHaveLength(0)
        expect(next.parentElement).toBe(sizer.parentElement)
        // Without a label of its own, Next and Finish, as before.
        await render(<TourOverlay {...overlayProps({ stepIndex: 1, total: 2 })} />)
        expect(byTestId('tour-next')!.textContent).toBe('Finish')
    })
})

/** WCAG 2.x relative luminance of an sRGB colour given as `[r, g, b]`, 0 to 255. */
function luminance([r, g, b]: readonly [number, number, number]): number {
    const channel = (value: number) => {
        const c = value / 255
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    }
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

function contrast(a: readonly [number, number, number], b: readonly [number, number, number]): number {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
    return (hi + 0.05) / (lo + 0.05)
}

function rgb(hex: string): [number, number, number] {
    const full = hex.length === 4 ? `#${[...hex.slice(1)].map((c) => c + c).join('')}` : hex
    return [1, 3, 5].map((at) => Number.parseInt(full.slice(at, at + 2), 16)) as [number, number, number]
}

describe('the cursor under reduced motion', () => {
    async function transitionWhen(reduce: boolean): Promise<string> {
        const original = window.matchMedia
        window.matchMedia = ((query: string) => ({
            matches: reduce && query.includes('reduce'),
            media: query,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
        })) as unknown as typeof window.matchMedia
        try {
            await render(<TourOverlay {...overlayProps()} />)
            return document.getElementById('sssb-tour-cursor')!.style.transition
        } finally {
            window.matchMedia = original
        }
    }

    it('glides to a target by default', async () => {
        expect(await transitionWhen(false)).toContain('transform')
    })

    it('jumps to a target, with no transform transition, when the viewer asked for less motion', async () => {
        const transition = await transitionWhen(true)
        expect(transition).not.toContain('transform')
        expect(transition).toContain('opacity')
    })
})

describe('the press ring (safeinsights/sssb#673)', () => {
    const ring = () => document.getElementById('sssb-tour-cursor-ring')!
    const arrow = () => document.querySelector<SVGSVGElement>('#sssb-tour-cursor svg')!

    it('is centred on the point the cursor aims at, which is the origin of the cursor box', async () => {
        await render(<TourOverlay {...overlayProps()} />)
        const style = ring().style
        const size = Number.parseFloat(style.width)
        expect(size).toBeGreaterThan(0)
        expect(Number.parseFloat(style.top)).toBe(-size / 2)
        expect(Number.parseFloat(style.left)).toBe(-size / 2)
    })

    it("puts the arrow's tip on that point, not a few pixels off it", async () => {
        await render(<TourOverlay {...overlayProps()} />)
        const svg = arrow()
        const path = svg.querySelector('path')!.getAttribute('d')!
        // The tip is the path's first point, in the viewBox's units, drawn at the svg's size.
        const [tipX, tipY] = /^M\s*([\d.]+)[\s,]+([\d.]+)/.exec(path)!.slice(1).map(Number) as [number, number]
        const [, , boxW] = svg.getAttribute('viewBox')!.split(' ').map(Number) as [number, number, number]
        const scale = Number(svg.getAttribute('width')) / boxW
        expect(Number.parseFloat(svg.style.left)).toBeCloseTo(-tipX * scale, 1)
        expect(Number.parseFloat(svg.style.top)).toBeCloseTo(-tipY * scale, 1)
    })

    it('has a white outer edge and a dark inner edge around the colour the app set', async () => {
        await render(<TourOverlay {...overlayProps()} />)
        expect(RING_EDGE_OUTER).toBe('#fff')
        // The arrow's own dark.
        expect(RING_EDGE_INNER).toBe('#14232f')
        const arrowFill = arrow().querySelector('path')!.getAttribute('fill')
        expect(arrowFill).toBe(RING_EDGE_INNER)
        expect(arrow().querySelector('path')!.getAttribute('stroke')).toBe(RING_EDGE_OUTER)
    })

    it('shows against any background: one of its two edges has 3 to 1 against it', () => {
        // Over every colour on a 5-step grid of sRGB (and the three the ring most often sits on), white or the dark has
        // at least 3:1 against it (1.4.11's floor for a control's edge), so one edge is always there to be seen.
        const white = rgb(RING_EDGE_OUTER)
        const dark = rgb(RING_EDGE_INNER)
        const levels = [0, 51, 102, 153, 204, 255]
        const grounds: Array<[number, number, number]> = [
            rgb('#ffffff'),
            rgb(TOUR_TOKEN_DEFAULTS.accent),
            rgb('#1a1b1e'),
        ]
        for (const r of levels) for (const g of levels) for (const b of levels) grounds.push([r, g, b])
        for (const ground of grounds) {
            const best = Math.max(contrast(white, ground), contrast(dark, ground))
            expect(best, `behind ${ground.join(',')}`).toBeGreaterThanOrEqual(3)
        }
    })
})

describe('one backdrop, held between cards and coloured by their kind (safeinsights/sssb#674, #678)', () => {
    const intro: TourIntroView = { title: 'The tour', summary: 'What it is', text: 'Its text', steps: 2, cast: [] }
    const cast: CastStageView = {
        tiles: [{ person: 'person-a', name: 'Ada', role: 'Runs the desk', current: false }],
        target: 'person-a',
        heading: 'You start as Ada',
        scene: { reason: 'Ada runs the desk.', waiting: true },
    }
    const actor: StageCardView = { variant: 'actor', title: 'An actor', entries: [], job: null, outside: null }
    const backdrops = () => document.querySelectorAll<HTMLElement>('[data-testid="tour-stage-backdrop"]')
    const backdrop = () => byTestId('tour-stage-backdrop')
    /** Whether the backdrop is on its way out (its `Presence` wrapper says so). */
    const leaving = () => backdrop()?.parentElement?.getAttribute('data-leaving') === 'true'

    it("paints the dim once, under the card: the card's own layer paints nothing", async () => {
        await render(<TourOverlay {...overlayProps({ intro, stepIndex: -1 })} />)
        expect(backdrops()).toHaveLength(1)
        const layer = byTestId('tour-intro-backdrop')!
        expect(layer.style.background).toBe('')
        expect(layer.style.backdropFilter).toBe('')
        expect(backdrop()!.style.backdropFilter).toContain('blur')
        expect(backdrop()!.style.pointerEvents).toBe('none')
    })

    it.each([
        ['the opening page', { intro, stepIndex: -1 }, 'scene'],
        ['a switch scene', { cast }, 'scene'],
        ['a card', { card: actor }, 'card'],
    ] as const)('takes the kind of %s, and its token', async (_what, props, kind) => {
        await render(<TourOverlay {...overlayProps(props)} />)
        expect(backdrop()!.getAttribute('data-kind')).toBe(kind)
        expect(backdrop()!.style.background).toContain(`var(--sssb-tour-${kind}-backdrop`)
    })

    it('holds through the moment between one card and the next, and changes its colour by tween', async () => {
        await render(<TourOverlay {...overlayProps({ intro, stepIndex: -1 })} />)
        const first = backdrop()
        // The opening page goes; the scene it leads to is still to come, and the engine says so.
        await render(<TourOverlay {...overlayProps({ stageHold: 'scene' })} />)
        expect(backdrop()).toBe(first)
        expect(leaving()).toBe(false)
        await render(<TourOverlay {...overlayProps({ cast })} />)
        expect(backdrop()).toBe(first)
        // Then a card of the other kind: the same element, its colour a transition over the card's fade.
        await render(<TourOverlay {...overlayProps({ stageHold: 'card' })} />)
        await render(<TourOverlay {...overlayProps({ card: actor })} />)
        expect(backdrop()).toBe(first)
        expect(backdrop()!.getAttribute('data-kind')).toBe('card')
        expect(backdrop()!.style.transition).toContain('background-color 320ms')
    })

    it('fades out when no card comes next, over the card fade, then goes', async () => {
        await render(<TourOverlay {...overlayProps({ card: actor })} />)
        await render(<TourOverlay {...overlayProps()} />)
        expect(leaving()).toBe(true)
        // The card's fade, 240 ms at Normal: longer than the light's 180.
        await act(() => sleep(200))
        expect(backdrop()).not.toBeNull()
        await act(() => sleep(150))
        expect(backdrop()).toBeNull()
    })

    it("does not hand the prompt's backdrop to a hold: with no card under the prompt, it goes when the prompt does", async () => {
        // A step that opens with a card, entered with no backdrop up; the viewer raises the prompt before the card comes.
        await render(<TourOverlay {...overlayProps({ stageHold: 'card', guardPrompt: true })} />)
        expect(backdrop()!.getAttribute('data-kind')).toBe('dialog')
        await render(<TourOverlay {...overlayProps({ stageHold: 'card' })} />)
        expect(backdrop() === null || leaving()).toBe(true)
    })

    it('never starts on a hold alone: with no card up, nothing dims', async () => {
        await render(<TourOverlay {...overlayProps({ stageHold: 'card' })} />)
        expect(backdrop()).toBeNull()
    })

    it("moves to the prompt's kind under the prompt over a card, so the page is dimmed once, not twice", async () => {
        await render(<TourOverlay {...overlayProps({ card: actor })} />)
        await render(<TourOverlay {...overlayProps({ card: actor, guardPrompt: true })} />)
        expect(backdrops()).toHaveLength(1)
        expect(backdrop()!.getAttribute('data-kind')).toBe('dialog')
        expect(backdrop()!.style.background).toBe('var(--sssb-tour-dialog-backdrop, rgba(16,30,42,0.45))')
        // Over the card and the bar, under the prompt.
        expect(Number(backdrop()!.style.zIndex)).toBe(Number(byTestId('tour-guard-backdrop')!.style.zIndex) - 1)
        expect(byTestId('tour-guard-backdrop')!.style.background).toBe('')
    })

    it('goes at once at Fast, where no fade would be seen', async () => {
        setDriverSpeed(0.02)
        await render(<TourOverlay {...overlayProps({ card: actor })} />)
        await render(<TourOverlay {...overlayProps()} />)
        expect(backdrop()).toBeNull()
    })
})

describe("the bar keeps a keyboard's place", () => {
    const keyDown = (node: Element, init: KeyboardEventInit) => {
        const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
        act(() => void node.dispatchEvent(event))
        return event
    }
    /**
     * A browser takes the focus off a button that becomes disabled; happy-dom neither does that nor blurs a disabled
     * button, so the test lets go of it first, as the browser does, to nowhere.
     */
    const letGo = () => {
        act(() => (document.activeElement as HTMLElement | null)?.blur())
        expect(document.activeElement).toBe(document.body)
    }

    it('gives the focus back to Next after an advance disabled it, on a step with no card', async () => {
        await render(<TourOverlay {...overlayProps()} />)
        act(() => byTestId('tour-next')!.focus())
        letGo()
        await render(<TourOverlay {...overlayProps({ advancing: true })} />)
        await render(<TourOverlay {...overlayProps({ advancing: false, stepIndex: 1 })} />)
        expect(document.activeElement).toBe(byTestId('tour-next'))
    })

    it('gives it back to Back after a replay, so Back can be pressed again', async () => {
        await render(<TourOverlay {...overlayProps({ canBack: true, stepIndex: 2 })} />)
        act(() => byTestId('tour-back')!.focus())
        letGo()
        await render(
            <TourOverlay {...overlayProps({ canBack: true, stepIndex: 2, replaying: true, advancing: true })} />,
        )
        await render(<TourOverlay {...overlayProps({ canBack: true, stepIndex: 1 })} />)
        expect(document.activeElement).toBe(byTestId('tour-back'))
    })

    it("leaves a focus the viewer took to another of the tour's controls alone", async () => {
        const control = document.createElement('div')
        control.setAttribute('data-tour-control', '')
        const inside = document.createElement('button')
        control.append(inside)
        document.body.append(control)
        await render(<TourOverlay {...overlayProps()} />)
        act(() => byTestId('tour-next')!.focus())
        act(() => inside.focus())
        letGo()
        await render(<TourOverlay {...overlayProps({ advancing: true })} />)
        await render(<TourOverlay {...overlayProps({ advancing: false, stepIndex: 1 })} />)
        expect(document.activeElement).toBe(document.body)
    })

    it('takes the focus back from a field the ghost typed in once the step is at rest', async () => {
        const field = document.createElement('input')
        document.body.append(field)
        await render(<TourOverlay {...overlayProps()} />)
        act(() => byTestId('tour-next')!.focus())
        await render(<TourOverlay {...overlayProps({ stepIndex: 1, driving: true })} />)
        // The ghost types in the app, then lets go of it (`releaseAppFocus`).
        act(() => field.focus())
        letGo()
        expect(document.activeElement).toBe(document.body)
        // Not while the step still drives: the ghost may take the focus again for its next field.
        await render(<TourOverlay {...overlayProps({ stepIndex: 1, driving: true, canBack: true })} />)
        expect(document.activeElement).toBe(document.body)
        await render(<TourOverlay {...overlayProps({ stepIndex: 1, driving: false, canBack: true })} />)
        expect(document.activeElement).toBe(byTestId('tour-next'))
    })

    it('gives it back to Back after a replay that ends on a step with a card', async () => {
        const job: StageCardView = {
            variant: 'job',
            job: {
                id: 'job-1',
                kind: 'fixture-sweep',
                status: 'running',
                tenantSlug: 'harbor',
                orgSlug: null,
                createdAt: '2026-12-14T00:00:00.000Z',
                timeline: [],
            },
        }
        await render(<TourOverlay {...overlayProps({ canBack: true, stepIndex: 3 })} />)
        act(() => byTestId('tour-back')!.focus())
        letGo()
        await render(
            <TourOverlay
                {...overlayProps({ canBack: true, stepIndex: 2, replaying: true, advancing: true, card: job })}
            />,
        )
        await render(<TourOverlay {...overlayProps({ canBack: true, stepIndex: 2, card: job })} />)
        expect(document.activeElement).toBe(byTestId('tour-back'))
    })

    it("takes nothing back while a replay's cards come and go: it ends somewhere else", async () => {
        const card: StageCardView = { variant: 'actor', title: 'An actor', entries: [], job: null, outside: null }
        await render(<TourOverlay {...overlayProps({ canBack: true, stepIndex: 3 })} />)
        act(() => byTestId('tour-exit')!.focus())
        letGo()
        await render(<TourOverlay {...overlayProps({ canBack: true, stepIndex: 2, replaying: true, card })} />)
        expect(document.activeElement).toBe(document.body)
    })

    it('lets go of the control the viewer was on when they move into the app while the tour is off its path', async () => {
        const field = document.createElement('input')
        document.body.append(field)
        await render(<TourOverlay {...overlayProps({ derailed: true })} />)
        act(() => byTestId('tour-next')!.focus())
        act(() => field.focus())
        letGo()
        await render(<TourOverlay {...overlayProps({ derailed: true, canBack: true })} />)
        expect(document.activeElement).toBe(document.body)
    })

    it('gives it to Next when the control the viewer was on is still disabled (Back into the first step)', async () => {
        await render(<TourOverlay {...overlayProps({ canBack: true, stepIndex: 1 })} />)
        act(() => byTestId('tour-back')!.focus())
        letGo()
        await render(<TourOverlay {...overlayProps({ canBack: true, stepIndex: 1, replaying: true })} />)
        await render(<TourOverlay {...overlayProps({ canBack: false, stepIndex: 0 })} />)
        expect(document.activeElement).toBe(byTestId('tour-next'))
    })

    it('puts the focus on "Back to the tour" when a derail closes the prompt it was in', async () => {
        await render(<TourOverlay {...overlayProps({ guardPrompt: true })} />)
        act(() => byTestId('tour-guard-leave')!.focus())
        await render(<TourOverlay {...overlayProps({ guardPrompt: false, derailed: true })} />)
        expect(document.activeElement).toBe(byTestId('tour-resume'))
    })

    it("presses nothing on a held Enter's repeats on Next", async () => {
        await render(<TourOverlay {...overlayProps()} />)
        expect(keyDown(byTestId('tour-next')!, { key: 'Enter', repeat: true }).defaultPrevented).toBe(true)
        expect(keyDown(byTestId('tour-next')!, { key: 'Enter' }).defaultPrevented).toBe(false)
    })

    it('asks on Esc on the bar with no card up, as it does on the page', async () => {
        const onStageEscape = vi.fn()
        await render(<TourOverlay {...overlayProps({ onStageEscape })} />)
        keyDown(byTestId('tour-next')!, { key: 'Escape' })
        expect(onStageEscape).toHaveBeenCalledTimes(1)
    })

    it("gives the report's Dismiss the focus when Leave, pressed by keyboard, is fading out with the prompt", async () => {
        await render(<TourOverlay {...overlayProps({ guardPrompt: true })} />)
        act(() => byTestId('tour-guard-leave')!.focus())
        await render(<TourOverlay {...overlayProps({ active: false, report: { steps: 2, misses: [] } })} />)
        expect(document.activeElement).toBe(byTestId('tour-report-dismiss'))
    })
})
