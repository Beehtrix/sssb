import { createTheme, darken, DEFAULT_THEME, type MantineColorsTuple, type MantineThemeOverride } from '@mantine/core'
import { findTenant, tenants } from '@sssb/app-config/seed'
import { parseThemeTokens } from './core/theme-tokens'
import { seamThemeTokens } from './seam-theme-tokens'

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
 * Cyan and teal take black text on their shade 8, and their hover, shade 9, is too dark for black text and still too
 * light for white. So their dark end moves one step: shade 8 is Mantine's 9, which carries white text, and shade 9,
 * the hover, is that darkened as Mantine darkens a hover itself. Every other colour keeps Mantine's palette.
 */
function shiftedDarkEnd(color: 'cyan' | 'teal'): MantineColorsTuple {
    const palette = DEFAULT_THEME.colors[color]
    return [...palette.slice(0, 8), palette[9], darken(palette[9], 0.1)] as unknown as MantineColorsTuple
}

/**
 * The filled controls `autoContrast` misses: Mantine's stylesheet paints a combobox's highlighted option (a select's,
 * an autocomplete's) and a cascader's active column option the primary fill with `color: var(--mantine-color-white)`.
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
 * The rest is SSSB's, and keeps text on a filled control (a filled button, badge or action icon, and Mantine's own
 * contrast colour on a checkbox, and a select's highlighted option) at WCAG AA's 4.5:1 in every colour Mantine names,
 * primary or named on the control, at rest and on hover (safeinsights/sssb#458). The theme is plain data, so a server layout can hand it to `MantineProvider`.
 */
export function getTenantTheme(tenantSlug?: string): MantineThemeOverride {
    const deployment = parseThemeTokens(seamThemeTokens())
    const own = tenantSlug === undefined ? undefined : findTenant(tenantSlug)
    const standIn = own ? undefined : tenants[0]
    return createTheme({
        primaryColor: own?.themePrimaryColor ?? deployment.primaryColor ?? standIn?.themePrimaryColor ?? 'indigo',
        // White on Mantine's default shade 6 fails AA for most hues; at 8 it passes for all but the light ones, which
        // the two settings after it give black text.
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
}
