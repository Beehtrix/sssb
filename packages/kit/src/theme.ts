import {
    createTheme,
    darken,
    DEFAULT_THEME,
    mergeMantineTheme,
    type MantineColorsTuple,
    type MantineThemeOverride,
} from '@mantine/core'
import { findTenant, tenants } from '@sssb/app-config/seed'
import { parseThemeTokens } from './core/theme-tokens'
import { seamThemeOverride, seamThemeTokens } from './seam-theme-tokens'
import { deriveThemeText } from './theme-text'

/**
 * Per-tenant theming seam (ADR-0005). A tenant's theme comes from its seed record, then the deployment's tokens
 * (`getTenantTheme`, below); each seeded tenant here and in a generated app has a distinct theme so the seam stays
 * exercised.
 */
/**
 * The first seeded tenant's slug, from the app's OWN seed rather than named here: a framework constant spelling one
 * app's tenant slug is a weld, and the second app had to work around it. A layout that passes it for a signed-out page
 * themes that page as this tenant, so its own tokens beat the deployment's; passing no slug does not.
 */
export const DEFAULT_TENANT_SLUG = tenants[0]?.slug ?? ''

/**
 * The most luminous fill white text still clears WCAG AA's 4.5:1 on: (1 + 0.05) / (L + 0.05) = 4.5. As Mantine's
 * `luminanceThreshold`, with `autoContrast` on, it gives a fill at or below it white text and one above it black, whose
 * ratio there is (L + 0.05) / 0.05, above 4.6: either way AA, and white wherever white passes.
 */
const AA_WHITE_TEXT_MAX_LUMINANCE = 1.05 / 4.5 - 0.05

/**
 * Cyan and teal take black text on their shade 8, and Mantine keeps the text colour on the hover, shade 9, which is too
 * dark for black. So their dark end moves one step: shade 8 is Mantine's 9, which carries white text, and shade 9, the
 * hover, is that darkened by 0.1, as Mantine darkens the hover of a colour outside its palette. Every other colour
 * keeps Mantine's palette.
 */
function shiftedDarkEnd(color: 'cyan' | 'teal'): MantineColorsTuple {
    const palette = DEFAULT_THEME.colors[color]
    return [...palette.slice(0, 8), palette[9], darken(palette[9], 0.1)] as unknown as MantineColorsTuple
}

/**
 * Two filled controls `autoContrast` does not reach: Mantine's stylesheet paints a combobox's highlighted option (a
 * select's, an autocomplete's) and a cascader's active column option the primary fill with
 * `color: var(--mantine-color-white)`.
 * On those elements alone, "white" is the primary's contrast colour, which `autoContrast` sets. A style object, not a
 * class, so the theme stays plain data. `theme-contrast.test.tsx` holds this list to Mantine's stylesheet.
 */
const WHITE_IS_CONTRAST = { '--mantine-color-white': 'var(--mantine-primary-color-contrast)' }

/** Each component that renders those options, by its theme name, and the style names of the options it renders. */
const PRIMARY_FILLED_OPTIONS: Readonly<Record<string, readonly string[]>> = {
    Combobox: ['option'],
    ComboboxPopover: ['option'],
    Select: ['option'],
    MultiSelect: ['option'],
    Autocomplete: ['option'],
    TagsInput: ['option'],
    PhoneInput: ['option'],
    TreeSelect: ['option'],
    Mentions: ['option'],
    Cascader: ['option', 'columnOption'],
}

/**
 * The theme of the tenant `tenantSlug` names, or of no tenant (a signed-out page). Each token is the first of: the
 * tenant's own seed value; the deployment's (`themeTokens`, the identity seam's optional export of
 * `params.ui.theme`); for a tenant with no seed record, or none, the first seeded tenant's; SSSB's default.
 *
 * The rest is SSSB's, and keeps text at WCAG AA's 4.5:1 in the light scheme, in the primary colour and in any of
 * Mantine's colours named without a shade: on a filled control at rest and on hover (a filled button, badge or action
 * icon, Mantine's contrast colour on a checkbox's mark or a stepper's, a select's highlighted option;
 * safeinsights/sssb#458), and as a link or an outline, light or subtle control's text, from the colours it writes as
 * `other.sssbText` (#787), which `ThemeProvider` (`@sssb/kit/components/theme-provider`) applies. Last, the identity
 * seam's optional `themeOverride` is merged over all of it, its own `primaryColor` beating a tenant's, before the text
 * colours are derived. The theme is plain data, so a server layout can hand it to the client provider.
 *
 * `options.override` is the app's own theme override where it holds functions or class maps (a `variantColorResolver`,
 * a component's `vars` function, `classNames` from a CSS module), which cannot cross from a server layout to the client:
 * merged after the seam's `themeOverride`, as that is, and before the text colours are derived. A theme built with one is
 * built where it renders, on the client: the static demo's `DemoShell` takes it as `themeOverride` (safeinsights/sssb#946).
 */
export function getTenantTheme(tenantSlug?: string, options?: TenantThemeOptions): MantineThemeOverride {
    const deployment = parseThemeTokens(seamThemeTokens())
    const own = tenantSlug === undefined ? undefined : findTenant(tenantSlug)
    const standIn = own ? undefined : tenants[0]
    const sssb = createTheme({
        primaryColor: own?.themePrimaryColor ?? deployment.primaryColor ?? standIn?.themePrimaryColor ?? 'indigo',
        // White on Mantine's default shade 6 fails AA for all but dark and violet; at 8 it fails six (cyan, teal,
        // green, lime, yellow, orange), which the settings below fix.
        primaryShade: 8,
        autoContrast: true,
        luminanceThreshold: AA_WHITE_TEXT_MAX_LUMINANCE,
        colors: { cyan: shiftedDarkEnd('cyan'), teal: shiftedDarkEnd('teal') },
        components: Object.fromEntries(
            Object.entries(PRIMARY_FILLED_OPTIONS).map(([name, parts]) => [
                name,
                { styles: Object.fromEntries(parts.map((part) => [part, WHITE_IS_CONTRAST])) },
            ]),
        ),
        // Deliberately non-default shape token so a tenant switch is visibly a THEME switch
        // (buttons/cards change roundness, not just hue) and Mantine defaults can't mask a
        // broken seam.
        defaultRadius: own?.themeRadius ?? deployment.radius ?? standIn?.themeRadius ?? 'md',
    })
    const seamed = mergeOverride(sssb, (seamThemeOverride() ?? {}) as MantineThemeOverride)
    const theme = options?.override ? mergeOverride(seamed, options.override) : seamed
    return mergeOverride(theme, { other: { sssbText: themeTextFor(theme) } })
}

/** `getTenantTheme`'s options. */
export interface TenantThemeOptions {
    /** The app's own override, functions and class maps included, merged over the seam's `themeOverride`. */
    readonly override?: MantineThemeOverride | undefined
}

/**
 * The text colours the provider writes for `theme` (`./theme-text.ts`): the app's own, if its override sets
 * `other.sssbText`, else those its palette, filled shade and white need for 4.5:1, and 7:1 for more contrast.
 */
function themeTextFor(theme: MantineThemeOverride): unknown {
    const own = (theme.other as { sssbText?: unknown } | undefined)?.sssbText
    if (own !== undefined) return own
    // The theme Mantine builds from it, so an override's partial `primaryShade` or `white` reads as Mantine reads it.
    const built = mergeMantineTheme(DEFAULT_THEME, theme)
    const shade = typeof built.primaryShade === 'number' ? built.primaryShade : built.primaryShade.light
    return deriveThemeText(built.colors as Record<string, readonly string[]>, shade, built.white)
}

/**
 * `override` merged over `base` as Mantine merges theme overrides: plain objects key by key, anything else (an array, a
 * palette, a string) replaced. Written here because Mantine's own `mergeThemeOverrides` and `getPrimaryShade` are
 * client modules (`"use client"`), which a server layout, where `getTenantTheme` runs, cannot call.
 */
function mergeOverride(base: MantineThemeOverride, override: MantineThemeOverride): MantineThemeOverride {
    const isPlain = (value: unknown): value is Record<string, unknown> =>
        typeof value === 'object' && value !== null && !Array.isArray(value)
    const merge = (into: Record<string, unknown>, from: Record<string, unknown>): Record<string, unknown> => {
        const out: Record<string, unknown> = { ...into }
        for (const [key, value] of Object.entries(from)) {
            const base = out[key]
            if (isPlain(value) && isPlain(base)) out[key] = merge(base, value)
            // A component's `styles` function over SSSB's `styles` object (the options' contrast fix, above) keeps
            // SSSB's: what the function answers is merged over it, part by part, on every render.
            else if (key === 'styles' && typeof value === 'function' && isPlain(base)) {
                const styles = value as (...args: unknown[]) => unknown
                out[key] = (...args: unknown[]) => {
                    const own = styles(...args)
                    return isPlain(own) ? merge(base, own) : base
                }
            } else out[key] = value
        }
        return out
    }
    return merge(base as Record<string, unknown>, override as Record<string, unknown>) as MantineThemeOverride
}
