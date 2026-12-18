'use client'

import {
    DEFAULT_THEME,
    MantineProvider,
    mergeMantineTheme,
    type CSSVariablesResolver,
    type MantineProviderProps,
} from '@mantine/core'
import { useMemo } from 'react'
import { withThemeFunctions } from '../theme-functions'
import { themeContrastCss, themeTextVariables } from '../theme-text'

/**
 * Mantine's provider with SSSB's text contrast (safeinsights/sssb#787): render it where an app would render
 * `MantineProvider`, with the theme `getTenantTheme` (`@sssb/kit/theme`) returns.
 *
 * Mantine takes a link's colour and an outline's from the same shade as the fill, so the text colours that clear WCAG
 * AA on the page (`theme.other.sssbText`, plain data on the theme) can only replace Mantine's CSS variables, which a
 * `cssVariablesResolver` does, and a function cannot cross from a server layout to the client. It also adds the
 * stylesheet Mantine has no setting for: stronger text under `prefers-contrast: more`, and outlines where forced
 * colours would hide a state (`../theme-text.ts`). Every other prop is `MantineProvider`'s; a `cssVariablesResolver` of
 * the app's own is merged over SSSB's. The identity seam's `themeFunctions`, the theme's parts that are functions or
 * class maps, are merged over `theme` here, where it renders, since they cannot cross from a server layout
 * (`../theme-functions.ts`).
 */
export function ThemeProvider({ theme: handed, children, cssVariablesResolver, ...props }: MantineProviderProps) {
    const theme = useMemo(() => withThemeFunctions(handed ?? {}), [handed])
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
