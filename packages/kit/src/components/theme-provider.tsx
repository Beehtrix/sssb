'use client'

import { DEFAULT_THEME, MantineProvider, type MantineProviderProps } from '@mantine/core'
import { useMemo } from 'react'
import { themeContrastCss, themeTextVariables } from '../theme-text'

/**
 * Mantine's provider with SSSB's text contrast (safeinsights/sssb#787): render it where an app would render
 * `MantineProvider`, with the theme `getTenantTheme` (`@sssb/kit/theme`) returns.
 *
 * Mantine takes a link's colour and an outline's from the same shade as the fill, so the text colours that clear WCAG
 * AA on the page (`theme.other.sssbText`, plain data on the theme) can only replace Mantine's CSS variables, which a
 * `cssVariablesResolver` does, and a function cannot cross from a server layout to the client. It also adds the
 * stylesheet Mantine has no setting for: stronger text under `prefers-contrast: more`, and outlines where forced
 * colours would hide a state (`../theme-text.ts`). Every other prop is `MantineProvider`'s.
 */
export function ThemeProvider({ theme, children, ...props }: Omit<MantineProviderProps, 'cssVariablesResolver'>) {
    const css = useMemo(
        () =>
            themeContrastCss({
                other: theme?.other ?? {},
                primaryColor: theme?.primaryColor ?? DEFAULT_THEME.primaryColor,
            }),
        [theme],
    )
    return (
        <MantineProvider {...props} {...(theme ? { theme } : {})} cssVariablesResolver={themeTextVariables}>
            <style data-sssb-contrast nonce={props.getStyleNonce?.()} dangerouslySetInnerHTML={{ __html: css }} />
            {children}
        </MantineProvider>
    )
}
