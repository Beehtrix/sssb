import type { MantineThemeOverride } from '@mantine/core'
import { describe, expect, it } from 'vitest'
import { getTenantTheme } from './theme'
import { mergeThemeOverride, withThemeFunctions } from './theme-functions'

/**
 * An app's theme functions (safeinsights/sssb#945), merged over a theme where SSSB's provider renders it, and the merge
 * itself: a component's `styles` function keeps SSSB's styles for that component.
 */
describe('withThemeFunctions', () => {
    it('is the theme itself when there are none', () => {
        const theme = getTenantTheme()
        expect(withThemeFunctions(theme, undefined)).toBe(theme)
    })

    it("merges the app's functions over the theme, keeping its tokens and text colours", () => {
        const resolver: NonNullable<MantineThemeOverride['variantColorResolver']> = () => ({
            background: 'red',
            hover: 'red',
            color: 'white',
            border: 'none',
        })
        const theme = getTenantTheme('lakeside')
        const merged = withThemeFunctions(theme, { variantColorResolver: resolver })
        expect(merged.variantColorResolver).toBe(resolver)
        expect(merged.primaryColor).toBe(theme.primaryColor)
        expect(merged.other).toEqual(theme.other)
    })
})

describe('mergeThemeOverride', () => {
    it("composes a component's styles function over SSSB's styles object, keeping the option contrast", () => {
        const theme = withThemeFunctions(getTenantTheme(), {
            components: { Select: { styles: () => ({ input: { borderWidth: 3 } }) } },
        })
        const styles = (theme.components?.['Select'] as { styles: (...args: unknown[]) => Record<string, unknown> })
            .styles
        const resolved = styles(theme, {}, {})
        expect(resolved['input']).toEqual({ borderWidth: 3 })
        expect(resolved['option']).toEqual({ '--mantine-color-white': 'var(--mantine-primary-color-contrast)' })
    })

    it('replaces a function, an array or a string, and merges plain objects key by key', () => {
        const fn = () => ({})
        expect(mergeThemeOverride({ other: { a: 1, b: [1] } }, { other: { b: [2], c: fn } })).toEqual({
            other: { a: 1, b: [2], c: fn },
        })
    })
})
