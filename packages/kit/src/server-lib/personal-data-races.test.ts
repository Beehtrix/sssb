import { personalData } from '@sssb/app-config/personal-data'
import { Kysely } from 'kysely'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { openPglite, PGliteDialect } from '../adapters/fake/pglite-dialect'
import type { AnyAppPersonalData, PersonalDataPolicy } from '../core/personal-data'
import { family } from '../db/family'
import { migrateRegistryToLatest } from '../db/migrate'
import { migrations } from '../db/migrations'
import { getPersonalDataRequest } from '../db/personal-data'
import type { DB } from '../db/schema'
import type { Membership } from '../ports/auth'
import type { DbPort } from '../ports/db'
import type { NotifyDeps } from './notify'
import { cancelRequest, type PersonalDataAuth, requestErasure, runPersonalDataRequest } from './personal-data'

/**
 * The races and partial failures of an erasure's start that the review rounds found: a run whose lease ran out while
 * it announced, and a start whose `-requested` write failed before the request was cancelled or paused for good.
 */

vi.mock('./defer', () => ({ deferAfterResponse: async () => undefined }))

const auditFault = vi.hoisted(() => ({ calls: 0, failAt: new Set<number>() }))
vi.mock('../db/audit', async (importOriginal) => {
    const original = await importOriginal<typeof import('../db/audit')>()
    return {
        ...original,
        recordAuditEvent: async (...args: Parameters<typeof original.recordAuditEvent>) => {
            auditFault.calls += 1
            if (auditFault.failAt.has(auditFault.calls)) throw new Error('connection reset')
            return original.recordAuditEvent(...args)
        },
        recordAuditEventIn: async (...args: Parameters<typeof original.recordAuditEventIn>) => {
            auditFault.calls += 1
            if (auditFault.failAt.has(auditFault.calls)) throw new Error('connection reset')
            return original.recordAuditEventIn(...args)
        },
    }
})

const T0 = new Date('2026-12-01T12:00:00.000Z')
const DAY = 86_400_000
const at = (ms: number) => new Date(T0.getTime() + ms)
const OPERATOR = { userId: 'fixture-steward', credential: { kind: 'session' as const, id: null } }

let pglite: ReturnType<typeof openPglite>
let db: Kysely<DB>
let port: DbPort
let harbor: string
const orgs: Record<string, string> = {}
let counter = 0

beforeAll(async () => {
    pglite = openPglite()
    db = new Kysely<DB>({ dialect: new PGliteDialect(pglite) })
    await migrateRegistryToLatest(db, migrations)
    harbor = (
        await db
            .insertInto('tenants')
            .values({ slug: 'harbor', name: 'Harbor' })
            .returning('id')
            .executeTakeFirstOrThrow()
    ).id
    for (const slug of ['depot', 'steward']) {
        orgs[slug] = (
            await db
                .insertInto('organizations')
                .values({ tenant_id: harbor, slug, name: slug })
                .returning('id')
                .executeTakeFirstOrThrow()
        ).id
    }
    port = {
        isolation: family.isolation,
        getDb: () => db,
        withTenant: (tenantId, fn) => family.runWithTenant(db, tenantId, fn),
        ready: async () => {},
        migrateToLatest: async () => {},
    } as DbPort
})

afterAll(async () => {
    await db.destroy()
})

/** A person in `depot` with its admin `lead`, and the operators in `steward`. */
function world() {
    counter += 1
    const id = `race-${counter}`
    const emails = [`race${counter}@example.test`]
    const member = (userId: string, email: string, role: Membership['role']): Membership =>
        ({ id: userId, name: userId, email, role, status: 'active' }) as Membership
    const auth: PersonalDataAuth = {
        findAccount: async (slug, lookup) =>
            slug === 'harbor' && ('id' in lookup ? lookup.id === id : lookup.email === emails[0])
                ? { id, name: 'P', emails }
                : null,
        memberOrgs: async (_slug, _userId, orgSlugs) => orgSlugs.filter((slug) => slug === 'depot'),
        revokeInvites: async () => 0,
        removeFromOrgs: async () => 1,
        deleteAccount: async () => 'deleted',
        listMembers: async (slug) =>
            slug === 'depot'
                ? [member(id, emails[0]!, 'member'), member('lead', 'lead@example.test', 'admin')]
                : slug === 'steward'
                  ? [member('fixture-steward', 'steward@example.test', 'admin')]
                  : [],
    }
    return { id, auth }
}

const notify = (): NotifyDeps =>
    ({ db: port, email: { send: async () => undefined }, sms: async () => undefined }) as never
const inventory = (policy: Partial<PersonalDataPolicy>): AnyAppPersonalData => ({
    ...(personalData as AnyAppPersonalData),
    policy: { ...personalData.policy, ...policy },
})
const events = async (requestId: string) =>
    (
        await db
            .selectFrom('audit_events')
            .select('action')
            .where('subject_id', '=', requestId)
            .orderBy('at')
            .orderBy('id')
            .execute()
    ).map((row) => row.action)
const requestOf = async (userId: string) =>
    (
        await db
            .selectFrom('personal_data_requests')
            .select('id')
            .where('subject_user_id', '=', userId)
            .executeTakeFirstOrThrow()
    ).id

describe('a run whose lease ran out', () => {
    it('writes nothing once another run has claimed the request: one -held, and the later hold stands', async () => {
        const w = world()
        const inv = inventory({ holdDays: 7, notifyDuringHold: 'team-admins' })
        const failing: PersonalDataAuth = {
            ...w.auth,
            listMembers: async () => {
                throw new Error('503')
            },
        }
        await expect(
            requestErasure(
                { db: port, auth: failing, inventory: inv, notify: notify(), storage: null, erasureLog: null },
                {
                    tenantId: harbor,
                    orgId: orgs['steward']!,
                    by: 'operator',
                    subjectUserId: w.id,
                    actor: OPERATOR,
                    now: T0,
                },
            ),
        ).rejects.toThrow('503')
        const id = await requestOf(w.id)
        // Run A claims at the hold's end and stalls in its notices; run B claims once A's one-minute lease is over.
        let release!: () => void
        const gate = new Promise<void>((resolve) => {
            release = resolve
        })
        const stalled: PersonalDataAuth = {
            ...w.auth,
            listMembers: async (slug) => {
                await gate
                return w.auth.listMembers(slug)
            },
        }
        const runA = runPersonalDataRequest(
            port,
            harbor,
            id,
            { auth: stalled, inventory: inv, notify: notify(), storage: null, erasureLog: null },
            at(7 * DAY + 1_000),
        )
        await new Promise((resolve) => setTimeout(resolve, 100))
        const tB = at(7 * DAY + 62_000)
        expect(
            await runPersonalDataRequest(
                port,
                harbor,
                id,
                { auth: w.auth, inventory: inv, notify: notify(), storage: null, erasureLog: null },
                tB,
            ),
        ).toEqual({ outcome: 'announced' })
        const afterB = (await getPersonalDataRequest(port, harbor, id))!
        release()
        expect(await runA).toEqual({ outcome: 'skipped', state: 'held' })
        const afterA = (await getPersonalDataRequest(port, harbor, id))!
        expect(afterA.holdUntil).toBe(afterB.holdUntil)
        expect(afterA.holdUntil).toBe(new Date(tB.getTime() + 7 * DAY).toISOString())
        expect((await events(id)).filter((action) => action === 'personal-data.erasure-held')).toHaveLength(1)
        // Nothing is erased before the hold B announced has run out.
        expect(
            await runPersonalDataRequest(
                port,
                harbor,
                id,
                { auth: w.auth, inventory: inv, notify: notify(), storage: null, erasureLog: null },
                new Date(Date.parse(afterB.holdUntil!) - 1_000),
            ),
        ).toMatchObject({ outcome: 'skipped' })
    })

    it('leaves a restarted hold due at its end, not at the backoff, when its -held write fails', async () => {
        const w = world()
        const inv = inventory({ holdDays: 7, notifyDuringHold: 'team-admins' })
        const failing: PersonalDataAuth = {
            ...w.auth,
            listMembers: async () => {
                throw new Error('503')
            },
        }
        await expect(
            requestErasure(
                { db: port, auth: failing, inventory: inv, notify: notify(), storage: null, erasureLog: null },
                {
                    tenantId: harbor,
                    orgId: orgs['steward']!,
                    by: 'operator',
                    subjectUserId: w.id,
                    actor: OPERATOR,
                    now: T0,
                },
            ),
        ).rejects.toThrow('503')
        const id = await requestOf(w.id)
        // The start recorded -requested before its notices failed, so the run's first audit write is -held: it fails.
        auditFault.calls = 0
        auditFault.failAt = new Set([1])
        const tRun = at(7 * DAY + 1_000)
        const outcome = await runPersonalDataRequest(
            port,
            harbor,
            id,
            { auth: w.auth, inventory: inv, notify: notify(), storage: null, erasureLog: null },
            tRun,
        )
        auditFault.failAt = new Set()
        expect(outcome).toMatchObject({ outcome: 'failed', state: 'held' })
        const after = (await getPersonalDataRequest(port, harbor, id))!
        expect(after.holdUntil).toBe(new Date(tRun.getTime() + 7 * DAY).toISOString())
        expect(after.nextRunAt).toBe(after.holdUntil)
    })
})

describe('a request whose -requested event is missing, as a version that recorded it apart could leave it', () => {
    const forgetEvents = (id: string) => db.deleteFrom('audit_events').where('subject_id', '=', id).execute()

    it('an operator start retried and then cancelled records -requested before -cancelled', async () => {
        const w = world()
        const inv = inventory({ holdDays: 7, notifyDuringHold: 'team-admins' })
        const deps = { db: port, auth: w.auth, inventory: inv, notify: notify(), storage: null, erasureLog: null }
        const input = {
            tenantId: harbor,
            orgId: orgs['steward']!,
            by: 'operator' as const,
            subjectUserId: w.id,
            actor: OPERATOR,
        }
        await forgetEvents((await requestErasure(deps, { ...input, now: T0 })).request.id)
        const { request } = await requestErasure(deps, { ...input, now: at(120_000) })
        await cancelRequest(deps, { tenantId: harbor, requestId: request.id, actor: OPERATOR })
        // Two writes may share an instant, so compare the trail as a set.
        expect((await events(request.id)).sort()).toEqual([
            'personal-data.erasure-cancelled',
            'personal-data.erasure-requested',
        ])
    })

    it("the person's own pending request cancelled by them records -requested", async () => {
        const w = world()
        const inv = inventory({ selfErase: 'request', holdDays: 7, notifyDuringHold: 'team-admins' })
        const deps = { db: port, auth: w.auth, inventory: inv, notify: notify(), storage: null, erasureLog: null }
        const me = { userId: w.id, credential: { kind: 'session' as const, id: null } }
        const input = { tenantId: harbor, orgId: orgs['depot']!, by: 'self' as const, subjectUserId: w.id, actor: me }
        await forgetEvents((await requestErasure(deps, { ...input, now: T0 })).request.id)
        const { request } = await requestErasure(deps, { ...input, now: at(DAY) })
        await cancelRequest(deps, { tenantId: harbor, requestId: request.id, actor: me })
        // Two writes may share an instant, so compare the trail as a set.
        expect((await events(request.id)).sort()).toEqual([
            'personal-data.erasure-cancelled',
            'personal-data.erasure-requested',
        ])
    })
})
