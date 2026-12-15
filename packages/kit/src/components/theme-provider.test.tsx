import { Anchor, SegmentedControl, Select, Switch } from '@mantine/core'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getTenantTheme } from '../theme'
import { FORCED_COLORS_SELECTORS } from '../theme-text'
import { ThemeProvider } from './theme-provider'

const deployment = vi.hoisted(() => ({ themeTokens: undefined as unknown }))

vi.mock('@sssb/app-config/identity', () => ({
    get themeTokens() {
        return deployment.themeTokens
    },
}))

/** Renders `ThemeProvider` with the theme of a tenant-less page in `primaryColor`, and returns the page's styles. */
async function render(primaryColor: string): Promise<{ mantine: string; sssb: string; unmount: () => Promise<void> }> {
    deployment.themeTokens = { primaryColor }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(async () =>
        root.render(
            <ThemeProvider theme={getTenantTheme('no-such-tenant')}>
                <Anchor href="#" />
            </ThemeProvider>,
        ),
    )
    const text = (selector: string) => document.querySelector(selector)?.textContent ?? ''
    return {
        mantine: text('style[data-mantine-styles]'),
        sssb: text('style[data-sssb-contrast]'),
        unmount: async () => {
            await act(async () => root.unmount())
            host.remove()
        },
    }
}

/** The value `css` gives `variable` in the first rule whose selector list names `selector`. */
function valueIn(css: string, selector: string, variable: string): string | undefined {
    const at = css.indexOf(selector)
    if (at < 0) return undefined
    const start = css.indexOf('{', at)
    const block = css.slice(start, css.indexOf('}', start))
    return new RegExp(`${variable}:\\s*([^;]+);`).exec(block)?.[1]?.trim()
}

const LIGHT = ':root[data-mantine-color-scheme="light"]'

describe('ThemeProvider (safeinsights/sssb#787)', () => {
    afterEach(() => {
        deployment.themeTokens = undefined
    })

    it("writes SSSB's text colours over Mantine's in the light scheme, the link's included", async () => {
        const page = await render('green')
        const text = (
            getTenantTheme('no-such-tenant').other as { sssbText: { light: Record<string, Record<string, string>> } }
        ).sssbText.light
        expect(valueIn(page.mantine, LIGHT, '--mantine-color-green-text')).toBe(text['green']!['text'])
        expect(valueIn(page.mantine, LIGHT, '--mantine-color-anchor')).toBe(text['green']!['text'])
        expect(valueIn(page.mantine, LIGHT, '--mantine-color-yellow-light-color')).toBe(text['yellow']!['light-color'])
        // A colour whose own text already clears 4.5:1 keeps Mantine's, which Mantine leaves to its stylesheet.
        expect([undefined, 'var(--mantine-color-grape-filled)']).toContain(
            valueIn(page.mantine, LIGHT, '--mantine-color-grape-text'),
        )
        await page.unmount()
    })

    it('adds the stronger text under prefers-contrast: more, after Mantine, and outlines under forced colours', async () => {
        const page = await render('green')
        expect(page.sssb).toMatch(/^@media \(prefers-contrast: more\)\{:root\[data-mantine-color-scheme="light"\]\{/)
        expect(page.sssb).toMatch(/--mantine-color-green-text:[^;]+;/)
        expect(page.sssb).toContain('@media (forced-colors: active)')
        const styles = [...document.querySelectorAll('style')]
        const order = (selector: string) => styles.findIndex((style) => style.matches(selector))
        expect(order('[data-sssb-contrast]')).toBeGreaterThan(order('[data-mantine-styles]'))
        await page.unmount()
    })

    // Headless Chromium turns the forced-colors query on but does not repaint in system colours, so the rules are held
    // to the elements they must reach: each selector matches what Mantine renders for the state.
    it('aims every forced-colours rule at an element Mantine renders for that state', async () => {
        deployment.themeTokens = { primaryColor: 'green' }
        const host = document.createElement('div')
        document.body.append(host)
        const root = createRoot(host)
        const combobox = { withinPortal: false, transitionProps: { duration: 0 } }
        await act(async () =>
            root.render(
                <ThemeProvider theme={getTenantTheme('no-such-tenant')}>
                    <Select data={['a', 'b']} defaultValue="a" comboboxProps={combobox} />
                    <SegmentedControl data={['x', 'y']} defaultValue="y" transitionDuration={0} />
                    <Switch defaultChecked aria-label="s" />
                </ThemeProvider>,
            ),
        )
        // A select highlights an option as the keyboard moves through its open dropdown.
        const input = host.querySelector<HTMLInputElement>('input[aria-haspopup="listbox"]')!
        await act(async () => input.click())
        await act(async () => {
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', bubbles: true }))
            await new Promise((resolve) => setTimeout(resolve, 0))
        })
        for (const [state, selector] of Object.entries(FORCED_COLORS_SELECTORS)) {
            expect(host.querySelector(selector), `${state}: ${selector}`).not.toBeNull()
        }
        await act(async () => root.unmount())
        host.remove()
    })

    it("merges an app's own cssVariablesResolver over SSSB's, the app's winning", async () => {
        deployment.themeTokens = { primaryColor: 'green' }
        const host = document.createElement('div')
        document.body.append(host)
        const root = createRoot(host)
        const own = () => ({
            variables: { '--app-own': '1px' },
            light: { '--mantine-color-green-text': '#000000' },
            dark: {},
        })
        await act(async () =>
            root.render(<ThemeProvider theme={getTenantTheme('no-such-tenant')} cssVariablesResolver={own} />),
        )
        const css = document.querySelector('style[data-mantine-styles]')?.textContent ?? ''
        const sssb = (
            getTenantTheme('no-such-tenant').other as { sssbText: { light: Record<string, Record<string, string>> } }
        ).sssbText.light
        expect(css).toContain('--app-own: 1px')
        expect(valueIn(css, LIGHT, '--mantine-color-green-text')).toBe('#000000')
        expect(valueIn(css, LIGHT, '--mantine-color-anchor')).toBe(sssb['green']!['text'])
        // Under more contrast, too, the variable is the app's: SSSB's stylesheet leaves it out.
        const more = document.querySelector('style[data-sssb-contrast]')?.textContent ?? ''
        expect(more).not.toContain('--mantine-color-green-text:')
        expect(more).toContain('--mantine-color-anchor:')
        await act(async () => root.unmount())
        host.remove()
    })
})
