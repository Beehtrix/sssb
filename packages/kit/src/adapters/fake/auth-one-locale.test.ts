import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '../../testing/tmp-dir'

/**
 * An app that serves one locale (safeinsights/sssb#118) while its seed, or a person's stored profile, names another: the
 * simulated adapter reads the unserved one as the default, so nothing downstream asks for a catalog the app has none
 * of, and a person cannot choose it.
 */
vi.mock('@sssb/app-config/identity', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    locales: ['en'],
    defaultLocale: 'en',
}))

const tmp = makeTestTmpDir('app-auth-one-locale-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

const cookieStore = new Map<string, { value: string }>()
vi.mock('next/headers', () => ({
    cookies: async () => ({
        get: (name: string) => cookieStore.get(name),
        set: (name: string, value: string) => cookieStore.set(name, { value }),
        delete: (name: string) => cookieStore.delete(name),
    }),
}))

describe('the simulated auth adapter in an app that serves only en', () => {
    test("reads a seed person's es as en, in the session and in the fan-out's lookup", async () => {
        const { devSignIn, fakeAuth, personLocale } = await import('./auth')
        // fixture-crew's seed locale is es.
        await devSignIn('fixture-crew')
        const user = (await fakeAuth.getCurrentUser())!
        expect(user.locale).toBe('en')
        expect(personLocale(user.id)).toBe('en')
    })

    test('refuses a profile update to a locale the app does not serve', async () => {
        const { devSignIn, fakeAuth } = await import('./auth')
        await devSignIn('fixture-crew')
        await expect(fakeAuth.updateProfile({ locale: 'es' })).rejects.toThrow('unknown locale')
    })
})
