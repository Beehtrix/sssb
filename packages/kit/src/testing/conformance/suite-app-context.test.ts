import path from 'node:path'
import { expect, it, vi } from 'vitest'

/**
 * `conformanceSuite({ appContext })` reaches the checks' context, where the `personal-data` check hands it to the app's
 * hooks in place of the server seam (safeinsights/sssb#885; ./personal-data.test.ts proves that part), and so does
 * `auditListSubject`, which the `audit-seam` check judges in place of a server seam that does not load
 * (./audit-seam-server.test.ts proves that part). Only the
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
const subject = (user: { orgSlug: string }) => ({ type: 'AuditEvent' as const, orgId: user.orgSlug })
conformanceSuite({ appDir, auditListSubject: subject })

it("hands the checks the app's appContext when given one, and nothing when not", () => {
    expect(captured.contexts).toHaveLength(3)
    expect(captured.contexts[0]).toMatchObject({ appContext: { value: given } })
    expect(captured.contexts[1]).not.toHaveProperty('appContext')
})

it("hands the audit-seam check the app's auditListSubject when given one, and nothing when not", () => {
    expect(captured.contexts[2]).toMatchObject({ auditListSubject: { value: subject } })
    expect(captured.contexts[0]).not.toHaveProperty('auditListSubject')
})
