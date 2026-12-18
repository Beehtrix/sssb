import path from 'node:path'
import { expect, it, vi } from 'vitest'

/**
 * `conformanceSuite({ appContext })` reaches the checks' context, where the `personal-data` check hands it to the app's
 * hooks in place of the server seam (safeinsights/sssb#885; ./personal-data.test.ts proves that part). Only the
 * registration is captured here: no check runs.
 */
const captured = vi.hoisted(() => ({ contexts: [] as unknown[] }))
vi.mock('./register', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    registerChecks: (options: { context: unknown }) => {
        captured.contexts.push(options.context)
    },
}))

const { conformanceSuite } = await import('./suite')
// This file's own package, which the suite requires its appDir to be.
const appDir = path.resolve(import.meta.dirname, '../../..')
const given = { docketClerk: { stamp: (id: string) => `given:${id}` } }
conformanceSuite({ appDir, appContext: given as never })
conformanceSuite({ appDir })

it("hands the checks the app's appContext when given one, and nothing when not", () => {
    expect(captured.contexts).toHaveLength(2)
    expect(captured.contexts[0]).toMatchObject({ appContext: { value: given } })
    expect(captured.contexts[1]).not.toHaveProperty('appContext')
})
