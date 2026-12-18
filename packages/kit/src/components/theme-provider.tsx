'use client'

import {
    DEFAULT_THEME,
    MantineProvider,
    mergeMantineTheme,
    type CSSVariablesResolver,
    type MantineProviderProps,
    type MantineThemeOverride,
} from '@mantine/core'
import { useMemo } from 'react'
import { withThemeFunctions } from '../theme-functions'
import { themeContrastCss, themeTextVariables } from '../theme-text'

/** `ThemeProvider`'s props: Mantine's provider's, and the app's theme functions. */
export interface ThemeProviderProps extends MantineProviderProps {
    /**
     * The parts of the app's theme that are functions or class maps (a `variantColorResolver`, a component's `vars` or
     * `styles` function, `classNames`), which cannot cross from a server layout as `theme` does: merged over `theme`
     * here, a component's `styles` function over SSSB's styles for it (`../theme-functions.ts`). Pass it from client
     * code of the app's own, one object for the app's life.
     */
    themeFunctions?: MantineThemeOverride | undefined
}

/**
 * Mantine's provider with SSSB's text contrast (safeinsights/sssb#787): render it where an app would render
 * `MantineProvider`, with the theme `getTenantTheme` (`@sssb/kit/theme`) returns.
 *
 * Mantine takes a link's colour and an outline's from the same shade as the fill, so the text colours that clear WCAG
 * AA on the page (`theme.other.sssbText`, plain data on the theme) can only replace Mantine's CSS variables, which a
 * `cssVariablesResolver` does, and a function cannot cross from a server layout to the client. It also adds the
 * stylesheet Mantine has no setting for: stronger text under `prefers-contrast: more`, and outlines where forced
 * colours would hide a state (`../theme-text.ts`). Every other prop is `MantineProvider`'s; a `cssVariablesResolver` of
 * the app's own is merged over SSSB's, and its `themeFunctions` over `theme`.
 */
export function ThemeProvider({
    theme: handed,
    themeFunctions,
    children,
    cssVariablesResolver,
    ...props
}: ThemeProviderProps) {
    const theme = useMemo(() => withThemeFunctions(handed ?? {}, themeFunctions), [handed, themeFunctions])
    const css = useMemo(() => {
        // The variables the app's own resolver sets in the light scheme stay the app's under more contrast too.
        const own = cssVariablesResolver?.(mergeMantineTheme(DEFAULT_THEME, theme ?? {}))
        const appVariables = new Set(Object.keys({ ...own?.variables, ...own?.light }))
        return themeContrastCss(
            { other: theme?.other ?? {}, primaryColor: theme?.primaryColor ?? DEFAULT_THEME.primaryColor },
            appVariables,
        )
    }, [theme, cssVariablesResolver])
    // An app's own resolver, if it passes one, is merged over SSSB's, group by group: the app's variables win.
    const resolver = useMemo<CSSVariablesResolver>(
        () =>
            cssVariablesResolver === undefined
                ? themeTextVariables
                : (built) => {
                      const [sssb, own] = [themeTextVariables(built), cssVariablesResolver(built)]
                      return {
                          variables: { ...sssb.variables, ...own.variables },
                          light: { ...sssb.light, ...own.light },
                          dark: { ...sssb.dark, ...own.dark },
                      }
                  },
        [cssVariablesResolver],
    )
    return (
        <MantineProvider {...props} {...(theme ? { theme } : {})} cssVariablesResolver={resolver}>
            <style data-sssb-contrast nonce={props.getStyleNonce?.()} dangerouslySetInnerHTML={{ __html: css }} />
            {children}
        </MantineProvider>
    )
}
