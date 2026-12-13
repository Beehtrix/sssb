import { loadAppMessages } from '@sssb/app-config/messages'
import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import { mergeMessages } from '../../i18n/messages'
import type { Person } from './people-app'
import { SimulatorPanel, type SimulatorFocus } from './simulator-panel'

/**
 * A running tour narrows the panel to what it is about (safeinsights/sssb#521): its cast's people in cast order, its
 * tabs and Tours, its kinds of work, each with a count of what it hid; and it may hide the pill, opening the panel
 * through `expandRequest` instead. With no focus everything shows.
 */

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    window.localStorage.clear()
})

const person = (id: string, name: string): Person => ({
    key: `person:${id}`,
    name,
    email: `${id}@example.test`,
    role: 'member',
    tenantSlug: 'harbor',
    status: 'active',
    hasAccount: true,
    unreadMail: 0,
})

const people = [
    person('person-steward', 'Ada Steward'),
    person('person-wharf', 'Bo Wharf'),
    person('person-depot', 'Cy Depot'),
]
const job = (id: string, kind: string) => ({
    id,
    kind,
    status: 'completed',
    tenantSlug: 'harbor',
    orgSlug: 'lakeside',
    createdAt: '2026-12-11T00:00:00.000Z',
    timeline: [],
})

async function renderPanel(
    initialFocus: SimulatorFocus | undefined,
    options: { viewpoint?: string; storedTab?: string } = {},
) {
    const tabChanges: string[] = []
    const setFocus = {} as { current: (focus: SimulatorFocus | undefined) => void }
    const messages = mergeMessages(enFramework, await loadAppMessages('en'))
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    // Expanded on the People tab, as the panel remembers it.
    window.localStorage.setItem('app-simulator-collapsed', 'false')
    if (options.storedTab) window.localStorage.setItem('app-simulator-tab', options.storedTab)
    const request = {} as { current: () => void }
    function Host() {
        const [expandRequest, setExpandRequest] = useState(0)
        const [focus, setFocusState] = useState(initialFocus)
        setFocus.current = setFocusState
        request.current = () => setExpandRequest((count) => count + 1)
        return (
            <SimulatorPanel
                people={people}
                viewpoint={options.viewpoint ?? null}
                signedIn={false}
                onSelect={() => {}}
                mail={{
                    emails: [],
                    scope: 'all',
                    onScopeChange: () => {},
                    personEmail: null,
                    onOpenLink: () => {},
                    onSeen: () => {},
                }}
                jobs={{ jobs: [job('j1', 'fixture-dredge'), job('j2', 'fixture-tow')], held: false }}
                tours={{
                    tours: [],
                    activeId: null,
                    speed: 'normal',
                    onSpeedChange: () => {},
                    showProblems: false,
                    onShowProblemsChange: () => {},
                    onStart: () => {},
                }}
                focus={focus}
                onTabChange={(tab) => tabChanges.push(tab)}
                expandRequest={expandRequest}
            />
        )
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
    unmounts.push(() => {
        root.unmount()
        container.remove()
    })
    const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
    const others = () =>
        [...container.querySelectorAll('[data-testid="simulator-focus-others"]')].map((n) => n.textContent)
    return { container, byTestId, others, request, tabChanges, setFocus }
}

describe('SimulatorPanel: a running tour focus', () => {
    it("shows only the cast, in the cast's order, and counts the others", async () => {
        const { container, others } = await renderPanel({ people: ['person:person-depot', 'person:person-steward'] })
        const rows = [...container.querySelectorAll('[data-testid^="people-person-"]')].map((row) =>
            row.getAttribute('data-testid'),
        )
        expect(rows).toEqual(['people-person-depot', 'people-person-steward'])
        expect(others()).toEqual(['1 other hidden during this tour'])
    })

    it('keeps the listed tabs and Tours, and lists only the focused kinds of work', async () => {
        const { byTestId, others } = await renderPanel({ tabs: ['people', 'jobs'], jobKinds: ['fixture-tow'] })
        expect(byTestId('simulator-tab-people')).not.toBeNull()
        expect(byTestId('simulator-tab-jobs')).not.toBeNull()
        expect(byTestId('simulator-tab-mail')).toBeNull()
        // Tours always stays, so the tour that is running can be seen in its own tab.
        expect(byTestId('simulator-tab-tours')).not.toBeNull()
        expect(others()).toEqual(['1 other hidden during this tour'])

        await act(async () => {
            byTestId('simulator-tab-jobs')!.click()
        })
        const text = byTestId('simulator-panel')!.textContent ?? ''
        expect(text).toContain('fixture-tow')
        expect(text).not.toContain('fixture-dredge')
    })

    it('keeps the person the app shows now, cast or not', async () => {
        const { container } = await renderPanel(
            { people: ['person:person-depot'] },
            { viewpoint: 'person:person-wharf' },
        )
        const rows = [...container.querySelectorAll('[data-testid^="people-person-"]')].map((row) =>
            row.getAttribute('data-testid'),
        )
        expect(rows).toEqual(['people-person-depot', 'people-person-wharf'])
    })

    it("never shows a hidden tab's content: a remembered tab outside the focus gives way to the first it keeps", async () => {
        const { byTestId } = await renderPanel({ tabs: ['jobs'] }, { storedTab: 'mail' })
        const panel = byTestId('simulator-panel')!
        expect(byTestId('simulator-tab-mail')).toBeNull()
        expect(panel.textContent).toContain('fixture-tow')
    })

    it('tells the host which tab shows, as a focus moves it away and when the focus lifts', async () => {
        const { tabChanges, setFocus } = await renderPanel({ tabs: ['jobs'] }, { storedTab: 'mail' })
        expect(tabChanges).toEqual(['mail', 'jobs'])
        await act(async () => setFocus.current(undefined))
        expect(tabChanges).toEqual(['mail', 'jobs', 'mail'])
    })

    it('falls back to a tab this host has, never to one the tour names that it lacks', async () => {
        const { byTestId } = await renderPanel({ tabs: ['actors', 'jobs'] }, { storedTab: 'mail' })
        expect(byTestId('simulator-panel')!.textContent).toContain('fixture-tow')
    })

    it('shows everything with no focus', async () => {
        const { container, byTestId, others } = await renderPanel(undefined)
        expect(container.querySelectorAll('[data-testid^="people-person-"]')).toHaveLength(3)
        expect(byTestId('simulator-tab-mail')).not.toBeNull()
        expect(others()).toEqual([])
    })

    it('hides the pill on request, and opens and closes on each expand request', async () => {
        const { byTestId, request } = await renderPanel({ pill: 'hidden' })
        // Open, as remembered: a pill is never shown while the panel is open anyway. Close it through a request.
        await act(async () => request.current())
        expect(byTestId('simulator-panel')).toBeNull()
        expect(byTestId('simulator-pill')).toBeNull()
        await act(async () => request.current())
        expect(byTestId('simulator-panel')).not.toBeNull()
    })
})
