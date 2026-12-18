import {
    DEFAULT_THEME,
    isLightColor,
    isVirtualColor,
    mergeMantineTheme,
    type MantineThemeOverride,
} from '@mantine/core'
import { seamThemeOverride, seamThemeTokens } from '../seam-theme-tokens'
import { getTenantTheme } from '../theme'
import { isParsableColour } from '../theme-text'

/**
 * The look of the one button SSSB's invitation and notification emails draw, taken from the deployment's theme
 * (safeinsights/sssb#119): the same fill, text colour and corner radius a filled Mantine button has on a signed-out
 * page of the app. The react-email templates (`./templates`) and the static demo's hand-built twins
 * (`../demo-static/email-html.ts`) both draw it from here, so a change to `config/theme.ts` reaches every one.
 *
 * Plain values an email client reads: a colour as the palette writes it and a radius in pixels, never Mantine's CSS
 * variables or `calc()`, which a mail client does not resolve. No React, no seed of its own: the static demo's browser
 * bundle imports it.
 */
export interface EmailBrand {
    /** The button's fill: the primary colour at the primary shade. */
    readonly fill: string
    /** The button's text: black or white, as Mantine's `autoContrast` picks it for that fill. */
    readonly text: string
    /** The button's corner radius, in pixels (`8px`). */
    readonly radius: string
}

/** The pixel size of 1rem, at Mantine's default scale. */
const REM_PX = 16

/** Mantine's `md`, for a radius this cannot read as a length (a CSS variable of the app's own). */
const FALLBACK_RADIUS = '8px'

/** SSSB's own button, for a theme whose fill a mail client could not read (a CSS variable, `oklch()`). */
const FALLBACK_FILL = DEFAULT_THEME.colors.indigo[8]

/** The last brand `emailBrand` made, and the seam values it was made from. */
let memo: { tokens: unknown; override: unknown; brand: EmailBrand } | undefined

/**
 * The emails' brand for the deployment's theme: `getTenantTheme()` as a signed-out page renders it. Made once for the
 * seam's values, which a build fixes: building the theme takes milliseconds, and a fan-out sends one email per person.
 */
export function emailBrand(): EmailBrand {
    const [tokens, override] = [seamThemeTokens(), seamThemeOverride()]
    if (memo === undefined || memo.tokens !== tokens || memo.override !== override) {
        memo = { tokens, override, brand: emailBrandFor(getTenantTheme()) }
    }
    return memo.brand
}

/**
 * The brand `override` (a theme `getTenantTheme` returns) gives: Mantine's own reading of the primary colour, shade,
 * contrast and default radius, after merging the override over Mantine's defaults, as the app's provider does. A fill
 * a mail client could not read is SSSB's indigo instead, and a text colour it could not read is black or white, as
 * the fill needs, so the button's label never vanishes into a background the client dropped.
 */
export function emailBrandFor(override: MantineThemeOverride): EmailBrand {
    const theme = mergeMantineTheme(DEFAULT_THEME, override)
    const shade = typeof theme.primaryShade === 'number' ? theme.primaryShade : theme.primaryShade.light
    const themed = lightPalette(theme.colors as Readonly<Record<string, unknown>>, theme.primaryColor)?.[shade]
    const fill = themed !== undefined && isParsableColour(themed) ? themed : FALLBACK_FILL
    const light = isLightColor(fill, theme.luminanceThreshold)
    // Mantine's filled button: black text on a light fill where `autoContrast` is on, else the theme's white.
    const wanted = theme.autoContrast && light ? theme.black : theme.white
    const text = fill !== themed ? '#fff' : isParsableColour(wanted) ? wanted : light ? '#000' : '#fff'
    return {
        fill,
        text,
        radius: radiusPx(
            (theme.radius as Record<string, string>)[String(theme.defaultRadius)] ?? theme.defaultRadius,
            theme.scale,
        ),
    }
}

/** The light scheme's palette `name` gives, through any virtual colours (`virtualColor`) it names, as Mantine reads it. */
function lightPalette(colors: Readonly<Record<string, unknown>>, name: string): readonly string[] | undefined {
    let current = colors[name]
    for (let hops = 0; current !== undefined && isVirtualColor(current as never) && hops < 10; hops += 1) {
        current = colors[(current as { light: string }).light]
    }
    return Array.isArray(current) ? (current as readonly string[]) : undefined
}

/**
 * A Mantine radius in a unit a mail client reads: pixels at the theme's `scale` for a number (pixels already, which
 * Mantine converts to rem), Mantine's own scale (`calc(0.5rem * var(--mantine-scale))`) and a plain `rem` or `px`
 * length, as Mantine scales each of them; a percentage or an `em` length as written.
 */
function radiusPx(value: string | number, scale: number): string {
    const px = (n: number) => (Number.isFinite(n) ? `${Math.round(n * scale * 100) / 100}px` : FALLBACK_RADIUS)
    if (typeof value === 'number') return px(value)
    const trimmed = value.trim()
    const rem = /^(?:calc\(\s*)?(\d+(?:\.\d+)?|\.\d+)rem(?:\s*\*\s*var\(--mantine-scale\)\s*\))?$/.exec(trimmed)
    if (rem) return px(Number(rem[1]) * REM_PX)
    const plain = /^(\d+(?:\.\d+)?|\.\d+)(?:px)?$/.exec(trimmed)
    if (plain) return px(Number(plain[1]))
    return /^(?:\d+(?:\.\d+)?|\.\d+)(?:%|em)$/.test(trimmed) ? trimmed : FALLBACK_RADIUS
}
