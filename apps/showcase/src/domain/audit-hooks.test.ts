import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { makeTestTmpDir } from '@sssb/tools/testing/tmp-dir'
import { expectAuditHooksScoped } from '@sssb/kit/testing'
import type { AuthPort, AuthUser, Membership } from '@sssb/kit/ports/auth'
import { auditHookContext } from '@sssb/kit/server-lib/audit-list'
import { deskAuditDetails, deskSubjectSearch } from './audit-hooks'

// The desk's audit-list hooks (safeinsights/sssb#473) on the seed world: Dana (`person-admin`) reads the frontline
// desk's trail; a platform ticket is another team's, which her frontline trail must never detail, link or find.

const tmp = makeTestTmpDir('app-audit-hooks-')
beforeAll(() => {
    process.env.APP_DATA_DIR = tmp
})
afterAll(() => {
    delete process.env.APP_DATA_DIR
})

const DANA: AuthUser = {
    id: 'person-admin',
    name: 'Dana Okoye',
    email: 'dana.okoye@example.test',
    emailVerified: true,
    role: 'admin',
    locale: 'en',
    tenantSlug: 'northwind',
    orgSlug: 'frontline',
    restricted: false,
}
const FRONTLINE: Membership[] = [
    { id: 'person-admin', name: 'Dana Okoye', email: 'dana.okoye@example.test', role: 'admin', status: 'active' },
    { id: 'person-staff', name: 'Sam Rivera', email: 'sam.rivera@example.test', role: 'staff', status: 'active' },
]
const auth: Pick<AuthPort, 'listMembers'> = { listMembers: async (slug) => (slug === 'frontline' ? FRONTLINE : []) }

async function world() {
    const { fakeDb } = await import('@sssb/kit/adapters/fake/db')
    await fakeDb.ready()
    const raw = fakeDb.getDb()
    const tenant = await raw
        .selectFrom('tenants')
        .select('id')
        .where('slug', '=', 'northwind')
        .executeTakeFirstOrThrow()
    const org = async (slug: string) =>
        (await raw.selectFrom('organizations').select('id').where('slug', '=', slug).executeTakeFirstOrThrow()).id
    const ticket = async (orgId: string, ref: string, subject: string) =>
        (
            await raw
                .insertInto('tickets')
                .values({ tenant_id: tenant.id, org_id: orgId, ref, subject, body: '' })
                .returning('id')
                .executeTakeFirstOrThrow()
        ).id
    const frontline = await org('frontline')
    const platform = await org('platform')
    const stamp = String(Date.now()).slice(-6)
    return {
        db: fakeDb,
        own: await ticket(frontline, `NW-A${stamp}`, 'Harbour crane audit'),
        theirs: await ticket(platform, `NW-B${stamp}`, 'Harbour platform audit'),
        stamp,
    }
}

describe("the desk's audit-list hooks", () => {
    it('detail and link a ticket of the reader’s team, naming whom it was handed to then', async () => {
        const { db, own } = await world()
        const context = await auditHookContext({ db, auth }, DANA)
        const answers = await deskAuditDetails['ticket.assigned']!(
            [
                {
                    id: 'row-1',
                    action: 'ticket.assigned',
                    at: '2026-12-10T10:00:00.000Z',
                    subjectType: 'Ticket',
                    subjectId: own,
                    detail: { assignee: 'person-staff' },
                    credentialKind: null,
                },
            ],
            context,
        )
        expect(answers.get('row-1')).toMatchObject({ href: '/en/dashboard' })
        expect(answers.get('row-1')?.detail).toMatch(/^NW-A\d+ · Sam Rivera$/)
        expect(await deskSubjectSearch('crane', context)).toEqual([{ type: 'Ticket', id: own }])
    })

    it('keep to the reader’s team (expectAuditHooksScoped)', async () => {
        const { db, own, theirs } = await world()
        const rows = (subjectId: string, side: string) =>
            (['ticket.created', 'ticket.updated', 'ticket.assigned'] as const).map((action) => ({
                id: `${side}-${action}`,
                action,
                at: '2026-12-10T10:00:00.000Z',
                subjectType: 'Ticket',
                subjectId,
                detail: action === 'ticket.assigned' ? { assignee: 'person-staff' } : null,
                credentialKind: null,
            }))
        await expectAuditHooksScoped({
            deps: { db, auth },
            reader: DANA,
            details: deskAuditDetails,
            subjectSearch: deskSubjectSearch,
            seed: async () => ({
                foreign: { rows: rows(theirs, 'foreign'), subjects: [{ type: 'Ticket', id: theirs }] },
                own: { rows: rows(own, 'own'), subjects: [{ type: 'Ticket', id: own }] },
                // Both tickets' subjects hold these words; only the reader's own may be found.
                terms: ['harbour', 'audit', `NW-`],
            }),
        })
    })
})
