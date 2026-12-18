import {
    defaultCssVariablesResolver,
    DEFAULT_THEME,
    getContrastColor,
    mergeMantineTheme,
    toRgba,
    type MantineTheme,
    type MantineThemeOverride,
} from '@mantine/core'
import { expect } from 'vitest'
import { tenants } from '@sssb/app-config/seed'
import { getTenantTheme } from '../../theme'
import { withThemeFunctions } from '../../theme-functions'
import { AA_TEXT, AAA_TEXT, contrastRatio, isParsableColour, themeTextOf, themeTextVariables } from '../../theme-text'
import type { CheckImpl } from './types'

/**
 * `theme-contrast`: text in every theme the app renders clears WCAG AA's 4.5:1 in the light scheme (safeinsights/sssb#458, #787), on a
 * filled control and as a link, an outline, light or subtle text, and AAA's 7:1 as text where the reader's system asks
 * for more contrast. The themes are `getTenantTheme`'s: the deployment's (`params.ui.theme`) and each seed tenant's,
 * with the app's own `themeOverride` merged in, and the `themeFunctions` it passes the suite merged as SSSB's provider
 * merges them. The colours are the ones Mantine paints: the theme's variant resolver (the app's, where its functions
 * have one) and the CSS variables its provider writes, SSSB's provider's included, resolved to the values a browser
 * would use. The resolver is asked for Mantine's variants and for each of the app's own (`themeVariants`), in every
 * colour (safeinsights/sssb#945).
 * SSSB's own test of its theme (`../../theme-contrast.test.tsx`) runs the same computation.
 */

/** One text over one background, named for the control and the state. */
export interface ContrastPair {
    control: string
    text: string
    background: string
}

/** A pair below its minimum, with its ratio. */
export interface ContrastFailure extends ContrastPair {
    ratio: number
    minimum: number
}

/** The theme `MantineProvider` builds from `override`. */
export function providerTheme(override: MantineThemeOverride): MantineTheme {
    return mergeMantineTheme(DEFAULT_THEME, override)
}

/** `value`, every `var(--name)` in it resolved from `variables` as a browser would, a translucent colour laid on `under`. */
function resolverOf(variables: Readonly<Record<string, string>>, under: string): (value: string) => string {
    const resolve = (value: string): string => {
        const match = /^var\((--[\w-]+)\)$/.exec(value.trim())
        if (match) {
            const next = variables[match[1]!]
            if (next === undefined) throw new Error(`No CSS variable ${match[1]} in the theme's provider`)
            return resolve(next)
        }
        // Mantine's `alpha()` of a colour held in a variable (a virtual colour's): the colour at 1 - N% over `under`.
        const mixed = /^color-mix\(in srgb, (var\(--[\w-]+\)), transparent ([\d.]+)%\)$/.exec(value.trim())
        if (mixed) {
            const { r, g, b } = toRgba(resolve(mixed[1]!))
            return resolve(`rgba(${r}, ${g}, ${b}, ${1 - Number(mixed[2]) / 100})`)
        }
        // Mantine's `luminance` reads anything it cannot parse as black, which would score a pair it never saw.
        if (!isParsableColour(value)) throw new Error(`Not a colour Mantine can measure: ${value}`)
        const { r, g, b, a } = toRgba(value)
        if (a >= 1) return value
        const base = toRgba(resolve(under))
        const mix = (top: number, bottom: number) => Math.round(top * a + bottom * (1 - a))
        return `rgb(${mix(r, base.r)}, ${mix(g, base.g)}, ${mix(b, base.b)})`
    }
    return resolve
}

/** The light scheme's CSS variables the provider writes for `theme`, with the stronger text where `more` is set. */
function providerVariables(theme: MantineTheme, more: boolean): Record<string, string> {
    const mantine = defaultCssVariablesResolver(theme)
    const sssb = themeTextVariables(theme)
    const variables: Record<string, string> = {
        ...mantine.variables,
        ...mantine.light,
        ...sssb.variables,
        ...sssb.light,
    }
    if (more) {
        const strong = themeTextVariables({
            ...theme,
            other: { ...theme.other, sssbText: { light: themeTextOf(theme).more } },
        })
        Object.assign(variables, strong.light)
    }
    return variables
}

/**
 * The theme's resolver's colours for `variant` in `color`, its hover text the resolver's `hoverColor` where it gives
 * one, as Mantine's button paints it. An answer without a text, a background or a hover is refused by name: Mantine
 * would paint nothing there. Null for one the check cannot measure.
 */
function variantColors(theme: MantineTheme, color: string, variant: string) {
    const colors = theme.variantColorResolver({ color, theme, variant })
    for (const part of ['color', 'background', 'hover'] as const) {
        if (typeof colors[part] !== 'string') {
            throw new Error(
                `The theme's variantColorResolver answers no ${part} for the variant "${variant}" in ${color}`,
            )
        }
    }
    const answer = {
        text: colors.color,
        hoverText: colors.hoverColor ?? colors.color,
        background: colors.background,
        hover: colors.hover,
    }
    // A value no colour can be read from (a gradient, `currentColor`) cannot be judged: the variant is left out in that
    // colour rather than failing every other proof of the theme.
    return Object.values(answer).every(isMeasurable) ? answer : null
}

/** Whether the check can read a colour from `value`: a colour, `transparent`, or a variable or mix it can resolve. */
function isMeasurable(value: string): boolean {
    const trimmed = value.trim()
    return (
        trimmed === 'transparent' ||
        /^var\(--[\w-]+\)$/.test(trimmed) ||
        /^color-mix\(in srgb, var\(--[\w-]+\), transparent [\d.]+%\)$/.test(trimmed) ||
        isParsableColour(trimmed)
    )
}

/** Text on a filled control: every colour's, at rest and on hover, and Mantine's contrast colour on the primary. */
export function filledPairs(theme: MantineTheme): ContrastPair[] {
    const resolve = resolverOf(providerVariables(theme, false), 'var(--mantine-color-body)')
    const pairs: ContrastPair[] = []
    for (const color of Object.keys(theme.colors)) {
        const filled = variantColors(theme, color, 'filled')
        if (!filled) continue
        const { text, hoverText, background, hover } = filled
        const named = color === theme.primaryColor ? `primary ${color}` : color
        pairs.push({ control: `filled ${named}`, text: resolve(text), background: resolve(background) })
        pairs.push({ control: `filled ${named}, hover`, text: resolve(hoverText), background: resolve(hover) })
    }
    const fill = resolve('var(--mantine-primary-color-filled)')
    const contrast = resolve(getContrastColor({ color: theme.primaryColor, theme }))
    // A button with no colour of its own takes its text from the resolver's filled answer for the primary colour, and
    // its fill from the primary's variables, which only the theme's own resolver keeps in step.
    const plain = variantColors(theme, theme.primaryColor, 'filled')
    if (plain) {
        pairs.push({ control: 'default button', text: resolve(plain.text), background: fill })
        pairs.push({
            control: 'default button, hover',
            text: resolve(plain.hoverText),
            background: resolve('var(--mantine-primary-color-filled-hover)'),
        })
    }
    pairs.push({ control: 'contrast colour on the primary', text: contrast, background: fill })
    pairs.push({
        control: 'primary contrast variable (a highlighted option)',
        text: resolve('var(--mantine-primary-color-contrast)'),
        background: fill,
    })
    return pairs
}

/** Text in a colour: a link, `c="<colour>"`, and an outline, light and subtle control at rest and on hover. */
export function textPairs(theme: MantineTheme, more = false): ContrastPair[] {
    const resolve = resolverOf(providerVariables(theme, more), 'var(--mantine-color-body)')
    const page = resolve('var(--mantine-color-body)')
    const pairs: ContrastPair[] = [
        { control: 'link', text: resolve('var(--mantine-color-anchor)'), background: page },
        { control: 'error text', text: resolve('var(--mantine-color-error)'), background: page },
    ]
    for (const color of Object.keys(theme.colors)) {
        pairs.push({ control: `text ${color}`, text: resolve(`var(--mantine-color-${color}-text)`), background: page })
        for (const variant of ['outline', 'light', 'subtle']) {
            const colors = variantColors(theme, color, variant)
            if (!colors) continue
            const { text, hoverText, background, hover } = colors
            const on = (fill: string) => (fill === 'transparent' ? page : resolve(fill))
            pairs.push({ control: `${variant} ${color}`, text: resolve(text), background: on(background) })
            pairs.push({ control: `${variant} ${color}, hover`, text: resolve(hoverText), background: on(hover) })
        }
    }
    return pairs
}

/**
 * The app's own variants (the conformance suite's `themeVariants`), as its resolver answers them in every colour: the text
 * on the variant's background at rest and on hover, a transparent one read as the page. Judged at 4.5:1, as Mantine's
 * filled controls are: their colours are the resolver's, which no contrast setting of SSSB's changes.
 */
export function appVariantPairs(theme: MantineTheme, variants: readonly string[]): ContrastPair[] {
    const resolve = resolverOf(providerVariables(theme, false), 'var(--mantine-color-body)')
    const page = resolve('var(--mantine-color-body)')
    const on = (fill: string) => (fill === 'transparent' ? page : resolve(fill))
    const pairs: ContrastPair[] = []
    for (const variant of variants) {
        for (const color of Object.keys(theme.colors)) {
            const colors = variantColors(theme, color, variant)
            if (!colors) continue
            const { text, hoverText, background, hover } = colors
            pairs.push({ control: `${variant} ${color}`, text: resolve(text), background: on(background) })
            pairs.push({ control: `${variant} ${color}, hover`, text: resolve(hoverText), background: on(hover) })
        }
    }
    return pairs
}

/**
 * The most any text reaches on `background`, black's or white's. Under more contrast a text's minimum is 7:1 or this,
 * whichever is lower: Mantine's mid-grey hover for a light `dark` control (its shade 2) gives black 5.46:1.
 */
function bestOn(background: string): number {
    return Math.max(contrastRatio('#000000', background), contrastRatio('#ffffff', background))
}

/** The pairs of `override`'s theme below their minimum: 4.5:1, and 7:1 for text where more contrast is asked for. */
export function themeContrastFailures(
    override: MantineThemeOverride,
    variants: readonly string[] = [],
): ContrastFailure[] {
    const theme = providerTheme(override)
    const checked: [ContrastPair[], number][] = [
        [filledPairs(theme), AA_TEXT],
        [appVariantPairs(theme, variants), AA_TEXT],
        [textPairs(theme), AA_TEXT],
        [textPairs(theme, true).map((pair) => ({ ...pair, control: `${pair.control} (more contrast)` })), AAA_TEXT],
    ]
    return checked.flatMap(([pairs, target]) =>
        pairs
            .map((pair) => ({
                ...pair,
                minimum: target === AAA_TEXT ? Math.min(target, Number(bestOn(pair.background).toFixed(2))) : target,
                ratio: Number(contrastRatio(pair.text, pair.background).toFixed(2)),
            }))
            .filter((pair) => pair.ratio < pair.minimum),
    )
}

/**
 * The themes an app renders: the one for no tenant (a signed-out page, the static demo) and each seed tenant's, with the
 * app's theme functions merged as its provider merges them.
 */
function renderedThemes(functions: MantineThemeOverride | undefined): { name: string; theme: MantineThemeOverride }[] {
    return [
        { name: 'no tenant', theme: withThemeFunctions(getTenantTheme(), functions) },
        ...tenants.map((tenant) => ({
            name: `tenant ${tenant.slug}`,
            theme: withThemeFunctions(getTenantTheme(tenant.slug), functions),
        })),
    ]
}

export const themeContrast: CheckImpl = {
    tests: {
        'text on filled controls, links and outline, light and subtle controls clears 4.5:1 in every theme the app renders':
            ({ theme: app }) => {
                for (const { name, theme } of renderedThemes(app?.functions)) {
                    const failing = themeContrastFailures(theme, app?.variants).filter(
                        (failure) => !failure.control.endsWith('(more contrast)'),
                    )
                    expect(
                        failing,
                        `${name}: below 4.5:1 (src/app-config/identity.ts's themeOverride, or the themeFunctions passed to the suite?)`,
                    ).toEqual([])
                }
            },
        'text clears 7:1 in every theme the app renders where the system asks for more contrast': ({ theme: app }) => {
            for (const { name, theme } of renderedThemes(app?.functions)) {
                const failing = themeContrastFailures(theme, app?.variants).filter((failure) =>
                    failure.control.endsWith('(more contrast)'),
                )
                expect(failing, `${name}: below 7:1 under prefers-contrast: more`).toEqual([])
            }
        },
    },
}
