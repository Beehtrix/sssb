import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'
import type { AuthUser } from '../ports/auth'
import { ForbiddenError, NotFoundError } from '../ports/errors'

// Who may read a team's audit trail as a list, and the scope it reads in (safeinsights/sssb#473), against the
// fixture's seed world (harbor: depot, annex; steward is the staff org).

const tmp = makeTestTmpDir('app-audit-list-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

function user(overrides: Partial<AuthUser>): AuthUser {
    return {
        id: 'user-ada',
        name: 'Ada',
        email: 'ada@example.test',
        emailVerified: true,
        role: 'admin',
        locale: 'en',
        tenantSlug: 'harbor',
        orgSlug: 'depot',
        restricted: false,
        ...overrides,
    }
}

async function deps() {
    const { fakeDb } = await import('../adapters/fake/db')
    await fakeDb.ready()
    return { db: fakeDb }
}

describe('authorizeAuditList', () => {
    it("mints the scope of the session's own tenant and org for its admins and staff", async () => {
        const { authorizeAuditList } = await import('./audit-list')
        const { tenantIdForSlug } = await import('../db/tenant-lookup')
        const { orgIdForSlug } = await import('../db/org-lookup')
        const { db } = await deps()
        const tenantId = await tenantIdForSlug(db, 'harbor')
        const orgId = await orgIdForSlug(db, tenantId!, 'depot')
        for (const role of ['admin', 'staff'] as const) {
            const scope = await authorizeAuditList({ db }, user({ role }))
            expect({ tenantId: scope.tenantId, orgId: scope.orgId, orgSlug: scope.orgSlug }).toEqual({
                tenantId,
                orgId,
                orgSlug: 'depot',
            })
            // Anchored to the org's row id, which the rows the list asks about carry, never its slug.
            expect(scope.actor).toMatchObject({ userId: 'user-ada', role, activeOrgId: orgId })
        }
    })

    it('refuses a member, a person without standing and a restricted one, before any lookup', async () => {
        const { authorizeAuditList } = await import('./audit-list')
        const { db } = await deps()
        for (const role of ['member', 'guest', 'none', 'restricted'] as const)
            await expect(
                authorizeAuditList({ db }, user({ role, restricted: role === 'restricted' || role === 'none' })),
            ).rejects.toBeInstanceOf(ForbiddenError)
    })

    it('answers an org with no row as not found, and only after authorizing', async () => {
        const { authorizeAuditList } = await import('./audit-list')
        const { db } = await deps()
        await expect(authorizeAuditList({ db }, user({ orgSlug: 'no-such-org' }))).rejects.toBeInstanceOf(NotFoundError)
        await expect(authorizeAuditList({ db }, user({ tenantSlug: 'no-such-tenant' }))).rejects.toBeInstanceOf(
            NotFoundError,
        )
        await expect(
            authorizeAuditList({ db }, user({ orgSlug: 'no-such-org', role: 'member' })),
        ).rejects.toBeInstanceOf(ForbiddenError)
    })
})

describe('canReadAuditList', () => {
    it('agrees with authorizeAuditList for each role, throwing for none', async () => {
        const { authorizeAuditList, canReadAuditList } = await import('./audit-list')
        const { db } = await deps()
        for (const role of ['admin', 'staff', 'member', 'guest', 'none', 'restricted'] as const) {
            const reader = user({ role, restricted: role === 'restricted' || role === 'none' })
            const admitted = await authorizeAuditList({ db }, reader).then(
                () => true,
                () => false,
            )
            expect(await canReadAuditList(reader), role).toBe(admitted)
        }
    })

    it("reads the app's own subject when it names one", async () => {
        vi.resetModules()
        vi.doMock('@sssb/app-config/audit', () => ({
            auditListSubject: (u: AuthUser) => ({ type: 'Docket', orgId: u.orgSlug }),
        }))
        try {
            const { canReadAuditList } = await import('./audit-list')
            // The fixture's Docket admits any member with standing, where AuditEvent admits admins and staff only.
            expect(await canReadAuditList(user({ role: 'member' }))).toBe(true)
        } finally {
            vi.doUnmock('@sssb/app-config/audit')
            vi.resetModules()
        }
    })
})

describe("the subject the list is read on: the app's auditListSubject", () => {
    afterEach(() => {
        vi.doUnmock('@sssb/app-config/audit')
        vi.doUnmock('@sssb/app-config/server')
        vi.resetModules()
    })

    /** The list's module over an audit seam exporting `auditListSubject`, and the fixture's own server seam. */
    async function withSeam(auditListSubject: unknown) {
        vi.doMock('@sssb/app-config/audit', () => ({ auditListSubject }))
        return import('./audit-list')
    }

    /** The list's module over a server seam exporting `auditListSubject`, and the fixture's own audit seam. */
    async function withServerSeam(auditListSubject: unknown) {
        vi.doMock('@sssb/app-config/server', () => ({ auditListSubject }))
        return import('./audit-list')
    }

    it("is SSSB's AuditEvent on the session's org when the app exports none", async () => {
        const { auditListSubjectFor } = await import('./audit-list')
        expect(await auditListSubjectFor(user({}))).toEqual({ type: 'AuditEvent', orgId: 'depot' })
    })

    it("is the app's own subject when it exports one", async () => {
        const { auditListSubjectFor } = await withSeam((u: AuthUser) => ({ type: 'Docket', orgId: u.orgSlug }))
        expect(await auditListSubjectFor(user({}))).toEqual({ type: 'Docket', orgId: 'depot' })
    })

    it("is the server seam's subject when that seam exports one, answered now or with a promise", async () => {
        const now = await withServerSeam((u: AuthUser) => ({ type: 'Docket', orgId: u.orgSlug }))
        expect(await now.auditListSubjectFor(user({}))).toEqual({ type: 'Docket', orgId: 'depot' })
        vi.resetModules()
        // A server seam may read its deployment's parameters or the database before it answers.
        const later = await withServerSeam(async (u: AuthUser) => ({ type: 'Docket', orgId: u.orgSlug }))
        expect(await later.auditListSubjectFor(user({}))).toEqual({ type: 'Docket', orgId: 'depot' })
        expect(await later.canReadAuditList(user({ role: 'member' }))).toBe(true)
    })

    it('refuses an app that exports it from both seams', async () => {
        vi.doMock('@sssb/app-config/server', () => ({
            auditListSubject: (u: AuthUser) => ({ type: 'Docket', orgId: u.orgSlug }),
        }))
        const { auditListSubjectFor, authorizeAuditList } = await withSeam((u: AuthUser) => ({
            type: 'Docket',
            orgId: u.orgSlug,
        }))
        await expect(auditListSubjectFor(user({}))).rejects.toThrow(/export it from one seam/)
        const { db } = await deps()
        await expect(authorizeAuditList({ db }, user({}))).rejects.toThrow(/export it from one seam/)
    })

    it('refuses the read when the server seam fails to load, rather than reading on a subject the app did not name', async () => {
        vi.doMock('@sssb/app-config/server', () => {
            throw new Error('the server seam could not load')
        })
        const { auditListSubjectFor } = await import('./audit-list')
        await expect(auditListSubjectFor(user({}))).rejects.toThrow()
    })

    it('offers the list to no one, with one warning, when the server seam fails to load, where authorizing still throws', async () => {
        vi.doMock('@sssb/app-config/server', () => {
            throw new Error('the server seam could not load')
        })
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
            const { canReadAuditList, authorizeAuditList } = await import('./audit-list')
            expect(await canReadAuditList(user({}))).toBe(false)
            expect(await canReadAuditList(user({}))).toBe(false)
            expect(warn).toHaveBeenCalledTimes(1)
            expect(String(warn.mock.calls[0]![0])).toContain('the audit list is offered to no one')
            const { db } = await deps()
            await expect(authorizeAuditList({ db }, user({}))).rejects.toThrow()
        } finally {
            warn.mockRestore()
        }
    })

    it('offers the list to no one, with one warning each, for any export it cannot judge, where authorizing still throws', async () => {
        class Desk {
            readonly type = 'Docket'
            readonly orgId = 'depot'
        }
        const failing: Array<{ seams: () => Promise<Awaited<ReturnType<typeof withSeam>>>; message: RegExp }> = [
            {
                seams: () => withServerSeam(async () => Promise.reject(new Error('the subject table is gone'))),
                message: /the subject table is gone/,
            },
            {
                seams: () =>
                    withSeam(() => {
                        throw new Error('the audit seam broke')
                    }),
                message: /the audit seam broke/,
            },
            {
                seams: () => {
                    vi.doMock('@sssb/app-config/server', () => ({
                        auditListSubject: (u: AuthUser) => ({ type: 'Docket', orgId: u.orgSlug }),
                    }))
                    return withSeam((u: AuthUser) => ({ type: 'Docket', orgId: u.orgSlug }))
                },
                message: /export it from one seam/,
            },
            {
                seams: () => withServerSeam((u: AuthUser) => ({ type: 'Notification', ownerId: u.id })),
                message: /one of SSSB's own/,
            },
            { seams: () => withSeam(() => new Desk()), message: /class instance/ },
        ]
        const { db } = await deps()
        for (const { seams, message } of failing) {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
            try {
                const { canReadAuditList, authorizeAuditList } = await seams()
                expect(await canReadAuditList(user({})), String(message)).toBe(false)
                expect(await canReadAuditList(user({ role: 'none' })), String(message)).toBe(false)
                expect(warn, String(message)).toHaveBeenCalledTimes(1)
                expect(String(warn.mock.calls[0]![0])).toMatch(message)
                expect(String(warn.mock.calls[0]![0])).toContain('the list is offered to no one')
                await expect(authorizeAuditList({ db }, user({}))).rejects.toThrow(message)
            } finally {
                warn.mockRestore()
                vi.doUnmock('@sssb/app-config/audit')
                vi.doUnmock('@sssb/app-config/server')
                vi.resetModules()
            }
        }
    })

    it("refuses one that names one of SSSB's other subjects, which anyone may read, from either seam", async () => {
        const notification = (u: AuthUser) => ({ type: 'Notification', ownerId: u.id })
        const { auditListSubjectFor, authorizeAuditList } = await withSeam(notification)
        await expect(auditListSubjectFor(user({ role: 'none' }))).rejects.toThrow(
            /audit seam's auditListSubject names Notification, one of SSSB's own/,
        )
        const { db } = await deps()
        await expect(authorizeAuditList({ db }, user({ role: 'none' }))).rejects.toThrow(/one of SSSB's own/)
        vi.doUnmock('@sssb/app-config/audit')
        vi.resetModules()
        const server = await withServerSeam(async (u: AuthUser) => notification(u))
        await expect(server.auditListSubjectFor(user({ role: 'none' }))).rejects.toThrow(
            /server-only seam's auditListSubject names Notification, one of SSSB's own/,
        )
    })

    it('refuses a class instance, whose fields a copy would not keep', async () => {
        class Desk {
            readonly type = 'Docket'
            get orgId() {
                return 'depot'
            }
        }
        const { auditListSubjectFor } = await withSeam(() => new Desk())
        await expect(auditListSubjectFor(user({}))).rejects.toThrow(/class instance/)
    })

    it('refuses an export that is not a function, or a function that returns no subject', async () => {
        const notFunction = await withSeam({ type: 'Docket' })
        await expect(notFunction.auditListSubjectFor(user({}))).rejects.toThrow(/not a function/)
        vi.doUnmock('@sssb/app-config/audit')
        vi.resetModules()
        const noSubject = await withSeam(() => null)
        await expect(noSubject.auditListSubjectFor(user({}))).rejects.toThrow(/returned no subject/)
        vi.doUnmock('@sssb/app-config/audit')
        vi.resetModules()
        const noServerSubject = await withServerSeam(async () => undefined)
        await expect(noServerSubject.auditListSubjectFor(user({}))).rejects.toThrow(/returned no subject/)
    })
})
