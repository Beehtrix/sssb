import {
    DEFAULT_THEME,
    defaultVariantColorsResolver,
    type MantineColorsTuple,
    type VariantColorsResolver,
} from '@mantine/core'
import { describe, expect, it } from 'vitest'
import { deriveThemeText } from '../../theme-text'
import { getTenantTheme } from '../../theme'
import { appVariantPairs, providerTheme, themeContrastFailures } from './theme-contrast'

// The `theme-contrast` check's computation on themes written here. Each app's run holds its own themes; SSSB's run
// holds the theme `getTenantTheme` gives every primary colour (../../theme-contrast.test.tsx).

/** A Mantine-shaped palette whose every shade is `color`. */
const flat = (color: string) => Array.from({ length: 10 }, () => color) as unknown as MantineColorsTuple

describe('the theme-contrast check', () => {
    it("passes Mantine's own colours with no SSSB text colours where they already clear 4.5:1", () => {
        expect(themeContrastFailures({ primaryColor: 'dark', colors: { dark: DEFAULT_THEME.colors.dark } })).toEqual(
            expect.not.arrayContaining([expect.objectContaining({ control: 'link' })]),
        )
    })

    it('fails, by control, a colour an override makes too light, at 4.5:1 and at 7:1', () => {
        const failures = themeContrastFailures({ primaryColor: 'brand', colors: { brand: flat('#7fb2ff') } })
        const controls = failures.map((failure) => failure.control)
        expect(controls).toEqual(
            expect.arrayContaining([
                'filled primary brand, hover',
                'link',
                'text brand',
                'outline brand',
                'light brand, hover',
                'subtle brand',
                'link (more contrast)',
            ]),
        )
        const link = failures.find((failure) => failure.control === 'link')!
        expect(link).toMatchObject({ minimum: 4.5, text: '#7fb2ff' })
        expect(link.ratio).toBeLessThan(4.5)
    })

    it("fails an override's own text colours that do not clear the minimum", () => {
        const failures = themeContrastFailures({
            primaryColor: 'green',
            other: { sssbText: { light: { green: { text: '#69db7c' } }, more: {} } },
        })
        expect(failures.map((failure) => failure.control)).toEqual(expect.arrayContaining(['link', 'text green']))
    })

    // Mantine reads a colour it cannot parse as black, which would clear every minimum on white.
    it('refuses a colour Mantine reads as black, and derives nothing from its palette', () => {
        for (const colour of ['hsl(130 50% 92%)', 'hsl(130, 50, 92)', 'rgb(0 0 0 / 50%)', 'tomato']) {
            expect(
                () => themeContrastFailures({ primaryColor: 'brand', colors: { brand: flat(colour) } }),
                colour,
            ).toThrow(/Not a colour Mantine can measure/)
            expect(deriveThemeText({ brand: flat(colour) }, 8).light, colour).toEqual({})
        }
        expect(() =>
            themeContrastFailures({ primaryColor: 'brand', colors: { brand: flat('hsl(130, 50%, 30%)') } }),
        ).not.toThrow()
    })
})

/**
 * An app's own variant colour resolver (the identity seam's `themeFunctions`, safeinsights/sssb#945): the check asks it,
 * not Mantine's, for every colour's filled, outline, light and subtle controls, and for the app's own variants.
 */
describe("the theme-contrast check, with the app's variant resolver", () => {
    // Pale text on Mantine's filled fill, for every colour, and an app variant `docket` that is grey on grey.
    const resolver: VariantColorsResolver = (input) => {
        if (input.variant === 'docket')
            return { background: '#888888', hover: '#888888', color: '#999999', border: 'none' }
        const colors = defaultVariantColorsResolver(input)
        return input.variant === 'filled' ? { ...colors, color: '#eeeeee' } : colors
    }
    const theme = { ...getTenantTheme(), variantColorResolver: resolver }

    it("judges Mantine's variants as the app's resolver paints them", () => {
        const controls = themeContrastFailures(theme).map((failure) => failure.control)
        expect(controls).toEqual(expect.arrayContaining([expect.stringMatching(/^filled /)]))
    })

    it('judges the variants the app names, in every colour, at 4.5:1', () => {
        const controls = themeContrastFailures(theme, ['docket']).map((failure) => failure.control)
        expect(controls).toEqual(expect.arrayContaining(['docket teal', 'docket teal, hover']))
        expect(themeContrastFailures(theme, []).map((failure) => failure.control)).not.toContain('docket teal')
    })

    it('names a variant the resolver answers no colours for', () => {
        expect(() => appVariantPairs(providerTheme(getTenantTheme()), ['docket'])).toThrow(/variant "docket"/)
    })

    it("passes SSSB's theme with no resolver of the app's", () => {
        expect(themeContrastFailures(getTenantTheme())).toEqual([])
    })
})
