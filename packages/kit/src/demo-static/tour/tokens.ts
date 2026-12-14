/**
 * The tour's THEME TOKENS: the colours, the frames' backgrounds and the one size an app may restyle the tour chrome with
 * (safeinsights/sssb#625).
 *
 * Each is a CSS custom property, `--sssb-tour-<name>`, read as `var(--sssb-tour-<name>, <default>)`, so SSSB still ships
 * no global CSS: an app sets the properties it wants in its own stylesheet, on `:root` (the page's bottom padding reads
 * `bar-height` on `body`, and the halo reads its colour from the spotlit element, so a property set below those does not
 * reach them), without `!important`, and a property it leaves unset takes its default below. The colours of the bar, the
 * report, the scrim, the halo, the cursor's ring, the dialogs and the stage's cards, and the frames the cards wear, come
 * through here. What stays
 * literal: the shadows, the cursor arrow's own fill and stroke, the ring's two edges (a white outer edge and, inside it,
 * the arrow's dark: one of them has at least 4 to 1 against any ground, which the one `cursor-ring` colour cannot promise
 * on a button of its own colour), and the white page an email's body is drawn on.
 *
 * The status group: `status-warn` (the derail hint), `status-bad` (a miss) and `status-ok` (a clean run), set with the
 * bar's colours, since they are drawn on it. The bar group: `bar-bg`, `bar-fg`, `bar-muted` and `bar-border`, and
 * `bar-height`, which is the bar's whole height on a wide screen (the least on a narrow one,
 * see ./tour-overlay.tsx) and, until the bar's measured height is published, the room the page keeps clear under it. The page group: `scrim` (the dim over the app
 * behind a spotlight), `halo` (the ring on the spotlit target) and `cursor-ring` (the click's ring). The dialog group,
 * for the guard's prompt and every stage card: `dialog-bg`, `dialog-fg`, `dialog-muted`, `dialog-border`,
 * `dialog-backdrop` (the dim and blur behind the guard's prompt, and what the next two fall back to), `scene-backdrop`
 * (behind the opening page and a switch scene) and `card-backdrop` (behind the email, job and actor cards): one
 * backdrop is held between cards and takes the kind of the one on top (safeinsights/sssb#674, #678), `tile-bg` (the cast switcher's tiles), `accent` (the pick's edge in a
 * switch scene, and the "Now" on the current person's tile) and `banner-bg` with `banner-fg` (the simulated-email banner). Every card is a frame round
 * one panel (safeinsights/sssb#677): `dialog-bg`, `dialog-fg` and `dialog-border` are the PANEL's, and the frame group is
 * the frame's: `frame-bg` (the tour's own plain frame, a CSS `background`, so an image or a gradient is one value) and
 * `frame-label-fg` (the label in its top edge, "Guided tour"). The outside group, for the frame a card that shows
 * something outside the product wears instead (./outside-frame.tsx, safeinsights/sssb#633): `outside-frame-bg` (that
 * frame's `background`, stripes by default) and `outside-badge-bg` with `outside-badge-fg` (the "Outside the app" badge,
 * its label, on a solid ground so the stripes never run behind its words).
 */

/**
 * What each token is when the app sets none. A colour is any CSS colour; `bar-height` is a length; `frame-bg` and
 * `outside-frame-bg` are CSS backgrounds (a colour, a gradient or an image).
 */
export const TOUR_TOKEN_DEFAULTS = {
    'bar-bg': '#1a1b1e',
    'bar-fg': '#f8f9fa',
    'bar-muted': '#909296',
    'bar-border': '#373a40',
    'bar-height': '76px',
    scrim: 'rgba(16,30,42,0.66)',
    halo: 'rgb(252,196,25)',
    'cursor-ring': '#fcc419',
    'dialog-bg': '#1a1b1e',
    'dialog-fg': '#f8f9fa',
    'dialog-muted': '#adb5bd',
    'dialog-border': '#373a40',
    'dialog-backdrop': 'rgba(16,30,42,0.45)',
    // The opening page and a switch scene are the bigger beat (the person changes, not only the page): darker.
    'scene-backdrop': 'rgba(16,30,42,0.62)',
    'card-backdrop': 'rgba(16,30,42,0.45)',
    'tile-bg': 'rgba(255,255,255,0.04)',
    accent: '#4dabf7',
    'status-warn': '#ffd43b',
    'status-bad': '#ff8787',
    'status-ok': '#38d9a9',
    'banner-bg': 'rgba(252,196,25,0.12)',
    'banner-fg': '#ffe066',
    'frame-bg': '#1864ab',
    'frame-label-fg': '#ffffff',
    'outside-frame-bg': 'repeating-linear-gradient(135deg, #9775fa 0 10px, #b197fc 10px 20px)',
    'outside-badge-bg': '#7048e8',
    'outside-badge-fg': '#ffffff',
} as const

export type TourToken = keyof typeof TOUR_TOKEN_DEFAULTS

/** The custom property a token is read from. */
export function tourTokenProperty(name: TourToken): string {
    return `--sssb-tour-${name}`
}

/** A token as a CSS value: its property, then its default. */
export function tourToken(name: TourToken): string {
    // A scene's and a card's backdrop fall back to `dialog-backdrop` before the kit's own: an app that set only that one
    // sees it behind every card, as it did before they had their own (safeinsights/sssb#678).
    if (name === 'scene-backdrop' || name === 'card-backdrop')
        return `var(${tourTokenProperty(name)}, var(${tourTokenProperty('dialog-backdrop')}, ${TOUR_TOKEN_DEFAULTS[name]}))`
    return `var(${tourTokenProperty(name)}, ${TOUR_TOKEN_DEFAULTS[name]})`
}

/**
 * A token's value as the browser computes it for an element, for what cannot hold a `var()`: a keyframe of the Web
 * Animations API takes literal values. The token's default when the element has none (no layout engine, or it is unset).
 */
export function resolvedTourToken(name: TourToken, element: Element): string {
    try {
        const value = getComputedStyle(element).getPropertyValue(tourTokenProperty(name)).trim()
        return value === '' ? TOUR_TOKEN_DEFAULTS[name] : value
    } catch {
        return TOUR_TOKEN_DEFAULTS[name]
    }
}

/** A colour at a share of its strength over transparent: its alpha, for a ring or a fill that is not solid. */
export function colorAlpha(color: string, percent: number): string {
    return `color-mix(in srgb, ${color} ${percent}%, transparent)`
}

/** The room the page keeps clear under a running tour's bar: the bar's height, and a little air. */
export function barClearance(): string {
    // The bar's measured height while it is up (./tour-overlay.tsx publishes it: taller on a narrow screen), else its token.
    return `calc(var(--sssb-tour-clearance, ${tourToken('bar-height')}) + 24px)`
}
