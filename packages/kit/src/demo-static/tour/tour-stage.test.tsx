import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import type { ReactNode } from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import { STAGE_Z, TourDialog, type TourDialogProps } from './tour-stage'

/**
 * The card as a frame (safeinsights/sssb#677): a frame round one panel, with a label in its top edge. The frame never
 * scrolls; the panel does, and its actions stick to the panel's foot (safeinsights/sssb#669). The tour's own cards wear
 * the plain frame, "Guided tour"; a card that shows something outside the product wears the outside frame, whose label
 * is the outside badge and whose heading is the place. happy-dom has no layout, so this reads the structure and the
 * styles; where the edges land is `tests/demo-static/tour-cards.spec.ts`'s.
 */

const CONTINUE = 'Continue'
const CONTENT = 'Content'
let root: Root | null = null

async function mount(node: ReactNode) {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider>{node}</MantineProvider>
            </NextIntlClientProvider>,
        )
    })
}

async function render(props: Partial<TourDialogProps> = {}, withActions = false) {
    await mount(
        <TourDialog
            testId="tour-stage-test"
            heading="Heading"
            zIndex={STAGE_Z}
            onEscape={() => {}}
            actions={withActions ? <button type="button">{CONTINUE}</button> : undefined}
            {...props}
        >
            <p data-testid="content">{CONTENT}</p>
        </TourDialog>,
    )
}

const byTestId = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)

afterEach(async () => {
    await act(async () => root?.unmount())
    root = null
    document.body.replaceChildren()
})

describe('TourDialog as a frame (safeinsights/sssb#677)', () => {
    it('is a plain frame round one panel, with "Guided tour" in its top edge', async () => {
        await render()
        const card = byTestId('tour-stage-test')!
        const frame = byTestId('tour-stage-test-frame')!
        const panel = byTestId('tour-stage-test-panel')!
        expect(card.getAttribute('data-frame')).toBe('plain')
        expect(card.contains(frame)).toBe(true)
        expect(frame.contains(panel)).toBe(true)
        expect(panel.contains(byTestId('content'))).toBe(true)
        const label = byTestId('tour-stage-test-frame-label')!
        expect(label.textContent).toBe(enFramework.simulator.tourFrameLabel)
        expect(frame.contains(label)).toBe(true)
        expect(panel.contains(label)).toBe(false)
    })

    it('paints the frame with the frame tokens and the panel with the dialog tokens', async () => {
        await render()
        const frame = byTestId('tour-stage-test-frame')!
        expect(frame.style.background).toContain('var(--sssb-tour-frame-bg')
        expect(byTestId('tour-stage-test-frame-label')!.style.color).toContain('var(--sssb-tour-frame-label-fg')
        const panel = byTestId('tour-stage-test-panel')!
        expect(panel.style.background).toContain('var(--sssb-tour-dialog-bg')
        expect(panel.style.color).toContain('var(--sssb-tour-dialog-fg')
        expect(panel.style.borderColor).toContain('var(--sssb-tour-dialog-border')
    })

    it('never scrolls the frame: the panel scrolls inside it', async () => {
        await render()
        const card = byTestId('tour-stage-test')!
        const frame = byTestId('tour-stage-test-frame')!
        expect(card.style.overflowY).not.toBe('auto')
        expect(frame.style.overflowY).not.toBe('auto')
        expect(byTestId('tour-stage-test-panel')!.style.overflowY).toBe('auto')
    })

    it('leaves a modal its focus ring: the dialog is where the focus rests when its control goes', async () => {
        await render()
        expect(byTestId('tour-stage-test')!.style.outline).toBe('')
    })

    it('is named by its label and its heading together', async () => {
        await render()
        const card = byTestId('tour-stage-test')!
        const names = (card.getAttribute('aria-labelledby') ?? '').split(' ')
        expect(names).toHaveLength(2)
        expect(names.map((id) => document.getElementById(id)?.textContent)).toEqual([
            enFramework.simulator.tourFrameLabel,
            'Heading',
        ])
    })

    it('wears the outside frame when it shows something outside the app: the badge is its label, the place its heading', async () => {
        await render({
            heading: 'Email',
            outside: { badge: 'Outside the app', place: 'Email', playedBy: "Played by the demo's Simulator" },
        })
        const card = byTestId('tour-stage-test')!
        expect(card.getAttribute('data-frame')).toBe('outside')
        const frame = byTestId('tour-outside-frame')!
        expect(frame.style.background).toContain('var(--sssb-tour-outside-frame-bg')
        const badge = byTestId('tour-outside-badge')!
        expect(badge.textContent).toBe('Outside the app')
        expect(badge.style.background).toContain('var(--sssb-tour-outside-badge-bg, #7048e8)')
        expect(badge.style.color).toBe('var(--sssb-tour-outside-badge-fg, #ffffff)')
        // The badge is in the frame's edge, not in the panel; the place and what plays it head the panel.
        const panel = byTestId('tour-stage-test-panel')!
        expect(panel.contains(badge)).toBe(false)
        expect(panel.contains(byTestId('tour-outside-place'))).toBe(true)
        expect(byTestId('tour-outside-place')!.textContent).toBe('Email')
        expect(byTestId('tour-outside-played-by')!.textContent).toBe("Played by the demo's Simulator")
        // Nothing of the card lies outside the frame.
        expect(frame.contains(byTestId('content'))).toBe(true)
        expect(byTestId('tour-stage-test-frame-label')).toBeNull()
        const names = (card.getAttribute('aria-labelledby') ?? '').split(' ')
        expect(names.map((id) => document.getElementById(id)?.textContent)).toEqual(['Outside the app', 'Email'])
    })

    it("puts what goes below the main frame (an actor's job) beside it in the card, not in its panel", async () => {
        await render({ below: <div data-testid="below">{CONTENT}</div> })
        const below = byTestId('below')!
        expect(byTestId('tour-stage-test')!.contains(below)).toBe(true)
        expect(byTestId('tour-stage-test-frame')!.contains(below)).toBe(false)
    })
})

describe("the panel's foot (safeinsights/sssb#669)", () => {
    it("sticks its actions at the panel's edge, taking the panel's padding back", async () => {
        await render({}, true)
        const panel = byTestId('tour-stage-test-panel')!
        expect(panel.style.padding).toBe('16px')
        const actions = byTestId('tour-stage-test-actions')!
        expect(panel.contains(actions)).toBe(true)
        expect(actions.style.position).toBe('sticky')
        // The panel's own padding, named once: stuck at 0 the group would leave the last 16 px of content showing under it.
        expect(actions.style.bottom).toBe('-16px')
        // The padding and the negative margin cancel, so a panel that fits is laid out as if they were not there.
        expect(actions.style.marginTop).toBe('-10px')
        expect(actions.style.marginBottom).toBe('-10px')
        expect(actions.style.paddingTop).toBe('10px')
        expect(actions.style.paddingBottom).toBe('10px')
    })

    it('has no actions group when it has no actions', async () => {
        await render()
        expect(byTestId('tour-stage-test-actions')).toBeNull()
    })

    it('gives the focus back to what held it when it opened, though its own button took it at once', async () => {
        // The viewer's place: a control of the page's, focused when the card was asked for from outside React's events.
        const place = document.createElement('button')
        document.body.append(place)
        place.focus()
        // A button that takes the focus as it mounts, before any effect runs, as the card's focus trap does in a browser.
        const takesFocus = (node: HTMLButtonElement | null) => node?.focus()
        await render({
            actions: (
                <button type="button" ref={takesFocus}>
                    {CONTINUE}
                </button>
            ),
        })
        expect(byTestId('tour-stage-test')!.contains(document.activeElement)).toBe(true)
        await act(async () => root?.unmount())
        root = null
        expect(document.activeElement).toBe(place)
    })
})
