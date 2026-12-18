import { loadAppMessages } from '@sssb/app-config/messages'
import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import { mergeMessages } from '../../i18n/messages'
import { SimulatorPanel, type CoachmarkSetting } from './simulator-panel'

/**
 * A host wires the tabs it serves (the kit's server host wires every framework tab): every other tab is
 * left out of the strip, and a tab remembered from a host that showed it falls back to People.
 */

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    window.localStorage.clear()
    vi.restoreAllMocks()
})

async function renderPanel(extra: { onLocaleChange?: (locale: string) => void } = {}): Promise<HTMLElement> {
    const messages = mergeMessages(enFramework, await loadAppMessages('en'))
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={messages}>
                <MantineProvider>
                    <SimulatorPanel
                        people={[]}
                        viewpoint={null}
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
                        jobs={{ jobs: [], held: false }}
                        {...extra}
                    />
                </MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => {
        root.unmount()
        container.remove()
    })
    return container
}

const tab = (container: HTMLElement, id: string) => container.querySelector(`[data-testid="simulator-tab-${id}"]`)

describe('SimulatorPanel: the tabs a host wires', () => {
    it('shows People and the wired tabs, and leaves every other tab out', async () => {
        window.localStorage.setItem('app-simulator-collapsed', 'false')
        const container = await renderPanel()
        for (const id of ['people', 'mail', 'jobs']) expect(tab(container, id), id).not.toBeNull()
        for (const id of ['messages', 'events', 'hooks', 'errors', 'snapshots', 'tours']) {
            expect(tab(container, id), id).toBeNull()
        }
    })

    it('falls back to People when the remembered tab is one this host does not show', async () => {
        window.localStorage.setItem('app-simulator-collapsed', 'false')
        window.localStorage.setItem('app-simulator-tab', 'hooks')
        const container = await renderPanel()
        expect(container.querySelector('[data-testid="simulator-people"]')).not.toBeNull()
    })

    it('shows the language switch the host wires, with every locale the app serves', async () => {
        window.localStorage.setItem('app-simulator-collapsed', 'false')
        const container = await renderPanel({ onLocaleChange: () => {} })
        const control = container.querySelector('[data-testid="simulator-locale"]')
        expect(control).not.toBeNull()
        expect(control!.textContent).toBe('enes')
    })

    it('keeps a remembered tab the host does show', async () => {
        window.localStorage.setItem('app-simulator-collapsed', 'false')
        window.localStorage.setItem('app-simulator-tab', 'jobs')
        const container = await renderPanel()
        expect(container.querySelector('[data-testid="simulator-people"]')).toBeNull()
        expect(container.querySelector('[data-testid="simulator-jobs"]')).not.toBeNull()
    })
})

/**
 * The first-visit coachmark (safeinsights/sssb#544): the app places it, turns it off, or answers per route, and left
 * alone it sits where it always has.
 */
describe('SimulatorPanel: the coachmark', () => {
    async function mountPanel(props: { coachmark?: CoachmarkSetting; route?: string } = {}) {
        const messages = mergeMessages(enFramework, await loadAppMessages('en'))
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        const show = async (next: { coachmark?: CoachmarkSetting; route?: string }) => {
            await act(async () => {
                root.render(
                    <NextIntlClientProvider locale="en" messages={messages}>
                        <MantineProvider>
                            <SimulatorPanel
                                people={[]}
                                viewpoint={null}
                                signedIn={false}
                                onSelect={() => {}}
                                {...next}
                            />
                        </MantineProvider>
                    </NextIntlClientProvider>,
                )
            })
        }
        await show(props)
        unmounts.push(() => {
            root.unmount()
            container.remove()
        })
        return { container, show }
    }

    const coachmark = (container: HTMLElement) =>
        container.querySelector<HTMLElement>('[data-testid="simulator-coachmark"]')

    /** The pill is 124 x 42 at the bottom right of jsdom's 1024 x 768 window; the coachmark is 200 x 50. */
    function measure() {
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            const pill = this.getAttribute('data-testid') === 'simulator-pill'
            const box = pill
                ? { left: 884, top: 692, width: 124, height: 42 }
                : { left: 0, top: 0, width: 200, height: 50 }
            return {
                ...box,
                x: box.left,
                y: box.top,
                right: box.left + box.width,
                bottom: box.top + box.height,
                toJSON: () => box,
            }
        })
    }

    it('sits above the pill, right edges level, when the app says nothing', async () => {
        const { container } = await mountPanel()
        const mark = coachmark(container)
        expect(mark).not.toBeNull()
        expect(mark?.style.bottom).toBe('132px')
        expect(mark?.style.right).toBe('16px')
        expect(mark?.style.left).toBe('')
        expect(mark?.getAttribute('data-placement')).toBe('top-end')
    })

    it("keeps those offsets for a setting that names the default's own placement", async () => {
        const { container } = await mountPanel({ coachmark: { placement: 'top-end' } })
        expect(coachmark(container)?.style.bottom).toBe('132px')
        expect(coachmark(container)?.style.right).toBe('16px')
    })

    it('shows none for `false`, and the pill is still there', async () => {
        const { container } = await mountPanel({ coachmark: false })
        expect(coachmark(container)).toBeNull()
        expect(container.querySelector('[data-testid="simulator-pill"]')).not.toBeNull()
    })

    it.each([
        // Above: the coachmark's bottom edge is a gap over the pill's top; the alignment is along the pill's width. A
        // start or centre alignment would run 200 px off the right edge from this pill (884 + 200 > 1024 - 8), so it is
        // moved back on.
        ['top-start', { left: 816, top: 628 }],
        ['top', { left: 816, top: 628 }],
        // Below: a gap under the pill would leave the screen (734 + 14 + 50 > 768), so it is moved back on.
        ['bottom-end', { left: 808, top: 710 }],
        ['bottom', { left: 816, top: 710 }],
        // Beside: the alignment is along the pill's height.
        ['left', { left: 670, top: 688 }],
        ['left-start', { left: 670, top: 692 }],
        ['left-end', { left: 670, top: 684 }],
        // The pill is at the right edge, so there is no room to its right: moved back on, over the pill.
        ['right-end', { left: 816, top: 684 }],
    ] as const)('puts a `%s` coachmark at %j', async (placement, spot) => {
        measure()
        const { container } = await mountPanel({ coachmark: { placement } })
        const mark = coachmark(container)
        expect(mark?.getAttribute('data-placement')).toBe(placement)
        expect({ left: mark?.style.left, top: mark?.style.top }).toEqual({
            left: `${spot.left}px`,
            top: `${spot.top}px`,
        })
        expect(mark?.style.visibility).toBe('')
    })

    it('answers per route, from the route the host passes', async () => {
        const seen: string[] = []
        const setting: CoachmarkSetting = (route) => {
            seen.push(route)
            return route.startsWith('en/tickets') ? false : { placement: 'top-end' }
        }
        const { container, show } = await mountPanel({ coachmark: setting, route: '/en/dashboard' })
        expect(coachmark(container)).not.toBeNull()
        await show({ coachmark: setting, route: 'en/tickets/T-7?tab=notes' })
        expect(coachmark(container)).toBeNull()
        await show({ coachmark: setting, route: '/en/dashboard' })
        expect(coachmark(container)).not.toBeNull()
        expect(seen).toContain('en/tickets/T-7?tab=notes')
        expect(seen).toContain('/en/dashboard')
    })

    it('moves with the route when a function answers a placement', async () => {
        measure()
        const setting: CoachmarkSetting = (route) => ({ placement: route === 'org' ? 'left' : 'top-start' })
        const { container, show } = await mountPanel({ coachmark: setting, route: 'dashboard' })
        expect(coachmark(container)?.style.left).toBe('816px')
        await show({ coachmark: setting, route: 'org' })
        expect(coachmark(container)?.getAttribute('data-placement')).toBe('left')
        expect(coachmark(container)?.style.left).toBe('670px')
    })

    it('measures again when the pill or the page changes size without a window resize', async () => {
        measure()
        const watched: Array<{ callback: () => void; seen: Element[] }> = []
        vi.stubGlobal(
            'ResizeObserver',
            class {
                private readonly entry: { callback: () => void; seen: Element[] }
                constructor(callback: () => void) {
                    this.entry = { callback, seen: [] }
                    watched.push(this.entry)
                }
                observe(element: Element) {
                    this.entry.seen.push(element)
                }
                disconnect() {}
                unobserve() {}
            },
        )
        const { container } = await mountPanel({ coachmark: { placement: 'left' } })
        expect(coachmark(container)?.style.left).toBe('670px')
        // A scrollbar appears: the fixed pill moves 15 px to the left, and nothing fires `resize`.
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            const pill = this.getAttribute('data-testid') === 'simulator-pill'
            const box = pill
                ? { left: 869, top: 692, width: 124, height: 42 }
                : { left: 0, top: 0, width: 200, height: 50 }
            return {
                ...box,
                x: box.left,
                y: box.top,
                right: box.left + box.width,
                bottom: box.top + box.height,
                toJSON: () => box,
            }
        })
        await act(async () => watched.at(-1)?.callback())
        expect(coachmark(container)?.style.left).toBe('655px')
        const seen = watched.at(-1)?.seen ?? []
        expect(seen.map((element) => element.getAttribute('data-testid') ?? element.tagName)).toEqual([
            'simulator-pill',
            'simulator-coachmark',
            'HTML',
        ])
        vi.unstubAllGlobals()
    })

    it('ends for good on dismiss, wherever it sat', async () => {
        measure()
        const { container } = await mountPanel({ coachmark: { placement: 'top-start' } })
        await act(async () => {
            container.querySelector<HTMLElement>('[data-testid="simulator-coachmark-dismiss"]')?.click()
        })
        expect(coachmark(container)).toBeNull()
        expect(window.localStorage.getItem('app-simulator-coach-dismissed')).toBe('true')
    })

    it('opening the panel ends it too, even on a route where the app turned it off', async () => {
        const { container } = await mountPanel({ coachmark: false })
        await act(async () => {
            container.querySelector<HTMLElement>('[data-testid="simulator-pill"]')?.click()
        })
        expect(window.localStorage.getItem('app-simulator-coach-dismissed')).toBe('true')
    })

    it('stays gone once dismissed, whatever the setting says', async () => {
        window.localStorage.setItem('app-simulator-coach-dismissed', 'true')
        const { container } = await mountPanel({ coachmark: { placement: 'top-start' } })
        expect(coachmark(container)).toBeNull()
    })
})
