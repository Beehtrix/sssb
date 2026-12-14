import { MantineProvider } from '@mantine/core'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { AppHeader, type AppHeaderProps } from './app-header'

/**
 * `AppHeader` restyles without `!important` (safeinsights/sssb#514). Its elements carry no Mantine component class,
 * which would be unlayered and so beat an app's layered stylesheet. The root's look gives way to the app's style props,
 * responsive ones included; `styles` sets a part's inline styles; a `bare` part sets none of its look inline, so
 * `classNames` decide it; and every part carries `data-part`.
 */

const CONTROLS = 'menu'

function render(props: Partial<AppHeaderProps> = {}): { root: HTMLElement; host: HTMLElement } {
    const host = document.createElement('div')
    host.innerHTML = renderToString(
        <MantineProvider>
            <AppHeader
                appName="Product"
                tenantName="Tenant"
                controls={<button type="button">{CONTROLS}</button>}
                {...props}
            />
        </MantineProvider>,
    )
    return { root: host.querySelector('[data-sssb-app-header]') as HTMLElement, host }
}

const partOf = (root: HTMLElement, name: string) => root.querySelector<HTMLElement>(`[data-part="${name}"]`)!

describe('AppHeader', () => {
    it('renders its default look with no styling props, and marks every part', () => {
        const { root } = render()
        expect(root.tagName).toBe('HEADER')
        expect(root.getAttribute('data-part')).toBe('root')
        expect(root.style.background).toContain('--mantine-color-gray-0')
        expect(root.style.paddingInline).toContain('--mantine-spacing-md')
        expect(root.style.paddingBlock).toContain('--mantine-spacing-xs')
        expect(root.style.justifyContent).toBe('space-between')
        expect(partOf(root, 'brand').style.gap).toContain('--mantine-spacing-xs')
        expect(partOf(root, 'actions').style.gap).toContain('--mantine-spacing-sm')
        expect(partOf(root, 'appName').textContent).toBe('Product')
        expect(partOf(root, 'appName').style.fontWeight).toBe('700')
        expect(partOf(root, 'tenant').getAttribute('data-testid')).toBe('active-tenant')
        expect(partOf(root, 'tenant').textContent).toBe('Tenant')
        expect(partOf(root, 'tenant').style.color).toContain('--mantine-color-gray-7')
        expect(partOf(root, 'actions').textContent).toBe(CONTROLS)
    })

    it('carries no Mantine component class, so no unlayered rule competes with an app stylesheet', () => {
        const { root } = render()
        for (const element of [root, ...root.querySelectorAll<HTMLElement>('[data-part]')]) {
            expect(element.className).not.toMatch(/mantine-|m_[0-9a-f]+/)
        }
    })

    it("replaces the root's defaults with the app's style props, responsive ones included", () => {
        const plain = render({ bg: 'blue.1', px: 'xl', c: 'white' }).root
        expect(plain.style.color).toContain('--mantine-color-white')
        expect(partOf(plain, 'tenant').style.color).toContain('--mantine-color-gray-7')
        expect(plain.style.background).toContain('--mantine-color-blue-1')
        expect(plain.style.paddingInline).toContain('--mantine-spacing-xl')

        const { root, host } = render({ bg: { base: 'blue.1', sm: 'red.1' } })
        // A responsive value is a generated rule, so no inline default may be left to beat it.
        expect(root.style.background).toBe('')
        expect([...host.querySelectorAll('style')].map((s) => s.textContent).join('')).toContain(
            '--mantine-color-red-1',
        )
    })

    it("lets the app's padding, style and styles win over the root's look, and ignores an undefined prop", () => {
        const padded = render({ p: 'lg' }).root
        expect(padded.style.padding).toContain('--mantine-spacing-lg')
        expect(padded.style.paddingInline).not.toContain('--mantine-spacing-md')

        const responsive = render({ p: { base: 'xs', sm: 'lg' } }).root
        expect(responsive.style.paddingInline).toBe('')
        expect(responsive.style.paddingBlock).toBe('')

        expect(render({ style: { background: 'navy', padding: 0 } }).root.style.background).toBe('navy')
        expect(render({ styles: { root: { background: 'white' } } }).root.style.background).toBe('white')

        // A wrapper that forwards its own optional props passes `undefined`: the default stays.
        // (Written as an app without exactOptionalPropertyTypes may write it.)
        const forwarded = { px: undefined } as unknown as Partial<AppHeaderProps>
        expect(render(forwarded).root.style.paddingInline).toContain('--mantine-spacing-md')
    })

    it('adds classes and inline styles to each part, over the defaults', () => {
        const { root } = render({
            className: 'mine',
            classNames: { root: 'header', appName: 'name', actions: 'right' },
            styles: { root: { borderBottom: '1px solid red', gap: '2px' }, tenant: { color: 'green' } },
            style: { minHeight: 48 },
        })
        expect(root.classList.contains('mine')).toBe(true)
        expect(root.classList.contains('header')).toBe(true)
        expect(root.style.borderBottom).toBe('1px solid red')
        expect(root.style.gap).toBe('2px')
        expect(root.style.minHeight).toBe('48px')
        expect(partOf(root, 'appName').classList.contains('name')).toBe(true)
        expect(partOf(root, 'actions').classList.contains('right')).toBe(true)
        expect(partOf(root, 'tenant').style.color).toBe('green')
    })

    it('sets none of the look inline on a bare part, keeping the layout', () => {
        const { root } = render({ bare: true, classNames: { root: 'header' } })
        expect(root.style.background).toBe('')
        expect(root.style.paddingInline).toBe('')
        expect(root.style.gap).toBe('')
        expect(root.style.display).toBe('flex')
        expect(partOf(root, 'brand').style.gap).toBe('')
        expect(partOf(root, 'brand').style.display).toBe('flex')
        expect(partOf(root, 'appName').style.fontWeight).toBe('')
        expect(partOf(root, 'tenant').style.color).toBe('')
        expect(partOf(root, 'tenant').style.fontSize).toBe('')
    })

    it('puts no prop on the root it does not declare', () => {
        // As a caller that spreads a bag of props into it might, outside TypeScript's view.
        const extra = { 'data-leak': 'yes', title: 'leak' } as unknown as Partial<AppHeaderProps>
        const { root } = render(extra)
        expect(root.getAttribute('data-leak')).toBeNull()
        expect(root.getAttribute('title')).toBeNull()
    })

    it('leaves the other parts their look when only some are bare', () => {
        const { root } = render({ bare: ['appName'] })
        expect(partOf(root, 'appName').style.fontWeight).toBe('')
        expect(partOf(root, 'tenant').style.color).toContain('--mantine-color-gray-7')
        expect(root.style.background).toContain('--mantine-color-gray-0')
    })

    describe('the home link (safeinsights/sssb#663)', () => {
        it('renders the name as plain content without a home address, exactly as it did', () => {
            const { root, host } = render()
            expect(root.querySelector('a')).toBeNull()
            expect(partOf(root, 'appName').innerHTML).toBe('Product')
            // `homeLabel` alone is no link, so it adds nothing either.
            expect(render({ homeLabel: 'Home' }).host.innerHTML).toBe(host.innerHTML)
        })

        it("wraps the name in a link to the home address, whose accessible name is the name's own text", () => {
            const { root } = render({ homeHref: '/en/dashboard' })
            const link = partOf(root, 'appName').querySelector('a')!
            expect(link.getAttribute('href')).toBe('/en/dashboard')
            expect(link.textContent).toBe('Product')
            expect(link.getAttribute('aria-label')).toBeNull()
            // A real anchor with an href is in the tab order, and nothing here takes it out.
            expect(link.getAttribute('tabindex')).toBeNull()
            // The name keeps its part: the app's classes and styles on `appName` reach it.
            expect(partOf(root, 'appName').getAttribute('data-part')).toBe('appName')
        })

        it('names a logo link by `homeLabel`', () => {
            const { root } = render({
                appName: <svg aria-hidden="true" width="16" height="16" />,
                homeHref: '#/',
                homeLabel: 'Go home',
            })
            const link = partOf(root, 'appName').querySelector('a')!
            expect(link.getAttribute('href')).toBe('#/')
            expect(link.getAttribute('aria-label')).toBe('Go home')
        })

        it("takes the name's colour and shows no underline, so the link looks as the plain name did", () => {
            const link = partOf(render({ homeHref: '#/' }).root, 'appName').querySelector('a')!
            expect(link.style.color).toBe('inherit')
            expect(link.style.textDecoration).toBe('none')
        })

        it('keeps the name part restylable, bare or not', () => {
            const { root } = render({
                homeHref: '#/',
                classNames: { appName: 'brand-name' },
                styles: { appName: { letterSpacing: '1px' } },
                bare: ['appName'],
            })
            const name = partOf(root, 'appName')
            expect(name.className).toBe('brand-name')
            expect(name.style.letterSpacing).toBe('1px')
            expect(name.style.fontWeight).toBe('')
            expect(name.querySelector('a')).not.toBeNull()
            // A bare name leaves the underline to the app's own rules, which a hover or focus style needs.
            expect(name.querySelector('a')!.style.textDecoration).toBe('')
        })
    })
    describe("the home link through the app's router (safeinsights/sssb#738)", () => {
        /** Mounts the header for real, so a press runs the handler; the anchor is what a person presses. */
        async function mount(props: Partial<AppHeaderProps>) {
            ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
            const container = document.createElement('div')
            document.body.append(container)
            const root = createRoot(container)
            await act(async () => {
                root.render(
                    <MantineProvider>
                        <AppHeader appName="Product" tenantName="Tenant" controls={null} {...props} />
                    </MantineProvider>,
                )
            })
            const anchor = container.querySelector('a')!
            const press = (init: MouseEventInit = {}) => {
                const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init })
                act(() => void anchor.dispatchEvent(event))
                return event
            }
            return { anchor, press, done: () => (act(() => root.unmount()), container.remove()) }
        }

        it('hands the address to onHome on an ordinary press, with the default prevented', async () => {
            const onHome = vi.fn()
            const { press, done } = await mount({ homeHref: '/en/dashboard', onHome })
            const event = press()
            expect(onHome).toHaveBeenCalledExactlyOnceWith('/en/dashboard')
            expect(event.defaultPrevented).toBe(true)
            done()
        })

        it.each([
            ['a middle click', { button: 1 }],
            ['a secondary click', { button: 2 }],
            ['Cmd held', { metaKey: true }],
            ['Ctrl held', { ctrlKey: true }],
            ['Shift held', { shiftKey: true }],
            ['Alt held', { altKey: true }],
        ])('leaves %s to the browser: the plain link, no handler', async (_name, init) => {
            const onHome = vi.fn()
            const { anchor, press, done } = await mount({ homeHref: '/en/dashboard', onHome })
            const event = press(init)
            expect(onHome).not.toHaveBeenCalled()
            expect(event.defaultPrevented).toBe(false)
            expect(anchor.getAttribute('href')).toBe('/en/dashboard')
            done()
        })

        it('leaves a press someone else already handled alone', async () => {
            const onHome = vi.fn()
            const { anchor, done } = await mount({ homeHref: '/en/dashboard', onHome })
            const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })
            event.preventDefault()
            act(() => void anchor.dispatchEvent(event))
            expect(onHome).not.toHaveBeenCalled()
            done()
        })

        it('keeps the link as it is with homeHref alone, and renders no link for onHome alone', async () => {
            const { press, done } = await mount({ homeHref: '/en/dashboard' })
            expect(press().defaultPrevented).toBe(false)
            done()
            expect(render({ onHome: () => undefined }).root.querySelector('a')).toBeNull()
        })
    })
})
