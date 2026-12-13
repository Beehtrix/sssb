import { MantineProvider } from '@mantine/core'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { OutsideFrame } from './outside-frame'
import type { OutsideView } from './tour-stage'

/**
 * The outside-the-app frame (safeinsights/sssb#633): a dashed, striped border, a badge, the place and what plays it, all
 * from the card view's resolved strings and the `outside-*` theme tokens; and no frame at all for a null view.
 */

const VIEW: OutsideView = { badge: 'Outside the app', place: 'Email', playedBy: "Played by the demo's Simulator" }
const INSIDE = 'What the card shows'
const byTestId = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)

let root: Root | null = null
async function render(outside: OutsideView | null) {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(
            <MantineProvider>
                <OutsideFrame outside={outside}>
                    <p data-testid="inside">{INSIDE}</p>
                </OutsideFrame>
            </MantineProvider>,
        )
    })
}

afterEach(async () => {
    await act(async () => root?.unmount())
    root = null
    document.body.replaceChildren()
})

describe('OutsideFrame', () => {
    it('shows the badge, the place and the played-by line around what the card shows', async () => {
        await render(VIEW)
        const frame = byTestId('tour-outside-frame')!
        expect(byTestId('tour-outside-badge')?.textContent).toBe('Outside the app')
        expect(byTestId('tour-outside-place')?.textContent).toBe('Email')
        expect(byTestId('tour-outside-played-by')?.textContent).toBe("Played by the demo's Simulator")
        expect(frame.contains(byTestId('inside'))).toBe(true)
    })

    it('names the frame for a reader by what it says', async () => {
        await render(VIEW)
        const frame = byTestId('tour-outside-frame')!
        expect(frame.getAttribute('role')).toBe('group')
        const label = document.getElementById(frame.getAttribute('aria-labelledby') ?? '')
        expect(label?.textContent).toBe("Outside the appEmailPlayed by the demo's Simulator")
    })

    it('is dashed and striped, and draws every colour from a theme token', async () => {
        await render(VIEW)
        const frame = byTestId('tour-outside-frame')!
        expect(frame.style.borderStyle).toBe('dashed')
        expect(frame.style.borderColor).toBe('var(--sssb-tour-outside-border, #9775fa)')
        // The stripes (a repeating gradient over the `outside-stripe` token) are a value this DOM cannot parse: the static
        // walkthrough (tour-cards.spec.ts) reads them back from a browser.
        const badge = byTestId('tour-outside-badge')!
        expect(badge.style.background).toContain('var(--sssb-tour-outside-badge-bg, #7048e8)')
        expect(badge.style.color).toBe('var(--sssb-tour-outside-badge-fg, #ffffff)')
    })

    it('leaves what the card shows as it is when there is no frame', async () => {
        await render(null)
        expect(byTestId('tour-outside-frame')).toBeNull()
        expect(byTestId('tour-outside-badge')).toBeNull()
        expect(byTestId('inside')?.textContent).toBe('What the card shows')
    })
})
