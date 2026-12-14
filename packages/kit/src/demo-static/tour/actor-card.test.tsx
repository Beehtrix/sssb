import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import type { WorldJobLike } from '../../components/simulator/jobs-app'
import enFramework from '../../i18n/messages/en.json'
import { TourActorCard } from './actor-card'
import type { OutsideView } from './tour-stage'

/**
 * The actor card (safeinsights/sssb#633, #677): the card IS the outside frame, round the actor's log, and the app's own
 * job sits under it in a second, plain frame. Its log's rows keep their nodes as the log drops its oldest
 * (safeinsights/sssb#715).
 */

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
    it("is the outside frame round the actor's log, headed by the place and what plays it", async () => {
        await render()
        const card = byTestId('tour-stage-actor')!
        const frame = byTestId('tour-outside-frame')!
        expect(card.getAttribute('data-frame')).toBe('outside')
        expect(card.contains(frame)).toBe(true)
        expect(byTestId('tour-outside-place')?.textContent).toBe('Bundle analyzer')
        expect(byTestId('tour-outside-played-by')?.textContent).toBe('Played by an actor')
        expect(frame.contains(byTestId('tour-stage-actor-entry'))).toBe(true)
    })

    it("puts the app's own job under the log, in a second, plain frame labelled as the job", async () => {
        await render()
        const job = byTestId('tour-stage-job')!
        expect(byTestId('tour-outside-frame')!.contains(job)).toBe(false)
        const jobFrame = byTestId('tour-stage-actor-job-frame')!
        expect(jobFrame.contains(job)).toBe(true)
        expect(jobFrame.style.background).toContain('var(--sssb-tour-frame-bg')
        expect(byTestId('tour-stage-actor')!.contains(jobFrame)).toBe(true)
        expect(byTestId('tour-stage-actor-job-frame-label')?.textContent).toBe(enFramework.simulator.tourActorJob)
    })

    it("makes the job's panel a Tab stop only while it scrolls, as a short screen makes it", async () => {
        await render()
        expect(byTestId('tour-stage-actor-job-panel')!.getAttribute('tabindex')).toBeNull()
        await act(async () => root?.unmount())
        root = null
        document.body.replaceChildren()
        const scrollHeight = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight')
        const clientHeight = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')
        // happy-dom has no layout: a panel taller than its box, as a browser would measure it.
        Object.defineProperty(Element.prototype, 'scrollHeight', { configurable: true, get: () => 400 })
        Object.defineProperty(Element.prototype, 'clientHeight', { configurable: true, get: () => 150 })
        try {
            await render()
            expect(byTestId('tour-stage-actor-job-panel')!.getAttribute('tabindex')).toBe('0')
        } finally {
            if (scrollHeight) Object.defineProperty(Element.prototype, 'scrollHeight', scrollHeight)
            if (clientHeight) Object.defineProperty(Element.prototype, 'clientHeight', clientHeight)
        }
    })

    it('has no second frame when it shows no job', async () => {
        await render({ job: null })
        expect(byTestId('tour-stage-actor-job-frame')).toBeNull()
    })

    it('frames the waiting line too, before the actor has written anything', async () => {
        await render({ entries: [], job: null })
        expect(byTestId('tour-outside-frame')!.contains(byTestId('tour-stage-actor-waiting'))).toBe(true)
    })

    it('wears the plain frame when the action drops the outside one, headed by its title', async () => {
        await render({ outside: null })
        expect(byTestId('tour-outside-frame')).toBeNull()
        expect(byTestId('tour-stage-actor')!.getAttribute('data-frame')).toBe('plain')
        expect(byTestId('tour-stage-actor-frame')!.contains(byTestId('tour-stage-actor-entry'))).toBe(true)
        const names = (byTestId('tour-stage-actor')!.getAttribute('aria-labelledby') ?? '').split(' ')
        expect(names.map((id) => document.getElementById(id)?.textContent)).toEqual([
            enFramework.simulator.tourFrameLabel,
            'Bundle analyzer',
        ])
    })
})

describe("the log's rows once the log is full (safeinsights/sssb#715)", () => {
    const entry = (n: number) => ({ at: '2026-12-12T10:00:00.000Z', line: `Line ${n}`, note: `Line ${n}` })

    it('keeps the node of every row that stays, as the oldest entry drops for each new one', async () => {
        // A full log: 50 entries, all written in the same second, as a fast actor writes them.
        const all = Array.from({ length: 53 }, (_, n) => entry(n))
        await render({ entries: all.slice(0, 50), job: null })
        const rows = () => [...document.querySelectorAll<HTMLElement>('[data-testid="tour-stage-actor-entry"]')]
        const before = new Map(rows().map((row) => [row.textContent, row]))
        expect(before.size).toBe(50)
        // Each new entry drops the oldest, as the engine keeps the card's last 50 (`heardNext`): the same entry objects.
        for (const end of [51, 52, 53]) {
            await act(async () => {
                root!.render(
                    <NextIntlClientProvider locale="en" messages={enFramework}>
                        <MantineProvider>
                            <TourActorCard
                                title="Bundle analyzer"
                                entries={all.slice(end - 50, end)}
                                job={null}
                                outside={OUTSIDE}
                                onEscape={() => {}}
                            />
                        </MantineProvider>
                    </NextIntlClientProvider>,
                )
            })
        }
        const after = rows()
        expect(after.map((row) => row.textContent)).toEqual(all.slice(3).map((each) => each.note))
        // The 47 rows kept from before are the same DOM nodes: nothing remounted, so the live region announces only the new.
        for (const row of after.slice(0, 47)) expect(before.get(row.textContent)).toBe(row)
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
