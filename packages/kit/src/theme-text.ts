import { darken, isVirtualColor, luminance, toRgba, type CSSVariablesResolver, type MantineTheme } from '@mantine/core'

/**
 * Text in a theme colour (a link, an outline, light or subtle button or badge, `Text c="green"`) at WCAG AA's 4.5:1,
 * and at AAA's 7:1 where the reader's system asks for more contrast (safeinsights/sssb#787).
 *
 * Mantine takes a colour's text from its palette: a link, `c="<colour>"` and an outline from the filled shade, light
 * and subtle text from shade 9. For green, lime, yellow and orange no shade of its palette clears 4.5:1 on white, and
 * the filled shade is also the fill whose look safeinsights/sssb#458 settled, so a palette change cannot fix one
 * without the other. Instead the text variables of a colour that falls short are replaced, in the light scheme only,
 * with that colour's shade 9 darkened until it clears the target on every background its text sits on.
 *
 * The colours are plain data on the theme (`theme.other.sssbText`, written by `getTenantTheme`, `@sssb/kit/theme`),
 * so an app's own theme override can replace them; this module only writes them as CSS. No seed, no React: the
 * provider (`@sssb/kit/components/theme-provider`) and the conformance suite both read it.
 */

/** WCAG 2's AA and AAA minimums for normal text. */
export const AA_TEXT = 4.5
export const AAA_TEXT = 7

/** A colour's text, by the CSS variable Mantine reads it from, and what replaces it where it falls short. */
export interface ThemeTextColors {
    /** In the light scheme. */
    readonly light: Readonly<Record<string, Readonly<Record<string, string>>>>
    /** Under `@media (prefers-contrast: more)`, in the light scheme. */
    readonly more: Readonly<Record<string, Readonly<Record<string, string>>>>
}

/** WCAG 2's contrast ratio of two colours, from Mantine's relative luminance. */
export function contrastRatio(a: string, b: string): number {
    const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
    return (light + 0.05) / (dark + 0.05)
}

/** `color` laid over `under` at `alpha`, as the browser paints a translucent fill on an opaque one. */
function over(color: string, alpha: number, under: string): string {
    const [top, bottom] = [toRgba(color), toRgba(under)]
    const mix = (key: 'r' | 'g' | 'b') => Math.round(top[key] * alpha + bottom[key] * (1 - alpha))
    return `rgb(${mix('r')}, ${mix('g')}, ${mix('b')})`
}

/**
 * Each text variable of a colour in Mantine's light scheme, by its suffix: the shade it takes, and what it sits on.
 * A link and `c="<colour>"` sit on the page; an outline on the page, and on hover on its own shade at 5%; light text
 * on shade 1, and on hover shade 2, which a subtle variant's hover shares, while subtle text at rest sits on the page.
 */
function textVariables(
    palette: readonly string[],
    primaryShade: number,
    white: string,
): Readonly<Record<string, { shade: number; on: readonly string[] }>> {
    return {
        text: { shade: primaryShade, on: [white] },
        outline: { shade: primaryShade, on: [white, over(palette[primaryShade]!, 0.05, white)] },
        'light-color': { shade: 9, on: [white, palette[1]!, palette[2]!] },
    }
}

/** The lightest of `palette`'s shade 9, darkened in steps of 0.05, that clears `target` on every background. */
function darkestNeeded(palette: readonly string[], backgrounds: readonly string[], target: number): string {
    for (let step = 0; step <= 20; step += 1) {
        const candidate = step === 0 ? palette[9]! : darken(palette[9]!, step * 0.05)
        if (backgrounds.every((background) => contrastRatio(candidate, background) >= target)) return candidate
    }
    return '#000000'
}

/**
 * Mantine's grammar for a colour it can measure: a hex, `rgb()`/`rgba()` with commas, or `hsl()`/`hsla()` with commas
 * and percentages. Anything else, `luminance` reads as black, which would score it as clearing every minimum.
 */
export function isParsableColour(value: string): boolean {
    return (
        /^#([\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i.test(value) ||
        /^rgba?\(\s*[\d.]+%?\s*,\s*[\d.]+%?\s*,\s*[\d.]+%?\s*(,\s*[\d.]+%?\s*)?\)$/i.test(value) ||
        /^hsla?\(\s*[-+]?[\d.]+\s*,\s*[\d.]+%\s*,\s*[\d.]+%\s*(,\s*[\d.]+%?\s*)?\)$/i.test(value)
    )
}

/**
 * The palette of colour `key` and the name Mantine writes its variables under: a virtual colour's (Mantine's
 * `virtualColor`) are its light scheme's colour's, followed through a chain of virtual colours, under its own name.
 */
function lightPalette(
    colors: Readonly<Record<string, readonly string[]>>,
    key: string,
    value: readonly string[] | undefined,
): { name: string; palette?: readonly string[] } {
    let name = key
    let current = value
    for (let hops = 0; current !== undefined && isVirtualColor(current as never) && hops < 10; hops += 1) {
        const virtual = current as unknown as { name: string; light: string }
        if (hops === 0) name = virtual.name
        current = colors[virtual.light]
    }
    if (!Array.isArray(current) || current.length < 10 || isVirtualColor(current as never)) return { name }
    return { name, palette: current }
}

/**
 * The text colours a theme needs: for each colour of `colors` and each text variable that falls below `target` on its
 * backgrounds, the replacement. A variable that already clears it is left out, so Mantine's own stays.
 */
function replacements(
    colors: Readonly<Record<string, readonly string[]>>,
    primaryShade: number,
    white: string,
    target: number,
): Record<string, Record<string, string>> {
    const out: Record<string, Record<string, string>> = {}
    for (const [key, value] of Object.entries(colors)) {
        const { name, palette } = lightPalette(colors, key, value)
        // A palette Mantine would read as black (an unparseable colour) gets nothing; the check names what it paints.
        if (palette === undefined || !palette.every(isParsableColour)) continue
        for (const [variable, { shade, on }] of Object.entries(textVariables(palette, primaryShade, white))) {
            if (on.every((background) => contrastRatio(palette[shade]!, background) >= target)) continue
            ;(out[name] ??= {})[variable] = darkestNeeded(palette, on, target)
        }
    }
    return out
}

/** The text colours `getTenantTheme` writes on a theme of these colours, filled shade and white. */
export function deriveThemeText(
    colors: Readonly<Record<string, readonly string[]>>,
    primaryShade: number,
    white = '#ffffff',
): ThemeTextColors {
    return {
        light: replacements(colors, primaryShade, white, AA_TEXT),
        more: replacements(colors, primaryShade, white, AAA_TEXT),
    }
}

/** The text colours on `theme`, if `getTenantTheme` (or the app's override) wrote them. */
export function themeTextOf(theme: Pick<MantineTheme, 'other'>): ThemeTextColors {
    const text = (theme.other as { sssbText?: Partial<ThemeTextColors> } | undefined)?.sssbText
    return { light: text?.light ?? {}, more: text?.more ?? {} }
}

/** `colors`' replacements as CSS variables: `--mantine-color-<colour>-<variable>`, and the link's for the primary. */
function asVariables(text: ThemeTextColors['light'], primaryColor: string): Record<`--${string}`, string> {
    const variables: Record<`--${string}`, string> = {}
    for (const [name, byVariable] of Object.entries(text)) {
        for (const [variable, value] of Object.entries(byVariable)) {
            variables[`--mantine-color-${name}-${variable}`] = value
        }
    }
    // A link is the primary's filled shade in Mantine's light scheme, so it takes the primary's `text`.
    const link = text[primaryColor]?.['text']
    if (link !== undefined) variables['--mantine-color-anchor'] = link
    return variables
}

/**
 * Mantine's error text (an input's error message) is red's shade 6 in the light scheme, 3.28:1 on white. SSSB's is red's
 * text colour: Mantine's shade 8, 4.51:1 on white, or the replacement where a palette needs one, and 7:1 where more
 * contrast is asked for.
 */
const ERROR_TEXT = { '--mantine-color-error': 'var(--mantine-color-red-text)' } as const

/**
 * The provider's `cssVariablesResolver`: the light scheme's text variables a colour of the theme needs replaced.
 * Mantine merges it over its own (`defaultCssVariablesResolver`), so it returns only those.
 */
export const themeTextVariables: CSSVariablesResolver = (theme) => ({
    variables: {},
    light: { ...ERROR_TEXT, ...asVariables(themeTextOf(theme).light, theme.primaryColor) },
    dark: {},
})

/** The selector Mantine writes its light scheme's variables under, which ours must match to win by order. */
const LIGHT_SCHEME = ':root[data-mantine-color-scheme="light"]'

/**
 * The stylesheet the provider adds after Mantine's: the stronger text where the system asks for more contrast, and,
 * under forced colours, an outline where Mantine shows a state by its fill alone.
 */
export function themeContrastCss(
    theme: Pick<MantineTheme, 'other' | 'primaryColor'>,
    appVariables: ReadonlySet<string> = new Set(),
): string {
    // A variable the app's own resolver sets is the app's, under more contrast too.
    const more = Object.entries(asVariables(themeTextOf(theme).more, theme.primaryColor))
        .filter(([name]) => !appVariables.has(name))
        .map(([name, value]) => `${name}:${value};`)
        .join('')
    const moreCss = more === '' ? '' : `@media (prefers-contrast: more){${LIGHT_SCHEME}{${more}}}`
    return moreCss + FORCED_COLORS_CSS
}

/**
 * Under forced colours the browser paints every background in the system's colour, so a state Mantine shows by a fill
 * alone disappears, and Mantine's stylesheet has no `forced-colors` rule. These are the ones SSSB renders: a combobox's
 * highlighted option (a select's), a segmented control's chosen segment (an indicator with a fill and no border), and
 * a switch, whose track and thumb are fills with no border, so neither it nor its position would show. Each gets a
 * border or an outline in a system colour, by Mantine's static class names (`withStaticClasses`, on by default).
 */
export const FORCED_COLORS_SELECTORS = {
    option: '[data-combobox-selected]',
    segment: '.mantine-SegmentedControl-indicator',
    track: '.mantine-Switch-track',
    thumb: '.mantine-Switch-thumb',
    checkedThumb: '.mantine-Switch-input:checked + * .mantine-Switch-thumb',
} as const

const FORCED_COLORS_CSS =
    '@media (forced-colors: active){' +
    `${FORCED_COLORS_SELECTORS.option},${FORCED_COLORS_SELECTORS.segment}{outline:2px solid Highlight;outline-offset:-2px}` +
    `${FORCED_COLORS_SELECTORS.track}{border:1px solid CanvasText}` +
    `${FORCED_COLORS_SELECTORS.thumb}{border:2px solid CanvasText}` +
    `${FORCED_COLORS_SELECTORS.checkedThumb}{forced-color-adjust:none;background-color:Highlight;border-color:Highlight}` +
    '}'
