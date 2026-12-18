import {
    DEFAULT_THEME,
    isLightColor,
    isVirtualColor,
    mergeMantineTheme,
    type MantineThemeOverride,
} from '@mantine/core'
import { getTenantTheme } from '../theme'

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

/** The emails' brand for the deployment's theme: `getTenantTheme()` as a signed-out page renders it. */
export function emailBrand(): EmailBrand {
    return emailBrandFor(getTenantTheme())
}

/**
 * The brand `override` (a theme `getTenantTheme` returns) gives: Mantine's own reading of the primary colour, shade,
 * contrast and default radius, after merging the override over Mantine's defaults, as the app's provider does.
 */
export function emailBrandFor(override: MantineThemeOverride): EmailBrand {
    const theme = mergeMantineTheme(DEFAULT_THEME, override)
    const shade = typeof theme.primaryShade === 'number' ? theme.primaryShade : theme.primaryShade.light
    const named = theme.colors[theme.primaryColor]
    // A virtual colour (`virtualColor`) names a palette per scheme; an email is read in the light one.
    const palette = named !== undefined && isVirtualColor(named) ? theme.colors[named.light] : named
    const fill = palette?.[shade] ?? DEFAULT_THEME.colors.indigo[8]
    const text = theme.autoContrast && isLightColor(fill, theme.luminanceThreshold) ? theme.black : theme.white
    return {
        fill,
        text,
        radius: radiusPx((theme.radius as Record<string, string>)[String(theme.defaultRadius)] ?? theme.defaultRadius),
    }
}

/**
 * A Mantine radius as pixels: a number is pixels already (Mantine converts it to rem), and a string is read as
 * Mantine writes its scale (`calc(0.5rem * var(--mantine-scale))`) or as a plain `rem` or `px` length.
 */
function radiusPx(value: string | number): string {
    if (typeof value === 'number') return `${value}px`
    const rem = /^(?:calc\(\s*)?([\d.]+)rem(?:\s*\*\s*var\(--mantine-scale\)\s*\))?$/.exec(value.trim())
    if (rem) return `${Number(rem[1]) * REM_PX}px`
    const px = /^([\d.]+)(?:px)?$/.exec(value.trim())
    return px ? `${Number(px[1])}px` : FALLBACK_RADIUS
}
