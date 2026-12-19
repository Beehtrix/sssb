import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AuthUser } from '../../ports/auth'
import type { CheckContext } from './types'
import { makeTestTmpDir } from '../tmp-dir'

// The `audit-seam` check's test of the list's subject, over the fixture with a server-only seam swapped in: the check
// judges that seam's `auditListSubject` as the server reads it, and, when the seam cannot load under Vitest (an app's
// imports `server-only`), the suite's `auditListSubject` option in its place.

const fixture = path.resolve(import.meta.dirname, '../../../test-fixture')
const NAME = "the app's auditListSubject admits no one the app has not granted"

/** The check's test, run on the fixture with `context`'s options, after the seams are mocked. */
async function run(context: Partial<CheckContext> = {}): Promise<unknown> {
    const { auditSeam } = await import('./audit-seam')
    return auditSeam.tests[NAME]!({ appDir: fixture, ...context })
}

/** What the test found, one line each: the list its assertion compared, or none when it passed. */
async function found(context: Partial<CheckContext> = {}): Promise<string[]> {
    try {
        await run(context)
        return []
    } catch (error) {
        const actual = (error as { actual?: unknown }).actual
        if (!Array.isArray(actual)) throw error
        return actual.map(String)
    }
}

/** Reads any member's org: a subject a fixed org source would open to everyone (the fixture's `Docket`). */
const docket = (user: AuthUser) => ({ type: 'Docket', orgId: user.orgSlug })
/** SSSB's own subject, which admits the org's admins and staff alone. */
const trail = async (user: AuthUser) => ({ type: 'AuditEvent', orgId: user.orgSlug })

afterEach(() => {
    vi.doUnmock('@sssb/app-config/server')
    vi.doUnmock('@sssb/app-config/audit')
    vi.resetModules()
})

describe("the audit-seam check, on the server-only seam's auditListSubject", () => {
    it('passes a sound subject the server seam answers with a promise', async () => {
        vi.doMock('@sssb/app-config/server', () => ({ auditListSubject: trail }))
        expect(await found()).toEqual([])
        await expect(Promise.resolve(run())).resolves.toBeUndefined()
    })

    it('fails a server seam subject that admits an outsider', async () => {
        vi.doMock('@sssb/app-config/server', () => ({ auditListSubject: docket }))
        expect(await found()).toEqual([
            'a person of role restricted in sssb-conformance-home may read the audit list (Docket)',
        ])
    })

    it('fails an app that exports it from both seams', async () => {
        vi.doMock('@sssb/app-config/server', () => ({ auditListSubject: trail }))
        vi.doMock('@sssb/app-config/audit', async (original) => ({
            ...(await original<Record<string, unknown>>()),
            auditListSubject: trail,
        }))
        expect(await found()).toEqual([
            expect.stringMatching(/^auditListSubject is refused: .*export it from one seam$/),
            expect.stringMatching(/^auditListSubject is refused: .*export it from one seam$/),
        ])
    })

    it("judges the suite's option in place of a server seam that does not load, and the audit seam's alone without it", async () => {
        vi.doMock('@sssb/app-config/server', () => {
            throw new Error('This module cannot be imported from a Client Component module (server-only)')
        })
        expect(await found({ auditListSubject: { value: docket } })).toEqual([
            'a person of role restricted in sssb-conformance-home may read the audit list (Docket)',
        ])
        expect(await found({ auditListSubject: { value: trail } })).toEqual([])
    })

    describe('where the server seam does not load', () => {
        /** An app directory whose server seam source is `source`, and whose seam import throws as `server-only` does. */
        function appWithServerSeam(source: string, file = 'server.ts'): string {
            const appDir = makeTestTmpDir('audit-seam-server-')
            mkdirSync(path.join(appDir, 'src/app-config'), { recursive: true })
            writeFileSync(path.join(appDir, 'src/app-config', file), source)
            vi.doMock('@sssb/app-config/server', () => {
                throw new Error('This module cannot be imported from a Client Component module (server-only)')
            })
            return appDir
        }

        it('fails, with no option, when its source exports auditListSubject', async () => {
            for (const source of [
                'export const auditListSubject = () => ({})',
                'export async function auditListSubject() { return {} }',
                'const subject = () => ({})\nexport { subject as auditListSubject }',
            ]) {
                const appDir = appWithServerSeam(source)
                await expect(run({ appDir })).rejects.toThrow(
                    /server seam .* could not load under Vitest and exports auditListSubject, .*auditListSubject option.*opt the check out with a reason/s,
                )
                vi.resetModules()
            }
        })

        it('fails on an export * and on a destructured export, which may carry it', async () => {
            for (const source of [
                "export * from './elsewhere'",
                'export const { auditListSubject } = registry',
                'export const { other, ...rest } = registry',
                'export const [first] = registry',
            ]) {
                const appDir = appWithServerSeam(source)
                await expect(run({ appDir })).rejects.toThrow(/exports auditListSubject/)
                vi.resetModules()
            }
        })

        it('reads a seam in any extension the module resolves to', async () => {
            const appDir = appWithServerSeam('export const note = 1')
            writeFileSync(path.join(appDir, 'src/app-config/server.mjs'), 'export const auditListSubject = () => ({})')
            await expect(run({ appDir })).rejects.toThrow(/exports auditListSubject/)
        })

        it('fails a seam that exports the CommonJS way, which may export anything', async () => {
            for (const [file, source] of [
                ['server.js', 'exports.auditListSubject = () => ({})'],
                ['server.cjs', 'module.exports = require("./registry")'],
                ['server.cjs', "module['exports'] = {}"],
                ['server.js', 'Object.assign(exports, require("./registry"))'],
                ['server.mjs', 'exports.note = 1'],
                ['server.ts', 'const registry = {}\nexport = registry'],
                ['server.cts', 'export = {}'],
            ] as const) {
                const appDir = appWithServerSeam(source, file)
                await expect(run({ appDir }), `${file}: ${source}`).rejects.toThrow(/exports auditListSubject/)
                vi.resetModules()
            }
        })

        it('does not take a property named exports for a CommonJS export', async () => {
            const appDir = appWithServerSeam(
                'const config = { exports: 1 }\nexport const note = config.exports\n// module.exports = {}\n',
                'server.js',
            )
            expect(await found({ appDir })).toEqual([])
        })

        it('does not fail on an export * as a namespace, which exports no such name', async () => {
            const appDir = appWithServerSeam("export * as registry from './elsewhere'\nexport const note = 1")
            expect(await found({ appDir })).toEqual([])
        })

        it('judges the audit seam alone when its source does not name it', async () => {
            const appDir = appWithServerSeam(
                '// auditListSubject is not exported here\nconst auditListSubject = 1\nexport const note = "auditListSubject"\n',
            )
            expect(await found({ appDir })).toEqual([])
        })

        it("still judges the suite's option when one is given", async () => {
            const appDir = appWithServerSeam('export const auditListSubject = () => ({})')
            expect(await found({ appDir, auditListSubject: { value: docket } })).toEqual([
                'a person of role restricted in sssb-conformance-home may read the audit list (Docket)',
            ])
        })
    })

    it('reads a server seam that loads as it is, never the option, which stands in only for one that does not', async () => {
        vi.doMock('@sssb/app-config/server', () => ({ auditListSubject: trail }))
        expect(await found({ auditListSubject: { value: docket } })).toEqual([])
    })
})
