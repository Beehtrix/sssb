import { MantineProvider } from '@mantine/core'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { OUTSIDE_FRAME_BG, OutsideBadge, OutsideHeading } from './outside-frame'
import type { OutsideView } from './tour-stage'

/**
 * The outside frame's parts (safeinsights/sssb#633, #677): its badge, which is the frame's label, on a solid ground from
 * the `outside-badge-*` tokens; the place as the panel's heading with what plays it under it; and the frame's background,
 * `outside-frame-bg`. How `TourDialog` puts them in the card is tour-stage.test.tsx's.
 */

const VIEW: OutsideView = { badge: 'Outside the app', place: 'Email', playedBy: "Played by the demo's Simulator" }
const byTestId = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)

let root: Root | null = null
async function render() {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(
            <MantineProvider>
                <OutsideBadge outside={VIEW} id="label" />
                <OutsideHeading outside={VIEW} id="heading" place={VIEW.place} />
            </MantineProvider>,
        )
    })
}

afterEach(async () => {
    await act(async () => root?.unmount())
    root = null
    document.body.replaceChildren()
})

describe('the outside frame', () => {
    it('labels the frame with its badge, on a solid ground from the badge tokens', async () => {
        await render()
        const badge = byTestId('tour-outside-badge')!
        expect(badge.id).toBe('label')
        expect(badge.textContent).toBe('Outside the app')
        expect(badge.style.background).toContain('var(--sssb-tour-outside-badge-bg, #7048e8)')
        expect(badge.style.color).toBe('var(--sssb-tour-outside-badge-fg, #ffffff)')
        // One line in the frame's edge, cut with an ellipsis, however long an app's own wording is.
        expect(badge.style.whiteSpace).toBe('nowrap')
        expect(badge.style.textOverflow).toBe('ellipsis')
        expect(badge.style.maxWidth).toBe('100%')
    })

    it('heads the panel with the place, which names the dialog, and what plays it under it', async () => {
        await render()
        expect(byTestId('tour-outside-place')!.id).toBe('heading')
        expect(byTestId('tour-outside-place')!.textContent).toBe('Email')
        expect(byTestId('tour-outside-played-by')!.textContent).toBe("Played by the demo's Simulator")
    })

    it('is striped by one token, a CSS background', () => {
        expect(OUTSIDE_FRAME_BG).toBe(
            'var(--sssb-tour-outside-frame-bg, repeating-linear-gradient(135deg, #9775fa 0 10px, #b197fc 10px 20px))',
        )
    })
})
