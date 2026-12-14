import { MantineProvider } from '@mantine/core'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { STAGE_Z, TourDialog } from './tour-stage'

/**
 * The card's foot (safeinsights/sssb#669): the actions are stuck to the foot of the card's scroll, at the card's edge and
 * not the edge of its content, so their `bottom` takes the card's padding back. happy-dom has no layout, so this reads
 * the styles; where the group lands is `tests/demo-static/tour-cards.spec.ts`'s.
 */

const CONTINUE = 'Continue'
const CONTENT = 'Content'
let root: Root | null = null
async function render(withActions: boolean) {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(
            <MantineProvider>
                <TourDialog
                    testId="tour-stage-test"
                    heading="Heading"
                    zIndex={STAGE_Z}
                    onEscape={() => {}}
                    actions={withActions ? <button type="button">{CONTINUE}</button> : undefined}
                >
                    <p>{CONTENT}</p>
                </TourDialog>
            </MantineProvider>,
        )
    })
}

const byTestId = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)

afterEach(async () => {
    await act(async () => root?.unmount())
    root = null
    document.body.replaceChildren()
})

describe('TourDialog', () => {
    it("sticks its actions at the card's edge, taking the card's padding back", async () => {
        await render(true)
        const card = byTestId('tour-stage-test')!
        expect(card.style.padding).toBe('20px')
        const actions = byTestId('tour-stage-test-actions')!
        expect(actions.style.position).toBe('sticky')
        // The card's own padding, named once: stuck at 0 the group would leave the last 20 px of content showing under it.
        expect(actions.style.bottom).toBe('-20px')
        // The padding and the negative margin cancel, so a card that fits is laid out as it always was.
        expect(actions.style.marginTop).toBe('-10px')
        expect(actions.style.marginBottom).toBe('-10px')
        expect(actions.style.paddingTop).toBe('10px')
        expect(actions.style.paddingBottom).toBe('10px')
    })

    it('has no actions group when it has no actions', async () => {
        await render(false)
        expect(byTestId('tour-stage-test-actions')).toBeNull()
    })

    it('gives the focus back to what held it when it opened, though its own button took it at once', async () => {
        // The viewer's place: a control of the page's, focused when the card was asked for from outside React's events.
        const place = document.createElement('button')
        document.body.append(place)
        place.focus()
        // A button that takes the focus as it mounts, before any effect runs, as the card's focus trap does in a browser.
        const takesFocus = (node: HTMLButtonElement | null) => node?.focus()
        const container = document.createElement('div')
        document.body.append(container)
        root = createRoot(container)
        await act(async () => {
            root!.render(
                <MantineProvider>
                    <TourDialog
                        testId="tour-stage-test"
                        heading="Heading"
                        zIndex={STAGE_Z}
                        onEscape={() => {}}
                        actions={
                            <button type="button" ref={takesFocus}>
                                {CONTINUE}
                            </button>
                        }
                    >
                        <p>{CONTENT}</p>
                    </TourDialog>
                </MantineProvider>,
            )
        })
        expect(byTestId('tour-stage-test')!.contains(document.activeElement)).toBe(true)
        await act(async () => root?.unmount())
        root = null
        expect(document.activeElement).toBe(place)
    })
})
