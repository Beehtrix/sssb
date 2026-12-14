import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import type { ReactNode } from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import {
    type CastStageView,
    type CastTile,
    STAGE_Z,
    TourCastStage,
    TourDialog,
    type TourDialogProps,
    TourIntroCard,
} from './tour-stage'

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

describe('the switch scene and the opening page, their tiles (safeinsights/sssb#679)', () => {
    const tiles: CastTile[] = [
        { person: 'person-a', name: 'Ada', role: 'Runs the desk', current: false },
        { person: 'person-b', name: 'Bo', email: 'bo@example.test', role: 'Answers', current: true },
        { person: 'person-c', name: 'Cy', role: 'Watches', current: false },
    ]
    const scene: CastStageView = {
        tiles,
        target: 'person-a',
        heading: 'You start as Ada',
        scene: { reason: 'Ada runs the desk.', waiting: true },
    }
    const tile = (person: string) => byTestId(`tour-cast-${person}`)!

    /** A screen narrower than 600 px, or not: the tiles ask `(max-width: 599.98px)`. */
    function narrow(is: boolean) {
        const original = window.matchMedia
        window.matchMedia = ((query: string) => ({
            matches: query.includes('max-width') ? is : !is,
            media: query,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
        })) as unknown as typeof window.matchMedia
        return () => {
            window.matchMedia = original
        }
    }

    it('names the person once, in the heading, and nowhere says "Who\'s next"', async () => {
        await mount(<TourCastStage {...scene} onEscape={() => {}} />)
        const card = byTestId('tour-stage-cast')!
        expect(byTestId('tour-scene-next')!.textContent).toBe('You start as Ada')
        const names = (card.getAttribute('aria-labelledby') ?? '').split(' ')
        expect(document.getElementById(names[1]!)!.textContent).toBe('You start as Ada')
        expect(card.textContent).not.toContain("Who's next")
        // The name shows in the heading and on its tile, and in no other line.
        expect(card.textContent!.split('Ada').length - 1).toBe(3) // heading, tile, reason
    })

    it('shows the pick in full strength with a solid edge, and fades the others: their avatar, and their words to muted', async () => {
        await mount(<TourCastStage {...scene} onEscape={() => {}} />)
        expect(tile('person-a').getAttribute('data-next')).toBe('true')
        expect(tile('person-a').style.borderStyle).toBe('solid')
        expect(tile('person-a').style.borderColor).toContain('var(--sssb-tour-accent')
        expect(tile('person-a').hasAttribute('data-faded')).toBe(false)
        for (const other of ['person-b', 'person-c']) {
            expect(tile(other).getAttribute('data-faded')).toBe('true')
            // Never an opacity, on the tile or the avatar, which would take its words or initials under contrast: a grey
            // avatar, and muted words.
            expect(tile(other).style.opacity).toBe('')
            const avatar = tile(other).querySelector<HTMLElement>('[data-part="avatar"]')!
            expect(avatar.style.filter).toBe('grayscale(1)')
            expect(avatar.style.opacity).toBe('')
            expect(tile(other).querySelector<HTMLElement>('[data-part="name"]')!.style.color).toContain(
                'var(--sssb-tour-dialog-muted',
            )
        }
        // "Now" stays on the person being left.
        expect(byTestId('tour-cast-now-person-b')!.style.visibility).toBe('visible')
        expect(byTestId('tour-cast-now-person-a')!.style.visibility).toBe('hidden')
    })

    it('shows an address only where the tour asks for it', async () => {
        await mount(<TourCastStage {...scene} onEscape={() => {}} />)
        expect(tile('person-a').textContent).not.toContain('@')
        expect(tile('person-b').textContent).toContain('bo@example.test')
    })

    it('lays the tiles out as columns on a wide screen, and as rows under 600 px', async () => {
        let restore = narrow(false)
        try {
            await mount(<TourCastStage {...scene} onEscape={() => {}} />)
            expect(tile('person-a').getAttribute('data-layout')).toBe('column')
        } finally {
            restore()
        }
        await act(async () => root?.unmount())
        root = null
        document.body.replaceChildren()
        restore = narrow(true)
        try {
            await mount(<TourCastStage {...scene} onEscape={() => {}} />)
            expect(tile('person-a').getAttribute('data-layout')).toBe('row')
        } finally {
            restore()
        }
    })

    it('draws the opening page’s cast with the same rules: no address unless asked, rows under 600 px', async () => {
        const restore = narrow(true)
        try {
            await mount(
                <TourIntroCard
                    title="The tour"
                    summary="What it is"
                    text="Its text"
                    steps={3}
                    cast={tiles.map(({ person, name, email, role }) => ({
                        person,
                        name,
                        role,
                        ...(email ? { email } : {}),
                    }))}
                    onEscape={() => {}}
                />,
            )
            expect(byTestId('tour-intro-cast-person-a')!.textContent).not.toContain('@')
            expect(byTestId('tour-intro-cast-person-b')!.textContent).toContain('bo@example.test')
            expect(byTestId('tour-intro-cast-person-a')!.getAttribute('data-layout')).toBe('row')
            // No pick on the opening page: nobody is faded.
            expect(byTestId('tour-intro-cast-person-a')!.hasAttribute('data-faded')).toBe(false)
        } finally {
            restore()
        }
    })
})
