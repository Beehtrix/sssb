import { MantineProvider, Menu } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import { setDriverSpeed } from './pace'
import { currentRunningTour } from './running-registry'
import { type RunningTour, type TourEnd, useRunningTour } from './running-tour'
import { startTour } from './start-tour'
import { lightHit, showOnlyLight, type ToursHandle, useTours } from './use-tours'

/**
 * What an app reads of the tour engine (safeinsights/sssb#1133): the running tour (`useRunningTour`, the bar's
 * `data-tour-id`), its end (`onTourEnd`), and a click on a show-only step's light, which is Next unless it lands on a
 * control inside the light, which gets the click itself.
 */

vi.mock('@sssb/app-config/tours', () => ({
    tours: [
        {
            // Two show-only steps lit on the app's card, then a step with nothing lit.
            id: 'shown',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                { textKey: 'probe.one', spotlight: '[data-testid="app-card"]' },
                { textKey: 'probe.two', spotlight: '[data-testid="app-card"]' },
                { textKey: 'probe.one' },
            ],
        },
        {
            // A lit step whose Next does something: a click in its light is no Next.
            id: 'advancing',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            steps: [
                { textKey: 'probe.one', spotlight: '[data-testid="app-card"]', advance: [['pause', 10]] },
                { textKey: 'probe.two' },
            ],
        },
        {
            // An opening page, then one step.
            id: 'opening',
            titleKey: 'probe.title',
            summaryKey: 'probe.summary',
            intro: { textKey: 'probe.one' },
            steps: [{ textKey: 'probe.two' }],
        },
    ],
}))

const messages = {
    ...enFramework,
    probe: { title: 'Probe', summary: 'Probe', one: 'One', two: 'Two' },
}

const unmounts: Array<() => void> = []
const dropdowns: HTMLElement[] = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    for (const dropdown of dropdowns.splice(0)) dropdown.remove()
    window.sessionStorage.clear()
})

/** The test link's content, which only needs to be there. */
const LINK_GLYPH = String.fromCodePoint(0x2192)

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const byTestId = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
const bar = () => byTestId('tour-bar')
const step = () => byTestId('tour-progress')?.getAttribute('data-step') ?? null

async function until(done: () => boolean) {
    for (let tries = 0; tries < 150 && !done(); tries += 1) await act(() => sleep(20))
    expect(done()).toBe(true)
}

/**
 * The engine over an app with a card the tours light: a link, a button and a field inside it, and text that is none of
 * those. `readings` is what an app component reads through `useRunningTour`, render by render.
 */
async function mount(
    options: { onTourEnd?: (end: TourEnd) => void; app?: ReactNode; worldSurvivesReload?: boolean } = {},
) {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    window.localStorage.setItem('app-simulator-tour-fast', 'true')
    const buttonClicks = vi.fn()
    const linkClicks = vi.fn((event: { preventDefault: () => void }) => event.preventDefault())
    const readings: Array<RunningTour | null> = []
    const itemClicks = vi.fn()
    const mantineItemClicks = vi.fn()
    // A menu's dropdown, as a component library portals it: a new element at the end of the page, outside the light.
    const openDropdown = () => {
        const dropdown = document.createElement('div')
        dropdown.setAttribute('data-testid', 'app-dropdown')
        const item = document.createElement('button')
        item.setAttribute('role', 'menuitem')
        item.setAttribute('data-testid', 'app-menu-item')
        item.addEventListener('click', itemClicks)
        const blank = document.createElement('p')
        blank.setAttribute('data-testid', 'app-dropdown-blank')
        dropdown.append(item, blank)
        document.body.append(dropdown)
        dropdowns.push(dropdown)
    }
    const handle = {} as { current: ToursHandle }
    function Reader() {
        readings.push(useRunningTour())
        return null
    }
    function Probe() {
        handle.current = useTours({
            onTourEnd: options.onTourEnd,
            ...(options.worldSurvivesReload === undefined ? {} : { worldSurvivesReload: options.worldSurvivesReload }),
        })
        return (
            <>
                <section data-testid="app-card">
                    <p data-testid="app-text" />
                    <button type="button" data-testid="app-button" onClick={buttonClicks}>
                        <span data-testid="app-button-label" />
                    </button>
                    <a href="#/elsewhere" data-testid="app-link" onClick={linkClicks}>
                        {LINK_GLYPH}
                    </a>
                    <input data-testid="app-field" />
                    <button type="button" data-testid="app-menu" onClick={openDropdown} />
                    {/* Mantine's own menu, whose dropdown goes into the portal node the page's Mantine layers share. */}
                    <Menu>
                        <Menu.Target>
                            <button type="button" data-testid="app-mantine-menu" />
                        </Menu.Target>
                        <Menu.Dropdown>
                            <Menu.Item data-testid="app-mantine-item" onClick={mantineItemClicks}>
                                {LINK_GLYPH}
                            </Menu.Item>
                        </Menu.Dropdown>
                    </Menu>
                </section>
                <Reader />
                {options.app}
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
        window.localStorage.removeItem('app-simulator-tour-fast')
        setDriverSpeed(1)
    })
    return { handle, buttonClicks, linkClicks, itemClicks, mantineItemClicks, readings, root }
}

/** A viewer's click at the point of `at`: it lands on the shield, with the app's elements under it. */
async function viewerClickOn(at: HTMLElement) {
    const shield = byTestId('tour-shield')!
    const original = document.elementsFromPoint
    // Top to bottom, as the browser answers: the shield, then the element and each of its ancestors.
    const stack: Element[] = [shield]
    for (let node: Element | null = at; node; node = node.parentElement) stack.push(node)
    document.elementsFromPoint = () => stack
    try {
        await act(async () => {
            shield.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 10, clientY: 10 }))
        })
    } finally {
        document.elementsFromPoint = original
    }
}

/** Start a tour and wait until its first step has settled (its light up and judged). */
async function startAndSettle(handle: { current: ToursHandle }, id: string) {
    await act(async () => {
        handle.current.tab!.onStart(id)
    })
    await until(() => bar()?.getAttribute('data-step-settled') === '1')
}

describe('showOnlyLight', () => {
    it('names the light of a step that lights a target and gives Next nothing to do', () => {
        expect(showOnlyLight({ textKey: 'a', spotlight: '#x' })).toBe('#x')
        expect(showOnlyLight({ textKey: 'a', spotlight: '#x', advance: [] })).toBe('#x')
        expect(showOnlyLight({ textKey: 'a', spotlight: '#x', advance: [['click', '#x']] })).toBeNull()
        expect(showOnlyLight({ textKey: 'a', spotlight: '#x', switchTo: { person: 'p', reasonKey: 'r' } })).toBeNull()
        expect(showOnlyLight({ textKey: 'a' })).toBeNull()
        expect(showOnlyLight(undefined)).toBeNull()
    })
})

describe('lightHit', () => {
    const original = document.elementsFromPoint
    afterEach(() => {
        document.elementsFromPoint = original
        document.body.replaceChildren()
    })

    function page(html: string) {
        document.body.innerHTML = html
        return (id: string) => document.getElementById(id)!
    }
    const under = (...stack: Element[]) => {
        document.elementsFromPoint = () => stack
    }

    it('finds the control inside the light, the field, the light, or nothing, under the shield', () => {
        const get = page(
            '<div data-testid="tour-shield" id="shield"></div><section id="lit"><p id="text">t</p>' +
                '<button id="b"><span id="in">x</span></button><div role="tab" id="tab">t</div>' +
                '<textarea id="area"></textarea></section><p id="out">o</p>',
        )
        under(get('shield'), get('in'), get('b'), get('lit'), document.body)
        expect(lightHit(0, 0, '#lit')).toBe(get('b'))
        under(get('shield'), get('tab'), get('lit'))
        expect(lightHit(0, 0, '#lit')).toBe(get('tab'))
        under(get('shield'), get('area'), get('lit'))
        expect(lightHit(0, 0, '#lit')).toBe('field')
        under(get('shield'), get('text'), get('lit'))
        expect(lightHit(0, 0, '#lit')).toBe('light')
        under(get('shield'), get('out'), document.body)
        expect(lightHit(0, 0, '#lit')).toBeNull()
    })

    it("answers nothing for a click on an app layer over the light, though the light's control lies under it", () => {
        const get = page(
            '<div id="panel"><button id="panel-button">p</button></div><section id="lit"><button id="b">x</button></section>',
        )
        under(get('panel-button'), get('panel'), get('b'), get('lit'), document.body)
        expect(lightHit(0, 0, '#lit')).toBeNull()
    })

    it('judges only the first match, which is the one the spotlight lights', () => {
        const get = page('<p class="row" id="first">a</p><p class="row" id="second"><a href="#" id="link">b</a></p>')
        under(get('link'), get('second'))
        expect(lightHit(0, 0, '.row')).toBeNull()
        under(get('first'))
        expect(lightHit(0, 0, '.row')).toBe('light')
    })

    it("hands a label's click on where its control is a click control, and asks for a field's", () => {
        const get = page(
            '<section id="lit"><label id="switch"><span id="track"></span><input type="checkbox" id="box"></label>' +
                '<label id="name-label" for="name">n</label><input id="name"><label id="bare">b</label></section>',
        )
        under(get('track'), get('switch'), get('lit'))
        expect(lightHit(0, 0, '#lit')).toBe(get('switch'))
        under(get('name-label'), get('lit'))
        expect(lightHit(0, 0, '#lit')).toBe('field')
        under(get('bare'), get('lit'))
        expect(lightHit(0, 0, '#lit')).toBe('light')
    })

    it('takes a label for neither a field nor a click control (a meter) for the light', () => {
        const get = page('<section id="lit"><label id="meter-label">m<meter id="m"></meter></label></section>')
        under(get('meter-label'), get('lit'))
        expect(lightHit(0, 0, '#lit')).toBe('light')
    })

    it('judges a layer `opened` names: its control and its field, and null elsewhere in it', () => {
        const get = page(
            '<section id="lit"></section><div id="layer"><button id="item">i</button><input id="f"><p id="blank"></p></div>',
        )
        const opened = (element: Element) => (get('layer').contains(element) ? get('layer') : null)
        under(get('item'), get('layer'))
        expect(lightHit(0, 0, '#lit', opened)).toBe(get('item'))
        expect(lightHit(0, 0, '#lit')).toBeNull()
        under(get('f'), get('layer'))
        expect(lightHit(0, 0, '#lit', opened)).toBe('field')
        under(get('blank'), get('layer'))
        expect(lightHit(0, 0, '#lit', opened)).toBeNull()
    })

    it('takes the light itself, a control or not, and a control around the light, for the light', () => {
        const get = page(
            '<button id="lit-button"><span id="label">x</span></button><a href="#" id="around"><b id="lit">y</b></a>',
        )
        under(get('label'), get('lit-button'))
        expect(lightHit(0, 0, '#lit-button')).toBe('light')
        under(get('lit'), get('around'))
        expect(lightHit(0, 0, '#lit')).toBe('light')
    })

    it('answers nothing for a selector the browser refuses', () => {
        const get = page('<p id="p"></p>')
        under(get('p'))
        expect(lightHit(0, 0, '[[nope')).toBeNull()
    })
})

describe('useTours, a click on a show-only light (safeinsights/sssb#1133)', () => {
    it('is Next', async () => {
        const { handle } = await mount()
        await startAndSettle(handle, 'shown')
        await viewerClickOn(byTestId('app-text')!)
        await until(() => step() === '2')
        expect(byTestId('tour-guard')).toBeNull()
    })

    it('judges the element the light is on, though another has come to match its selector first', async () => {
        const { handle } = await mount()
        await startAndSettle(handle, 'shown')
        const newcomer = document.createElement('section')
        newcomer.setAttribute('data-testid', 'app-card')
        const text = document.createElement('p')
        newcomer.append(text)
        document.body.prepend(newcomer)
        dropdowns.push(newcomer)
        // The dimmed newcomer asks; the lit card's text is Next.
        await viewerClickOn(text)
        expect(byTestId('tour-guard')).not.toBeNull()
        await act(async () => {
            byTestId('tour-guard-continue')!.click()
        })
        await viewerClickOn(document.querySelectorAll<HTMLElement>('[data-testid="app-text"]')[0]!)
        await until(() => step() === '2')
    })

    it('gives a control inside the light its own click, and the story stays on its step', async () => {
        const { handle, buttonClicks, linkClicks } = await mount()
        await startAndSettle(handle, 'shown')
        await viewerClickOn(byTestId('app-button-label')!)
        expect(buttonClicks).toHaveBeenCalledTimes(1)
        await viewerClickOn(byTestId('app-link')!)
        expect(linkClicks).toHaveBeenCalledTimes(1)
        await act(() => sleep(100))
        expect(step()).toBe('1')
        expect(byTestId('tour-guard')).toBeNull()
    })

    it('lets the viewer use a dropdown a forwarded click opened outside the light, and asks about its blank space', async () => {
        const { handle, itemClicks } = await mount()
        await startAndSettle(handle, 'shown')
        await viewerClickOn(byTestId('app-menu')!)
        await viewerClickOn(byTestId('app-menu-item')!)
        expect(itemClicks).toHaveBeenCalledTimes(1)
        await viewerClickOn(byTestId('app-dropdown-blank')!)
        expect(byTestId('tour-guard')).not.toBeNull()
        expect(step()).toBe('1')
    })

    it("lets the viewer use a Mantine menu's item, in the portal node the page's Mantine layers share", async () => {
        const { handle, mantineItemClicks } = await mount()
        await startAndSettle(handle, 'shown')
        // The shared portal node is on the page before the menu opens: the item arrives inside it.
        expect(document.querySelector('[data-mantine-shared-portal-node]')).not.toBeNull()
        await viewerClickOn(byTestId('app-mantine-menu')!)
        await until(() => byTestId('app-mantine-item') !== null)
        await viewerClickOn(byTestId('app-mantine-item')!)
        expect(mantineItemClicks).toHaveBeenCalledTimes(1)
        expect(byTestId('tour-guard')).toBeNull()
        expect(step()).toBe('1')
    })

    it('counts no layer the page gains once a second has passed since the last forwarded click', async () => {
        const { handle, buttonClicks, itemClicks } = await mount()
        await startAndSettle(handle, 'shown')
        await viewerClickOn(byTestId('app-button')!)
        expect(buttonClicks).toHaveBeenCalledTimes(1)
        await act(() => sleep(1_200))
        // Something else opens it now (an actor, a timer): it is not the viewer's click's doing. The wait lets a watcher
        // still observing hear of it before the viewer's click.
        await act(async () => {
            byTestId('app-menu')!.click()
            await sleep(0)
        })
        await viewerClickOn(byTestId('app-menu-item')!)
        expect(itemClicks).not.toHaveBeenCalled()
        expect(byTestId('tour-guard')).not.toBeNull()
    })

    it('never takes a shared portal node a forwarded click created for a layer: only what it gains within the second', async () => {
        const { handle } = await mount()
        await startAndSettle(handle, 'shown')
        const itemClicks = vi.fn()
        const laterClicks = vi.fn()
        // The first overlay of a library the page has not used yet: the library creates its shared node with it.
        const node = document.createElement('div')
        const open = () => {
            node.setAttribute('data-mantine-shared-portal-node', 'true')
            const item = document.createElement('button')
            item.setAttribute('data-testid', 'app-shared-item')
            item.addEventListener('click', itemClicks)
            node.append(item)
            document.body.append(node)
            dropdowns.push(node)
        }
        byTestId('app-button')!.addEventListener('click', open, { once: true })
        await viewerClickOn(byTestId('app-button')!)
        await act(() => sleep(0))
        await viewerClickOn(byTestId('app-shared-item')!)
        expect(itemClicks).toHaveBeenCalledTimes(1)
        await act(() => sleep(1_200))
        // A later layer in the same node (a toast, a dialog the app raises itself) is not the click's.
        await act(async () => {
            const later = document.createElement('button')
            later.setAttribute('data-testid', 'app-shared-later')
            later.addEventListener('click', laterClicks)
            node.append(later)
            await sleep(0)
        })
        await viewerClickOn(byTestId('app-shared-later')!)
        expect(laterClicks).not.toHaveBeenCalled()
        expect(byTestId('tour-guard')).not.toBeNull()
    })

    it('counts no layer the page gained before a click was forwarded on the step', async () => {
        const { handle, itemClicks } = await mount()
        await startAndSettle(handle, 'shown')
        // Before any forwarded click, a dropdown the page gains is no part of the light. The wait lets a watcher, were
        // one observing, hear of it before the viewer's click.
        await act(async () => {
            byTestId('app-menu')!.click()
            await sleep(0)
        })
        await viewerClickOn(byTestId('app-menu-item')!)
        expect(itemClicks).not.toHaveBeenCalled()
        expect(byTestId('tour-guard')).not.toBeNull()
    })

    it('asks about a click on a field inside the light, and on the page outside it', async () => {
        const { handle } = await mount()
        await startAndSettle(handle, 'shown')
        await viewerClickOn(byTestId('app-field')!)
        expect(byTestId('tour-guard')).not.toBeNull()
        await act(async () => {
            byTestId('tour-guard-continue')!.click()
        })
        await viewerClickOn(document.body)
        expect(byTestId('tour-guard')).not.toBeNull()
        expect(step()).toBe('1')
    })

    it("asks about a click on a light whose step's Next does something", async () => {
        const { handle, buttonClicks } = await mount()
        await startAndSettle(handle, 'advancing')
        await viewerClickOn(byTestId('app-text')!)
        expect(byTestId('tour-guard')).not.toBeNull()
        await act(async () => {
            byTestId('tour-guard-continue')!.click()
        })
        await viewerClickOn(byTestId('app-button')!)
        expect(byTestId('tour-guard')).not.toBeNull()
        expect(buttonClicks).not.toHaveBeenCalled()
        expect(step()).toBe('1')
    })
})

describe('useTours, the running tour and its end (safeinsights/sssb#1133)', () => {
    it('reads the running tour step by step, on the bar and through useRunningTour, and tells a finished end', async () => {
        const ends: TourEnd[] = []
        const { handle, readings } = await mount({ onTourEnd: (end) => ends.push(end) })
        expect(readings.at(-1)).toBeNull()
        await startAndSettle(handle, 'shown')
        expect(bar()!.getAttribute('data-tour-id')).toBe('shown')
        expect(readings.at(-1)).toEqual({ id: 'shown', step: 1, total: 3 })
        expect(currentRunningTour()).toEqual({ id: 'shown', step: 1, total: 3 })
        await act(async () => {
            byTestId('tour-next')!.click()
        })
        await until(() => readings.at(-1)?.step === 2)
        await act(async () => {
            byTestId('tour-next')!.click()
        })
        await until(() => readings.at(-1)?.step === 3)
        expect(ends).toEqual([])
        await act(async () => {
            byTestId('tour-next')!.click()
        })
        await until(() => readings.at(-1) === null)
        expect(ends).toEqual([{ tourId: 'shown', finished: true }])
        expect(bar()).toBeNull()
    })

    it('reads step 0 under the opening page', async () => {
        const { handle, readings } = await mount()
        await act(async () => {
            handle.current.tab!.onStart('opening')
        })
        await until(() => readings.at(-1)?.id === 'opening')
        expect(readings.at(-1)).toEqual({ id: 'opening', step: 0, total: 1 })
        expect(bar()!.getAttribute('data-tour-id')).toBe('opening')
    })

    it('tells an Exit as unfinished, once', async () => {
        const onTourEnd = vi.fn()
        const { handle, readings } = await mount({ onTourEnd })
        await startAndSettle(handle, 'shown')
        await act(async () => {
            byTestId('tour-exit')!.click()
        })
        await until(() => readings.at(-1) === null)
        await act(() => sleep(100))
        expect(onTourEnd).toHaveBeenCalledTimes(1)
        expect(onTourEnd).toHaveBeenCalledWith({ tourId: 'shown', finished: false })
    })

    it('tells an Exit whose commit also unmounts the engine, once', async () => {
        const onTourEnd = vi.fn()
        const { handle, root } = await mount({ onTourEnd })
        await startAndSettle(handle, 'shown')
        // The app takes the engine's host away in the same commit as the Exit: no commit of the engine follows the end.
        await act(async () => {
            byTestId('tour-exit')!.click()
            root.unmount()
        })
        await act(() => sleep(100))
        expect(onTourEnd).toHaveBeenCalledTimes(1)
        expect(onTourEnd).toHaveBeenCalledWith({ tourId: 'shown', finished: false })
    })

    it("tells Leave from the guard's prompt as unfinished", async () => {
        const onTourEnd = vi.fn()
        const { handle } = await mount({ onTourEnd })
        await startAndSettle(handle, 'shown')
        await viewerClickOn(document.body)
        await act(async () => {
            byTestId('tour-guard-leave')!.click()
        })
        await until(() => onTourEnd.mock.calls.length === 1)
        expect(onTourEnd).toHaveBeenCalledWith({ tourId: 'shown', finished: false })
    })

    it('tells a tour another start takes over as unfinished, and a tour started from the end callback runs', async () => {
        const ends: TourEnd[] = []
        const { handle, readings } = await mount({
            onTourEnd: (end) => {
                ends.push(end)
                // The app's own next step: the next tour, from the end of this one.
                if (end.tourId === 'opening') startTour('advancing')
            },
        })
        await startAndSettle(handle, 'shown')
        await act(async () => {
            expect(startTour('opening')).toBe(true)
        })
        await until(() => readings.at(-1)?.id === 'opening')
        expect(ends).toEqual([{ tourId: 'shown', finished: false }])
        // Start on the opening page, then Finish on its one step.
        await act(async () => {
            byTestId('tour-next')!.click()
        })
        await until(() => readings.at(-1)?.step === 1)
        await act(async () => {
            byTestId('tour-next')!.click()
        })
        await until(() => readings.at(-1)?.id === 'advancing')
        expect(ends).toEqual([
            { tourId: 'shown', finished: false },
            { tourId: 'opening', finished: true },
        ])
        expect(bar()!.getAttribute('data-tour-id')).toBe('advancing')
    })

    it('tells a tour a reload ended with its world as unfinished, on the page that loads', async () => {
        window.sessionStorage.setItem(
            'app-simulator-tour',
            JSON.stringify({ tourId: 'shown', idx: 1, pageLoad: 'an-earlier-load' }),
        )
        const onTourEnd = vi.fn()
        await mount({ onTourEnd, worldSurvivesReload: false })
        await until(() => onTourEnd.mock.calls.length === 1)
        expect(onTourEnd).toHaveBeenCalledWith({ tourId: 'shown', finished: false })
        expect(byTestId('tour-reload-notice')).not.toBeNull()
    })

    it('tells no end twice when the browser brings back a page whose tour a later page load ended', async () => {
        const onTourEnd = vi.fn()
        const { handle } = await mount({ onTourEnd, worldSurvivesReload: false })
        await startAndSettle(handle, 'shown')
        // Another page load took over: it ended this tour (and told it), then started its own.
        window.sessionStorage.setItem(
            'app-simulator-tour',
            JSON.stringify({ tourId: 'advancing', idx: 0, pageLoad: 'a-later-load' }),
        )
        await act(async () => {
            window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
        })
        await until(() => byTestId('tour-reload-notice') !== null)
        await act(() => sleep(50))
        expect(onTourEnd).not.toHaveBeenCalled()
    })

    it('reads no tour once the engine unmounts', async () => {
        const { handle } = await mount()
        await startAndSettle(handle, 'shown')
        expect(currentRunningTour()?.id).toBe('shown')
        act(unmounts.pop()!)
        expect(currentRunningTour()).toBeNull()
    })
})
