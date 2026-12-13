import { MantineProvider } from '@mantine/core'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { STAGE_Z, TourDialog } from './tour-stage'

/**
 * The card's foot (safeinsights/sssb#669): the actions are stuck to the foot of the card's scroll, so the card hands them
 * its bottom padding. Left on the card, that padding sits below the sticky group, and the last pixels of a long card's
 * content show under the buttons. happy-dom has no layout, so this reads the styles; the position is
 * `tests/demo-static/tour-cards.spec.ts`'s.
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
    it('hands the foot padding to its actions, which stick to the foot of the scroll', async () => {
        await render(true)
        const card = byTestId('tour-stage-test')!
        expect(card.style.paddingTop).toBe('20px')
        expect(card.style.paddingBottom).toBe('0px')
        const actions = byTestId('tour-stage-test-actions')!
        expect(actions.style.position).toBe('sticky')
        expect(actions.style.bottom).toBe('0px')
        // The padding is the group's own: it covers what scrolls under it, down to the card's edge.
        expect(actions.style.paddingBottom).toBe('20px')
        expect(actions.style.marginBottom).toBe('0px')
    })

    it("keeps the card's padding all round when it has no actions", async () => {
        await render(false)
        const card = byTestId('tour-stage-test')!
        expect(card.style.paddingBottom).toBe('20px')
        expect(byTestId('tour-stage-test-actions')).toBeNull()
    })
})
