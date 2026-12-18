import { createTheme, DEFAULT_THEME, type MantineColorsTuple, virtualColor } from '@mantine/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { expectEmailsThemed } from '../testing/conformance/theme-tokens'
import { getTenantTheme } from '../theme'
import { emailBrand, emailBrandFor } from './brand'

// The deployment's tokens, as an app's `config/theme.ts` sets them and its identity seam hands them on.
const deployment = vi.hoisted(() => ({ themeTokens: undefined as unknown }))

vi.mock('@sssb/app-config/identity', () => ({
    get themeTokens() {
        return deployment.themeTokens
    },
}))

describe("the emails' button (safeinsights/sssb#119)", () => {
    beforeEach(() => {
        deployment.themeTokens = undefined
    })

    it("takes a changed config/theme.ts's colour and radius, in every email", async () => {
        const before = emailBrand()
        deployment.themeTokens = { primaryColor: 'grape', radius: 'xl' }
        expect(emailBrand()).toEqual({ fill: DEFAULT_THEME.colors.grape[8], text: '#fff', radius: '32px' })
        expect(emailBrand()).not.toEqual(before)
        // The server's invitation and notification emails and the static demo's twins all draw that button.
        await expectEmailsThemed(getTenantTheme())
        // And no other: the check fails a theme the emails were not drawn in.
        await expect(expectEmailsThemed(createTheme({ primaryColor: 'red', primaryShade: 8 }))).rejects.toThrow(
            /button is not drawn in the deployment's theme/,
        )
        await expect(expectEmailsThemed({ ...getTenantTheme(), defaultRadius: 'xs' })).rejects.toThrow(
            /does not take the deployment's radius/,
        )
    })

    it('is the theme a signed-out page renders', () => {
        deployment.themeTokens = { primaryColor: 'teal', radius: 'sm' }
        expect(emailBrand()).toEqual(emailBrandFor(getTenantTheme()))
        // SSSB fills teal one shade darker than Mantine's palette (../theme.ts), so the button does too.
        expect(emailBrand()).toEqual({ fill: DEFAULT_THEME.colors.teal[9], text: '#fff', radius: '4px' })
    })
})

describe('emailBrandFor', () => {
    it("reads the primary colour at the theme's shade, and Mantine's radius scale as pixels", () => {
        expect(emailBrandFor(createTheme({}))).toEqual({
            fill: DEFAULT_THEME.colors.blue[6],
            text: '#fff',
            radius: '8px',
        })
        expect(emailBrandFor(createTheme({ primaryColor: 'violet', primaryShade: 8, defaultRadius: 'lg' }))).toEqual({
            fill: DEFAULT_THEME.colors.violet[8],
            text: '#fff',
            radius: '16px',
        })
    })

    it("gives a light fill black text where the theme's autoContrast does, and white where it is off", () => {
        const yellow = { primaryColor: 'yellow', primaryShade: 4 as const }
        expect(emailBrandFor(createTheme({ ...yellow, autoContrast: true })).text).toBe('#000')
        expect(emailBrandFor(createTheme(yellow)).text).toBe('#fff')
    })

    it('reads a light-scheme shade, a virtual colour, and a radius given as a number or a length', () => {
        expect(emailBrandFor(createTheme({ primaryColor: 'red', primaryShade: { light: 7, dark: 4 } })).fill).toBe(
            DEFAULT_THEME.colors.red[7],
        )
        const brandColour = virtualColor({ name: 'brand', light: 'green', dark: 'pink' })
        expect(
            emailBrandFor(createTheme({ colors: { brand: brandColour }, primaryColor: 'brand', primaryShade: 9 })).fill,
        ).toBe(DEFAULT_THEME.colors.green[9])
        expect(emailBrandFor(createTheme({ defaultRadius: 10 })).radius).toBe('10px')
        expect(emailBrandFor(createTheme({ defaultRadius: '0.75rem' })).radius).toBe('12px')
        expect(emailBrandFor(createTheme({ defaultRadius: '3px' })).radius).toBe('3px')
    })

    it("falls back to Mantine's md for a radius a mail client could not read, and scales the rest as Mantine does", () => {
        expect(emailBrandFor(createTheme({ defaultRadius: 'var(--app-radius)' })).radius).toBe('8px')
        expect(emailBrandFor(createTheme({ defaultRadius: Number.NaN })).radius).toBe('8px')
        expect(emailBrandFor(createTheme({ defaultRadius: '1.2.3rem' })).radius).toBe('8px')
        expect(emailBrandFor(createTheme({ defaultRadius: 'md', scale: 1.5 })).radius).toBe('12px')
        expect(emailBrandFor(createTheme({ defaultRadius: 10, scale: 0.5 })).radius).toBe('5px')
        expect(emailBrandFor(createTheme({ defaultRadius: '50%' })).radius).toBe('50%')
    })

    it('follows a virtual colour that names another', () => {
        const colors = {
            inner: virtualColor({ name: 'inner', light: 'orange', dark: 'pink' }),
            outer: virtualColor({ name: 'outer', light: 'inner', dark: 'pink' }),
        }
        expect(emailBrandFor(createTheme({ colors, primaryColor: 'outer', primaryShade: 9 })).fill).toBe(
            DEFAULT_THEME.colors.orange[9],
        )
    })

    it('never draws a fill or a label a mail client could not read', () => {
        const unreadable = Array.from({ length: 10 }, () => 'oklch(60% 0.2 250)') as unknown as MantineColorsTuple
        expect(emailBrandFor(createTheme({ colors: { brand: unreadable }, primaryColor: 'brand' }))).toMatchObject({
            fill: DEFAULT_THEME.colors.indigo[8],
            text: '#fff',
        })
        expect(emailBrandFor(createTheme({ white: 'var(--app-white)' })).text).toBe('#fff')
        const yellow = { primaryColor: 'yellow', primaryShade: 4 as const, autoContrast: true }
        expect(emailBrandFor(createTheme({ ...yellow, black: 'var(--app-black)' })).text).toBe('#000')
    })
})

describe('emailBrand', () => {
    it("is made again only when the seam's tokens change", () => {
        deployment.themeTokens = { primaryColor: 'pink' }
        const first = emailBrand()
        expect(emailBrand()).toBe(first)
        deployment.themeTokens = { primaryColor: 'pink' }
        expect(emailBrand()).not.toBe(first)
        expect(emailBrand()).toEqual(first)
    })
})
