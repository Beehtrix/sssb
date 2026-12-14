import { describe, expect, it } from 'vitest'
import {
    barClearance,
    colorAlpha,
    resolvedTourToken,
    TOUR_TOKEN_DEFAULTS,
    tourToken,
    tourTokenProperty,
} from './tokens'

describe('the tour theme tokens', () => {
    it('reads each as its custom property with the colour the tour has always been', () => {
        expect(tourToken('bar-bg')).toBe('var(--sssb-tour-bar-bg, #1a1b1e)')
        expect(tourToken('halo')).toBe('var(--sssb-tour-halo, rgb(252,196,25))')
        for (const name of Object.keys(TOUR_TOKEN_DEFAULTS) as Array<keyof typeof TOUR_TOKEN_DEFAULTS>) {
            expect(tourTokenProperty(name)).toBe(`--sssb-tour-${name}`)
            if (name === 'scene-backdrop' || name === 'card-backdrop') continue
            expect(tourToken(name)).toBe(`var(--sssb-tour-${name}, ${TOUR_TOKEN_DEFAULTS[name]})`)
        }
    })

    it('has a token for the bar, its height, the scrim, the halo, the ring, the dialogs, the frames of the cards, the outside frame and the status colours', () => {
        expect(Object.keys(TOUR_TOKEN_DEFAULTS).sort()).toEqual(
            [
                'accent',
                'banner-bg',
                'banner-fg',
                'bar-bg',
                'bar-border',
                'bar-fg',
                'bar-height',
                'bar-muted',
                'card-backdrop',
                'cursor-ring',
                'dialog-backdrop',
                'dialog-bg',
                'dialog-border',
                'dialog-fg',
                'dialog-muted',
                'frame-bg',
                'frame-label-fg',
                'halo',
                'outside-badge-bg',
                'outside-badge-fg',
                'outside-frame-bg',
                'scene-backdrop',
                'scrim',
                'status-bad',
                'status-ok',
                'status-warn',
                'tile-bg',
            ].sort(),
        )
    })

    it("reads a scene's and a card's backdrop from their own token, then dialog-backdrop, then the kit's own (safeinsights/sssb#678)", () => {
        // An app that set only `dialog-backdrop` sees it on every kind, as before; one that set nothing gets the kit's
        // two defaults, the scene darker than the card.
        expect(tourToken('scene-backdrop')).toBe(
            'var(--sssb-tour-scene-backdrop, var(--sssb-tour-dialog-backdrop, rgba(16,30,42,0.62)))',
        )
        expect(tourToken('card-backdrop')).toBe(
            'var(--sssb-tour-card-backdrop, var(--sssb-tour-dialog-backdrop, rgba(16,30,42,0.45)))',
        )
        expect(tourToken('dialog-backdrop')).toBe('var(--sssb-tour-dialog-backdrop, rgba(16,30,42,0.45))')
    })

    it('resolves a token the way the element has it, for what cannot hold a var()', () => {
        const element = document.createElement('div')
        document.body.append(element)
        expect(resolvedTourToken('halo', element)).toBe('rgb(252,196,25)')
        element.style.setProperty('--sssb-tour-halo', ' #ff0000 ')
        expect(resolvedTourToken('halo', element)).toBe('#ff0000')
        element.remove()
    })

    it('makes a colour a share of itself, and the page clearance from the bar as measured, else its height token', () => {
        expect(colorAlpha('#fcc419', 18)).toBe('color-mix(in srgb, #fcc419 18%, transparent)')
        expect(barClearance()).toBe('calc(var(--sssb-tour-clearance, var(--sssb-tour-bar-height, 76px)) + 24px)')
    })
})
