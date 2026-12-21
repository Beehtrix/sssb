import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MailItem } from '../../components/simulator/mail-app'
import enFramework from '../../i18n/messages/en.json'
import * as driver from './driver'
import { useSpotlight } from './spotlight'
import { startTour, useCanStartTour } from './start-tour'
import type { StageCardView } from './tour-stage'
import type { TourAction, TourStep } from './contracts'
import { holdOnNext, type TourStageSource, upcomingStage, useTours, type ToursHandle } from './use-tours'

/**
 * Scenes and start (safeinsights/sssb#620, #527): a tour's opening page, a switch told as a step of its own, the light
 * lit before a script that stays inside its target, the derail guard and the tour's own late navigation, an app's
 * `startTour`, and the strings the engine resolves for the email and actor cards (#622, #633).
 */

vi.mock('./driver', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./driver')>()
    return { ...actual, runScript: vi.fn(actual.runScript) }
})

// The spotlight as the engine asks for it, step by step: which selector it was handed, render by render.
vi.mock('./spotlight', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./spotlight')>()
    return { ...actual, useSpotlight: vi.fn(actual.useSpotlight) }
})

// The email and actor cards are drawn elsewhere: here they only report the view the overlay hands them.
const cardViews: StageCardView[] = []
vi.mock('./email-card', () => ({
    TourEmailCard: (props: StageCardView) => {
        cardViews.push(props)
        return <div data-testid="tour-stage-email" />
    },
}))
vi.mock('./actor-card', () => ({
    TourActorCard: (props: StageCardView) => {
        cardViews.push(props)
        return <div data-testid="tour-stage-actor" />
    },
}))

vi.mock('@sssb/app-config/tours', () => ({
    tours: [
        {
            // An opening page, then two steps; the first's script is watched (it must not run under the intro).
            id: 'opening',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            cast: [
                { person: 'person-a', roleKey: 'probe.role' },
                { person: 'person-b', roleKey: 'probe.role' },
            ],
            intro: { textKey: 'probe.intro' },
            steps: [
                { textKey: 'probe.one', script: [['pause', 1]] },
                { textKey: 'probe.two', script: [['pause', 2]] },
            ],
        },
        {
            // The bar's labels (safeinsights/sssb#664): the opening page's and a step's own, and the kit's otherwise.
            id: 'labels',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            intro: { textKey: 'probe.intro', nextKey: 'probe.begin' },
            steps: [
                { textKey: 'probe.one', nextKey: 'probe.send' },
                { textKey: 'probe.two' },
                { textKey: 'probe.one', nextKey: 'probe.done' },
            ],
        },
        {
            // A switch scene, then a step about the person picked.
            id: 'scene',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            cast: [
                { person: 'person-a', roleKey: 'probe.role' },
                { person: 'person-b', roleKey: 'probe.role' },
            ],
            steps: [
                { textKey: 'probe.one', switchTo: { person: 'person-a', reasonKey: 'probe.reason' } },
                { textKey: 'probe.two' },
            ],
        },
        {
            // Two scenes: the first in the app's own words, the second in the kit's; one cast member shows an address.
            id: 'scene-words',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            cast: [
                { person: 'person-a', roleKey: 'probe.role', showEmail: true },
                { person: 'person-b', roleKey: 'probe.role' },
            ],
            intro: { textKey: 'probe.intro' },
            steps: [
                {
                    textKey: 'probe.one',
                    switchTo: { person: 'person-a', reasonKey: 'probe.reason', titleKey: 'probe.sceneTitle' },
                },
                { textKey: 'probe.two', switchTo: { person: 'person-b', reasonKey: 'probe.reason' } },
            ],
        },
        {
            // Switch scenes the tour can never play: someone outside the cast; a spotlight on a switch step.
            id: 'scene-wrong',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            cast: [{ person: 'person-a', roleKey: 'probe.role' }],
            steps: [
                { textKey: 'probe.one', switchTo: { person: 'person-z', reasonKey: 'probe.reason' } },
                { textKey: 'probe.two' },
            ],
        },
        {
            id: 'scene-lit',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            cast: [{ person: 'person-a', roleKey: 'probe.role' }],
            steps: [
                {
                    textKey: 'probe.one',
                    spotlight: '[data-testid="app-form"]',
                    switchTo: { person: 'person-a', reasonKey: 'probe.reason' },
                },
                { textKey: 'probe.two' },
            ],
        },
        {
            // A switch step whose script shows a card: the card would cover the scene, so it is a miss.
            id: 'scene-card',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            cast: [{ person: 'person-a', roleKey: 'probe.role' }],
            steps: [
                {
                    textKey: 'probe.one',
                    switchTo: { person: 'person-a', reasonKey: 'probe.reason' },
                    script: [['showJob', 'fixture-sweep']],
                },
                { textKey: 'probe.two' },
            ],
        },
        {
            // An opening page over a first step whose Next clicks the app's button (the click guard's target).
            id: 'opening-click',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            intro: { textKey: 'probe.intro' },
            steps: [{ textKey: 'probe.one', advance: [['click', '[data-testid="app-go"]']] }, { textKey: 'probe.two' }],
        },
        {
            // Light before the script: the first step types inside its lit form; the second clicks outside it.
            id: 'light-first',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                {
                    textKey: 'probe.one',
                    spotlight: '[data-testid="app-form"]',
                    script: [
                        ['pause', 50],
                        ['type', '[data-testid="app-name"]', 'Ada Lovelace'],
                    ],
                },
                {
                    textKey: 'probe.two',
                    spotlight: '[data-testid="app-form"]',
                    script: [['click', '[data-testid="app-outside"]']],
                },
            ],
        },
        {
            // A light-first step whose form starts below the fold (safeinsights/sssb#668): the light reveals the form, and the
            // script's first action reveals a field near its top.
            id: 'light-first-fold',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                {
                    textKey: 'probe.one',
                    spotlight: '[data-testid="app-form"]',
                    script: [['type', '[data-testid="app-name"]', 'Ada']],
                },
                { textKey: 'probe.two' },
            ],
        },
        {
            // A lit step with no script: nothing races its light, so nothing waits for it.
            id: 'light-no-script',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [{ textKey: 'probe.one', spotlight: '[data-testid="app-form"]' }, { textKey: 'probe.two' }],
        },
        {
            // A first light whose script's click replaces the lit element (a keyed re-render).
            id: 'light-rekey',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                {
                    textKey: 'probe.one',
                    spotlight: '[data-testid="app-form"]',
                    script: [['click', '[data-testid="app-rekey"]']],
                },
                { textKey: 'probe.two' },
            ],
        },
        {
            // The first step's Next presses a button whose navigation lands after the driver has stopped (#527).
            id: 'late-nav',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                { textKey: 'probe.one', advance: [['click', '[data-testid="app-late-nav"]']] },
                { textKey: 'probe.two' },
            ],
        },
        {
            // The cards' resolved strings: an email by default, one with its extras and frame turned off, an actor.
            id: 'cards',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                { textKey: 'probe.one', advance: [['click', '[data-testid="app-send"]']] },
                { textKey: 'probe.two', script: [['showEmail', { to: 'person-a' }]] },
                {
                    textKey: 'probe.two',
                    script: [['showActor', { actor: 'fixture-actor', titleKey: 'probe.actor' }]],
                },
                {
                    textKey: 'probe.one',
                    script: [
                        [
                            'showActor',
                            {
                                actor: 'fixture-actor',
                                titleKey: 'probe.actor',
                                outside: { placeKey: 'probe.place', playedByKey: 'probe.played' },
                            },
                        ],
                    ],
                },
            ],
        },
        {
            // An email with its extras and its frame turned off, to an address the world knows no name for.
            id: 'cards-plain',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                { textKey: 'probe.one', advance: [['click', '[data-testid="app-send"]']] },
                {
                    textKey: 'probe.two',
                    script: [
                        [
                            'showEmail',
                            { to: 'nobody@example.test', show: { sent: false, banner: false }, outside: false },
                        ],
                    ],
                },
            ],
        },
    ],
}))

const messages = {
    ...enFramework,
    probe: {
        title: 'Probe tour',
        summary: 'What the probe is about',
        one: 'One',
        two: 'Two',
        role: 'Has a part',
        intro: 'You are about to watch the <b>probe</b>.',
        reason: 'Ada runs the desk, so the story starts with Ada.',
        actor: 'Fixture actor',
        place: 'The fixture yard',
        played: 'A fixture plays it',
        begin: 'Show me',
        send: 'Send the request',
        done: 'All done',
        sceneTitle: '{name} opens the desk',
    },
}

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    window.sessionStorage.clear()
    window.localStorage.removeItem('app-simulator-tour-problems')
    window.localStorage.removeItem('app-simulator-tour-fast')
    window.location.hash = ''
    cardViews.length = 0
    vi.mocked(driver.runScript).mockClear()
})

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const byTestId = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
// The light is one element for the whole tour (./spotlight.tsx), hidden while nothing is lit: `data-lit` says it is.
const lit = () => document.querySelector<HTMLElement>('[data-testid="tour-spotlight"][data-lit="true"]')
const step = () => byTestId('tour-progress')?.getAttribute('data-step') ?? null
/** A switch scene is up and waits for the viewer's Next. */
const waiting = () => byTestId('tour-scene-reason')?.getAttribute('data-waiting') === 'true'
const missTargets = () => [...document.querySelectorAll('[data-testid="tour-miss"]')].map((n) => n.textContent)
const marker = () =>
    JSON.parse(window.sessionStorage.getItem('app-simulator-tour') ?? 'null') as Record<string, unknown>
/** Wait for the world rather than for a clock: a loaded machine runs the driver's timers late. */
async function until(done: () => boolean, ms = 8_000) {
    const deadline = Date.now() + ms
    while (!done() && Date.now() < deadline) await act(() => sleep(25))
}
/** The scripts the driver was handed whose first action is this pause: which steps' scripts ran. */
const ranPause = (ms: number) =>
    vi.mocked(driver.runScript).mock.calls.filter(([script]) => script?.[0]?.[0] === 'pause' && script[0][1] === ms)

const row = (id: string, name: string) => ({
    key: `person:${id}`,
    name,
    email: `${id}@example.test`,
    role: 'member',
    tenantSlug: 'harbor',
    status: 'active' as const,
    hasAccount: true,
    unreadMail: 0,
})

interface Mounted {
    handle: { current: ToursHandle }
    /** Remount the engine (a host keyed by person), which resumes from the marker. */
    remount: () => Promise<void>
    /** Unmount everything. */
    unmount: () => void
}

async function mount(
    options: {
        tourId?: string
        fast?: boolean
        stage?: Partial<TourStageSource>
        app?: React.ReactNode
    } = {},
): Promise<Mounted> {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    if (options.fast !== false) window.localStorage.setItem('app-simulator-tour-fast', 'true')
    window.localStorage.setItem('app-simulator-tour-problems', 'true')
    const people = [row('person-a', 'Ada'), row('person-b', 'Bo')]
    const handle = {} as { current: ToursHandle }
    const remountRef = {} as { current: () => void }
    function Probe() {
        handle.current = useTours({
            stage: {
                people: () => people,
                viewpoint: () => 'person:person-b',
                select: async () => true,
                ...options.stage,
            },
        })
        return (
            <>
                {options.app}
                {handle.current.overlay}
            </>
        )
    }
    function Host() {
        const [key, setKey] = useState(0)
        remountRef.current = () => setKey((n) => n + 1)
        return <Probe key={key} />
    }
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={messages}>
                <MantineProvider>
                    <Host />
                </MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    let mounted = true
    const unmount = () => {
        if (!mounted) return
        mounted = false
        root.unmount()
        container.remove()
    }
    unmounts.push(unmount)
    if (options.tourId) {
        const tourId = options.tourId
        await act(async () => {
            handle.current.tab!.onStart(tourId)
        })
        await act(() => sleep(50))
    }
    return {
        handle,
        unmount,
        remount: async () => {
            await act(async () => {
                remountRef.current()
            })
            await act(() => sleep(50))
        },
    }
}

describe('useTours, the opening page (safeinsights/sssb#620)', () => {
    it("shows the tour's title, summary, length, cast and text, and runs nothing until the bar's Start", async () => {
        await mount({ tourId: 'opening' })
        const intro = byTestId('tour-intro')!
        expect(intro).not.toBeNull()
        expect(intro.textContent).toContain('Probe tour')
        expect(intro.textContent).toContain('What the probe is about')
        expect(byTestId('tour-intro-length')!.textContent).toBe('2 steps')
        expect(byTestId('tour-intro-text')!.innerHTML).toContain('<b>probe</b>')
        expect(byTestId('tour-intro-cast-person-a')!.textContent).toContain('Ada')
        expect(byTestId('tour-intro-cast-person-a')!.textContent).toContain('Has a part')
        expect(byTestId('tour-intro-how')!.textContent).toContain('Nothing changes in the app until you press it')
        // The first step has not begun: its script has not run, nothing is lit, and there is nowhere to go back to.
        await act(() => sleep(200))
        expect(ranPause(1)).toHaveLength(0)
        expect(byTestId('tour-back')!.hasAttribute('disabled')).toBe(true)
        expect(marker()).toMatchObject({ tourId: 'opening', idx: 0, intro: true })
        // The bar counts no step begun, and its Next says Start (safeinsights/sssb#664): the card has no button of its own.
        expect(step()).toBe('0')
        expect(byTestId('tour-next')!.textContent).toBe('Start')
        expect(intro.querySelector('button')).toBeNull()

        await act(async () => {
            byTestId('tour-next')!.click()
        })
        await until(() => ranPause(1).length === 1)
        expect(byTestId('tour-intro')).toBeNull()
        expect(step()).toBe('1')
        expect(marker()).not.toHaveProperty('intro')
    })

    it("says what Next does on the bar: the opening page's Start, a step's own label, Finish, else Next (safeinsights/sssb#664)", async () => {
        await mount({ tourId: 'labels' })
        const seen: string[] = []
        const label = () => byTestId('tour-next')!.textContent ?? ''
        seen.push(label())
        for (const at of ['1', '2', '3']) {
            await act(async () => {
                byTestId('tour-next')!.click()
            })
            await until(() => step() === at && !driver.isDriving())
            seen.push(label())
        }
        // The last step's own label wins over Finish: the app said what its last Next does.
        expect(seen).toEqual(['Show me', 'Send the request', 'Next', 'All done'])
        // Every label the tour can show is in the sizer, so Next is as wide as the widest from the start.
        const sizer = byTestId('tour-next-sizer')!.textContent ?? ''
        for (const text of ['Show me', 'Send the request', 'Next', 'All done']) expect(sizer).toContain(text)
    })

    it('says Next while the tour is derailed, where Next brings the story back rather than doing the step', async () => {
        await mount({ tourId: 'labels' })
        await act(async () => {
            byTestId('tour-next')!.click()
        })
        await until(() => step() === '1' && !driver.isDriving())
        expect(byTestId('tour-next')!.textContent).toBe('Send the request')
        // The viewer's own navigation, well after the tour last moved the page.
        await act(() => sleep(1_300))
        window.location.hash = '#elsewhere'
        await until(() => byTestId('tour-derailed') !== null)
        expect(byTestId('tour-next')!.textContent).toBe('Next')
    }, 20_000)

    it('says Start on the opening page and Finish on the last step when the tour names neither', async () => {
        await mount({ tourId: 'opening' })
        expect(byTestId('tour-next')!.textContent).toBe('Start')
        await act(async () => {
            byTestId('tour-next')!.click()
        })
        await until(() => step() === '1' && !driver.isDriving())
        expect(byTestId('tour-next')!.textContent).toBe('Next')
        await act(async () => {
            byTestId('tour-next')!.click()
        })
        await until(() => step() === '2' && !driver.isDriving())
        expect(byTestId('tour-next')!.textContent).toBe('Finish')
    })

    it('comes back on Back from the first step, and on a remount while it is up', async () => {
        const { remount } = await mount({ tourId: 'opening' })
        await act(async () => {
            byTestId('tour-next')!.click()
        })
        await until(() => ranPause(1).length === 1)
        // Back from the first step: the opening page again, its step not re-run.
        expect(byTestId('tour-back')!.hasAttribute('disabled')).toBe(false)
        await act(async () => {
            byTestId('tour-back')!.click()
        })
        expect(byTestId('tour-intro')).not.toBeNull()
        expect(marker()).toMatchObject({ idx: 0, intro: true })
        // A remount (a reload, on a server host) resumes onto it, not onto the step.
        await remount()
        expect(byTestId('tour-intro')).not.toBeNull()
        await act(() => sleep(200))
        expect(ranPause(1)).toHaveLength(1)
    })

    it('resumes a marker that names an opening page the tour no longer has on its first step', async () => {
        // Written while the tour had an intro; the tour has since lost it (a deploy, a reload).
        window.sessionStorage.setItem('app-simulator-tour', JSON.stringify({ tourId: 'scene', idx: 0, intro: true }))
        await mount()
        await until(() => waiting())
        expect(byTestId('tour-intro')).toBeNull()
        expect(step()).toBe('1')
    })

    it("takes a click under it on the first step's target as a stray click, not as Start", async () => {
        await mount({ tourId: 'opening-click', app: <button type="button" data-testid="app-go" /> })
        expect(byTestId('tour-intro')).not.toBeNull()
        // The point lies on the first step's advance target (no layout here: the hit test is the page's answer).
        const original = document.elementsFromPoint
        document.elementsFromPoint = () => [byTestId('app-go')!]
        try {
            await act(async () => {
                byTestId('tour-shield')!.dispatchEvent(
                    new MouseEvent('click', { bubbles: true, clientX: 5, clientY: 5 }),
                )
            })
        } finally {
            document.elementsFromPoint = original
        }
        expect(byTestId('tour-guard')).not.toBeNull()
        expect(byTestId('tour-intro')).not.toBeNull()
        expect(step()).toBe('0')
    })

    it('counts no step run when the viewer leaves from it', async () => {
        await mount({ tourId: 'opening' })
        await act(async () => {
            byTestId('tour-exit')!.click()
        })
        expect(byTestId('tour-intro')).toBeNull()
        expect(byTestId('tour-report')!.textContent).toContain('0 steps')
    })
})

describe('useTours, a switch scene (safeinsights/sssb#620)', () => {
    it('shows the pick and the reason, and waits: the cursor picks the tile only after Next', async () => {
        const select = vi.fn(async () => true)
        await mount({ tourId: 'scene', stage: { select } })
        await until(() => waiting())
        expect(byTestId('tour-stage-cast')!.querySelector('button')).toBeNull()
        // The tour's first scene, in the kit's words: nobody came before it (safeinsights/sssb#679).
        expect(byTestId('tour-scene-next')!.textContent).toBe('You start as Ada')
        expect(byTestId('tour-scene-reason')!.textContent).toBe('Ada runs the desk, so the story starts with Ada.')
        expect(byTestId('tour-cast-person-a')!.getAttribute('data-next')).toBe('true')
        expect(byTestId('tour-cast-person-b')!.getAttribute('data-next')).toBeNull()
        // Nothing moves on its own.
        await act(() => sleep(300))
        expect(select).not.toHaveBeenCalled()
        expect(driver.isDriving()).toBe(false)

        const seen: Array<string | null> = []
        await act(async () => {
            byTestId('tour-next')!.click()
        })
        // The scene stays up while the cursor picks, its reason with it, no longer waiting; the marker has moved on.
        seen.push(byTestId('tour-scene-reason')?.textContent ?? null)
        seen.push(waiting() ? 'still waiting' : 'gone')
        expect(marker()).toMatchObject({ idx: 1 })
        await until(() => step() === '2' && byTestId('tour-stage-cast') === null)
        expect(seen).toEqual(['Ada runs the desk, so the story starts with Ada.', 'gone'])
        expect(select).toHaveBeenCalledExactlyOnceWith('person:person-a')
        expect(missTargets()).toEqual([])
    })

    it('records a pick it can never make once, shows no scene, and stays on the step', async () => {
        const select = vi.fn(async () => true)
        await mount({ tourId: 'scene-wrong', stage: { select } })
        await until(() => missTargets().length > 0)
        expect(byTestId('tour-stage-cast')).toBeNull()
        await act(async () => {
            byTestId('tour-next')!.click()
        })
        await until(() => byTestId('tour-next')?.getAttribute('data-loading') !== 'true' && !driver.isDriving())
        await act(() => sleep(100))
        expect(missTargets()).toEqual([expect.stringContaining('person-z (not in the cast)')])
        expect(select).not.toHaveBeenCalled()
        expect(step()).toBe('1')
    })

    it("shows no card in a switch step's script: a show action there is a miss", async () => {
        await mount({ tourId: 'scene-card', stage: { jobs: async () => [] } })
        await until(() => missTargets().some((text) => text?.includes('the step is a switch')))
        expect(missTargets()).toEqual([expect.stringContaining('the step is a switch')])
        expect(byTestId('tour-stage-job-card')).toBeNull()
        await until(() => waiting())
    })

    it('lights nothing on a switch step: a spotlight there is a miss', async () => {
        await mount({ tourId: 'scene-lit', app: <form data-testid="app-form" /> })
        await until(() => waiting())
        await act(() => sleep(100))
        expect(missTargets()).toEqual([expect.stringContaining('(a switch step)')])
        expect(lit()).toBeNull()
    })
})

describe('useTours, a miss the step records as the engine mounts', () => {
    it('is kept when a resume at mount enters a switch step with a spotlight', async () => {
        // A marker another page load left: the mount resumes its step, which records its miss as it begins.
        window.sessionStorage.setItem(
            'app-simulator-tour',
            JSON.stringify({ tourId: 'scene-lit', idx: 0, misses: [], baselines: {}, entries: {}, pageLoad: 'other' }),
        )
        await mount({ app: <form data-testid="app-form" /> })
        await until(() => waiting())
        await act(() => sleep(100))
        expect(missTargets()).toEqual([expect.stringContaining('(a switch step)')])
    })
})

describe('useTours, light before the script', () => {
    it('lights first when the script stays inside the target, and after a script that reaches outside it', async () => {
        const app = (
            <>
                <form data-testid="app-form">
                    <input data-testid="app-name" />
                </form>
                <button type="button" data-testid="app-outside" />
            </>
        )
        // Presentation speed, so the script is still typing when we look.
        await mount({ tourId: 'light-first', fast: false, app })
        await until(() => lit() !== null, 2_000)
        const typedSoFar = (byTestId('app-name') as HTMLInputElement).value
        expect(typedSoFar).not.toBe('Ada Lovelace')
        expect(lit()).not.toBeNull()
        await until(() => (byTestId('app-name') as HTMLInputElement).value === 'Ada Lovelace' && !driver.isDriving())

        // The second step clicks outside the form: dark until its script ends, then lit.
        driver.requestFastForward()
        await act(async () => {
            byTestId('tour-next')!.click()
        })
        await until(() => step() === '2')
        const litWhileDriving = driver.isDriving() ? lit() !== null : null
        await until(() => !driver.isDriving())
        await until(() => lit() !== null)
        expect(litWhileDriving).not.toBe(true)
        expect(lit()).not.toBeNull()
    }, 30_000)
})

/**
 * A page that scrolls, for the light-first race (safeinsights/sssb#668): happy-dom has no layout, so the form, its field
 * and the tour bar say where they are, from one scroll offset. A smooth `scrollIntoView` glides there over `GLIDE_MS`,
 * and a second one, as in a browser, cancels the first where it stands and glides from there to its own target. The
 * glide is a long one, as a browser's smooth scroll over a long way can be: long enough that the light's scroll, which
 * starts at the light's first poll, is still under way when the script's first action reveals its field after the
 * driver's `runStartMs` (350 ms at Normal, 560 ms at Slow). That overlap is the race; Fast jumps, so it has none.
 */
const GLIDE_MS = 900

function scrollingPage() {
    const vh = window.innerHeight
    const BAR = 76
    // Page y and height of each element, below the fold: the field sits near the top of a 400 px form.
    const place: Record<string, [number, number]> = { 'app-form': [vh + 600, 400], 'app-name': [vh + 610, 30] }
    let offset = 0
    let glide: { from: number; to: number; start: number } | null = null
    const scrolls: Array<{ id: string; behavior: string | undefined }> = []
    const now = () => {
        if (glide) {
            const t = Math.min(1, (performance.now() - glide.start) / GLIDE_MS)
            offset = glide.from + (glide.to - glide.from) * t
            if (t >= 1) glide = null
        }
        return offset
    }
    const rect = (top: number, height: number) =>
        ({
            top,
            bottom: top + height,
            left: 100,
            right: 500,
            width: 400,
            height,
            x: 100,
            y: top,
            toJSON: () => ({}),
        }) as DOMRect
    const rectBefore = Element.prototype.getBoundingClientRect
    const scrollBefore = Element.prototype.scrollIntoView
    const pointBefore = document.elementsFromPoint
    Element.prototype.getBoundingClientRect = function (this: Element) {
        const id = this.getAttribute('data-testid') ?? ''
        if (id === 'tour-bar') return rect(vh - BAR, BAR)
        const at = place[id]
        return at ? rect(at[0] - now(), at[1]) : rectBefore.call(this)
    }
    Element.prototype.scrollIntoView = function (this: HTMLElement, arg?: boolean | ScrollIntoViewOptions) {
        const id = this.getAttribute('data-testid') ?? ''
        const at = place[id]
        if (!at) return
        const options = typeof arg === 'object' ? arg : {}
        scrolls.push({ id, behavior: options.behavior })
        const marginTop = parseFloat(this.style.scrollMarginTop) || 0
        const marginBottom = parseFloat(this.style.scrollMarginBottom) || 0
        const from = now()
        const top = at[0] - from
        const bottom = top + at[1]
        let to = from
        if (options.block === 'start') to = at[0] - marginTop
        else if (bottom + marginBottom > vh) to = from + bottom + marginBottom - vh
        else if (top - marginTop < 0) to = from + top - marginTop
        to = Math.max(0, to)
        if (options.behavior === 'smooth') glide = { from, to, start: performance.now() }
        else {
            glide = null
            offset = to
        }
    }
    // Nothing pinned, nothing covering: the bar alone bounds the band.
    document.elementsFromPoint = () => []
    // Frames at a screen's pace: happy-dom runs them back to back, where a gliding target looks still between two.
    const frameBefore = window.requestAnimationFrame
    window.requestAnimationFrame = ((callback: FrameRequestCallback) =>
        setTimeout(() => callback(performance.now()), 16)) as unknown as typeof window.requestAnimationFrame
    return {
        scrolls,
        /** Where an element is now, in the viewport. */
        rectOf: (id: string) => rect(place[id]![0] - now(), place[id]![1]),
        barTop: vh - BAR,
        restore() {
            Element.prototype.getBoundingClientRect = rectBefore
            Element.prototype.scrollIntoView = scrollBefore
            document.elementsFromPoint = pointBefore
            window.requestAnimationFrame = frameBefore
        },
    }
}

describe('useTours, a light-first step whose target is below the fold (safeinsights/sssb#668)', () => {
    const app = (
        <form data-testid="app-form">
            <input data-testid="app-name" />
        </form>
    )

    it.each(['slow', 'normal', 'fast'])(
        'at %s: the form ends in view, lit, with no miss, after one scroll',
        async (speed) => {
            const page = scrollingPage()
            try {
                window.localStorage.setItem('app-simulator-tour-fast', speed)
                await mount({ tourId: 'light-first-fold', fast: false, app })
                await until(
                    () => (byTestId('app-name') as HTMLInputElement | null)?.value === 'Ada' && !driver.isDriving(),
                    15_000,
                )
                // The light's own check comes once its fade is in: give it that.
                await act(() => sleep(600))
                const form = page.rectOf('app-form')
                expect(missTargets()).toEqual([])
                expect(form.top).toBeGreaterThanOrEqual(0)
                expect(form.bottom).toBeLessThanOrEqual(page.barTop)
                expect(lit()).not.toBeNull()
                // One reveal serves both: the field is in view once the form is, so the script's own reveal does not scroll.
                expect(page.scrolls.map((scroll) => scroll.id)).toEqual(['app-form'])
            } finally {
                page.restore()
            }
        },
        30_000,
    )
})

describe('useTours, Next while a light-first step waits for its light (safeinsights/sssb#668)', () => {
    it("fast-forwards the step's script rather than skipping it", async () => {
        const page = scrollingPage()
        try {
            const app = (
                <form data-testid="app-form">
                    <input data-testid="app-name" />
                </form>
            )
            window.localStorage.setItem('app-simulator-tour-fast', 'normal')
            await mount({ tourId: 'light-first-fold', fast: false, app })
            // Still waiting: the light's long scroll is under way, and the script has not begun.
            expect((byTestId('app-name') as HTMLInputElement).value).toBe('')
            await act(async () => {
                byTestId('tour-next')!.click()
            })
            const pressed = Date.now()
            await until(() => step() === '2')
            expect(step()).toBe('2')
            expect((byTestId('app-name') as HTMLInputElement).value).toBe('Ada')
            // Next cut the wait short: it did not sit out the light's scroll and fade (about 1.5 s here).
            expect(Date.now() - pressed).toBeLessThan(1_100)
        } finally {
            page.restore()
        }
    }, 30_000)
})

describe('useTours, a lit step with no script', () => {
    it('does not wait for its light: the step settles at once, its place in the resume marker', async () => {
        const page = scrollingPage()
        try {
            window.localStorage.setItem('app-simulator-tour-fast', 'normal')
            await mount({ tourId: 'light-no-script', fast: false, app: <form data-testid="app-form" /> })
            // The light's long scroll and fade take well over a second here; the step's place is written before it ends.
            await until(() => marker()?.['place'] !== undefined, 400)
            expect(marker()?.['place']).toBeDefined()
        } finally {
            page.restore()
        }
    }, 30_000)
})

describe('useTours, a light-first target the app replaces before the light first finds it', () => {
    it('starts the script once the light settles on the new node, not at the cap', async () => {
        let rekey: () => void = () => undefined
        function App() {
            const [version, setVersion] = useState(0)
            rekey = () => setVersion((n) => n + 1)
            return (
                <form key={version} data-testid="app-form" data-version={version}>
                    <input data-testid="app-name" />
                </form>
            )
        }
        // The app re-keys its form just after the step lights it, before the light's first poll (60 ms) finds it.
        const form = '[data-testid="app-form"]'
        const actual = vi.mocked(useSpotlight).getMockImplementation()!
        let rekeyed = false
        vi.mocked(useSpotlight).mockImplementation((options) => {
            if (options.spotlight === form && !rekeyed) {
                rekeyed = true
                setTimeout(() => act(() => rekey()), 5)
            }
            return actual(options)
        })
        try {
            const started = Date.now()
            await mount({ tourId: 'light-first', app: <App /> })
            await until(() => (byTestId('app-name') as HTMLInputElement | null)?.value === 'Ada Lovelace', 8_000)
            expect(rekeyed).toBe(true)
            expect(byTestId('app-form')?.getAttribute('data-version')).toBe('1')
            expect((byTestId('app-name') as HTMLInputElement).value).toBe('Ada Lovelace')
            // Well inside the cap (about 3.9 s at Fast), which keying the wait by the old node would have waited out.
            expect(Date.now() - started).toBeLessThan(2_000)
        } finally {
            vi.mocked(useSpotlight).mockImplementation(actual)
        }
    }, 30_000)
})

describe('useTours, a first light whose element the script replaced', () => {
    it('keeps the spotlight on its selector while the script replaces the lit element (the light finds the new one)', async () => {
        function App() {
            const [version, setVersion] = useState(0)
            return (
                <form key={version} data-testid="app-form" data-version={version}>
                    <button type="button" data-testid="app-rekey" onClick={() => setVersion((n) => n + 1)} />
                </form>
            )
        }
        vi.mocked(useSpotlight).mockClear()
        await mount({ tourId: 'light-rekey', app: <App /> })
        await until(() => byTestId('app-form')?.getAttribute('data-version') === '1' && !driver.isDriving())
        await act(() => sleep(100))
        // What the engine handed the spotlight, render by render, with repeats folded.
        const asked = vi
            .mocked(useSpotlight)
            .mock.calls.map(([options]) => options.spotlight)
            .filter((value, index, all) => index === 0 || all[index - 1] !== value)
        const form = '[data-testid="app-form"]'
        // Lit first, and never dark after: the light itself moves to the new form (./spotlight.tsx), with no fade.
        expect(asked.slice(asked.indexOf(form))).toEqual([form])
    })
})

describe("useTours, the derail guard and the tour's own navigation (safeinsights/sssb#527)", () => {
    it("takes a navigation the tour's Next causes after the driver stops as the tour's, not the viewer's", async () => {
        // The app's button navigates a render later, as a person switch does on the static host.
        const app = (
            <button
                type="button"
                data-testid="app-late-nav"
                onClick={() => {
                    setTimeout(() => {
                        window.location.hash = '#after-the-switch'
                    }, 150)
                }}
            />
        )
        await mount({ tourId: 'late-nav', app })
        await act(async () => {
            byTestId('tour-next')!.click()
        })
        await until(() => step() === '2' && !driver.isDriving())
        await until(() => window.location.hash === '#after-the-switch')
        // Three polls on: still on the story's path.
        await act(() => sleep(1_300))
        expect(byTestId('tour-derailed')).toBeNull()

        // The viewer's own navigation, well after the tour last moved the page, still derails.
        window.location.hash = '#elsewhere'
        await until(() => byTestId('tour-derailed') !== null)
        expect(byTestId('tour-derailed')).not.toBeNull()
    }, 20_000)
})

describe('startTour and useCanStartTour (safeinsights/sssb#620)', () => {
    it("start a tour from the app's own page while an engine is mounted, and do nothing without one", async () => {
        const seen = {} as { current: boolean }
        function Button() {
            seen.current = useCanStartTour('opening')
            return null
        }
        // No engine: nothing can start.
        expect(startTour('opening')).toBe(false)

        const { unmount } = await mount({ app: <Button /> })
        expect(seen.current).toBe(true)
        expect(startTour('no-such-tour')).toBe(false)
        let started = false
        await act(async () => {
            started = startTour('opening')
        })
        await act(() => sleep(50))
        expect(started).toBe(true)
        expect(byTestId('tour-intro')).not.toBeNull()

        act(unmount)
        expect(startTour('opening')).toBe(false)
    })
})

describe('useTours, what the email and actor cards are handed (safeinsights/sssb#622, #633)', () => {
    it('resolves From, To, the extras and the outside frame, with the defaults and with each override', async () => {
        const mail: MailItem[] = []
        const send = () =>
            mail.unshift({
                id: 'mail-1',
                to: 'person-a@example.test',
                subject: 'REF-7',
                at: '2026-12-11T10:00:00.000Z',
                html: '<p>REF-7</p>',
            })
        await mount({
            tourId: 'cards',
            stage: { mail: async () => [...mail], mailFrom: 'Probe Desk <desk@example.test>' },
            app: <button type="button" data-testid="app-send" onClick={send} />,
        })
        await act(async () => {
            byTestId('tour-next')!.click()
        })
        await until(() => byTestId('tour-stage-email') !== null)
        expect(cardViews.at(-1)).toMatchObject({
            variant: 'email',
            to: 'Ada <person-a@example.test>',
            from: 'Probe Desk <desk@example.test>',
            show: { sent: true, banner: true },
            outside: { badge: 'Outside the app', place: 'Email', playedBy: "Played by the demo's Simulator" },
        })

        await act(async () => {
            byTestId('tour-next')!.click()
        })
        await until(() => byTestId('tour-stage-actor') !== null)
        expect(cardViews.at(-1)).toMatchObject({
            variant: 'actor',
            title: 'Fixture actor',
            outside: { badge: 'Outside the app', place: 'Fixture actor', playedBy: "Played by the demo's Simulator" },
        })
        await act(async () => {
            byTestId('tour-next')!.click()
        })
        await until(() => step() === '4' && byTestId('tour-stage-actor') !== null)
        await until(() => (cardViews.at(-1) as { outside?: { place?: string } }).outside?.place === 'The fixture yard')
        expect(cardViews.at(-1)).toMatchObject({
            outside: { place: 'The fixture yard', playedBy: 'A fixture plays it' },
        })
    }, 30_000)

    it("has no From line without the host's mailFrom, and hands on the show flags and outside: false", async () => {
        const mail: MailItem[] = []
        const send = () =>
            mail.unshift({
                id: 'mail-2',
                to: 'nobody@example.test',
                subject: 'Hello',
                at: '2026-12-11T10:00:00.000Z',
                html: '',
            })
        await mount({
            tourId: 'cards-plain',
            stage: { mail: async () => [...mail] },
            app: <button type="button" data-testid="app-send" onClick={send} />,
        })
        await act(async () => {
            byTestId('tour-next')!.click()
        })
        await until(() => byTestId('tour-stage-email') !== null)
        expect(cardViews.at(-1)).toMatchObject({
            variant: 'email',
            to: 'nobody@example.test',
            from: null,
            show: { sent: false, banner: false },
            outside: null,
        })
    }, 20_000)
})

describe('useTours, the words and the backdrop of a switch scene (safeinsights/sssb#679, #674)', () => {
    it("names the person in the app's own words on the first scene, the kit's on a later one, and shows an address only where asked", async () => {
        await mount({ tourId: 'scene-words' })
        // The opening page lists the cast with the same rule.
        expect(byTestId('tour-intro-cast-person-a')!.textContent).toContain('person-a@example.test')
        expect(byTestId('tour-intro-cast-person-b')!.textContent).not.toContain('@')
        await act(async () => {
            byTestId('tour-next')!.click()
        })
        await until(() => waiting())
        expect(byTestId('tour-scene-next')!.textContent).toBe('Ada opens the desk')
        expect(byTestId('tour-cast-person-a')!.textContent).toContain('person-a@example.test')
        expect(byTestId('tour-cast-person-b')!.textContent).not.toContain('@')
        await act(async () => {
            byTestId('tour-next')!.click()
        })
        await until(() => step() === '2' && waiting())
        expect(byTestId('tour-scene-next')!.textContent).toBe('Next, you are Bo')
    })

    it('holds one backdrop from the opening page into the first scene: the page is never bright between them', async () => {
        await mount({ tourId: 'scene-words' })
        expect(byTestId('tour-stage-backdrop')!.getAttribute('data-kind')).toBe('scene')
        // Every change the page goes through between Start and the scene, read as it happens: is the dim there?
        const seen: Array<string | null> = []
        const observer = new MutationObserver(() => {
            seen.push(byTestId('tour-stage-backdrop')?.getAttribute('data-kind') ?? null)
        })
        observer.observe(document.body, { childList: true, subtree: true, attributes: true })
        try {
            await act(async () => {
                byTestId('tour-next')!.click()
            })
            await until(() => waiting())
        } finally {
            observer.disconnect()
        }
        expect(waiting()).toBe(true)
        expect(seen.length).toBeGreaterThan(0)
        expect(seen.filter((kind) => kind !== 'scene')).toEqual([])
    })

    it('lets the backdrop go when the next step shows no card first', async () => {
        await mount({ tourId: 'opening' })
        expect(byTestId('tour-stage-backdrop')).not.toBeNull()
        await act(async () => {
            byTestId('tour-next')!.click()
        })
        await until(() => step() === '1' && byTestId('tour-stage-backdrop') === null)
        expect(byTestId('tour-stage-backdrop')).toBeNull()
    })
})

describe('holdOnNext: what the backdrop holds for when Next takes a card down', () => {
    const card = { textKey: 'x', script: [['showEmail', { to: 'p' }]] } as TourStep
    const plain = { textKey: 'x', script: [['click', '#go']] } as TourStep
    it.each([
        ['no advance, a card next', undefined, card, { now: 'card', afterCast: 'card' }],
        ['no advance, nothing next', undefined, plain, { now: null, afterCast: null }],
        ['no advance, the last step', undefined, undefined, { now: null, afterCast: null }],
        ['an advance that clicks first', [['click', '#go']], card, { now: null, afterCast: null }],
        // The switcher is a card of the advance's own: it is held for, then what the next step opens with.
        ['a quick switch, nothing after', [['switchTo', 'p']], plain, { now: 'scene', afterCast: null }],
        ['a quick switch, then a card', [['switchTo', 'p']], card, { now: 'scene', afterCast: 'card' }],
        [
            'a switch and then a click',
            [
                ['switchTo', 'p'],
                ['click', '#go'],
            ],
            card,
            { now: 'scene', afterCast: null },
        ],
    ] as const)('%s', (_what, advance, after, hold) => {
        expect(holdOnNext(advance as TourAction[] | undefined, after)).toEqual(hold)
    })
})

describe('upcomingStage: the card a step opens with, when nothing runs before it', () => {
    it.each([
        ['a scene with no script', { textKey: 'x', switchTo: { person: 'p', reasonKey: 'r' } }, 0, 'scene'],
        [
            'a scene whose script has run',
            { textKey: 'x', script: [['pause', 1]], switchTo: { person: 'p', reasonKey: 'r' } },
            1,
            'scene',
        ],
        [
            'a scene after a script still to run',
            { textKey: 'x', script: [['pause', 1]], switchTo: { person: 'p', reasonKey: 'r' } },
            0,
            null,
        ],
        ['an email first', { textKey: 'x', script: [['showEmail', { to: 'p' }]] }, 0, 'card'],
        [
            'an actor first',
            {
                textKey: 'x',
                script: [
                    ['showActor', { actor: 'a', titleKey: 't' }],
                    ['pause', 1],
                ],
            },
            0,
            'card',
        ],
        ['a job first', { textKey: 'x', script: [['showJob', 'kind']] }, 0, 'card'],
        [
            'a click before the card',
            {
                textKey: 'x',
                script: [
                    ['click', '#go'],
                    ['showEmail', { to: 'p' }],
                ],
            },
            0,
            null,
        ],
        ['no card at all', { textKey: 'x', script: [['click', '#go']] }, 0, null],
        ['nothing', { textKey: 'x' }, 0, null],
    ] as const)('%s', (_what, step, from, kind) => {
        expect(upcomingStage(step as TourStep, from)).toBe(kind)
    })
})
