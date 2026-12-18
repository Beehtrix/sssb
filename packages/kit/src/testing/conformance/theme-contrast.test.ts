import {
    DEFAULT_THEME,
    defaultVariantColorsResolver,
    type MantineColorsTuple,
    type VariantColorsResolver,
} from '@mantine/core'
import { describe, expect, it } from 'vitest'
import { deriveThemeText } from '../../theme-text'
import { getTenantTheme } from '../../theme'
import { appVariantPairs, providerTheme, themeContrast, themeContrastFailures } from './theme-contrast'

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
 * An app's own variant colour resolver (its theme functions, safeinsights/sssb#945): the check asks it, not Mantine's
 * default, for every colour's filled, outline, light and subtle controls, and for the app's own variants.
 */
describe("the theme-contrast check, with the app's variant resolver", () => {
    // Pale text on Mantine's filled fill, its own outline colours, a pale hover text on the light variant, and an app
    // variant `docket` that is grey on grey.
    const resolver: VariantColorsResolver = (input) => {
        if (input.variant === 'docket')
            return { background: '#888888', hover: '#888888', color: '#999999', border: 'none' }
        const colors = defaultVariantColorsResolver(input)
        if (input.variant === 'filled') return { ...colors, color: '#eeeeee' }
        if (input.variant === 'outline') return { ...colors, color: '#dddddd' }
        if (input.variant === 'light') return { ...colors, hoverColor: '#fafafa' }
        return colors
    }
    const functions = { variantColorResolver: resolver }
    const theme = { ...getTenantTheme(), ...functions }
    const controls = (variants: readonly string[] = []) =>
        themeContrastFailures(theme, variants).map((failure) => failure.control)

    it("judges Mantine's variants as the app's resolver paints them, its hover text included", () => {
        expect(controls()).toEqual(
            expect.arrayContaining([
                expect.stringMatching(/^filled /),
                expect.stringMatching(/^outline /),
                expect.stringMatching(/^light .*, hover$/),
            ]),
        )
        expect(controls()).not.toEqual(expect.arrayContaining([expect.stringMatching(/^light [a-z]+$/)]))
    })

    it('judges the variants the app names, in every colour, at 4.5:1', () => {
        expect(controls(['docket'])).toEqual(expect.arrayContaining(['docket teal', 'docket teal, hover']))
        expect(controls()).not.toContain('docket teal')
    })

    it('names a variant the resolver answers no colours for', () => {
        expect(() => appVariantPairs(providerTheme(getTenantTheme()), ['docket'])).toThrow(/variant "docket"/)
    })

    it('runs, as the suite does, with the functions and variants the app passes it', () => {
        const run =
            themeContrast.tests[
                'text on filled controls, links and outline, light and subtle controls clears 4.5:1 in every theme the app renders'
            ]!
        // Mantine's own variants as Mantine paints them; only the app's `docket` is grey on grey.
        const docketOnly: VariantColorsResolver = (input) =>
            input.variant === 'docket'
                ? { background: '#888888', hover: '#888888', color: '#999999', border: 'none' }
                : defaultVariantColorsResolver(input)
        const app = { functions: { variantColorResolver: docketOnly } }
        expect(() => run({ appDir: '.', theme: { ...app, variants: ['docket'] } })).toThrow(/below 4.5:1/)
        expect(() => run({ appDir: '.', theme: app })).not.toThrow()
        expect(() => run({ appDir: '.', theme: { functions, variants: [] } })).toThrow(/below 4.5:1/)
        expect(() => run({ appDir: '.' })).not.toThrow()
    })

    it("judges a button with no colour of its own: the resolver's filled text on the primary's fill", () => {
        const pale: VariantColorsResolver = (input) =>
            input.variant === 'filled'
                ? { ...defaultVariantColorsResolver(input), background: '#f8f8f8', hover: '#f0f0f0', color: '#222222' }
                : defaultVariantColorsResolver(input)
        const failures = themeContrastFailures({ ...getTenantTheme(), variantColorResolver: pale })
        expect(failures.map((failure) => failure.control)).toEqual(
            expect.arrayContaining(['default button', 'default button, hover']),
        )
    })

    it('leaves out an answer it cannot measure (a gradient), judging the rest', () => {
        const gradient: VariantColorsResolver = (input) =>
            input.variant === 'docket'
                ? { background: 'linear-gradient(red, blue)', hover: 'red', color: '#ffffff', border: 'none' }
                : defaultVariantColorsResolver(input)
        const theme = { ...getTenantTheme(), variantColorResolver: gradient }
        expect(appVariantPairs(providerTheme(theme), ['docket'])).toEqual([])
        expect(themeContrastFailures(theme, ['docket'])).toEqual([])
    })
})
