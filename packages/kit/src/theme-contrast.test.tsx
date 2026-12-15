import {
    defaultCssVariablesResolver,
    defaultVariantColorsResolver,
    DEFAULT_THEME,
    getContrastColor,
    luminance,
    MantineProvider,
    mergeMantineTheme,
    MultiSelect,
    Select,
    type MantineTheme,
} from '@mantine/core'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { THEME_PRIMARY_COLOR_CHOICES } from './core/theme-tokens'
import { getTenantTheme } from './theme'

// safeinsights/sssb#458: text on every filled control SSSB's theme renders clears WCAG AA's 4.5:1, for every primary
// colour a tenant or a deployment may set. The colours are the ones Mantine renders: its own variant resolver and the
// CSS variables its provider writes, resolved here to the values a browser would paint.

const deployment = vi.hoisted(() => ({ themeTokens: undefined as unknown }))

vi.mock('@sssb/app-config/identity', () => ({
    get themeTokens() {
        return deployment.themeTokens
    },
}))

const AA = 4.5

/** WCAG 2's contrast ratio of two colours, from Mantine's own relative luminance. */
function ratio(a: string, b: string): number {
    // Mantine's `luminance` reads anything it cannot parse as black, which would score a pair it never saw.
    for (const color of [a, b]) expect(color).toMatch(/^(#[\da-f]{3,8}|rgba?\([\d.,\s]+\))$/i)
    const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
    return (light + 0.05) / (dark + 0.05)
}

/** The theme `MantineProvider` builds from the theme a tenant-less page gets, the deployment's colour `primaryColor`. */
function themeFor(primaryColor: string): MantineTheme {
    deployment.themeTokens = { primaryColor }
    // A slug the seed does not know takes the deployment's colour over the first seeded tenant's.
    return mergeMantineTheme(DEFAULT_THEME, getTenantTheme('no-such-tenant'))
}

/** `value` with every `var(--name)` replaced, as the browser would, from the light scheme's variables. */
function resolver(theme: MantineTheme): (value: string) => string {
    const { variables, light } = defaultCssVariablesResolver(theme)
    const all: Record<string, string> = { ...variables, ...light }
    return function resolve(value: string): string {
        const match = /^var\((--[\w-]+)\)$/.exec(value.trim())
        if (!match) return value
        const next = all[match[1]!]
        if (next === undefined) throw new Error(`Mantine writes no ${match[1]}`)
        return resolve(next)
    }
}

type Pair = { control: string; text: string; fill: string }

/** A filled control of colour `color` through the variant resolver (Button, Badge, ActionIcon, ThemeIcon, NavLink). */
function filled(theme: MantineTheme, color: string, control: string): Pair[] {
    const resolve = resolver(theme)
    const { color: text, background, hover } = defaultVariantColorsResolver({ color, theme, variant: 'filled' })
    return [
        { control, text: resolve(text), fill: resolve(background) },
        { control: `${control}, hover`, text: resolve(text), fill: resolve(hover) },
    ]
}

/** Every filled control in the primary colour: the variant resolver's, and Mantine's contrast colour, which Checkbox,
 *  Radio, Stepper, Pagination, Chip and SegmentedControl put on it. */
function primaryPairs(theme: MantineTheme): Pair[] {
    const resolve = resolver(theme)
    const fill = resolve('var(--mantine-primary-color-filled)')
    return [
        ...filled(theme, theme.primaryColor, 'filled'),
        { control: 'contrast colour', text: resolve(getContrastColor({ color: theme.primaryColor, theme })), fill },
        // A select's highlighted option: the theme makes its "white" this variable (the last test).
        { control: 'primary contrast variable', text: resolve('var(--mantine-primary-color-contrast)'), fill },
    ]
}

/** The pairs below 4.5:1, with their ratio, so a failure names them. */
function failing(pairs: Pair[]) {
    return pairs
        .map((pair) => ({ ...pair, ratio: Number(ratio(pair.text, pair.fill).toFixed(2)) }))
        .filter((pair) => pair.ratio < AA)
}

describe('getTenantTheme: text on filled controls (safeinsights/sssb#458)', () => {
    beforeEach(() => {
        deployment.themeTokens = undefined
    })

    it.each(THEME_PRIMARY_COLOR_CHOICES)(
        'clears 4.5:1 on filled controls in %s, the primary colour',
        (primaryColor) => {
            const theme = themeFor(primaryColor)
            expect(theme.primaryColor).toBe(primaryColor)
            expect(failing(primaryPairs(theme))).toEqual([])
        },
    )

    // A control named in another colour: SSSB's own filled badges are orange (the demo badge) and red, and an app's
    // may be any of them.
    it.each(THEME_PRIMARY_COLOR_CHOICES)(
        'clears 4.5:1 on filled controls of every colour, %s primary',
        (primaryColor) => {
            const theme = themeFor(primaryColor)
            expect(
                failing(Object.keys(theme.colors).flatMap((color) => filled(theme, color, `filled ${color}`))),
            ).toEqual([])
        },
    )

    it('keeps white text wherever white clears 4.5:1', () => {
        const theme = themeFor('indigo')
        const resolve = resolver(theme)
        for (const color of Object.keys(theme.colors)) {
            const filled = defaultVariantColorsResolver({ color, theme, variant: 'filled' })
            if (ratio('#ffffff', resolve(filled.background)) >= AA) {
                expect(resolve(filled.color), color).toBe(theme.white)
            }
        }
    })

    it("gives a select's options the primary's contrast colour where Mantine's stylesheet says white", async () => {
        deployment.themeTokens = { primaryColor: 'yellow' }
        const host = document.createElement('div')
        document.body.append(host)
        const root = createRoot(host)
        const combobox = { withinPortal: false, transitionProps: { duration: 0 } }
        await act(async () =>
            root.render(
                <MantineProvider theme={getTenantTheme('no-such-tenant')}>
                    <Select data={['a', 'b']} defaultValue="a" defaultDropdownOpened comboboxProps={combobox} />
                    <MultiSelect data={['c']} defaultDropdownOpened comboboxProps={combobox} />
                </MantineProvider>,
            ),
        )
        const options = [...host.querySelectorAll<HTMLElement>('[data-combobox-option]')]
        expect(options.map((option) => option.textContent)).toEqual(['a', 'b', 'c'])
        for (const option of options) {
            expect(option.style.getPropertyValue('--mantine-color-white')).toBe('var(--mantine-primary-color-contrast)')
        }
        await act(async () => root.unmount())
        host.remove()
    })

    it('is plain data, which a server layout can hand to MantineProvider', () => {
        for (const primaryColor of THEME_PRIMARY_COLOR_CHOICES) {
            deployment.themeTokens = { primaryColor }
            const theme = getTenantTheme('no-such-tenant')
            expect(JSON.parse(JSON.stringify(theme)), primaryColor).toEqual(theme)
        }
    })

    it("changes no colour's palette but cyan's and teal's, and theirs only at the dark end", () => {
        const theme = themeFor('indigo')
        for (const [name, palette] of Object.entries(theme.colors)) {
            const mantine = DEFAULT_THEME.colors[name]!
            const kept = name === 'cyan' || name === 'teal' ? 8 : 10
            expect(palette.slice(0, kept), name).toEqual(mantine.slice(0, kept))
        }
        expect(theme.colors.cyan[8]).toBe(DEFAULT_THEME.colors.cyan[9])
        expect(theme.colors.teal[8]).toBe(DEFAULT_THEME.colors.teal[9])
    })
})
