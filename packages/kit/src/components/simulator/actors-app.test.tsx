import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import { ActorsApp, type ActorSlot } from './actors-app'

/**
 * The Actors tab's slots for an app whose counterparties are not SSSB's jobs (safeinsights/sssb#1140): a card's work,
 * a header of the app's, and the world strip in the app's own words.
 */

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
})

async function mount(props: ComponentProps<typeof ActorsApp>) {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider>
                    <ActorsApp {...props} />
                </MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => {
        root.unmount()
        container.remove()
    })
    return (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
}

const slot: ActorSlot = {
    id: 'fixture-tug',
    title: 'Tug',
    description: 'Moves dockets',
    node: <p data-testid="process" />,
}

describe('ActorsApp', () => {
    it("says the jobs' counts by default, and holds nothing of the app's", async () => {
        const byId = await mount({
            slots: [slot],
            world: { held: true, counts: { queued: 1, running: 2, completed: 3 } },
        })
        expect(byId('actors-world-summary')?.textContent).toBe('Queued 1 · Running 2 · Completed 3')
        expect(byId('actors-world-held')?.textContent).toBe('Held')
        expect(byId('simulator-actors-header')).toBeNull()
        expect(byId('actor-work-fixture-tug')).toBeNull()
        expect(byId('process')).not.toBeNull()
    })

    it("shows the app's header, a card's work, and the strip in the app's words", async () => {
        const byId = await mount({
            header: <button type="button" data-testid="pause-all" />,
            slots: [{ ...slot, work: <ul data-testid="tug-work" /> }],
            world: { held: true, heldLabel: 'Paused by the harbour', summary: '2 dockets waiting' },
        })
        expect(byId('simulator-actors-header')?.querySelector('[data-testid="pause-all"]')).not.toBeNull()
        expect(byId('actor-work-fixture-tug')?.querySelector('[data-testid="tug-work"]')).not.toBeNull()
        expect(byId('actors-world-summary')?.textContent).toBe('2 dockets waiting')
        expect(byId('actors-world-held')?.textContent).toBe('Paused by the harbour')
        // The work sits in the actor's own card, after its process UI.
        const card = byId('actor-card-fixture-tug')!
        const nodes = [...card.querySelectorAll('[data-testid="process"], [data-testid="tug-work"]')]
        expect(nodes.map((node) => node.getAttribute('data-testid'))).toEqual(['process', 'tug-work'])
    })

    it('shows no header and no work for a slot left empty by a condition (false or null)', async () => {
        const byId = await mount({
            header: false,
            slots: [{ ...slot, work: null }],
            world: { held: false, counts: { queued: 0, running: 0, completed: 0 } },
        })
        expect(byId('simulator-actors-header')).toBeNull()
        expect(byId('actor-work-fixture-tug')).toBeNull()
    })
})
