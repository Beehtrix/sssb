import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { makeTestTmpDir } from '@sssb/tools/testing/tmp-dir'
import { recordAuditEventIn } from '@sssb/kit/db/audit'
import { orgIdForSlug } from '@sssb/kit/db/org-lookup'
import { tenantIdForSlug } from '@sssb/kit/db/tenant-lookup'
import type { Alongside, DbPort } from '@sssb/kit/ports/db'
import { confirmAttachment, createAttachment } from './attachments'
import { createEscalation, transitionEscalation } from './escalations'
import { createTicket, deleteTicket, updateTicket } from './tickets'

/**
 * Every audited write of the desk runs its `alongside` (the route's audit row) in its own transaction: the row commits
 * with the write, a failure takes the write with it, and a write that changed nothing records nothing
 * (safeinsights/sssb#613). The routes' tests mock these functions, so this is what holds the two together.
 */
const tmp = makeTestTmpDir('app-alongside-db-')
beforeAll(() => {
    process.env.APP_DATA_DIR = tmp
})
afterAll(() => {
    delete process.env.APP_DATA_DIR
})

const MISSING_ID = '00000000-0000-4000-8000-000000000000'

async function desk(): Promise<{ db: DbPort; tenantId: string; orgId: string; platformId: string }> {
    const { fakeDb: db } = await import('@sssb/kit/adapters/fake/db')
    await db.ready()
    const tenantId = (await tenantIdForSlug(db, 'northwind'))!
    return {
        db,
        tenantId,
        orgId: (await orgIdForSlug(db, tenantId, 'frontline'))!,
        platformId: (await orgIdForSlug(db, tenantId, 'platform'))!,
    }
}

/** An `alongside` that records an audit row, as the routes' do, and the rows it has recorded so far. */
async function trail() {
    const { db, orgId } = await desk()
    const actorUserId = `recorder-${crypto.randomUUID()}`
    const record: Alongside<{ id: string }> = (trx, { id }) =>
        recordAuditEventIn(db, trx, {
            orgId,
            actorUserId,
            action: 'ticket.updated',
            subjectType: 'Ticket',
            subjectId: id,
        })
    const recorded = async () =>
        (
            await db
                .getDb()
                .selectFrom('audit_events')
                .select('subject_id')
                .where('actor_user_id', '=', actorUserId)
                .execute()
        ).map((row) => row.subject_id)
    return { record, recorded }
}

const fails: Alongside<{ id: string }> = async () => {
    throw new Error('alongside failed')
}

describe('tickets', () => {
    const input = async (subject: string) => {
        const { tenantId, orgId } = await desk()
        return { tenantId, fallbackSlug: 'northwind', orgId, subject, body: '' }
    }
    const row = async (by: { subject: string } | { id: string }) => {
        const { db } = await desk()
        const query = db.getDb().selectFrom('tickets').select(['id', 'status'])
        return 'id' in by
            ? query.where('id', '=', by.id).executeTakeFirst()
            : query.where('subject', '=', by.subject).executeTakeFirst()
    }

    test('opened, edited and deleted with its audit row', async () => {
        const { db, tenantId, orgId } = await desk()
        const { record, recorded } = await trail()
        const ticket = await createTicket(db, await input('With its row'), record)
        expect(await recorded()).toEqual([ticket.id])
        await updateTicket(db, tenantId, orgId, ticket.id, { status: 'pending' }, record)
        expect(await recorded()).toHaveLength(2)
        expect(await deleteTicket(db, tenantId, orgId, ticket.id, record)).toBe(1)
        expect(await recorded()).toEqual([ticket.id, ticket.id, ticket.id])
    })

    test('not opened, edited or deleted without it', async () => {
        const { db, tenantId, orgId } = await desk()
        await expect(createTicket(db, await input('Never opened'), fails)).rejects.toThrow('alongside failed')
        expect(await row({ subject: 'Never opened' })).toBeUndefined()
        const { id } = await createTicket(db, await input('Kept as it was'))
        await expect(updateTicket(db, tenantId, orgId, id, { status: 'pending' }, fails)).rejects.toThrow(
            'alongside failed',
        )
        await expect(deleteTicket(db, tenantId, orgId, id, fails)).rejects.toThrow('alongside failed')
        expect(await row({ id })).toEqual({ id, status: 'open' })
    })

    test("an edit or a delete that reaches no ticket of the team's records nothing", async () => {
        const { db, tenantId, orgId, platformId } = await desk()
        const { record, recorded } = await trail()
        const { id } = await createTicket(db, await input('Ours alone'))
        expect(await updateTicket(db, tenantId, platformId, id, { status: 'pending' }, record)).toBeNull()
        expect(await deleteTicket(db, tenantId, platformId, id, record)).toBe(0)
        expect(await deleteTicket(db, tenantId, orgId, MISSING_ID, record)).toBe(0)
        expect(await recorded()).toEqual([])
    })

    test('a reference lost to a race records the ticket that was opened, once', async () => {
        const { db } = await desk()
        const { record, recorded } = await trail()
        let attempts = 0
        // The first attempt does all its work, its audit row included, and then loses the race for the reference.
        const losesOnce: DbPort = {
            ...db,
            withTenant: (tenant, fn) =>
                db.withTenant(tenant, async (trx) => {
                    const result = await fn(trx)
                    attempts += 1
                    if (attempts === 1) {
                        throw Object.assign(new Error('duplicate ref'), {
                            code: '23505',
                            constraint: 'tickets_tenant_ref_idx',
                        })
                    }
                    return result
                }),
        }
        const ticket = await createTicket(losesOnce, await input('Raced'), record)
        expect(attempts).toBe(2)
        expect(await recorded()).toEqual([ticket.id])
    })
})

describe('attachments', () => {
    const input = async (filename: string) => {
        const { tenantId, orgId } = await desk()
        return {
            tenantId,
            orgId,
            kind: 'attachment',
            filename,
            contentType: 'text/csv',
            storageKey: `attachments/${tenantId}/${crypto.randomUUID()}/${filename}`,
            uploadedByUserId: 'user-ada',
        }
    }
    const status = async (filename: string) => {
        const { db } = await desk()
        return (
            await db
                .getDb()
                .selectFrom('attachments')
                .select('status')
                .where('filename', '=', filename)
                .executeTakeFirst()
        )?.status
    }

    test('minted and confirmed with its audit row, and a second confirm records nothing', async () => {
        const { db, tenantId, orgId } = await desk()
        const { record, recorded } = await trail()
        const { id } = await createAttachment(db, await input('with.csv'), record)
        expect(await confirmAttachment(db, tenantId, orgId, id, 4, record)).toBe(1)
        expect(await recorded()).toEqual([id, id])
        expect(await confirmAttachment(db, tenantId, orgId, id, 4, record)).toBe(0)
        expect(await recorded()).toHaveLength(2)
    })

    test('not minted or confirmed without it', async () => {
        const { db, tenantId, orgId } = await desk()
        await expect(createAttachment(db, await input('never.csv'), fails)).rejects.toThrow('alongside failed')
        expect(await status('never.csv')).toBeUndefined()
        const { id } = await createAttachment(db, await input('pending.csv'))
        await expect(confirmAttachment(db, tenantId, orgId, id, 4, fails)).rejects.toThrow('alongside failed')
        expect(await status('pending.csv')).toBe('pending')
    })
})

describe('escalations', () => {
    const input = async (subject: string) => {
        const { tenantId, orgId, platformId } = await desk()
        return {
            tenantId,
            requesterOrgId: orgId,
            responderOrgId: platformId,
            createdByUserId: 'user-ada',
            subject,
            body: 'b',
        }
    }
    const status = async (subject: string) => {
        const { db } = await desk()
        return (
            await db
                .getDb()
                .selectFrom('escalations')
                .select('status')
                .where('subject', '=', subject)
                .executeTakeFirst()
        )?.status
    }

    test('raised and decided with its audit row', async () => {
        const { db, tenantId } = await desk()
        const { record, recorded } = await trail()
        const { id } = await createEscalation(db, await input('With its row'), record)
        await transitionEscalation(db, tenantId, id, 'accepted', { byUserId: 'user-sam' }, record)
        expect(await recorded()).toEqual([id, id])
    })

    test('not raised or decided without it', async () => {
        const { db, tenantId } = await desk()
        await expect(createEscalation(db, await input('Never raised'), fails)).rejects.toThrow('alongside failed')
        expect(await status('Never raised')).toBeUndefined()
        const { id } = await createEscalation(db, await input('Still open'))
        const raised = await status('Still open')
        await expect(
            transitionEscalation(db, tenantId, id, 'accepted', { byUserId: 'user-sam' }, fails),
        ).rejects.toThrow('alongside failed')
        expect(await status('Still open')).toBe(raised)
    })
})
