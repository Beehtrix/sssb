import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it, vi } from 'vitest'
import { FRAMEWORK_EXPORT_SECTIONS, type FrameworkExport } from '../db/personal-data-export'
import { buildArchive } from './personal-data-archive'

const emptyFramework = (): FrameworkExport => ({
    sections: Object.fromEntries(
        FRAMEWORK_EXPORT_SECTIONS.map((name) => [name, []]),
    ) as unknown as FrameworkExport['sections'],
    teams: new Map(),
})

async function sectionTitle(locale: 'en' | 'es', section: string): Promise<string> {
    const zip = unzipSync(
        await buildArchive({
            locale,
            account: { name: 'Pat', emails: ['pat@example.test'] },
            framework: emptyFramework(),
            app: [],
            contribution: {},
            now: new Date('2026-12-11T00:00:00Z'),
        }),
    )
    return (JSON.parse(strFromU8(zip[`sections/${section}.json`]!)) as { title: string }).title
}

// An app that serves only en (safeinsights/sssb#118), whose resolver still answers es for a person: the copy is built
// in en, from the catalogs the app has, never by asking for one it does not.
vi.mock('@sssb/app-config/identity', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    locales: ['en'],
    defaultLocale: 'en',
}))

describe("a person's copy of their data, in an app that serves only en", () => {
    it('is written in en for a person whose locale is es', async () => {
        expect(await sectionTitle('es', 'notifications')).toBe('Harbor notices')
    })
})
