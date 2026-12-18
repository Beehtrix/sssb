import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveLocaleSet, SUPPORTED_LOCALES } from './locale'

/**
 * The active locale set is the app's (safeinsights/sssb#118), registered through its identity seam. Whatever an app
 * registers, the set SSSB runs on holds the same invariants: non-empty, no locale twice, each one SSSB ships copy in,
 * and the default one of them.
 */
describe('resolveLocaleSet', () => {
    it('is every supported locale, defaulting to the first, when the app registers nothing', () => {
        expect(resolveLocaleSet(undefined, undefined)).toEqual({
            locales: [...SUPPORTED_LOCALES],
            defaultLocale: SUPPORTED_LOCALES[0],
        })
    })

    it("takes the app's set and default, in the app's order", () => {
        expect(resolveLocaleSet(['es', 'en'], 'en')).toEqual({ locales: ['es', 'en'], defaultLocale: 'en' })
        expect(resolveLocaleSet(['es'], undefined)).toEqual({ locales: ['es'], defaultLocale: 'es' })
    })

    it.each([
        ['an empty set', [], undefined, /non-empty/],
        ['a set that is not an array', 'en', undefined, /non-empty/],
        ['a locale SSSB ships no copy in', ['en', 'fr'], undefined, /"fr", which SSSB ships no copy in/],
        ['a locale twice', ['en', 'es', 'en'], undefined, /"en" twice/],
        ['a default outside the set', ['es'], 'en', /`defaultLocale` "en" is not one of its `locales`/],
        ['a default with no set, outside the supported ones', undefined, 'fr', /"fr" is not one of/],
    ])('refuses %s', (_label, locales, defaultLocale, message) => {
        expect(() => resolveLocaleSet(locales, defaultLocale)).toThrow(message)
    })
})

describe('LOCALES and DEFAULT_LOCALE', () => {
    afterEach(() => {
        vi.doUnmock('@sssb/app-config/identity')
        vi.resetModules()
    })

    async function withSeam(exports: Record<string, unknown>) {
        vi.resetModules()
        vi.doMock('@sssb/app-config/identity', async (importOriginal) => ({
            ...(await importOriginal<Record<string, unknown>>()),
            ...exports,
        }))
        return import('./locale')
    }

    it("are the identity seam's registration", async () => {
        const one = await withSeam({ locales: ['es'], defaultLocale: 'es' })
        expect(one.LOCALES).toEqual(['es'])
        expect(one.DEFAULT_LOCALE).toBe('es')
        expect(one.isLocale('es')).toBe(true)
        expect(one.isLocale('en')).toBe(false)
    })

    it("are SSSB's defaults under a test's mock of the seam that names neither export", async () => {
        vi.resetModules()
        // Vitest's mock throws on reading a key its factory did not return, so the module must ask before it reads.
        vi.doMock('@sssb/app-config/identity', () => ({ APP_SLUG: 'mocked' }))
        const mocked = await import('./locale')
        expect(mocked.LOCALES).toEqual([...SUPPORTED_LOCALES])
        expect(mocked.DEFAULT_LOCALE).toBe(SUPPORTED_LOCALES[0])
    })

    it('make a module that reads them fail to load when the registration breaks an invariant', async () => {
        await expect(withSeam({ locales: ['en'], defaultLocale: 'es' })).rejects.toThrow(/SSSB locales/)
    })
})
