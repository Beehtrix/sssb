import * as Mantine from '@mantine/core'
import {
    Autocomplete,
    DEFAULT_THEME,
    MantineProvider,
    MultiSelect,
    Select,
    TagsInput,
    type MantineTheme,
} from '@mantine/core'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { THEME_PRIMARY_COLOR_CHOICES } from './core/theme-tokens'
import { filledPairs, providerTheme, textPairs, themeContrastFailures } from './testing/conformance/theme-contrast'
import { getTenantTheme } from './theme'
import { AA_TEXT, contrastRatio } from './theme-text'

// Text in SSSB's theme clears WCAG's minimums for every primary colour a tenant or a deployment may set: 4.5:1 on a
// filled control (safeinsights/sssb#458) and as a link, an outline, light or subtle text (#787), and 7:1 as text where
// the system asks for more contrast. The computation is the `theme-contrast` conformance check's, which every app runs
// on its own themes: Mantine's variant resolver and the CSS variables its provider and SSSB's write, resolved to the
// values a browser would paint.

const deployment = vi.hoisted(() => ({ themeTokens: undefined as unknown, themeOverride: undefined as unknown }))

vi.mock('@sssb/app-config/identity', () => ({
    get themeTokens() {
        return deployment.themeTokens
    },
    get themeOverride() {
        return deployment.themeOverride
    },
}))

/** The theme a tenant-less page gets with the deployment's colour `primaryColor`, as `MantineProvider` builds it. */
function themeFor(primaryColor: string): MantineTheme {
    deployment.themeTokens = { primaryColor }
    // A slug the seed does not know takes the deployment's colour over the first seeded tenant's.
    return providerTheme(getTenantTheme('no-such-tenant'))
}

/** `theme` without SSSB's text colours: what Mantine's own provider would paint. */
const withoutText = (theme: MantineTheme): MantineTheme => ({ ...theme, other: { ...theme.other, sssbText: {} } })

describe("getTenantTheme: text clears WCAG's minimums (safeinsights/sssb#458, #787)", () => {
    beforeEach(() => {
        deployment.themeTokens = undefined
        deployment.themeOverride = undefined
    })

    it.each(THEME_PRIMARY_COLOR_CHOICES)(
        'clears 4.5:1 on filled controls and as text, and 7:1 as text under more contrast, with %s primary',
        (primaryColor) => {
            const theme = themeFor(primaryColor)
            expect(theme.primaryColor).toBe(primaryColor)
            expect(themeContrastFailures(theme)).toEqual([])
        },
    )

    it('keeps white text wherever white clears 4.5:1', () => {
        for (const pair of filledPairs(themeFor('indigo')).filter((pair) => pair.control.startsWith('filled'))) {
            if (pair.control.endsWith('hover')) continue
            if (contrastRatio('#ffffff', pair.background) >= AA_TEXT) expect(pair.text, pair.control).toBe('#fff')
        }
    })

    // An app's own settings go through the identity seam's `themeOverride`; the text colours follow what it makes.
    it.each([
        ['a filled shade given for the dark scheme only', { primaryShade: { dark: 6 } }],
        [
            'a virtual primary colour',
            {
                primaryColor: 'brand',
                colors: { brand: Mantine.virtualColor({ name: 'brand', light: 'green', dark: 'teal' }) },
            },
        ],
        [
            'a virtual primary that names another virtual colour',
            {
                primaryColor: 'brand',
                colors: {
                    inner: Mantine.virtualColor({ name: 'inner', light: 'lime', dark: 'teal' }),
                    brand: Mantine.virtualColor({ name: 'brand', light: 'inner', dark: 'teal' }),
                },
            },
        ],
        [
            'a palette of its own, written in hsl()',
            { colors: { green: Array.from({ length: 10 }, (_, i) => `hsl(130, 50%, ${92 - i * 7}%)`) } },
        ],
    ])('derives the text colours from the theme Mantine builds, with %s', (_, override) => {
        deployment.themeTokens = { primaryColor: 'green' }
        deployment.themeOverride = override
        // The override's fills are its own to answer for (the check names them); the text SSSB derives must clear.
        const text = themeContrastFailures(getTenantTheme('no-such-tenant')).filter(
            (failure) => !/^(filled|contrast colour|primary contrast|default button)/.test(failure.control),
        )
        expect(text).toEqual([])
    })

    it("gives an input's error message red's text colour, not Mantine's shade 6", () => {
        const error = textPairs(themeFor('indigo')).find((pair) => pair.control === 'error text')!
        expect(contrastRatio(error.text, error.background)).toBeGreaterThanOrEqual(AA_TEXT)
        expect(error.text).toBe(Mantine.DEFAULT_THEME.colors.red[8])
    })

    // A colour written with its shade (`c="green.8"`) takes no theme text colour, so SSSB's screens are held to 4.5:1
    // on the page here. The Simulator's sit on its dark surface and are left out.
    it("writes no shade-qualified text colour below 4.5:1 on the page in SSSB's screens", () => {
        const files = ['components', 'demo-static']
            .flatMap((dir) =>
                readdirSync(path.join(import.meta.dirname, dir), { recursive: true, encoding: 'utf8' }).map((rel) =>
                    path.join(dir, rel),
                ),
            )
            .filter(
                (rel) =>
                    /\.tsx$/.test(rel) && !/\.(test|stories)\.tsx$/.test(rel) && rel.split(path.sep)[1] !== 'simulator',
            )
        const short: string[] = []
        for (const rel of files) {
            for (const [, color, shade] of readFileSync(path.join(import.meta.dirname, rel), 'utf8').matchAll(
                /\bc="([a-z]+)\.(\d)"/g,
            )) {
                const value = Mantine.DEFAULT_THEME.colors[color!]![Number(shade)]!
                if (contrastRatio(value, '#ffffff') < AA_TEXT) short.push(`${rel}: ${color}.${shade}`)
            }
        }
        expect(files.length).toBeGreaterThan(10)
        expect(short).toEqual([])
    })

    it("leaves every fill as it was, replacing only text that Mantine's own colours leave below 4.5:1", () => {
        const theme = themeFor('green')
        expect(filledPairs(theme)).toEqual(filledPairs(withoutText(theme)))
        const short = (t: MantineTheme) =>
            textPairs(t)
                .filter((pair) => contrastRatio(pair.text, pair.background) < AA_TEXT)
                .map((pair) => pair.control)
        // Without SSSB's colours, Mantine's own: links and text in the four light hues, and light hovers.
        expect(short(withoutText(theme))).toEqual(
            expect.arrayContaining(['link', 'text green', 'outline lime', 'light yellow', 'subtle orange']),
        )
        expect(short(theme)).toEqual([])
    })

    it("gives a combobox's options the primary's contrast colour where Mantine's stylesheet says white", async () => {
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
                    <Autocomplete data={['d']} defaultDropdownOpened comboboxProps={combobox} />
                    <TagsInput data={['e']} defaultDropdownOpened comboboxProps={combobox} />
                </MantineProvider>,
            ),
        )
        const options = [...host.querySelectorAll<HTMLElement>('[data-combobox-option]')]
        expect(options.map((option) => option.textContent)).toEqual(['a', 'b', 'c', 'd', 'e'])
        for (const option of options) {
            expect(option.style.getPropertyValue('--mantine-color-white')).toBe('var(--mantine-primary-color-contrast)')
        }
        await act(async () => root.unmount())
        host.remove()
    })

    // The theme names the components whose options Mantine paints white on the primary fill. Held to the stylesheet,
    // so a Mantine upgrade that paints another, or a component that reuses such a class, fails here.
    it("names every option Mantine's stylesheet paints white on the primary fill", () => {
        const theme = themeFor('yellow')
        const css = path.join(
            path.dirname(createRequire(import.meta.url).resolve('@mantine/core/styles.css')),
            'styles',
        )
        const painted = new Set<string>()
        for (const file of readdirSync(css).filter((name) => name.endsWith('.css') && !name.endsWith('.layer.css'))) {
            for (const [, selector, body] of readFileSync(path.join(css, file), 'utf8').matchAll(
                /([^{}]+)\{([^{}]*)\}/g,
            )) {
                if (!/background-color:\s*var\(--mantine-primary-color-filled\)/.test(body!)) continue
                if (!/(^|[;\s])color:\s*var\(--mantine-color-white\)/.test(body!)) continue
                for (const [name] of selector!.matchAll(/\bm_[\da-f]+\b/g)) painted.add(name)
            }
        }
        expect(painted.size).toBeGreaterThan(0)
        const classesOf = (name: string) =>
            (Mantine as unknown as Record<string, { classes?: Record<string, string> } | undefined>)[name]?.classes
        const covered = new Set<string>()
        for (const [name, component] of Object.entries(theme.components)) {
            const styles = component.styles as Record<string, Record<string, string>>
            for (const [part, style] of Object.entries(styles)) {
                const cls = classesOf(name)?.[part]
                expect(cls, `${name}.${part}`).toBeDefined()
                expect(style['--mantine-color-white'], `${name}.${part}`).toBe('var(--mantine-primary-color-contrast)')
                covered.add(cls!)
            }
        }
        expect([...covered].sort()).toEqual([...painted].sort())
        // Every Mantine component that renders one of those classes is in the theme, or is a compound part of one that
        // is (`Combobox.Option`), which takes its root's styles.
        const exports = Mantine as unknown as Record<string, unknown>
        const parts = new Set(
            Object.keys(theme.components).flatMap((name) => Object.values(exports[name] as Record<string, unknown>)),
        )
        const renderers = Object.keys(exports).filter((name) =>
            Object.values(classesOf(name) ?? {}).some((cls) => painted.has(cls)),
        )
        expect(renderers.filter((name) => !(name in theme.components) && !parts.has(exports[name]))).toEqual([])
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
