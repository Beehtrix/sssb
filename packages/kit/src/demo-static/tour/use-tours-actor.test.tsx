import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { heldByTour, publishActorLog } from '../../components/simulator/actor-log-bus'
import type { ActorLogEntry } from '../../components/simulator/actor-runtime'
import type { WorldJobLike } from '../../components/simulator/jobs-app'
import type { Person } from '../../components/simulator/people-app'
import enFramework from '../../i18n/messages/en.json'
import type { TourDefinition } from './contracts'
import { DEFAULT_PACE, driverSpeed, setDriverSpeed, tourPace } from './pace'
import { actorWork, heardNext, heldActors, type ToursHandle, useTours, viewersJob } from './use-tours'

/**
 * The actor card and the pace (safeinsights/sssb#624, #579, #621): the tour holds an actor until its card is up, the card
 * shows one piece of its work and says when it is done, a job is matched in the viewer's tenant and teams, and the
 * viewer's speed and a tour's own pace reach the driver.
 */

vi.mock('@sssb/app-config/tours', () => ({
    tours: [
        {
            // An actor card with a job: the first step's Next starts it, the second shows the analyzer at work on it.
            id: 'actor-job',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                { textKey: 'probe.one', advance: [['click', '[data-testid="app-start"]']] },
                {
                    textKey: 'probe.two',
                    script: [
                        ['showActor', { actor: 'fixture-analyzer', titleKey: 'probe.actor', job: 'fixture-sweep' }],
                    ],
                },
                { textKey: 'probe.one' },
            ],
        },
        {
            // An actor card with no job, and a tour of its own pace.
            id: 'actor-plain',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            pace: { typeCharMs: 77, dwellMs: 1_234 },
            steps: [
                { textKey: 'probe.one' },
                {
                    textKey: 'probe.two',
                    script: [['showActor', { actor: 'fixture-courier', titleKey: 'probe.actor' }]],
                },
            ],
        },
        {
            // One actor shown twice, with a world to rebuild: Back replays the first showing while the second is still to
            // come. The first step's script waits for that actor's work to be done.
            id: 'actor-twice',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            snapshot: 'reset',
            steps: [
                {
                    textKey: 'probe.one',
                    script: [
                        ['showActor', { actor: 'fixture-worker', titleKey: 'probe.actor' }],
                        ['expect', '[data-testid="tour-stage-actor"][data-done="true"]'],
                    ],
                    advance: [['pause', 10]],
                },
                { textKey: 'probe.two' },
                { textKey: 'probe.one', script: [['showActor', { actor: 'fixture-worker', titleKey: 'probe.actor' }]] },
            ],
        },
        {
            // An actor at work on the second step, whose script waits for it: Back from the third replays that step.
            id: 'actor-late',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            snapshot: 'reset',
            steps: [
                { textKey: 'probe.one', advance: [['pause', 10]] },
                {
                    textKey: 'probe.two',
                    script: [
                        ['showActor', { actor: 'fixture-late', titleKey: 'probe.actor' }],
                        ['expect', '[data-testid="tour-stage-actor"][data-done="true"]'],
                    ],
                    advance: [['pause', 10]],
                },
                { textKey: 'probe.one', advance: [['pause', 10]] },
                { textKey: 'probe.two' },
            ],
        },
        {
            // An actor at work only on the first step: Back from the third replays it, the world rebuilt first.
            id: 'actor-early',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            snapshot: 'reset',
            steps: [
                {
                    textKey: 'probe.one',
                    script: [['showActor', { actor: 'fixture-early', titleKey: 'probe.actor' }]],
                    advance: [['pause', 10]],
                },
                { textKey: 'probe.two', advance: [['pause', 10]] },
                { textKey: 'probe.one' },
            ],
        },
        {
            // An opening page, then an actor at work on the first step: Back from it returns to the page.
            id: 'actor-intro',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            snapshot: 'reset',
            intro: { textKey: 'probe.one' },
            steps: [
                { textKey: 'probe.one', script: [['showActor', { actor: 'fixture-first', titleKey: 'probe.actor' }]] },
                { textKey: 'probe.two' },
            ],
        },
    ] satisfies TourDefinition[],
}))

const messages = {
    ...enFramework,
    probe: { title: 'Probe', summary: 'Probe', one: 'One', two: 'Two', actor: 'Fixture actor' },
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const byTestId = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
const step = () => byTestId('tour-progress')?.getAttribute('data-step') ?? null
const entries = () => [...document.querySelectorAll('[data-testid="tour-stage-actor-entry"]')].map((n) => n.textContent)
async function until(done: () => boolean, ms = 10_000) {
    const deadline = Date.now() + ms
    while (!done() && Date.now() < deadline) await act(() => sleep(25))
}

const viewer: Person = {
    key: 'person:person-a',
    name: 'Ada',
    email: 'ada@example.test',
    role: 'member',
    orgs: [{ orgSlug: 'depot', role: 'member' }],
    tenantSlug: 'harbor',
    status: 'active',
    hasAccount: true,
    unreadMail: 0,
}

const job = (id: string, status: string, tenantSlug = 'harbor', orgSlug: string | null = 'depot'): WorldJobLike => ({
    id,
    kind: 'fixture-sweep',
    status,
    tenantSlug,
    orgSlug,
    createdAt: '2026-12-11T10:00:00.000Z',
    timeline: [{ status, at: '2026-12-11T10:00:00.000Z' }],
})

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    window.sessionStorage.clear()
    window.localStorage.clear()
    setDriverSpeed(1)
})

/** The engine over a world whose jobs the test controls; `onStart` is the app button the first step's Next presses. */
async function mount(
    options: {
        jobs?: () => WorldJobLike[]
        onStart?: () => void
        speed?: string | null
        /** Build the world (as a host's reset does); a function is told each time it is asked. */
        snapshot?: boolean | (() => void)
    } = {},
) {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    if (options.speed !== null) window.localStorage.setItem('app-simulator-tour-fast', options.speed ?? 'true')
    const handle = {} as { current: ToursHandle }
    function Probe() {
        handle.current = useTours({
            ...(options.snapshot
                ? {
                      onSnapshot: () => {
                          if (typeof options.snapshot === 'function') options.snapshot()
                          return true
                      },
                  }
                : {}),
            stage: {
                people: () => [viewer],
                viewpoint: () => viewer.key,
                select: async () => true,
                mail: async () => [],
                jobs: async () => (options.jobs?.() ?? []).map((row) => ({ ...row })),
            },
        })
        return (
            <>
                <button type="button" data-testid="app-start" onClick={options.onStart} />
                {handle.current.overlay}
            </>
        )
    }
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={messages}>
                <MantineProvider>
                    <Probe />
                </MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => {
        root.unmount()
        container.remove()
    })
    return handle
}

async function next() {
    await act(async () => {
        byTestId('tour-next')!.click()
    })
}

const log = (actor: string, entry: Omit<ActorLogEntry, 'at'>) =>
    act(async () => publishActorLog(actor, { at: '2026-12-11T10:00:00.000Z', ...entry }))

describe('which actors a tour holds (safeinsights/sssb#624)', () => {
    const tour: TourDefinition = {
        id: 't',
        titleKey: 'x',
        summaryKey: 'x',
        steps: [
            { textKey: 'x', advance: [['showActor', { actor: 'a', titleKey: 'x' }]] },
            { textKey: 'x', script: [['showActor', { actor: 'b', titleKey: 'x' }]] },
            { textKey: 'x' },
        ],
    }

    it('holds every actor a showActor names from the step on, less the ones whose card is up', () => {
        expect(heldActors(tour, 0, new Set())).toEqual(['a', 'b'])
        expect(heldActors(tour, 1, new Set())).toEqual(['b'])
        expect(heldActors(tour, 1, new Set(['b']))).toEqual([])
        expect(heldActors(tour, 2, new Set())).toEqual([])
        // Before the first step (a start building its world), the whole tour's.
        expect(heldActors(tour, -1, new Set())).toEqual(['a', 'b'])
    })
})

const feedJob = (job: string, entries: ActorLogEntry[]) =>
    entries.reduce<ActorLogEntry[]>((kept, entry) => heardNext(kept, entry, job), [])

describe('one piece of an actor’s work (safeinsights/sssb#624)', () => {
    const at = '2026-12-11T10:00:00.000Z'
    const poll = { at, line: 'GET /jobs → 200 (1 jobs)' }
    const idle = { at, line: 'GET /jobs → 200 (0 actionable)', note: 'Idle', idle: true }
    const claim = (id: string) => ({ at, line: `POST /${id} → 200 running`, note: `Claimed ${id}`, job: id })
    const done = (id: string) => ({ at, line: `POST /${id} → 200 completed`, note: `Completed ${id}`, job: id })

    it('with a job, keeps the entries about it, and the noted ones about no job (an error, an untagged actor)', () => {
        expect(actorWork([poll, claim('j1'), claim('j2'), poll, done('j1'), idle], 'j1')).toEqual([
            claim('j1'),
            done('j1'),
        ])
        const error = { at, line: 'tick error → 500', note: 'It failed' }
        expect(actorWork([poll, claim('j1'), error, idle], 'j1')).toEqual([claim('j1'), error])
        const noted = { at, line: 'POST /x', note: 'Did x' }
        expect(actorWork([poll, noted, poll], 'j1')).toEqual([noted])
        expect(feedJob('j1', [poll, noted, idle, poll])).toEqual([noted])
    })

    it('with none, keeps the work from its first job entry to the idle entry that ends it', () => {
        expect(actorWork([idle, poll, claim('j1'), poll, done('j1'), idle, claim('j2')], null)).toEqual([
            claim('j1'),
            done('j1'),
            idle,
        ])
        // Still working: no end yet.
        expect(actorWork([idle, claim('j1')], null)).toEqual([claim('j1')])
        // Nothing but idling.
        expect(actorWork([idle, poll, idle], null)).toEqual([])
    })

    it('for an actor that tags nothing, keeps its noted entries', () => {
        const noted = { at, line: 'POST /x', note: 'Did x' }
        expect(actorWork([poll, noted, poll], null)).toEqual([noted])
    })
})

describe('what an actor card keeps as entries arrive (safeinsights/sssb#624)', () => {
    const at = '2026-12-11T10:00:00.000Z'
    const idle = { at, line: 'GET → 200 (0 actionable)', note: 'Idle', idle: true }
    const work = (id: string) => ({ at, line: `POST /${id}`, note: `Worked ${id}`, job: id })
    const feed = (job: string | null, entries: ActorLogEntry[]) =>
        entries.reduce<ActorLogEntry[]>((kept, entry) => heardNext(kept, entry, job), [])
    const idling = Array.from({ length: 200 }, () => idle)

    it('keeps its piece of work however long the actor idles after it', () => {
        expect(feed('j1', [...idling, work('j1'), work('j1'), ...idling])).toEqual([work('j1'), work('j1')])
        const plain = feed(null, [...idling, work('j1'), ...idling, work('j2')])
        expect(actorWork(plain, null)).toEqual([work('j1'), idle])
    })

    it('keeps no more than its cap before the work begins', () => {
        expect(feed(null, idling).length).toBeLessThanOrEqual(50)
    })
})

describe('whose job a show action takes (safeinsights/sssb#579)', () => {
    it("takes a job in the viewer's tenant and one of their teams, or a tenant-wide one, and nothing else", () => {
        expect(viewersJob(job('j', 'queued'), viewer)).toBe(true)
        expect(viewersJob(job('j', 'queued', 'harbor', null), viewer)).toBe(true)
        expect(viewersJob(job('j', 'queued', 'lakeside'), viewer)).toBe(false)
        expect(viewersJob(job('j', 'queued', 'harbor', 'annex'), viewer)).toBe(false)
        // A viewer whose teams the host does not list: the tenant alone. No viewer: any.
        const withoutTeams: Person = {
            key: viewer.key,
            name: viewer.name,
            email: viewer.email,
            role: viewer.role,
            tenantSlug: viewer.tenantSlug,
            status: viewer.status,
            hasAccount: viewer.hasAccount,
            unreadMail: viewer.unreadMail,
        }
        expect(viewersJob(job('j', 'queued', 'harbor', 'annex'), withoutTeams)).toBe(true)
        expect(viewersJob(job('j', 'queued', 'lakeside'), null)).toBe(true)
    })

    it("shows the viewer's job though another tenant's and another team's of the kind came first", async () => {
        const world: WorldJobLike[] = []
        const handle = await mount({
            jobs: () => world,
            onStart: () => {
                // Newest first: the viewer's own, then another team's, then another tenant's (the oldest).
                world.unshift(job('j-other-tenant', 'queued', 'lakeside'))
                world.unshift(job('j-other-team', 'queued', 'harbor', 'annex'))
                // Told apart by status on the card: only the viewer's is running.
                world.unshift(job('j-viewer', 'running'))
            },
        })
        await act(async () => {
            handle.current.tab!.onStart('actor-job')
        })
        await until(() => step() === '1')
        await next()
        await until(() => byTestId('tour-stage-actor') !== null)
        expect(byTestId('tour-stage-job')!.getAttribute('data-status')).toBe('running')
    })
})

describe('the actor card on stage (safeinsights/sssb#624)', () => {
    it("holds the actor from the tour's start until its card is up, then shows only its job's work, and says when it is done", async () => {
        const world: WorldJobLike[] = []
        const handle = await mount({ jobs: () => world, onStart: () => world.unshift(job('j1', 'queued')) })
        await act(async () => {
            handle.current.tab!.onStart('actor-job')
        })
        await until(() => step() === '1')
        expect(heldByTour('fixture-analyzer')).toBe(true)
        await next()
        await until(() => byTestId('tour-stage-actor') !== null)
        // The card has heard its actor: the actor goes.
        expect(heldByTour('fixture-analyzer')).toBe(false)
        expect(byTestId('tour-stage-actor')!.hasAttribute('data-done')).toBe(false)

        await log('fixture-analyzer', { line: 'GET /jobs → 200 (1 jobs)' })
        await log('fixture-analyzer', { line: 'POST /j1 → 200 running', note: 'Claimed j1', job: 'j1' })
        await log('fixture-analyzer', { line: 'POST /j9 → 200 running', note: 'Claimed j9', job: 'j9' })
        await log('fixture-other', { line: 'POST /j1', note: 'Not its actor', job: 'j1' })
        expect(entries()).toEqual(['Claimed j1'])
        // The actor polls on while the card stays up: its piece of work stays on the card.
        for (let poll = 0; poll < 60; poll += 1) await log('fixture-analyzer', { line: 'GET /jobs → 200 (1 jobs)' })
        expect(entries()).toEqual(['Claimed j1'])

        // Its job ends: the card follows it and says so.
        world[0] = job('j1', 'completed')
        await until(() => byTestId('tour-stage-actor')?.getAttribute('data-done') === 'true')
        expect(byTestId('tour-stage-actor')!.getAttribute('data-done')).toBe('true')

        // Past the step, nothing is held; the tour over, nothing.
        await next()
        await until(() => step() === '3')
        expect(heldByTour('fixture-analyzer')).toBe(false)
    }, 30_000)

    it('with no job, shows the work up to the actor going idle, then says it is done', async () => {
        const handle = await mount()
        await act(async () => {
            handle.current.tab!.onStart('actor-plain')
        })
        await until(() => step() === '1')
        expect(heldByTour('fixture-courier')).toBe(true)
        await next()
        await until(() => byTestId('tour-stage-actor') !== null)
        expect(heldByTour('fixture-courier')).toBe(false)
        await log('fixture-courier', { line: 'GET /builds → 200 (0 pending)', note: 'Idle', idle: true })
        expect(byTestId('tour-stage-actor-waiting')).not.toBeNull()
        await log('fixture-courier', { line: 'POST /hooks → 200', note: 'Delivered b1', job: 'b1' })
        expect(byTestId('tour-stage-actor')!.hasAttribute('data-done')).toBe(false)
        await log('fixture-courier', { line: 'GET /builds → 200 (0 pending)', note: 'Idle again', idle: true })
        expect(entries()).toEqual(['Delivered b1', 'Idle again'])
        expect(byTestId('tour-stage-actor')!.getAttribute('data-done')).toBe('true')
        await act(async () => {
            byTestId('tour-exit')!.click()
        })
        expect(heldByTour('fixture-courier')).toBe(false)
    }, 30_000)
})

describe('the hold across a resume and a replay (safeinsights/sssb#624)', () => {
    it('lets the actor go when a remount carries a step on past its showActor', async () => {
        // As after a press that loaded another page, mid-script: the step's showActor has run, and will not run again.
        window.sessionStorage.setItem(
            'app-simulator-tour',
            JSON.stringify({
                tourId: 'actor-plain',
                idx: 1,
                misses: [],
                ran: { idx: 1, done: 1, at: window.location.href, navigated: true },
            }),
        )
        await mount()
        await until(() => step() === '2')
        await act(() => sleep(100))
        expect(heldByTour('fixture-courier')).toBe(false)
    })

    it('holds the first step’s actor again when Back returns to the opening page, through its rebuild', async () => {
        const heldWhileBuilding: boolean[] = []
        const handle = await mount({ snapshot: () => heldWhileBuilding.push(heldByTour('fixture-first')) })
        await act(async () => {
            handle.current.tab!.onStart('actor-intro')
        })
        await until(() => byTestId('tour-intro') !== null)
        expect(heldByTour('fixture-first')).toBe(true)
        await next()
        await until(() => byTestId('tour-stage-actor') !== null)
        expect(heldByTour('fixture-first')).toBe(false)
        await act(async () => {
            byTestId('tour-back')!.click()
        })
        await until(() => byTestId('tour-intro') !== null && byTestId('tour-stage-actor') === null)
        expect(byTestId('tour-intro')).not.toBeNull()
        expect(heldByTour('fixture-first')).toBe(true)
        // The start's build and Back's: the actor held through both.
        expect(heldWhileBuilding).toEqual([true, true])
    }, 20_000)

    it('holds the first step’s actor again when Back returns to the opening page on a host that cannot rebuild', async () => {
        const handle = await mount()
        await act(async () => {
            handle.current.tab!.onStart('actor-intro')
        })
        await until(() => byTestId('tour-intro') !== null)
        await next()
        await until(() => byTestId('tour-stage-actor') !== null)
        expect(heldByTour('fixture-first')).toBe(false)
        await act(async () => {
            byTestId('tour-back')!.click()
        })
        await until(() => byTestId('tour-intro') !== null && byTestId('tour-stage-actor') === null)
        expect(heldByTour('fixture-first')).toBe(true)
    }, 20_000)

    it('lets the actor go when a replay a remount resumed carries a step on past its showActor', async () => {
        // As after a reload in the middle of a replay, on the second step, its showActor already run.
        window.sessionStorage.setItem(
            'app-simulator-tour',
            JSON.stringify({
                tourId: 'actor-late',
                idx: 1,
                misses: [],
                replay: { to: 3 },
                ran: { idx: 1, done: 1, at: window.location.href, navigated: true },
            }),
        )
        await mount({ snapshot: true })
        await act(() => sleep(300))
        // The step carries on after its showActor (its expect waiting): that actor is not held.
        expect(heldByTour('fixture-late')).toBe(false)
    }, 20_000)

    it("lets a later replayed step's actor work: the hold follows each step Back replays", async () => {
        // A fake actor: it works, then idles, only while the tour does not hold it.
        const working = setInterval(() => {
            if (heldByTour('fixture-late')) return
            publishActorLog('fixture-late', {
                at: '2026-12-11T10:00:00.000Z',
                line: 'POST /w',
                note: 'Work',
                job: 'w1',
            })
            publishActorLog('fixture-late', { at: '2026-12-11T10:00:01.000Z', line: 'GET', note: 'Idle', idle: true })
        }, 40)
        try {
            const handle = await mount({ snapshot: true })
            await act(async () => {
                handle.current.tab!.onStart('actor-late')
            })
            await until(() => step() === '1')
            await next()
            await until(() => byTestId('tour-stage-actor')?.getAttribute('data-done') === 'true')
            await next()
            await until(() => step() === '3')
            await next()
            await until(() => step() === '4')
            // Back to the third step replays the first two, the second waiting for its actor's work.
            await act(async () => {
                byTestId('tour-back')!.click()
            })
            await until(() => step() === '3' && !byTestId('tour-next')!.hasAttribute('data-loading'), 20_000)
            await act(async () => {
                byTestId('tour-exit')!.click()
            })
            expect(byTestId('tour-report')!.getAttribute('data-misses')).toBe('0')
        } finally {
            clearInterval(working)
        }
    }, 40_000)

    it('holds the replayed step’s actor while Back rebuilds the world', async () => {
        // The actor is shown only on the first step, which Back from the third replays.
        const heldWhileBuilding: boolean[] = []
        const handle = await mount({ snapshot: () => heldWhileBuilding.push(heldByTour('fixture-early')) })
        await act(async () => {
            handle.current.tab!.onStart('actor-early')
        })
        await until(() => byTestId('tour-stage-actor') !== null)
        await next()
        await until(() => step() === '2')
        await next()
        await until(() => step() === '3')
        expect(heldByTour('fixture-early')).toBe(false)
        await act(async () => {
            byTestId('tour-back')!.click()
        })
        await until(() => heldWhileBuilding.length === 2, 10_000)
        // The start's build, and the replay's: both with that actor held.
        expect(heldWhileBuilding).toEqual([true, true])
        await until(() => step() === '2' && !byTestId('tour-next')!.hasAttribute('data-loading'), 20_000)
    }, 40_000)

    it("lets a replayed step's actor work though a later step shows it again", async () => {
        // A fake actor: it works, then idles, only while the tour does not hold it.
        const working = setInterval(() => {
            if (heldByTour('fixture-worker')) return
            publishActorLog('fixture-worker', {
                at: '2026-12-11T10:00:00.000Z',
                line: 'POST /w',
                note: 'Work',
                job: 'w1',
            })
            publishActorLog('fixture-worker', { at: '2026-12-11T10:00:01.000Z', line: 'GET', note: 'Idle', idle: true })
        }, 40)
        try {
            const handle = await mount({ snapshot: true })
            await act(async () => {
                handle.current.tab!.onStart('actor-twice')
            })
            await until(() => byTestId('tour-stage-actor')?.getAttribute('data-done') === 'true')
            await next()
            await until(() => step() === '2')
            await next()
            await until(() => step() === '3')
            // Back replays the first step, whose script waits for the actor's work: it must not be held there.
            await act(async () => {
                byTestId('tour-back')!.click()
            })
            await until(
                () =>
                    step() === '2' &&
                    byTestId('tour-back') !== null &&
                    !byTestId('tour-next')!.hasAttribute('data-loading'),
                20_000,
            )
            await act(async () => {
                byTestId('tour-exit')!.click()
            })
            expect(byTestId('tour-report')!.getAttribute('data-misses')).toBe('0')
        } finally {
            clearInterval(working)
        }
    }, 40_000)
})

describe('the pace (safeinsights/sssb#621)', () => {
    it("reads the old Fast switch's value as Fast, and keeps the viewer's choice", async () => {
        const handle = await mount({ speed: 'true' })
        expect(handle.current.tab!.speed).toBe('fast')
        expect(driverSpeed()).toBe(0.02)
        await act(async () => {
            handle.current.tab!.onSpeedChange('slow')
        })
        expect(handle.current.tab!.speed).toBe('slow')
        expect(driverSpeed()).toBe(1.6)
        expect(window.localStorage.getItem('app-simulator-tour-fast')).toBe('slow')
    })

    it('is Normal for a viewer who never chose', async () => {
        const handle = await mount({ speed: null })
        expect(handle.current.tab!.speed).toBe('normal')
        expect(driverSpeed()).toBe(1)
    })

    it("lays a tour's own pace over the kit's while it runs, and takes it away after", async () => {
        const handle = await mount()
        expect(tourPace()).toBe(DEFAULT_PACE)
        await act(async () => {
            handle.current.tab!.onStart('actor-plain')
        })
        await until(() => step() === '1')
        expect(tourPace()).toMatchObject({ typeCharMs: 77, cardDwellMs: 1_234, castAfterMs: 1_234 })
        expect(tourPace().clickBeforeMs).toBe(DEFAULT_PACE.clickBeforeMs)
        await act(async () => {
            byTestId('tour-exit')!.click()
        })
        expect(tourPace()).toBe(DEFAULT_PACE)
    })
})
