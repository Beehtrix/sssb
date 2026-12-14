import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import type { WorldJobLike } from '../../components/simulator/jobs-app'
import enFramework from '../../i18n/messages/en.json'
import { TourActorCard } from './actor-card'
import type { OutsideView } from './tour-stage'

/** The actor card's outside frame (safeinsights/sssb#633): the actor's log wears it, the app's own job does not. */

const OUTSIDE: OutsideView = { badge: 'Outside the app', place: 'Bundle analyzer', playedBy: 'Played by an actor' }
const JOB = {
    id: 'job-1',
    kind: 'analyze-bundle',
    status: 'running',
    tenantSlug: 'harbor',
    orgSlug: 'crew',
    createdAt: '2026-12-12T10:00:00.000Z',
    timeline: [],
} satisfies WorldJobLike

type Props = Partial<Parameters<typeof TourActorCard>[0]>
const CONTINUE = 'Continue'
const byTestId = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)

let root: Root | null = null
async function render(props: Props = {}) {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () => {
        root!.render(
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider>
                    <TourActorCard
                        title="Bundle analyzer"
                        entries={[{ at: '2026-12-12T10:00:01.000Z', line: 'Scanning', note: 'Scanning the bundle' }]}
                        job={JOB}
                        outside={OUTSIDE}
                        actions={<button type="button">{CONTINUE}</button>}
                        onEscape={() => {}}
                        {...props}
                    />
                </MantineProvider>
            </NextIntlClientProvider>,
        )
    })
}

afterEach(async () => {
    await act(async () => root?.unmount())
    root = null
    document.body.replaceChildren()
})

describe('TourActorCard', () => {
    it("frames the actor's log as outside the app, with the place and what plays it", async () => {
        await render()
        const frame = byTestId('tour-outside-frame')!
        expect(byTestId('tour-outside-place')?.textContent).toBe('Bundle analyzer')
        expect(byTestId('tour-outside-played-by')?.textContent).toBe('Played by an actor')
        expect(frame.contains(byTestId('tour-stage-actor-entry'))).toBe(true)
    })

    it("leaves the app's own job outside the frame", async () => {
        await render()
        expect(byTestId('tour-stage-job')).not.toBeNull()
        expect(byTestId('tour-outside-frame')!.contains(byTestId('tour-stage-job'))).toBe(false)
    })

    it('frames the waiting line too, before the actor has written anything', async () => {
        await render({ entries: [], job: null })
        expect(byTestId('tour-outside-frame')!.contains(byTestId('tour-stage-actor-waiting'))).toBe(true)
    })

    it('is as it was with no frame when the action drops it', async () => {
        await render({ outside: null })
        expect(byTestId('tour-outside-frame')).toBeNull()
        expect(byTestId('tour-stage-actor-entry')).not.toBeNull()
    })
})

describe("the actor's log box (safeinsights/sssb#675)", () => {
    const log = () => byTestId('tour-stage-actor-log')!
    const entry = (n: number) => ({ at: `2026-12-12T10:00:0${n}.000Z`, line: `Line ${n}`, note: `Line ${n}` })

    it('is there from the start, with the waiting line inside it', async () => {
        await render({ entries: [], job: null })
        expect(log()).not.toBeNull()
        expect(log().contains(byTestId('tour-stage-actor-waiting'))).toBe(true)
    })

    it('holds its entries, and is the same box with none or with several', async () => {
        await render({ entries: [], job: null })
        const empty = log().getAttribute('style')
        await act(async () => root?.unmount())
        root = null
        document.body.replaceChildren()
        await render({ entries: [entry(1), entry(2), entry(3)], job: null })
        expect(log().getAttribute('style')).toBe(empty)
        expect(log().querySelectorAll('[data-testid="tour-stage-actor-entry"]')).toHaveLength(3)
    })

    it('scrolls on its own, and its focus ring stands clear of the text', async () => {
        await render({ entries: [entry(1)], job: null })
        // Its height is a `clamp` of the screen's, which happy-dom's style object drops: the height is
        // `tests/demo-static/tour-actor.spec.ts`'s. Here, that it scrolls.
        const style = log().getAttribute('style') ?? ''
        expect(style).toContain('overflow-y: auto')
        expect(style).toContain('outline-offset: 2px')
    })

    it('can be reached by keyboard, and is named by the visible "Log" label', async () => {
        await render()
        expect(log().getAttribute('tabindex')).toBe('0')
        const name = document.getElementById(log().getAttribute('aria-labelledby')!)
        expect(name?.textContent).toBe(enFramework.simulator.tourActorLog)
    })

    it('puts the job\'s timeline in a box of its own that is named by the visible "Job" label', async () => {
        await render()
        const timeline = byTestId('tour-stage-job-timeline')!
        expect(timeline.getAttribute('tabindex')).toBe('0')
        const name = document.getElementById(timeline.getAttribute('aria-labelledby')!)
        expect(name?.textContent).toBe(enFramework.simulator.tourActorJob)
    })
})
