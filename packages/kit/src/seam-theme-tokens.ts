import * as appIdentity from '@sssb/app-config/identity'

/**
 * The identity seam's `themeTokens`, looked up rather than imported by name since an app need not export it. Asked
 * with `in` first: a test's mock of the seam throws on reading a key it does not return.
 */
export function seamThemeTokens(): unknown {
    return 'themeTokens' in appIdentity ? (appIdentity as Record<string, unknown>)['themeTokens'] : undefined
}

/**
 * The identity seam's `themeOverride`, the app's own Mantine theme settings, which `getTenantTheme` merges over SSSB's
 * (plain data: it crosses from the server layout to the client provider). Looked up the same way.
 */
export function seamThemeOverride(): unknown {
    return 'themeOverride' in appIdentity ? (appIdentity as Record<string, unknown>)['themeOverride'] : undefined
}

/**
 * The identity seam's `themeFunctions`, the parts of the app's theme that are functions or class maps, which SSSB's
 * `ThemeProvider` merges where it renders (`./theme-functions.ts`). Looked up the same way.
 */
export function seamThemeFunctions(): unknown {
    return 'themeFunctions' in appIdentity ? (appIdentity as Record<string, unknown>)['themeFunctions'] : undefined
}

/**
 * The identity seam's `themeVariants`, the names of the app's own variants its `variantColorResolver` answers for, which
 * the conformance suite's `theme-contrast` check judges beside Mantine's. Looked up the same way.
 */
export function seamThemeVariants(): readonly string[] {
    const variants =
        'themeVariants' in appIdentity ? (appIdentity as Record<string, unknown>)['themeVariants'] : undefined
    return Array.isArray(variants) ? variants.filter((variant): variant is string => typeof variant === 'string') : []
}
