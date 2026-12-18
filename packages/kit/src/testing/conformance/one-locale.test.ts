import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

/**
 * The catalog checks read only the catalogs of the locales the app serves (safeinsights/sssb#118): an app that serves
 * one, and has deleted its other catalogs, passes them. Here the fixture serves `en` alone and its loader refuses `es`,
 * as an app's would with no `messages/es.json`.
 */
const asked = vi.hoisted(() => [] as string[])

vi.mock('@sssb/app-config/identity', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    locales: ['en'],
    defaultLocale: 'en',
}))

vi.mock('@sssb/app-config/messages', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@sssb/app-config/messages')>()
    return {
        ...actual,
        loadAppMessages: async (locale: string) => {
            asked.push(locale)
            if (locale !== 'en') throw new Error(`no catalog for ${locale}`)
            return actual.loadAppMessages(locale)
        },
    }
})

const context = { appDir: process.cwd() }

describe('the catalog checks, in an app that serves only en', () => {
    it.each([
        ['i18n-partition', async () => (await import('./i18n')).i18nPartition],
        ['i18n-parity', async () => (await import('./i18n')).i18nParity],
        ['notification-copy', async () => (await import('./notification-copy')).notificationCopyCheck],
    ])('%s passes, asking for no catalog but en', async (_id, load) => {
        const check = await load()
        asked.length = 0
        for (const test of Object.values(check.tests)) await test(context)
        expect(asked.length).toBeGreaterThan(0)
        expect(new Set(asked)).toEqual(new Set(['en']))
    })

    it("demo-presets' label check passes, asking for no catalog but en", async () => {
        const { demoPresets } = await import('./demo-presets')
        asked.length = 0
        await demoPresets.tests['resolve their title and summary in BOTH catalogs']!(context)
        expect(asked.length).toBeGreaterThan(0)
        expect(new Set(asked)).toEqual(new Set(['en']))
    })

    it("audit-seam's label check passes, asking for no catalog but en", async () => {
        const { auditSeam } = await import('./audit-seam')
        asked.length = 0
        await auditSeam.tests['every group of the app’s has a plain label in every locale']!(context)
        expect(new Set(asked)).toEqual(new Set(['en']))
    })

    it("audit-seam's verb label check passes, asking for no catalog but en", async () => {
        const { auditSeam } = await import('./audit-seam')
        asked.length = 0
        // The fixture's own directory, where the check reads its AppAuditAction (two verbs).
        const fixture = { appDir: path.resolve(import.meta.dirname, '../../../test-fixture') }
        await auditSeam.tests['every audit verb of the app’s has a plain label, nested by its dots, in every locale']!(
            fixture,
        )
        expect(new Set(asked)).toEqual(new Set(['en']))
    })
})
