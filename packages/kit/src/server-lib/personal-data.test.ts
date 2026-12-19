import { personalData } from '@sssb/app-config/personal-data'
import { Kysely } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { openPglite, PGliteDialect } from '../adapters/fake/pglite-dialect'
import type { AppPersonalData, PersonalDataPolicy } from '../core/personal-data'
import { family } from '../db/family'
import { migrateRegistryToLatest } from '../db/migrate'
import { migrations } from '../db/migrations'
import {
    getPersonalDataRequest,
    newErasureToken,
    openPersonalDataRequest,
    type PersonalDataRequest,
} from '../db/personal-data'
import type { DB } from '../db/schema'
import type { Account, AccountDeletion, Membership } from '../ports/auth'
import type { DbPort } from '../ports/db'
import {
    AmbiguousAccountError,
    DatabaseUnavailableError,
    ForbiddenError,
    NotFoundError,
    PreconditionFailedError,
} from '../ports/errors'
import type { StoragePort } from '../ports/storage'
import { expectPersonErased } from '../testing/person-erased'
import { logLineMatches } from '../core/log-terms'
import {
    approveRequest,
    cancelRequest,
    ERASURE_STUCK_ATTEMPTS,
    PERSONAL_DATA_ANNOUNCE_GRACE_MS,
    PERSONAL_DATA_SETTLE_MS,
    type PersonalDataActor,
    type PersonalDataDeps,
    type PersonalDataRunDeps,
    pauseRequest,
    requestErasure,
    requestErasureWithoutAccount,
    resumeRequest,
    runPersonalDataRequest,
} from './personal-data'

// The notification fan-out's deferred channels (email, sms) reach the adapter registry; this file asserts on the
// durable in-app rows only, as ./notify.test.ts does.
vi.mock('./defer', () => ({ deferAfterResponse: async () => undefined }))

// An audit write that fails on purpose: `auditFault.failAt` holds the numbers of the calls (counted from 1 since the
// test reset `calls`) that throw, as a dropped connection would: inside the move's transaction, or after it.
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

// An in-app notice that cannot be written: `insertFault` holds, per recipient, how many of their next inserts throw.
const insertFault = vi.hoisted(() => new Map<string, number>())
vi.mock('../db/notifications', async (importOriginal) => {
    const original = await importOriginal<typeof import('../db/notifications')>()
    return {
        ...original,
        insertNotification: async (...args: Parameters<typeof original.insertNotification>) => {
            const left = insertFault.get(args[1].recipientUserId) ?? 0
            if (left > 0) {
                insertFault.set(args[1].recipientUserId, left - 1)
                throw new Error('connection reset')
            }
            return original.insertNotification(...args)
        },
    }
})

// The service on pglite, against the fixture's inventory (`@sssb/app-config/personal-data`: dockets, docket_stamps and
// docket_watches) and a recording auth port. `withTenant` runs as `app_user`, so the grants and policies hold as on
// real Postgres.
let db: Kysely<DB>
let port: DbPort
let harbor: string
const orgs: Record<string, string> = {}

const T0 = new Date('2026-12-01T12:00:00.000Z')
const DAY_MS = 86_400_000
const at = (ms: number) => new Date(T0.getTime() + ms)

beforeAll(async () => {
    db = new Kysely<DB>({ dialect: new PGliteDialect(openPglite()) })
    await migrateRegistryToLatest(db, migrations)
    const tenant = await db
        .insertInto('tenants')
        .values({ slug: 'harbor', name: 'Harbor' })
        .returning('id')
        .executeTakeFirstOrThrow()
    harbor = tenant.id
    for (const slug of ['depot', 'annex', 'steward']) {
        const org = await db
            .insertInto('organizations')
            .values({ tenant_id: harbor, slug, name: slug })
            .returning('id')
            .executeTakeFirstOrThrow()
        orgs[slug] = org.id
    }
    // A second tenant with an org of its own: nothing an erasure in harbor does may reach it.
    const lakeside = await db
        .insertInto('tenants')
        .values({ slug: 'lakeside', name: 'Lakeside' })
        .returning('id')
        .executeTakeFirstOrThrow()
    await db.insertInto('organizations').values({ tenant_id: lakeside.id, slug: 'wharf', name: 'wharf' }).execute()
    port = {
        isolation: family.isolation,
        getDb: () => db,
        withTenant: (tenantId, fn) => family.runWithTenant(db, tenantId, fn),
        ready: () => Promise.resolve(),
        migrateToLatest: () => Promise.resolve(),
    }
})

afterAll(async () => {
    await db.destroy()
})

/** The roster every test shares: who is in which org, as the auth port lists them. */
const member = (id: string, role: Membership['role']): Membership => ({
    id,
    name: id,
    email: `${id}@example.test`,
    role,
    status: 'active',
})
const ROSTER: Record<string, Membership[]> = {
    depot: [member('fixture-lead', 'admin'), member('fixture-hand', 'staff'), member('fixture-crew', 'member')],
    annex: [member('fixture-lead', 'admin'), member('fixture-hand', 'member')],
    steward: [member('fixture-steward', 'admin'), member('fixture-desk', 'member')],
}

/** A recording auth port: the accounts it finds, and every personal-data call it gets, in order. */
function recordingAuth() {
    const calls: string[] = []
    // The tenant each revocation named (safeinsights/sssb#839): the configured port reads a slug's binding in it.
    const revokedIn: (string | undefined)[] = []
    const accounts = new Map<string, Account>()
    const failures = { removeFromOrgs: 0, listMembers: 0 }
    // How long each of step 3's provider calls takes, in milliseconds, and the most of them in flight at once.
    // `onCall` runs as each call starts: a test that drives the run's clock itself moves it there.
    const step3 = { delayMs: 0, inFlight: 0, mostInFlight: 0, onCall: null as (() => void) | null }
    const slow = async <T>(fn: () => T): Promise<T> => {
        step3.inFlight += 1
        step3.mostInFlight = Math.max(step3.mostInFlight, step3.inFlight)
        step3.onCall?.()
        try {
            if (step3.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, step3.delayMs))
            return fn()
        } finally {
            step3.inFlight -= 1
        }
    }
    const onDelete: ((userId: string) => Promise<void>)[] = []
    const roster: Record<string, Membership[]> = structuredClone(ROSTER)
    // Who holds an address now, when it is not (or no longer) the person's: an account's id, or `ambiguous`.
    const holders = new Map<string, string>()
    // What `deleteAccount` answers, in turn (the last one once they run out).
    const deletions: AccountDeletion[] = ['deleted']
    return {
        calls,
        revokedIn,
        deletions,
        accounts,
        failures,
        step3,
        onDelete,
        roster,
        holders,
        auth: {
            async findAccount(tenantSlug: string, lookup: { id: string } | { email: string }) {
                calls.push('find')
                if (tenantSlug !== 'harbor') return null
                if ('id' in lookup) return accounts.get(lookup.id) ?? null
                const email = lookup.email.toLowerCase()
                const holder = holders.get(email)
                // As the port answers it (`accountMethods`).
                if (holder === 'ambiguous') throw new AmbiguousAccountError()
                if (holder !== undefined) return { id: holder, name: null, emails: [email] }
                return [...accounts.values()].find((account) => account.emails.includes(email)) ?? null
            },
            async memberOrgs(tenantSlug: string, userId: string, orgSlugs: readonly string[]) {
                calls.push('member-orgs')
                return slow(() =>
                    tenantSlug === 'harbor'
                        ? orgSlugs.filter((slug) =>
                              (roster[slug] ?? []).some((m) => m.status === 'active' && m.id === userId),
                          )
                        : [],
                )
            },
            async revokeInvites(email: string, orgSlugs: readonly string[], tenantSlug?: string) {
                calls.push(`revoke:${email}@${orgSlugs.join(',')}`)
                revokedIn.push(tenantSlug)
                return slow(() => 0)
            },
            async removeFromOrgs(_tenantSlug: string, _userId: string, orgSlugs: readonly string[]) {
                if (failures.removeFromOrgs > 0) {
                    failures.removeFromOrgs -= 1
                    // The message names the person: it must never reach `last_error`.
                    throw new Error('provider refused gone@example.test')
                }
                calls.push(`remove:${[...orgSlugs].join(',')}`)
                return slow(() => 0)
            },
            async deleteAccount(_tenantSlug: string, userId: string) {
                calls.push('delete')
                for (const check of onDelete) await check(userId)
                return deletions.length > 1 ? deletions.shift()! : deletions[0]!
            },
            async listMembers(orgSlug: string) {
                if (failures.listMembers > 0) {
                    failures.listMembers -= 1
                    throw new Error('provider 503')
                }
                return roster[orgSlug] ?? []
            },
        },
    }
}

let auth: ReturnType<typeof recordingAuth>
let counter = 0
let person: string

/** A fresh person of harbor, member of depot, with one docket and one notification to them. */
async function newPerson(emails = [`p${counter + 1}@example.test`]): Promise<string> {
    counter += 1
    const id = `fixture-gone-${counter}`
    auth.accounts.set(id, { id, name: 'Gone', emails })
    auth.roster['depot']!.push(member(id, 'member'))
    await db
        .insertInto('dockets')
        .values({ tenant_id: harbor, org_id: orgs['depot']!, label: 'l', body: 'b', created_by_user_id: id })
        .execute()
    await db
        .insertInto('notifications')
        .values({ tenant_id: harbor, org_id: orgs['depot']!, recipient_user_id: id, kind: 'org.invited', payload: {} })
        .execute()
    return id
}

const withPolicy = (policy: Partial<PersonalDataPolicy>, extra: Partial<AppPersonalData> = {}): AppPersonalData => ({
    ...personalData,
    ...extra,
    policy: { ...personalData.policy, ...policy },
})

function deps(inventory: AppPersonalData = personalData, storage: StoragePort | null = null): PersonalDataDeps {
    return {
        db: port,
        auth: auth.auth,
        storage,
        erasureLog: null,
        inventory,
        notify: { db: port, email: { send: async () => undefined }, sms: async () => undefined },
    }
}

const OPERATOR = { userId: 'fixture-steward', credential: { kind: 'session' as const, id: null } }

/** The lifecycle's order, for events recorded in the same instant (two writes can share the clock's tick). */
const VERB_ORDER = ['requested', 'approved', 'held', 'paused', 'resumed', 'cancelled', 'erased'].map(
    (verb) => `personal-data.erasure-${verb}`,
)

async function auditRows(requestId: string) {
    const rows = await db
        .selectFrom('audit_events')
        .select(['at', 'action', 'actor_user_id', 'org_id', 'credential_kind', 'detail'])
        .where('subject_type', '=', 'PersonalDataRequest')
        .where('subject_id', '=', requestId)
        .execute()
    return rows
        .sort(
            (a, b) =>
                new Date(a.at).getTime() - new Date(b.at).getTime() ||
                VERB_ORDER.indexOf(a.action) - VERB_ORDER.indexOf(b.action),
        )
        .map((row) => ({
            action: row.action,
            actor_user_id: row.actor_user_id,
            org_id: row.org_id,
            credential_kind: row.credential_kind,
            detail: row.detail,
        }))
}

async function heldNotices(requestId: string) {
    const rows = await db
        .selectFrom('notifications')
        .select(['recipient_user_id', 'org_id', 'payload'])
        .where('kind', '=', 'personal-data.erasure-held')
        .execute()
    return rows.filter((row) => (row.payload as { requestId?: string }).requestId === requestId)
}

/**
 * Leaves a started request as a version that recorded its events after opening it could: open, with no event and nobody
 * told, its start having failed in between. No start of this one can (safeinsights/sssb#613).
 */
async function forgetStart(requestId: string): Promise<void> {
    await db.deleteFrom('audit_events').where('subject_id', '=', requestId).execute()
    const told = await db
        .selectFrom('notifications')
        .select(['id', 'payload'])
        .where('kind', '=', 'personal-data.erasure-held')
        .execute()
    const ids = told
        .filter((row) => (row.payload as { requestId?: string }).requestId === requestId)
        .map((row) => row.id)
    if (ids.length > 0) await db.deleteFrom('notifications').where('id', 'in', ids).execute()
}

const operatorRequest = (
    subjectUserId: string,
    inventory?: AppPersonalData,
    orgId = orgs['steward']!,
    now = T0,
    actor: PersonalDataActor = OPERATOR,
) =>
    requestErasure(deps(inventory), {
        tenantId: harbor,
        orgId,
        actor,
        by: 'operator',
        subjectUserId,
        now,
    })

/** Past the grace in which a converging call takes the request for one a concurrent call is still starting. */
const PAST_GRACE = at(PERSONAL_DATA_ANNOUNCE_GRACE_MS + 1000)

const reread = async (id: string): Promise<PersonalDataRequest> => (await getPersonalDataRequest(port, harbor, id))!

beforeEach(async () => {
    auditFault.calls = 0
    auditFault.failAt.clear()
    insertFault.clear()
    auth = recordingAuth()
    person = await newPerson()
})

describe('requestErasure', () => {
    it("opens a person's own request as requested under selfErase 'request', recorded as their pseudonym", async () => {
        const { request, created } = await requestErasure(deps(), {
            tenantId: harbor,
            orgId: orgs['depot']!,
            actor: { userId: person, credential: { kind: 'session', id: null } },
            by: 'self',
            subjectUserId: person,
            now: T0,
        })
        expect(created).toBe(true)
        expect(request.state).toBe('requested')
        expect(request.subjectEmails).toEqual([`p${counter}@example.test`])
        expect(request.pseudonym).toMatch(/^erased:[0-9a-f-]{36}$/)
        expect(request.unlinked).toMatch(/^erased:[0-9a-f-]{36}$/)
        expect(request.holdUntil).toBeNull()
        // The audit layer takes an `erased:<uuid>` actor: the person's id is never written.
        expect(await auditRows(request.id)).toEqual([
            {
                action: 'personal-data.erasure-requested',
                actor_user_id: request.pseudonym,
                org_id: orgs['depot'],
                credential_kind: 'session',
                detail: { by: 'self' },
            },
        ])
        expect(await heldNotices(request.id)).toEqual([])
    })

    it("holds a person's own request at once under selfErase 'immediate'", async () => {
        const { request } = await requestErasure(deps(withPolicy({ selfErase: 'immediate' })), {
            tenantId: harbor,
            orgId: orgs['depot']!,
            actor: { userId: person },
            by: 'self',
            subjectUserId: person,
            now: T0,
        })
        expect(request.state).toBe('held')
        expect(request.holdUntil).toBe(at(3 * DAY_MS).toISOString())
        expect(request.nextRunAt).toBe(request.holdUntil)
        const rows = await auditRows(request.id)
        expect(rows.map((row) => [row.action, row.actor_user_id])).toEqual([
            ['personal-data.erasure-requested', request.pseudonym],
            ['personal-data.erasure-held', request.pseudonym],
        ])
    })

    it("refuses a person's own request under selfErase 'none', and a 'self' request for someone else", async () => {
        const self = (inventory: AppPersonalData, actor: string) =>
            requestErasure(deps(inventory), {
                tenantId: harbor,
                orgId: orgs['depot']!,
                actor: { userId: actor },
                by: 'self',
                subjectUserId: person,
                now: T0,
            })
        await expect(self(withPolicy({ selfErase: 'none' }), person)).rejects.toThrow(ForbiddenError)
        await expect(self(withPolicy({ selfErase: 'immediate' }), 'fixture-crew')).rejects.toThrow(ForbiddenError)
        expect(
            await db.selectFrom('personal_data_requests').select('id').where('subject_user_id', '=', person).execute(),
        ).toEqual([])
        // An operator may still erase them.
        expect((await operatorRequest(person, withPolicy({ selfErase: 'none' }))).request.state).toBe('held')
    })

    it("refuses an org that is not one of the tenant's, and a tenant that does not exist", async () => {
        const wharf = await db
            .selectFrom('organizations')
            .select('id')
            .where('slug', '=', 'wharf')
            .executeTakeFirstOrThrow()
        await expect(operatorRequest(person, undefined, wharf.id)).rejects.toThrow(ForbiddenError)
        await expect(
            requestErasure(deps(), {
                tenantId: '00000000-0000-4000-8000-000000000000',
                orgId: orgs['steward']!,
                actor: OPERATOR,
                by: 'operator',
                subjectUserId: person,
                now: T0,
            }),
        ).rejects.toThrow(NotFoundError)
        expect(
            await db.selectFrom('personal_data_requests').select('id').where('subject_user_id', '=', person).execute(),
        ).toEqual([])
    })

    it('refuses a person the auth port cannot find in the tenant', async () => {
        await expect(operatorRequest('fixture-nobody')).rejects.toThrow(NotFoundError)
    })

    it('converges on the open request: a second ask changes nothing and records nothing', async () => {
        const first = await operatorRequest(person)
        const second = await operatorRequest(person)
        expect(second.created).toBe(false)
        expect(second.request).toEqual(first.request)
        expect((await auditRows(first.request.id)).map((row) => row.action)).toEqual([
            'personal-data.erasure-requested',
            'personal-data.erasure-held',
        ])
        expect(await heldNotices(first.request.id)).toHaveLength(3)
    })
    it('two operators starting the same erasure at once: one -requested, one -held, one notice per recipient', async () => {
        const list = auth.auth.listMembers
        // Each list takes a moment, so the second start converges while the first is still announcing the hold.
        auth.auth.listMembers = async (orgSlug: string) => {
            await new Promise((resolve) => setTimeout(resolve, 5))
            return list(orgSlug)
        }
        const second = { userId: 'fixture-steward-2', credential: { kind: 'session' as const, id: null } }
        const [a, b] = await Promise.all([
            operatorRequest(person),
            operatorRequest(person, undefined, undefined, T0, second),
        ])
        expect(b.request.id).toBe(a.request.id)
        expect([a.created, b.created].sort()).toEqual([false, true])
        expect((await auditRows(a.request.id)).map((row) => row.action)).toEqual([
            'personal-data.erasure-requested',
            'personal-data.erasure-held',
        ])
        const told = (await heldNotices(a.request.id)).map((row) => row.recipient_user_id).sort()
        expect(told).toEqual(['fixture-desk', 'fixture-hand', 'fixture-lead'])
    })
})

describe('notifications during the hold', () => {
    const recipients = async (requestId: string) =>
        (await heldNotices(requestId)).map((row) => [row.recipient_user_id, row.org_id]).sort()

    it("'team-admins': the admins of each of the person's teams, and the operators, each once", async () => {
        // The person is in depot (and now annex too): depot's admins, annex's, and the steward org's members, but not
        // the operator who asked.
        auth.roster['annex']!.push(member(person, 'member'))
        const { request } = await operatorRequest(person)
        expect(await recipients(request.id)).toEqual([
            ['fixture-desk', orgs['steward']],
            ['fixture-hand', orgs['depot']],
            ['fixture-lead', orgs['annex']],
        ])
        const desk = (await heldNotices(request.id)).find((row) => row.recipient_user_id === 'fixture-desk')
        expect(desk!.payload).toEqual({
            requestId: request.id,
            email: `p${counter}@example.test`,
            holdUntil: at(3 * DAY_MS).toISOString(),
        })
    })

    it("'operators': the operators only; 'none': nobody", async () => {
        const { request } = await operatorRequest(person, withPolicy({ notifyDuringHold: 'operators' }))
        expect(await recipients(request.id)).toEqual([['fixture-desk', orgs['steward']]])
        const other = await newPerson()
        const quiet = await operatorRequest(other, withPolicy({ notifyDuringHold: 'none' }))
        expect(await recipients(quiet.request.id)).toEqual([])
    })

    it("lists the teams' members at most 4 at a time, each recipient named by the first of their orgs by slug", async () => {
        const quay = await db
            .insertInto('tenants')
            .values({ slug: 'quay', name: 'Quay' })
            .returning('id')
            .executeTakeFirstOrThrow()
        const slugs = Array.from({ length: 12 }, (_, i) => `quay-${String(i).padStart(2, '0')}`)
        const quayOrgs: Record<string, string> = {}
        for (const slug of slugs) {
            const org = await db
                .insertInto('organizations')
                .values({ tenant_id: quay.id, slug, name: slug })
                .returning('id')
                .executeTakeFirstOrThrow()
            quayOrgs[slug] = org.id
        }
        const gone = member('fixture-quay-gone', 'member')
        // An admin of two of the person's teams: told once, by the first of them by slug.
        const lead = member('fixture-quay-lead', 'admin')
        let open = 0
        let most = 0
        const listed: string[] = []
        const provider = {
            ...auth.auth,
            findAccount: async (tenantSlug: string, lookup: { id: string } | { email: string }) =>
                tenantSlug === 'quay' && 'id' in lookup && lookup.id === gone.id
                    ? { id: gone.id, name: null, emails: [gone.email] }
                    : null,
            listMembers: async (orgSlug: string) => {
                open += 1
                most = Math.max(most, open)
                listed.push(orgSlug)
                // The later the slug, the sooner its list comes back.
                await new Promise((resolve) => setTimeout(resolve, 2 * (12 - slugs.indexOf(orgSlug))))
                open -= 1
                return orgSlug === 'quay-03' || orgSlug === 'quay-07' ? [gone, lead] : [gone]
            },
        }
        const { request } = await requestErasure(
            { ...deps(), auth: provider },
            {
                tenantId: quay.id,
                orgId: quayOrgs['quay-00']!,
                actor: OPERATOR,
                by: 'operator',
                subjectUserId: gone.id,
                now: T0,
            },
        )
        expect([...listed].sort()).toEqual(slugs)
        expect(most).toBe(4)
        expect((await heldNotices(request.id)).map((row) => [row.recipient_user_id, row.org_id])).toEqual([
            ['fixture-quay-lead', quayOrgs['quay-03']],
        ])
    })

    it('never tells the person about themselves', async () => {
        auth.roster['depot']!.push(member('fixture-gone-admin', 'admin'))
        auth.accounts.set('fixture-gone-admin', { id: 'fixture-gone-admin', name: null, emails: ['ga@example.test'] })
        const { request } = await operatorRequest('fixture-gone-admin')
        expect((await recipients(request.id)).map(([id]) => id)).not.toContain('fixture-gone-admin')
    })
})

describe('the moves', () => {
    const selfRequest = async () =>
        (
            await requestErasure(deps(), {
                tenantId: harbor,
                orgId: orgs['annex']!,
                actor: { userId: person },
                by: 'self',
                subjectUserId: person,
                now: T0,
            })
        ).request
    const input = (requestId: string, actor: PersonalDataActor = OPERATOR) => ({ tenantId: harbor, requestId, actor })

    it('approves a requested request into the hold, counted from the approval, recorded in the org it was opened from', async () => {
        const request = await selfRequest()
        const approved = await approveRequest(deps(), { ...input(request.id), now: at(DAY_MS) })
        expect(approved.state).toBe('held')
        expect(approved.holdUntil).toBe(at(4 * DAY_MS).toISOString())
        expect(approved.nextRunAt).toBe(approved.holdUntil)
        const rows = await auditRows(request.id)
        expect(rows.map((row) => [row.action, row.actor_user_id, row.org_id])).toEqual([
            ['personal-data.erasure-requested', request.pseudonym, orgs['annex']],
            ['personal-data.erasure-approved', 'fixture-steward', orgs['annex']],
            ['personal-data.erasure-held', 'fixture-steward', orgs['annex']],
        ])
        const told = await heldNotices(request.id)
        expect(told).not.toEqual([])
        // Approving it again changes nothing: the same request back, nothing recorded, nobody told again.
        expect(await approveRequest(deps(), { ...input(request.id), now: at(2 * DAY_MS) })).toEqual(approved)
        expect(await auditRows(request.id)).toHaveLength(3)
        expect(await heldNotices(request.id)).toHaveLength(told.length)
        await cancelRequest(deps(), input(request.id))
        await expect(approveRequest(deps(), input(request.id))).rejects.toThrow(PreconditionFailedError)
        await expect(approveRequest(deps(), input('00000000-0000-4000-8000-000000000000'))).rejects.toThrow(
            NotFoundError,
        )
    })

    it("an operator's start approves the person's pending request: held from now, announced, recorded as the operator", async () => {
        const request = await selfRequest()
        const { request: started, created } = await operatorRequest(person, undefined, undefined, at(DAY_MS))
        expect(created).toBe(false)
        expect(started.id).toBe(request.id)
        expect(started.state).toBe('held')
        expect(started.holdUntil).toBe(at(4 * DAY_MS).toISOString())
        expect(started.nextRunAt).toBe(started.holdUntil)
        expect((await auditRows(request.id)).map((row) => [row.action, row.actor_user_id, row.org_id])).toEqual([
            ['personal-data.erasure-requested', request.pseudonym, orgs['annex']],
            ['personal-data.erasure-approved', 'fixture-steward', orgs['annex']],
            ['personal-data.erasure-held', 'fixture-steward', orgs['annex']],
        ])
        expect((await heldNotices(request.id)).map((row) => row.recipient_user_id).sort()).toEqual([
            'fixture-desk',
            'fixture-hand',
            'fixture-lead',
        ])
        // Started: another operator's start converges on it and changes nothing.
        const again = await operatorRequest(person, undefined, undefined, at(2 * DAY_MS))
        expect(again.request).toEqual(started)
        expect(await heldNotices(request.id)).toHaveLength(3)
    })

    it('pauses with a reason code, and resumes where it was: held with its hold kept, or requested', async () => {
        const { request } = await operatorRequest(person)
        await expect(
            pauseRequest(deps(), { ...input(request.id), by: 'operator', reason: 'Hand over!' }),
        ).rejects.toThrow(ForbiddenError)
        const paused = await pauseRequest(deps(), {
            ...input(request.id, { userId: 'fixture-lead' }),
            by: 'team-admin',
            orgId: orgs['depot']!,
            reason: 'handover',
        })
        expect(paused.state).toBe('paused')
        expect(paused.pauseReason).toBe('handover')
        await expect(pauseRequest(deps(), { ...input(request.id), by: 'operator', reason: 'again' })).rejects.toThrow(
            PreconditionFailedError,
        )
        // A paused request is not run, even past its hold.
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(), at(5 * DAY_MS))).outcome).toBe('skipped')
        const resumed = await resumeRequest(deps(), { ...input(request.id), now: T0 })
        expect(resumed.state).toBe('held')
        expect(resumed.holdUntil).toBe(request.holdUntil)
        expect(resumed.nextRunAt).toBe(request.holdUntil)
        expect(resumed.pauseReason).toBeNull()
        await expect(resumeRequest(deps(), input(request.id))).rejects.toThrow(PreconditionFailedError)
        const rows = await auditRows(request.id)
        expect(rows.slice(2).map((row) => [row.action, row.actor_user_id, row.detail])).toEqual([
            ['personal-data.erasure-paused', 'fixture-lead', { reason: 'handover' }],
            ['personal-data.erasure-resumed', 'fixture-steward', { to: 'held' }],
        ])

        const other = await newPerson()
        const waiting = (
            await requestErasure(deps(), {
                tenantId: harbor,
                orgId: orgs['depot']!,
                actor: { userId: other },
                by: 'self',
                subjectUserId: other,
                now: T0,
            })
        ).request
        await pauseRequest(deps(), { ...input(waiting.id), by: 'operator', reason: 'check' })
        expect((await resumeRequest(deps(), input(waiting.id))).state).toBe('requested')

        // Resumed past its hold's end: due from the resume, not counted as waiting since the hold ended (#485).
        await pauseRequest(deps(), { ...input(request.id), by: 'operator', reason: 'again' })
        const late = at(30 * DAY_MS)
        const resumedLate = await resumeRequest(deps(), { ...input(request.id), now: late })
        expect(resumedLate).toMatchObject({
            state: 'held',
            holdUntil: request.holdUntil,
            nextRunAt: late.toISOString(),
        })
    })

    it('a team admin pauses only a held erasure of a member of their team, as that team; an operator any requested or held one', async () => {
        const other = await newPerson()
        const self = (
            await requestErasure(deps(), {
                tenantId: harbor,
                orgId: orgs['depot']!,
                actor: { userId: other },
                by: 'self',
                subjectUserId: other,
                now: T0,
            })
        ).request
        const asAdmin = (requestId: string, orgId: string) =>
            pauseRequest(deps(), {
                ...input(requestId, { userId: 'fixture-lead' }),
                by: 'team-admin',
                orgId,
                reason: 'handover',
            })
        // Requested: not the team admin's to pause, the operators' only.
        await expect(asAdmin(self.id, orgs['depot']!)).rejects.toThrow(ForbiddenError)
        const { request } = await operatorRequest(person)
        // annex does not have the person; steward is not a team of theirs; an org of another tenant is not the tenant's.
        await expect(asAdmin(request.id, orgs['annex']!)).rejects.toThrow(ForbiddenError)
        await expect(asAdmin(request.id, orgs['steward']!)).rejects.toThrow(ForbiddenError)
        const wharf = await db
            .selectFrom('organizations')
            .select('id')
            .where('slug', '=', 'wharf')
            .executeTakeFirstOrThrow()
        await expect(asAdmin(request.id, wharf.id)).rejects.toThrow(ForbiddenError)
        // A member who left the team is no longer one of its members.
        auth.roster['depot'] = auth.roster['depot']!.map((m) => (m.id === person ? { ...m, status: 'invited' } : m))
        await expect(asAdmin(request.id, orgs['depot']!)).rejects.toThrow(ForbiddenError)
        auth.roster['depot'] = auth.roster['depot']!.map((m) => (m.id === person ? { ...m, status: 'active' } : m))
        expect((await reread(request.id)).state).toBe('held')
        expect((await asAdmin(request.id, orgs['depot']!)).state).toBe('paused')
        // The operators pause a requested one.
        const paused = await pauseRequest(deps(), { ...input(self.id), by: 'operator', reason: 'check' })
        expect(paused.state).toBe('paused')
    })

    it('nobody pauses an erasure of themselves: not as a team admin, not as an operator', async () => {
        auth.roster['depot'] = auth.roster['depot']!.map((m) => (m.id === person ? { ...m, role: 'admin' } : m))
        const { request } = await operatorRequest(person)
        const asSelf = { userId: person, credential: { kind: 'session' as const, id: null } }
        await expect(
            pauseRequest(deps(), {
                ...input(request.id, asSelf),
                by: 'team-admin',
                orgId: orgs['depot']!,
                reason: 'mine',
            }),
        ).rejects.toThrow(ForbiddenError)
        await expect(
            pauseRequest(deps(), { ...input(request.id, asSelf), by: 'operator', reason: 'mine' }),
        ).rejects.toThrow(ForbiddenError)
        expect((await reread(request.id)).state).toBe('held')
        // Another admin of the team still may.
        const paused = await pauseRequest(deps(), {
            ...input(request.id, { userId: 'fixture-lead' }),
            by: 'team-admin',
            orgId: orgs['depot']!,
            reason: 'handover',
        })
        expect(paused.state).toBe('paused')
    })

    it('cancels before it runs, as the person (their pseudonym) or an operator; never while running or settling', async () => {
        const request = await selfRequest()
        const cancelled = await cancelRequest(deps(), input(request.id, { userId: person }))
        expect(cancelled.state).toBe('cancelled')
        expect(cancelled.unlinked).toBeNull()
        const rows = await auditRows(request.id)
        expect(rows.at(-1)).toMatchObject({
            action: 'personal-data.erasure-cancelled',
            actor_user_id: request.pseudonym,
        })
        await expect(cancelRequest(deps(), input(request.id))).rejects.toThrow(PreconditionFailedError)

        const other = await newPerson()
        const zero = withPolicy({ holdDays: 0 })
        const { request: running } = await operatorRequest(other, zero)
        auth.failures.removeFromOrgs = 1
        expect((await runPersonalDataRequest(port, harbor, running.id, deps(zero), T0)).outcome).toBe('failed')
        expect((await reread(running.id)).state).toBe('running')
        await expect(cancelRequest(deps(), input(running.id))).rejects.toThrow(PreconditionFailedError)
        expect((await runPersonalDataRequest(port, harbor, running.id, deps(zero), at(DAY_MS))).outcome).toBe(
            'settling',
        )
        await expect(cancelRequest(deps(), input(running.id))).rejects.toThrow(PreconditionFailedError)
        await expect(pauseRequest(deps(), { ...input(running.id), by: 'operator', reason: 'late' })).rejects.toThrow(
            PreconditionFailedError,
        )
    })

    it('cancels only from the states a caller names: a request moved on meanwhile is a lost race, not cancelled', async () => {
        const request = await selfRequest()
        await pauseRequest(deps(), { ...input(request.id), by: 'operator', reason: 'dispute' })
        // The caller judged it `held`; an operator paused it before the move.
        await expect(
            cancelRequest(deps(), { ...input(request.id, { userId: person }), from: ['requested', 'held'] }),
        ).rejects.toThrow(PreconditionFailedError)
        expect((await reread(request.id)).state).toBe('paused')
        // Named states the request is in cancel it; a state nothing can be cancelled from names no state at all.
        expect((await cancelRequest(deps(), { ...input(request.id), from: ['paused'] })).state).toBe('cancelled')
        const again = await selfRequest()
        await expect(cancelRequest(deps(), { ...input(again.id), from: ['running'] })).rejects.toThrow(
            PreconditionFailedError,
        )
    })
})

describe('runPersonalDataRequest', () => {
    const zero = withPolicy({ holdDays: 0 })
    const dockets = (userId: string) =>
        db.selectFrom('dockets').select('created_by_user_id').where('created_by_user_id', '=', userId).execute()
    const theirNotifications = (userId: string) =>
        db.selectFrom('notifications').select('id').where('recipient_user_id', '=', userId).execute()

    it('does nothing before the hold is over', async () => {
        const { request } = await operatorRequest(person)
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(), at(DAY_MS))).toEqual({
            outcome: 'skipped',
            state: 'held',
        })
        expect(auth.calls.filter((call) => call !== 'find')).toEqual([])
    })

    it('with a hold of 0, runs at once: the first pass, then 15 minutes later the settle pass, then done', async () => {
        const hookCalls: string[] = []
        const inventory = withPolicy(
            { holdDays: 0 },
            {
                erase: async ({ subject }) => {
                    hookCalls.push(subject.userId)
                    return 'done'
                },
            },
        )
        // deleteAccount comes last: by then the inventory's rows and the framework's are already erased.
        auth.onDelete.push(async (userId) => {
            expect(await dockets(userId)).toEqual([])
            expect(await theirNotifications(userId)).toEqual([])
        })
        const { request } = await operatorRequest(person, inventory)
        expect(request.state).toBe('held')

        expect(await runPersonalDataRequest(port, harbor, request.id, deps(inventory), T0)).toEqual({
            outcome: 'settling',
        })
        const settling = await reread(request.id)
        expect(settling.state).toBe('settling')
        expect(settling.nextRunAt).toBe(at(PERSONAL_DATA_SETTLE_MS).toISOString())
        const firstPass = auth.calls.filter((call) => call !== 'find')
        // Off the teams the person is in (depot), and every invitation to them revoked, an address and a team per call.
        const revoked = (email: string) => ['annex', 'depot', 'steward'].map((team) => `revoke:${email}@${team}`)
        expect(firstPass).toEqual(['member-orgs', 'remove:depot', ...revoked(`p${counter}@example.test`), 'delete'])
        // Not due yet: nothing runs.
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(inventory), at(60_000))).outcome).toBe(
            'skipped',
        )

        expect(
            await runPersonalDataRequest(port, harbor, request.id, deps(inventory), at(PERSONAL_DATA_SETTLE_MS)),
        ).toEqual({ outcome: 'done' })
        // Steps 2 to 5 again, and the account is deleted once, on the first pass.
        expect(auth.calls.filter((call) => call !== 'find')).toEqual([
            ...firstPass,
            'member-orgs',
            'remove:depot',
            ...revoked(`p${counter}@example.test`),
        ])
        expect(hookCalls).toEqual([person, person])
        const done = await reread(request.id)
        expect(done).toMatchObject({ state: 'done', subjectUserId: null, subjectEmails: null, unlinked: null })
        expect(done.pseudonym).toBe(request.pseudonym)
        const [docket] = await db
            .selectFrom('dockets')
            .select('created_by_user_id')
            .where('created_by_user_id', '=', request.unlinked!)
            .execute()
        expect(docket).toBeDefined()
        // Recorded as the operator who started it, in the org it was opened from.
        expect((await auditRows(request.id)).map((row) => [row.action, row.actor_user_id, row.org_id])).toEqual([
            ['personal-data.erasure-requested', 'fixture-steward', orgs['steward']],
            ['personal-data.erasure-held', 'fixture-steward', orgs['steward']],
            ['personal-data.erased', 'fixture-steward', orgs['steward']],
        ])
        // A done request does not run again.
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(inventory), at(DAY_MS))).outcome).toBe(
            'skipped',
        )
    })

    it("records the tick's events of a request the person started as their pseudonym", async () => {
        const inventory = withPolicy({ selfErase: 'immediate', holdDays: 0 })
        const { request } = await requestErasure(deps(inventory), {
            tenantId: harbor,
            orgId: orgs['annex']!,
            actor: { userId: person },
            by: 'self',
            subjectUserId: person,
            now: T0,
        })
        await runPersonalDataRequest(port, harbor, request.id, deps(inventory), T0)
        await runPersonalDataRequest(port, harbor, request.id, deps(inventory), at(PERSONAL_DATA_SETTLE_MS))
        const done = await reread(request.id)
        expect(done.state).toBe('done')
        expect(done.requestedBy).toBe(request.pseudonym)
        expect((await auditRows(request.id)).map((row) => [row.action, row.actor_user_id, row.org_id])).toEqual([
            ['personal-data.erasure-requested', request.pseudonym, orgs['annex']],
            ['personal-data.erasure-held', request.pseudonym, orgs['annex']],
            ['personal-data.erased', request.pseudonym, orgs['annex']],
        ])
    })

    it.each(['deleted', 'kept', 'absent'] as const)(
        'records in the -erased event what became of the account: %s',
        async (answer) => {
            auth.deletions.splice(0, auth.deletions.length, answer)
            const { request } = await operatorRequest(person, zero)
            expect((await runPersonalDataRequest(port, harbor, request.id, deps(zero), T0)).outcome).toBe('settling')
            expect((await reread(request.id)).accountOutcome).toBe(answer)
            const settle = at(PERSONAL_DATA_SETTLE_MS)
            expect((await runPersonalDataRequest(port, harbor, request.id, deps(zero), settle)).outcome).toBe('done')
            const erased = (await auditRows(request.id)).filter((row) => row.action === 'personal-data.erased')
            expect(erased.map((row) => row.detail)).toEqual([{ account: answer }])
        },
    )

    it('records the account as unknown when deleteAccount failed on the way back and the retry finds it absent', async () => {
        const { request } = await operatorRequest(person, zero)
        // The provider deleted the account, and the call then failed on the way back (a timeout, a cut connection).
        let first = true
        auth.auth.deleteAccount = async () => {
            if (first) {
                first = false
                throw new Error('socket hang up')
            }
            return 'absent' as const
        }
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(zero), T0)).toEqual({
            outcome: 'failed',
            state: 'running',
            code: 'step-6.account',
        })
        expect((await reread(request.id)).accountOutcome).toBe('unknown')
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(zero), at(60_000))).outcome).toBe(
            'settling',
        )
        expect((await reread(request.id)).accountOutcome).toBe('unknown')
        const settle = at(60_000 + PERSONAL_DATA_SETTLE_MS)
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(zero), settle)).outcome).toBe('done')
        const erased = (await auditRows(request.id)).filter((row) => row.action === 'personal-data.erased')
        expect(erased.map((row) => row.detail)).toEqual([{ account: 'unknown' }])
    })

    it('records the account as unknown when a run is cut off in deleteAccount and the next run finds it absent', async () => {
        const { request } = await operatorRequest(person, zero)
        // The first run is cut off (the server's limit) while deleteAccount deletes: it answers only after the next run.
        let calls = 0
        let answer: () => void = () => undefined
        auth.auth.deleteAccount = async () => {
            calls += 1
            if (calls === 1) {
                await new Promise<void>((resolve) => {
                    answer = resolve
                })
                return 'deleted' as const
            }
            return 'absent' as const
        }
        const cut = runPersonalDataRequest(port, harbor, request.id, deps(zero), T0)
        await vi.waitFor(() => expect(calls).toBe(1))
        expect((await reread(request.id)).accountOutcome).toBe('unknown')
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(zero), at(60_000))).outcome).toBe(
            'settling',
        )
        answer()
        // Its lease taken over, the cut-off run writes nothing.
        expect(await cut).toEqual({ outcome: 'skipped', state: 'running' })
        const settle = at(60_000 + PERSONAL_DATA_SETTLE_MS)
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(zero), settle)).outcome).toBe('done')
        expect((await reread(request.id)).accountOutcome).toBe('unknown')
        const erased = (await auditRows(request.id)).filter((row) => row.action === 'personal-data.erased')
        expect(erased.map((row) => row.detail)).toEqual([{ account: 'unknown' }])
    })

    it('tells the hooks which pass they run in', async () => {
        const seen: string[] = []
        const inventory = withPolicy(
            { holdDays: 0 },
            {
                precheck: async ({ pass }) => {
                    seen.push(`precheck:${pass}`)
                    return { ok: true }
                },
                erase: async ({ pass }) => {
                    seen.push(`erase:${pass}`)
                    return 'done'
                },
            },
        )
        const { request } = await operatorRequest(person, inventory)
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(inventory), T0)).outcome).toBe('settling')
        expect(
            (await runPersonalDataRequest(port, harbor, request.id, deps(inventory), at(PERSONAL_DATA_SETTLE_MS)))
                .outcome,
        ).toBe('done')
        expect(seen).toEqual(['precheck:first', 'erase:first', 'erase:settle'])
    })

    it('refuses a run whose caller leaves out storage, before anything is erased', async () => {
        const { request } = await operatorRequest(person, zero)
        const { auth: provider, inventory, notify } = deps(zero)
        // @ts-expect-error `storage` is required: null says the app declared storage `none`.
        const forgot: PersonalDataRunDeps = { auth: provider, inventory, notify }
        expect(await runPersonalDataRequest(port, harbor, request.id, forgot, T0)).toMatchObject({
            outcome: 'failed',
            code: 'storage',
        })
        expect(await dockets(person)).toHaveLength(1)
        expect(auth.calls.filter((call) => call !== 'find')).toEqual([])
    })

    it('blocks while the precheck says not yet, retries after the backoff, and goes on once it passes', async () => {
        let verdict: { ok: true } | { ok: false; reason: string } = { ok: false, reason: 'owns-live-content' }
        const inventory = withPolicy({ holdDays: 0 }, { precheck: async () => verdict })
        const { request } = await operatorRequest(person, inventory)
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(inventory), T0)).toEqual({
            outcome: 'blocked',
            reason: 'owns-live-content',
        })
        const blocked = await reread(request.id)
        expect(blocked).toMatchObject({
            state: 'blocked',
            lastError: 'owns-live-content',
            attempts: 1,
            nextRunAt: at(60_000).toISOString(),
        })
        // Nothing erased: the precheck runs first.
        expect(await dockets(person)).toHaveLength(1)
        expect(auth.calls.filter((call) => call !== 'find')).toEqual([])
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(inventory), at(30_000))).outcome).toBe(
            'skipped',
        )
        // Still blocked, a longer backoff; a reason that is not a code is recorded as `precheck.not-yet`.
        verdict = { ok: false, reason: 'Owns live content!' }
        await runPersonalDataRequest(port, harbor, request.id, deps(inventory), at(60_000))
        expect(await reread(request.id)).toMatchObject({
            state: 'blocked',
            lastError: 'precheck.not-yet',
            attempts: 2,
            nextRunAt: at(60_000 + 5 * 60_000).toISOString(),
        })
        verdict = { ok: true }
        expect(
            (await runPersonalDataRequest(port, harbor, request.id, deps(inventory), at(60_000 + 5 * 60_000))).outcome,
        ).toBe('settling')
        expect(await reread(request.id)).toMatchObject({ state: 'settling', lastError: null })
        // An operator may cancel a blocked request; this one has moved on.
        await expect(
            cancelRequest(deps(), { tenantId: harbor, requestId: request.id, actor: OPERATOR }),
        ).rejects.toThrow(PreconditionFailedError)
    })

    it('an operator can cancel a blocked request', async () => {
        const inventory = withPolicy(
            { holdDays: 0 },
            { precheck: async () => ({ ok: false as const, reason: 'not-yet' }) },
        )
        const { request } = await operatorRequest(person, inventory)
        await runPersonalDataRequest(port, harbor, request.id, deps(inventory), T0)
        const cancelled = await cancelRequest(deps(), { tenantId: harbor, requestId: request.id, actor: OPERATOR })
        expect(cancelled.state).toBe('cancelled')
    })

    it("hands the app's precheck and erase hooks its server-only seam's appContext as context.app (#885)", async () => {
        const seen: unknown[] = []
        const inventory = withPolicy(
            { holdDays: 0 },
            {
                precheck: async ({ app }) => {
                    seen.push(app)
                    return { ok: true as const }
                },
                erase: async ({ app }) => {
                    seen.push(app)
                    return 'done' as const
                },
            },
        )
        const { request } = await operatorRequest(person, inventory)
        await runPersonalDataRequest(port, harbor, request.id, deps(inventory), T0)
        const { appContext } = await import('@sssb/app-config/server')
        expect(seen.length).toBeGreaterThanOrEqual(2)
        expect(seen.every((app) => app === appContext)).toBe(true)
    })

    it('asks for the app context only for an inventory with a hook, and hands on what a test passes', async () => {
        const passed = { docketClerk: { stamp: (id: string) => `passed:${id}` } }
        const asked = vi.fn(async () => passed as never)
        // The fixture's inventory has hooks; this one has none.
        const hookless: AppPersonalData = {
            policy: zero.policy,
            tables: zero.tables,
            noPersonalData: zero.noPersonalData,
            covers: zero.covers,
        }
        const { request } = await operatorRequest(person, hookless)
        await runPersonalDataRequest(port, harbor, request.id, { ...deps(hookless), appContext: asked }, T0)
        expect(asked).not.toHaveBeenCalled()

        const seen: unknown[] = []
        const hooked = withPolicy(
            { holdDays: 0 },
            {
                erase: async ({ app }) => {
                    seen.push(app)
                    return 'done' as const
                },
            },
        )
        const other = await operatorRequest(await newPerson(), hooked)
        await runPersonalDataRequest(port, harbor, other.request.id, { ...deps(hooked), appContext: asked }, T0)
        expect(asked).toHaveBeenCalled()
        expect(seen).toEqual([passed])
    })

    it("leaves the request running, backed off, while the app's erase hook answers pending", async () => {
        let answer: 'pending' | 'done' = 'pending'
        const inventory = withPolicy({ holdDays: 0 }, { erase: async () => answer })
        const { request } = await operatorRequest(person, inventory)
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(inventory), T0)).toEqual({
            outcome: 'pending',
            state: 'running',
        })
        expect(await reread(request.id)).toMatchObject({
            state: 'running',
            attempts: 1,
            lastError: 'step-4.pending',
            nextRunAt: at(60_000).toISOString(),
        })
        expect(auth.calls).not.toContain('delete')
        answer = 'done'
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(inventory), at(60_000))).outcome).toBe(
            'settling',
        )
        expect(auth.calls.filter((call) => call === 'delete')).toHaveLength(1)
    })

    it('fails the step, code only, and runs no hook, where the app context cannot be had (#885)', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        const erase = vi.fn(async () => 'done' as const)
        const hooked = withPolicy({ holdDays: 0 }, { erase })
        const { request } = await operatorRequest(person, hooked)
        const failing = async () => {
            throw new Error('the seam failed to load: /srv/app/src/adapters/real/index.ts')
        }
        expect(
            await runPersonalDataRequest(port, harbor, request.id, { ...deps(hooked), appContext: failing }, T0),
        ).toMatchObject({ outcome: 'failed', code: 'app-context' })
        expect(erase).not.toHaveBeenCalled()
        expect(await reread(request.id)).toMatchObject({ attempts: 1, lastError: 'app-context' })
    })

    it("records a failing step's code, never its message, backs off, and succeeds on the retry", async () => {
        const { request } = await operatorRequest(person, zero)
        auth.failures.removeFromOrgs = 2
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(zero), T0)).toEqual({
            outcome: 'failed',
            state: 'running',
            code: 'step-3.auth',
        })
        expect(await reread(request.id)).toMatchObject({
            state: 'running',
            attempts: 1,
            lastError: 'step-3.auth',
            nextRunAt: at(60_000).toISOString(),
        })
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(zero), at(59_000))).outcome).toBe('skipped')
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(zero), at(60_000))).outcome).toBe('failed')
        expect(await reread(request.id)).toMatchObject({
            attempts: 2,
            nextRunAt: at(60_000 + 5 * 60_000).toISOString(),
        })
        expect(
            (await runPersonalDataRequest(port, harbor, request.id, deps(zero), at(60_000 + 5 * 60_000))).outcome,
        ).toBe('settling')
        expect(await reread(request.id)).toMatchObject({ state: 'settling', lastError: null, attempts: 2 })
        expect(auth.calls.filter((call) => call === 'delete')).toHaveLength(1)
    })

    it('a run that fails in the settle pass stays settling, and runs the settle pass again', async () => {
        const { request } = await operatorRequest(person, zero)
        await runPersonalDataRequest(port, harbor, request.id, deps(zero), T0)
        auth.failures.removeFromOrgs = 1
        const settleAt = at(PERSONAL_DATA_SETTLE_MS)
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(zero), settleAt)).outcome).toBe('failed')
        expect(await reread(request.id)).toMatchObject({ state: 'settling', lastError: 'step-3.auth', attempts: 1 })
        expect(
            (await runPersonalDataRequest(port, harbor, request.id, deps(zero), at(PERSONAL_DATA_SETTLE_MS + 60_000)))
                .outcome,
        ).toBe('done')
        expect(auth.calls.filter((call) => call === 'delete')).toHaveLength(1)
    })

    it('two runs at once: only one claims the request', async () => {
        const { request } = await operatorRequest(person, zero)
        const outcomes = await Promise.all([
            runPersonalDataRequest(port, harbor, request.id, deps(zero), T0),
            runPersonalDataRequest(port, harbor, request.id, deps(zero), T0),
        ])
        expect(outcomes.map((o) => o.outcome).sort()).toEqual(['settling', 'skipped'])
        expect(auth.calls.filter((call) => call === 'delete')).toHaveLength(1)
    })

    it('counts its claim as an attempt, so a run the server cuts off shows and backs off, and gives it back once it ends well', async () => {
        let release!: () => void
        const gate = new Promise<void>((resolve) => (release = resolve))
        let entered!: () => void
        const inHook = new Promise<void>((resolve) => (entered = resolve))
        const inventory = withPolicy(
            { holdDays: 0 },
            {
                erase: async () => {
                    entered()
                    await gate
                    return 'done' as const
                },
            },
        )
        const { request } = await operatorRequest(person, inventory)
        const running = runPersonalDataRequest(port, harbor, request.id, deps(inventory), T0)
        await inHook
        // Mid-run, as a run the server's limit kills leaves it: one attempt, its next run at the first backoff.
        expect(await reread(request.id)).toMatchObject({
            state: 'running',
            attempts: 1,
            nextRunAt: at(60_000).toISOString(),
        })
        release()
        expect((await running).outcome).toBe('settling')
        expect(await reread(request.id)).toMatchObject({ state: 'settling', attempts: 0 })
    })

    it('holds its claim the longer a longer server limit lets it run, so an overlapping tick does not claim it too (#951)', async () => {
        let release!: () => void
        const gate = new Promise<void>((resolve) => (release = resolve))
        let entered!: () => void
        const inHook = new Promise<void>((resolve) => (entered = resolve))
        const inventory = withPolicy(
            { holdDays: 0 },
            {
                erase: async () => {
                    entered()
                    await gate
                    return 'done' as const
                },
            },
        )
        const { request } = await operatorRequest(person, inventory)
        // A 180-second server: the tick passes 150 seconds more than the first backoff.
        const running = runPersonalDataRequest(
            port,
            harbor,
            request.id,
            { ...deps(inventory), leaseExtraMs: 150_000 },
            T0,
        )
        await inHook
        expect(await reread(request.id)).toMatchObject({
            state: 'running',
            attempts: 1,
            nextRunAt: at(60_000 + 150_000).toISOString(),
        })
        // A tick that comes after the first backoff, while the run may still be going, finds nothing to claim.
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(inventory), at(90_000))).outcome).toBe(
            'skipped',
        )
        release()
        expect((await running).outcome).toBe('settling')
        expect(await reread(request.id)).toMatchObject({ state: 'settling', attempts: 0 })
    })

    it('takes the announce grace past a longer server limit, a minute at 30 seconds (#951)', async () => {
        const { announceGraceMs } = await import('./personal-data')
        expect(announceGraceMs(30_000)).toBe(PERSONAL_DATA_ANNOUNCE_GRACE_MS)
        expect(announceGraceMs(120_000)).toBe(150_000)
        expect(announceGraceMs(180_000)).toBe(210_000)
    })

    it('releases a run past its deadline before it reads the person, spending no attempt, and the next run finishes it', async () => {
        const { request } = await operatorRequest(person, zero)
        auth.calls.length = 0
        expect(
            await runPersonalDataRequest(
                port,
                harbor,
                request.id,
                { ...deps(zero), eraseDeadline: Date.now() - 1 },
                T0,
            ),
        ).toEqual({ outcome: 'skipped', state: 'held', reason: 'erase.deadline' })
        expect(await reread(request.id)).toMatchObject({
            state: 'held',
            attempts: 0,
            lastError: 'erase.deadline',
            nextRunAt: T0.toISOString(),
        })
        // Released before the person's addresses are read: the provider not asked anything, nothing erased.
        expect(auth.calls).toEqual([])
        expect(await dockets(person)).toHaveLength(1)
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(zero), T0)).outcome).toBe('settling')
        expect(await reread(request.id)).toMatchObject({ state: 'settling', attempts: 0, lastError: null })
    })

    it('releases a run past its deadline while it reads the person’s addresses, starting no lookup after it', async () => {
        const stored = [`p${counter}@example.test`, 'two@example.test', 'three@example.test']
        auth.accounts.set(person, { id: person, name: null, emails: stored })
        const { request } = await operatorRequest(person, zero)
        const find = auth.auth.findAccount.bind(auth.auth)
        const deadline = Date.now() + 50
        let late = 0
        auth.auth.findAccount = async (tenantSlug, lookup) => {
            if (Date.now() >= deadline) late += 1
            await new Promise((resolve) => setTimeout(resolve, 200))
            return find(tenantSlug, lookup)
        }
        const outcome = await runPersonalDataRequest(
            port,
            harbor,
            request.id,
            { ...deps(zero), eraseDeadline: deadline },
            T0,
        )
        expect(outcome).toEqual({ outcome: 'skipped', state: 'held', reason: 'erase.deadline' })
        expect(late).toBe(0)
        expect(await reread(request.id)).toMatchObject({
            subjectEmails: stored,
            attempts: 0,
            lastError: 'erase.deadline',
        })
        auth.auth.findAccount = find
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(zero), T0)).outcome).toBe('settling')
    })

    it('counts a second release in a row as a failure: the attempt kept, backed off, as erase.deadline.kept', async () => {
        const { request } = await operatorRequest(person, zero)
        const late = { ...deps(zero), eraseDeadline: Date.now() - 1 }
        expect(await runPersonalDataRequest(port, harbor, request.id, late, T0)).toMatchObject({
            reason: 'erase.deadline',
        })
        expect(await reread(request.id)).toMatchObject({ attempts: 0, nextRunAt: T0.toISOString() })
        expect(await runPersonalDataRequest(port, harbor, request.id, late, T0)).toMatchObject({
            reason: 'erase.deadline',
        })
        expect(await reread(request.id)).toMatchObject({
            attempts: 1,
            lastError: 'erase.deadline.kept',
            nextRunAt: at(60_000).toISOString(),
        })
        expect(await runPersonalDataRequest(port, harbor, request.id, late, T0)).toEqual({
            outcome: 'skipped',
            state: 'held',
        })
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(zero), at(60_000))).outcome).toBe(
            'settling',
        )
        expect(await reread(request.id)).toMatchObject({ state: 'settling', lastError: null })
    })

    it('releases a run whose provider is slower than its deadline in step 3, starting no further call', async () => {
        const { request } = await operatorRequest(person, zero)
        auth.step3.delayMs = 150
        const outcome = await runPersonalDataRequest(
            port,
            harbor,
            request.id,
            { ...deps(zero), eraseDeadline: Date.now() + 50 },
            T0,
        )
        expect(outcome).toEqual({ outcome: 'skipped', state: 'running', reason: 'erase.deadline' })
        // The call in flight at the deadline ran on; none started after it, and nothing of step 4 on ran.
        expect(auth.calls.filter((call) => call !== 'find')).toEqual(['member-orgs'])
        expect(await dockets(person)).toHaveLength(1)
        expect(await reread(request.id)).toMatchObject({ attempts: 0, lastError: 'erase.deadline' })
        auth.step3.delayMs = 0
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(zero), T0)).outcome).toBe('settling')
    })

    it('starts no team’s revocation past its deadline, however many teams the tenant has (one team per call)', async () => {
        const extra = Array.from({ length: 40 }, (_, i) => `fixture-many-${i}`)
        const added = await db
            .insertInto('organizations')
            .values(extra.map((slug) => ({ tenant_id: harbor, slug, name: slug })))
            .returning('id')
            .execute()
        try {
            const { request } = await operatorRequest(person, zero)
            const deadline = Date.now() + 100
            const late: string[] = []
            // As the Clerk adapter does: each team of the call listed in turn, each listing 20 ms.
            auth.auth.revokeInvites = async (_email: string, orgSlugs: readonly string[]) => {
                for (const slug of orgSlugs) {
                    if (Date.now() >= deadline) late.push(slug)
                    await new Promise((resolve) => setTimeout(resolve, 20))
                }
                return 0
            }
            const outcome = await runPersonalDataRequest(
                port,
                harbor,
                request.id,
                { ...deps(zero), eraseDeadline: deadline },
                T0,
            )
            expect(outcome).toEqual({ outcome: 'skipped', state: 'running', reason: 'erase.deadline' })
            expect(late).toEqual([])
            expect(auth.calls).not.toContain('delete')
        } finally {
            await db
                .deleteFrom('organizations')
                .where(
                    'id',
                    'in',
                    added.map((row) => row.id),
                )
                .execute()
        }
    })

    it('resumes step 3 where a run released at its deadline stopped, and the settle pass repeats it in full (R3-B)', async () => {
        const extra = Array.from({ length: 43 }, (_, i) => `fixture-many-${i}`)
        const added = await db
            .insertInto('organizations')
            .values(extra.map((slug) => ({ tenant_id: harbor, slug, name: slug })))
            .returning('id')
            .execute()
        try {
            const { request } = await operatorRequest(person, zero)
            const email = `p${counter}@example.test`
            const teams = ['annex', 'depot', ...extra, 'steward']
            const revoked = () => auth.calls.filter((call) => call.startsWith('revoke:'))
            // The run's deadline is read from `Date.now()`, so the test moves that clock itself: each of step 3's calls
            // adds 20 ms to it as it starts, and a run has 100 ms. Real time never reaches it, however loaded the machine
            // (safeinsights/sssb#547).
            let clock = Date.now()
            const stub = vi.spyOn(Date, 'now').mockImplementation(() => clock)
            auth.step3.onCall = () => {
                clock += 20
            }
            let when = T0
            const perRun: number[] = []
            for (let run = 0; run < 24; run += 1) {
                const before = revoked().length
                const outcome = await runPersonalDataRequest(
                    port,
                    harbor,
                    request.id,
                    { ...deps(zero), eraseDeadline: clock + 100 },
                    when,
                )
                perRun.push(revoked().length - before)
                if (outcome.outcome === 'settling') break
                expect(outcome).toEqual({ outcome: 'skipped', state: 'running', reason: 'erase.deadline' })
                const row = await reread(request.id)
                // A release that made progress gives its attempt back and is due at once, however many came before.
                expect(row).toMatchObject({ attempts: 0, nextRunAt: when.toISOString() })
                expect(row.step3Done?.length).toBe(revoked().length)
                when = new Date(when.getTime() + 1_000)
            }
            // Each run went on where the last stopped: every team asked once, by several runs, and then steps 4 to 6.
            expect(perRun.length).toBeGreaterThan(2)
            // Every run released mid-step made progress (the last may have found step 3 already finished).
            expect(perRun.slice(0, -1).every((count) => count > 0)).toBe(true)
            expect(revoked().sort()).toEqual(teams.map((team) => `revoke:${email}@${team}`).sort())
            expect(auth.calls).toContain('delete')
            expect(await dockets(person)).toHaveLength(0)
            expect(await reread(request.id)).toMatchObject({ state: 'settling', step3Done: null })
            // The settle pass asks every team again, and ends with nothing of step 3 kept on the row.
            auth.step3.onCall = null
            stub.mockRestore()
            const firstPass = revoked().length
            const settle = new Date(when.getTime() + PERSONAL_DATA_SETTLE_MS)
            expect((await runPersonalDataRequest(port, harbor, request.id, deps(zero), settle)).outcome).toBe('done')
            expect(revoked().slice(firstPass).sort()).toEqual(teams.map((team) => `revoke:${email}@${team}`).sort())
            expect(await reread(request.id)).toMatchObject({ state: 'done', step3Done: null })
        } finally {
            vi.mocked(Date.now).mockRestore?.()
            await db
                .deleteFrom('organizations')
                .where(
                    'id',
                    'in',
                    added.map((row) => row.id),
                )
                .execute()
        }
    })

    it('asks a team whose slug holds a space with its own slug and address, and skips it on a resume only once asked (S5)', async () => {
        const added = await db
            .insertInto('organizations')
            .values({ tenant_id: harbor, slug: 'two words', name: 'Two words' })
            .returning('id')
            .executeTakeFirstOrThrow()
        try {
            const { request } = await operatorRequest(person, zero)
            const email = `p${counter}@example.test`
            const revoked = () => auth.calls.filter((call) => call.startsWith('revoke:'))
            // The first run's call for annex fails; the other teams' calls, in flight beside it, finish.
            const revokeInvites = auth.auth.revokeInvites
            let failAnnex = true
            auth.auth.revokeInvites = async (address: string, orgSlugs: readonly string[]) => {
                const answer = revokeInvites(address, orgSlugs)
                if (failAnnex && orgSlugs.includes('annex')) {
                    failAnnex = false
                    throw new Error('provider 503')
                }
                return answer
            }
            expect((await runPersonalDataRequest(port, harbor, request.id, deps(zero), T0)).outcome).toBe('failed')
            expect(revoked().sort()).toEqual(
                ['annex', 'depot', 'steward', 'two words'].map((team) => `revoke:${email}@${team}`),
            )
            // Kept as `<team slug> <address>`, the slug's space and all.
            expect((await reread(request.id)).step3Done?.sort()).toEqual(
                ['depot', 'steward', 'two words'].map((team) => `${team} ${email}`),
            )
            const before = revoked().length
            expect((await runPersonalDataRequest(port, harbor, request.id, deps(zero), at(DAY_MS))).outcome).toBe(
                'settling',
            )
            expect(revoked().slice(before)).toEqual([`revoke:${email}@annex`])
        } finally {
            await db.deleteFrom('organizations').where('id', '=', added.id).execute()
        }
    })

    it('takes the person off only the teams they are in, and revokes invitations an address and a team per call, a few at a time', async () => {
        const extra = Array.from({ length: 6 }, (_, i) => `fixture-yard-${i}`)
        const added = await db
            .insertInto('organizations')
            .values(extra.map((slug) => ({ tenant_id: harbor, slug, name: slug })))
            .returning('id')
            .execute()
        try {
            const addresses = [
                `p${counter}@example.test`,
                ...Array.from({ length: 5 }, (_, i) => `alias-${i}@example.test`),
            ]
            auth.accounts.set(person, { id: person, name: null, emails: addresses })
            const { request } = await operatorRequest(person, zero)
            auth.step3.delayMs = 20
            expect((await runPersonalDataRequest(port, harbor, request.id, deps(zero), T0)).outcome).toBe('settling')
            const step3 = auth.calls.filter((call) => call.startsWith('remove:') || call.startsWith('revoke:'))
            expect(step3.filter((call) => call.startsWith('remove:'))).toEqual(['remove:depot'])
            // One call per address and team (the port's `revokeInvites` takes one address), every team of the tenant.
            const teams = ['annex', 'depot', ...extra, 'steward']
            const revocations = step3.filter((call) => call.startsWith('revoke:'))
            expect(revocations.sort()).toEqual(
                addresses.flatMap((email) => teams.map((team) => `revoke:${email}@${team}`)).sort(),
            )
            // Each in the request's tenant, so the configured port checks each team's binding there.
            expect(new Set(auth.revokedIn)).toEqual(new Set(['harbor']))
            expect(auth.step3.mostInFlight).toBe(4)
        } finally {
            await db
                .deleteFrom('organizations')
                .where(
                    'id',
                    'in',
                    added.map((row) => row.id),
                )
                .execute()
        }
    })

    it('erases an address the provider verified after the request opened', async () => {
        const { request } = await operatorRequest(person, zero)
        const late = 'late@example.test'
        auth.accounts.set(person, { id: person, name: null, emails: [`p${counter}@example.test`, late] })
        await db
            .insertInto('notifications')
            .values({
                tenant_id: harbor,
                org_id: orgs['depot']!,
                recipient_user_id: 'fixture-lead',
                kind: 'org.invited',
                payload: { email: late, role: 'member', orgName: 'depot' },
            })
            .execute()
        await runPersonalDataRequest(port, harbor, request.id, deps(zero), T0)
        expect((await reread(request.id)).subjectEmails).toEqual([`p${counter}@example.test`, late])
        for (const team of ['annex', 'depot', 'steward']) expect(auth.calls).toContain(`revoke:${late}@${team}`)
        const payloads = (
            await db
                .selectFrom('notifications')
                .select('payload')
                .where('recipient_user_id', '=', 'fixture-lead')
                .execute()
        ).map((row) => row.payload as { email?: string })
        expect(payloads.some((payload) => payload.email === late)).toBe(false)
    })

    it("drops the person's exports: cancels an open one, deletes a finished one's copy and expires it", async () => {
        const deleted: string[][] = []
        const listed: string[] = []
        const storage = {
            delete: async (keys: readonly string[]) => void deleted.push([...keys]),
            list: async (prefix: string) => {
                listed.push(prefix)
                return []
            },
        } as unknown as StoragePort
        const [open, finished] = await db
            .insertInto('personal_data_requests')
            .values([
                { tenant_id: harbor, kind: 'export', state: 'held', subject_user_id: person, requested_by: person },
                {
                    tenant_id: harbor,
                    kind: 'export',
                    state: 'done',
                    subject_user_id: person,
                    requested_by: person,
                    artifact_key: `exports/${person}.zip`,
                },
            ])
            .returning('id')
            .execute()
        const { request } = await operatorRequest(person, zero)
        await runPersonalDataRequest(port, harbor, request.id, deps(zero, storage), T0)
        expect(deleted).toEqual([[`exports/${person}.zip`]])
        // Every object under each export's own prefix is looked for too, and each prefix listed again after the delete.
        expect([...new Set(listed)].sort()).toEqual(
            [open!.id, finished!.id].map((id) => `personal-data/${harbor}/${id}/`).sort(),
        )
        expect(listed).toHaveLength(4)
        expect(await reread(open!.id)).toMatchObject({ state: 'cancelled' })
        // The key is the export's cleanup's to clear; step 5 forgot the person on both.
        expect(await reread(finished!.id)).toMatchObject({ state: 'expired', subjectUserId: null })
        expect(await reread(open!.id)).toMatchObject({ subjectUserId: null })
    })

    it('ignores an export request, and a request that does not exist', async () => {
        const [row] = await db
            .insertInto('personal_data_requests')
            .values({
                tenant_id: harbor,
                kind: 'export',
                state: 'running',
                subject_user_id: person,
                requested_by: person,
            })
            .returning('id')
            .execute()
        expect(await runPersonalDataRequest(port, harbor, row!.id, deps(), T0)).toEqual({
            outcome: 'skipped',
            state: 'running',
        })
        expect(await runPersonalDataRequest(port, harbor, '00000000-0000-4000-8000-000000000000', deps(), T0)).toEqual({
            outcome: 'skipped',
            state: null,
        })
    })
})

describe('an erasure that has started is finished', () => {
    const zero = withPolicy({ holdDays: 0 })
    const dockets = (userId: string) =>
        db.selectFrom('dockets').select('created_by_user_id').where('created_by_user_id', '=', userId).execute()

    it.each([
        ['a step that throws', () => new Error('outside tool down')],
        // A statement past its limit is recorded as the step's failure, and still stops the tick (#394).
        ['a statement past its limit', () => new DatabaseUnavailableError('timed-out', 'fixture: statement timed out')],
    ])(
        'tells the operators once when an erasure keeps failing (%s), never naming the person, and keeps retrying it (#379)',
        async (_how, failure) => {
            const inventory = withPolicy(
                { holdDays: 0 },
                {
                    erase: async () => {
                        throw failure()
                    },
                },
            )
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
            const { request } = await operatorRequest(person, inventory)
            const stuckNotices = async () =>
                (
                    await db
                        .selectFrom('notifications')
                        .select(['recipient_user_id', 'org_id', 'payload'])
                        .where('kind', '=', 'personal-data.erasure-stuck')
                        .execute()
                ).filter((row) => (row.payload as { requestId?: string }).requestId === request.id)
            const stuckEvents = () =>
                db
                    .selectFrom('audit_events')
                    .select(['detail', 'org_id'])
                    .where('action', '=', 'personal-data.erasure-stuck')
                    .where('subject_id', '=', request.id)
                    .execute()
            let when = T0
            // Five runs fail; the sixth tells the operators at its start, and fails too; the seventh tells nobody again.
            for (let attempt = 1; attempt <= ERASURE_STUCK_ATTEMPTS + 2; attempt++) {
                const ran = runPersonalDataRequest(port, harbor, request.id, deps(inventory), when)
                if (failure() instanceof DatabaseUnavailableError)
                    await expect(ran).rejects.toMatchObject({ reason: 'timed-out' })
                else expect(await ran).toMatchObject({ outcome: 'failed', code: 'step-4.hook' })
                const row = await reread(request.id)
                expect(row).toMatchObject({ state: 'running', attempts: attempt, lastError: 'step-4.hook' })
                const told = await stuckNotices()
                if (attempt <= ERASURE_STUCK_ATTEMPTS) expect(told, `attempt ${attempt}`).toEqual([])
                else {
                    // The steward org's active members with standing, once; the payload names the request and the step only.
                    expect(told.map((n) => n.recipient_user_id).sort(), `attempt ${attempt}`).toEqual([
                        'fixture-desk',
                        'fixture-steward',
                    ])
                    for (const notice of told) {
                        expect(notice.org_id).toBe(orgs['steward'])
                        expect(notice.payload).toEqual({
                            requestId: request.id,
                            code: 'step-4.hook',
                            attempts: ERASURE_STUCK_ATTEMPTS,
                        })
                    }
                    expect(await stuckEvents()).toEqual([
                        {
                            detail: { code: 'step-4.hook', attempts: ERASURE_STUCK_ATTEMPTS, told: 2 },
                            org_id: orgs['steward'],
                        },
                    ])
                }
                when = new Date(row.nextRunAt!)
            }
            // A warning on EVERY stuck run, not only the one that told the operators, so a log-based alarm sees it for as
            // long as it stays stuck (the release review of #379): runs six and seven here.
            const stuckWarnings = warn.mock.calls
                .map((call) => String(call[0]))
                .filter((line) => line.includes(request.id) && line.includes('It is still retried'))
            expect(stuckWarnings).toHaveLength(2)
            expect(stuckWarnings[0]).toContain("told 2 of the tenant's operators")
            expect(stuckWarnings[1]).toContain('it was reported on an earlier run')
            // An operator's alarm finds them by `@sssb/kit/core/log-terms`: a rewording that loses a term fails here.
            for (const line of stuckWarnings) expect(logLineMatches('erasureStuck', line), line).toBe(true)
        },
    )

    it('marks a stuck erasure reported only once it could tell, and says who was told and why not (#379)', async () => {
        const inventory = withPolicy(
            { holdDays: 0 },
            {
                erase: async () => {
                    throw new Error('outside tool down')
                },
            },
        )
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        const { request } = await operatorRequest(person, inventory)
        const stuckEvents = () =>
            db
                .selectFrom('audit_events')
                .select('detail')
                .where('action', '=', 'personal-data.erasure-stuck')
                .where('subject_id', '=', request.id)
                .execute()
        const linesOf = () => warn.mock.calls.map(([line]) => String(line)).filter((line) => line.includes(request.id))
        let when = T0
        for (let attempt = 1; attempt <= ERASURE_STUCK_ATTEMPTS; attempt++) {
            await runPersonalDataRequest(port, harbor, request.id, deps(inventory), when)
            when = new Date((await reread(request.id)).nextRunAt!)
        }
        // A caller that leaves `notify` out: nobody is told, so the request is not marked reported, and the run says why.
        const noNotify: Partial<PersonalDataDeps> = { ...deps(inventory) }
        delete noNotify.notify
        await runPersonalDataRequest(port, harbor, request.id, noNotify as PersonalDataDeps, when)
        expect(await stuckEvents()).toEqual([])
        expect(linesOf().some((line) => line.includes('`notify` is required'))).toBe(true)
        when = new Date((await reread(request.id)).nextRunAt!)
        // Notices off: marked reported, with nobody told, and the warning says so and why.
        await runPersonalDataRequest(port, harbor, request.id, { ...deps(inventory), notify: null }, when)
        expect(await stuckEvents()).toEqual([
            { detail: { code: 'step-4.hook', attempts: ERASURE_STUCK_ATTEMPTS + 1, told: 0 } },
        ])
        expect(linesOf().some((line) => line.includes('told nobody: notices are off (notify: null)'))).toBe(true)
    })

    // An operator whose notice could not be written: the report is not marked, and the next run tells only the operators
    // who do not hold it yet, never again one an earlier run reached (#568).
    it('a stuck report that reached some operators tells only the rest on the next run (#568)', async () => {
        const inventory = withPolicy(
            { holdDays: 0 },
            {
                erase: async () => {
                    throw new Error('outside tool down')
                },
            },
        )
        vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        const { request } = await operatorRequest(person, inventory)
        const told = async () =>
            (
                await db
                    .selectFrom('notifications')
                    .select(['recipient_user_id', 'payload'])
                    .where('kind', '=', 'personal-data.erasure-stuck')
                    .execute()
            )
                .filter((row) => (row.payload as { requestId?: string }).requestId === request.id)
                .map((row) => row.recipient_user_id)
                .sort()
        const stuckEvents = () =>
            db
                .selectFrom('audit_events')
                .select('detail')
                .where('action', '=', 'personal-data.erasure-stuck')
                .where('subject_id', '=', request.id)
                .execute()
        let when = T0
        for (let attempt = 1; attempt <= ERASURE_STUCK_ATTEMPTS; attempt++) {
            await runPersonalDataRequest(port, harbor, request.id, deps(inventory), when)
            when = new Date((await reread(request.id)).nextRunAt!)
        }
        // The steward org lists fixture-steward, then fixture-desk: the second one's in-app row fails.
        insertFault.set('fixture-desk', 1)
        await runPersonalDataRequest(port, harbor, request.id, deps(inventory), when)
        expect(await told()).toEqual(['fixture-steward'])
        expect(await stuckEvents(), 'not reported while an operator is untold').toEqual([])
        when = new Date((await reread(request.id)).nextRunAt!)
        await runPersonalDataRequest(port, harbor, request.id, deps(inventory), when)
        expect(await told(), 'each operator once').toEqual(['fixture-desk', 'fixture-steward'])
        expect(await stuckEvents()).toEqual([
            { detail: { code: 'step-4.hook', attempts: ERASURE_STUCK_ATTEMPTS + 1, told: 2 } },
        ])
    })

    it('a run that meets the database unavailable is released, its attempt given back, and throws it (#394)', async () => {
        let throttled = true
        let timedOut = false
        const inventory = withPolicy(
            { holdDays: 0 },
            {
                erase: async () => {
                    // The app's hook stands in for any database call of the run, after its claim.
                    if (timedOut) throw new DatabaseUnavailableError('timed-out', 'fixture: statement timed out')
                    if (throttled) throw new DatabaseUnavailableError('throttled', 'fixture: throttled')
                    return 'done'
                },
            },
        )
        const { request } = await operatorRequest(person, inventory)
        const before = await reread(request.id)
        await expect(runPersonalDataRequest(port, harbor, request.id, deps(inventory), T0)).rejects.toBeInstanceOf(
            DatabaseUnavailableError,
        )
        const released = await reread(request.id)
        // Not counted failed, nor backed off: due at once, with the attempts it had before the claim.
        expect(released).toMatchObject({ attempts: before.attempts, lastError: before.lastError })
        expect(released.nextRunAt).toBe(T0.toISOString())
        // A statement past its limit may be the request's own: the claim's counted attempt and backoff stand.
        timedOut = true
        await expect(runPersonalDataRequest(port, harbor, request.id, deps(inventory), T0)).rejects.toMatchObject({
            reason: 'timed-out',
        })
        const backedOff = await reread(request.id)
        expect(backedOff.attempts).toBe(before.attempts + 1)
        expect(backedOff.lastError, "recorded as the step's failure (#379)").toBe('step-4.hook')
        expect(Date.parse(backedOff.nextRunAt!)).toBeGreaterThan(T0.getTime())
        throttled = false
        timedOut = false
        expect(
            await runPersonalDataRequest(port, harbor, request.id, deps(inventory), new Date(backedOff.nextRunAt!)),
        ).toEqual({ outcome: 'settling' })
    })

    it.each([
        ['an app code', 'owns-live-content'],
        // A reason that is one of the run's own failure codes is stored as the precheck's, never as a failure (#379).
        ['a failure code', 'subject'],
    ])(
        'never reports a request its precheck keeps blocking (%s), however many attempts it holds (#379)',
        async (_how, reason) => {
            const inventory = withPolicy({ holdDays: 0 }, { precheck: async () => ({ ok: false, reason }) })
            const { request } = await operatorRequest(person, inventory)
            let when = T0
            for (let run = 1; run <= ERASURE_STUCK_ATTEMPTS + 2; run++) {
                expect((await runPersonalDataRequest(port, harbor, request.id, deps(inventory), when)).outcome).toBe(
                    'blocked',
                )
                const row = await reread(request.id)
                expect(row.lastError).toBe(reason === 'subject' ? 'precheck.not-yet' : reason)
                when = new Date(row.nextRunAt!)
            }
            const events = await db
                .selectFrom('audit_events')
                .select('id')
                .where('action', '=', 'personal-data.erasure-stuck')
                .where('subject_id', '=', request.id)
                .execute()
            expect(events).toEqual([])
        },
    )

    it('reports a request that never fits in a tick (its releases keep their attempt), once a run has time (#379)', async () => {
        const { request } = await operatorRequest(person, zero)
        const late = { ...deps(zero), eraseDeadline: Date.now() - 1 }
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        // The first release gives its attempt back; every one after it keeps it, as `erase.deadline.kept`.
        for (let run = 0; run <= ERASURE_STUCK_ATTEMPTS; run++) {
            await runPersonalDataRequest(port, harbor, request.id, late, at(run * DAY_MS))
        }
        expect(await reread(request.id)).toMatchObject({
            attempts: ERASURE_STUCK_ATTEMPTS,
            lastError: 'erase.deadline.kept',
        })
        const stuckEvents = () =>
            db
                .selectFrom('audit_events')
                .select('detail')
                .where('action', '=', 'personal-data.erasure-stuck')
                .where('subject_id', '=', request.id)
                .execute()
        // Past its deadline a run tells nobody, but still warns (a log line needs no time); the first with time tells
        // them, and the erasure goes on.
        expect(await stuckEvents()).toEqual([])
        await runPersonalDataRequest(port, harbor, request.id, late, at((ERASURE_STUCK_ATTEMPTS + 1) * DAY_MS))
        expect(await stuckEvents()).toEqual([])
        const noTime = warn.mock.calls
            .map(([line]) => String(line))
            .filter((line) => line.includes(request.id) && line.includes('no time left in this tick'))
        expect(noTime.length).toBeGreaterThan(0)
        for (const line of noTime) expect(logLineMatches('erasureStuck', line), line).toBe(true)
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(zero), at(30 * DAY_MS))).outcome).toBe(
            'settling',
        )
        expect(await stuckEvents()).toEqual([
            // the extra run past its deadline kept its attempt too
            { detail: { code: 'erase.deadline.kept', attempts: ERASURE_STUCK_ATTEMPTS + 1, told: 2 } },
        ])
    })

    it('a run that failed after erasing goes on without the precheck: it never blocks, and cannot be cancelled', async () => {
        let precheckOk = true
        let prechecks = 0
        let hookThrows = true
        const inventory = withPolicy(
            { holdDays: 0 },
            {
                precheck: async () => {
                    prechecks += 1
                    return precheckOk ? { ok: true } : { ok: false, reason: 'not-yet' }
                },
                erase: async () => {
                    if (hookThrows) throw new Error('outside tool down')
                    return 'done'
                },
            },
        )
        const { request } = await operatorRequest(person, inventory)
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(inventory), T0)).toEqual({
            outcome: 'failed',
            state: 'running',
            code: 'step-4.hook',
        })
        // Steps 2 to 4's tables have run: the person is half erased, and the request cannot be cancelled now.
        expect(await dockets(person)).toEqual([])
        await expect(
            cancelRequest(deps(), { tenantId: harbor, requestId: request.id, actor: OPERATOR }),
        ).rejects.toThrow(PreconditionFailedError)
        precheckOk = false
        hookThrows = false
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(inventory), at(60_000))).toEqual({
            outcome: 'settling',
        })
        expect(prechecks).toBe(1)
        await expect(
            cancelRequest(deps(), { tenantId: harbor, requestId: request.id, actor: OPERATOR }),
        ).rejects.toThrow(PreconditionFailedError)
        expect((await reread(request.id)).state).toBe('settling')
    })

    it('the settle pass drops an export opened after the first pass, and the person is gone from it once done', async () => {
        const { request } = await operatorRequest(person, zero)
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(zero), T0)).outcome).toBe('settling')
        // The person's still-valid session asks for a copy between the passes.
        const { request: late } = await openPersonalDataRequest(port, harbor, {
            kind: 'export',
            subjectUserId: person,
            subjectEmails: [`p${counter}@example.test`],
            requestedBy: person,
        })
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(zero), at(PERSONAL_DATA_SETTLE_MS))).toEqual(
            { outcome: 'done' },
        )
        const after = await reread(late.id)
        expect(after.state).toBe('cancelled')
        expect(after.subjectUserId).toBeNull()
        expect(after.subjectEmails).toBeNull()
        expect(after.requestedBy).not.toBe(person)
    })
})

describe('the start of an erasure is announced and recorded', () => {
    const actions = async (requestId: string) => (await auditRows(requestId)).map((row) => row.action)
    const REQUESTED_HELD = ['personal-data.erasure-requested', 'personal-data.erasure-held']
    const REQUESTED_APPROVED_HELD = [
        'personal-data.erasure-requested',
        'personal-data.erasure-approved',
        'personal-data.erasure-held',
    ]
    const dockets = (userId: string) =>
        db.selectFrom('dockets').select('created_by_user_id').where('created_by_user_id', '=', userId).execute()

    /** The id of the person's open request (a start that threw returned none). */
    const openId = async (): Promise<string> =>
        (
            await db
                .selectFrom('personal_data_requests')
                .select('id')
                .where('subject_user_id', '=', person)
                .executeTakeFirstOrThrow()
        ).id

    it("an operator's start that left no -requested event: a retry changes nothing; the run records it as the starter, announces, and erases after the restarted hold", async () => {
        const id = (await operatorRequest(person)).request.id
        await forgetStart(id)
        const before = await reread(id)
        // A retry inside the grace and one after it alike: the request back unchanged, nothing recorded, nobody told.
        for (const when of [at(5_000), PAST_GRACE]) {
            const retry = await operatorRequest(person, undefined, undefined, when)
            expect(retry).toEqual({ request: before, created: false })
            expect(await actions(id)).toEqual([])
            expect(await heldNotices(id)).toEqual([])
        }
        // The run is the one repairer: at the hold's end, the missing -requested (as whoever started it), the notices,
        // -held, and the hold restarted from now.
        expect(await runPersonalDataRequest(port, harbor, id, deps(), at(3 * DAY_MS))).toEqual({ outcome: 'announced' })
        expect(await auditRows(id)).toEqual([
            {
                action: 'personal-data.erasure-requested',
                actor_user_id: 'fixture-steward',
                org_id: orgs['steward'],
                credential_kind: null,
                detail: { by: 'operator' },
            },
            {
                action: 'personal-data.erasure-held',
                actor_user_id: 'fixture-steward',
                org_id: orgs['steward'],
                credential_kind: null,
                detail: null,
            },
        ])
        expect(await heldNotices(id)).toHaveLength(3)
        expect((await runPersonalDataRequest(port, harbor, id, deps(), at(6 * DAY_MS))).outcome).toBe('settling')
        expect(
            (await runPersonalDataRequest(port, harbor, id, deps(), at(6 * DAY_MS + PERSONAL_DATA_SETTLE_MS))).outcome,
        ).toBe('done')
        expect(await actions(id)).toEqual([...REQUESTED_HELD, 'personal-data.erased'])
    })

    it('a held request announced but with no -requested event: the run records it as its starter, and runs', async () => {
        // No call of the service leaves this behind (its start writes -requested before -held); an older one may have.
        const pseudonym = newErasureToken()
        const { request } = await openPersonalDataRequest(port, harbor, {
            kind: 'erase',
            subjectUserId: person,
            subjectEmails: [`p${counter}@example.test`],
            requestedBy: person,
            state: 'held',
            pseudonym,
            unlinked: newErasureToken(),
            createdAt: T0,
            holdUntil: at(3 * DAY_MS),
            nextRunAt: at(3 * DAY_MS),
        })
        await db
            .insertInto('audit_events')
            .values({
                tenant_id: harbor,
                org_id: orgs['depot']!,
                actor_user_id: pseudonym,
                action: 'personal-data.erasure-held',
                subject_type: 'PersonalDataRequest',
                subject_id: request.id,
            })
            .execute()
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(), at(3 * DAY_MS))).outcome).toBe(
            'settling',
        )
        // Recorded when the run found it missing, after the -held already there.
        expect(await auditRows(request.id)).toEqual([
            expect.objectContaining({ action: 'personal-data.erasure-held', actor_user_id: pseudonym }),
            {
                action: 'personal-data.erasure-requested',
                actor_user_id: pseudonym,
                org_id: orgs['steward'],
                credential_kind: null,
                detail: { by: 'self' },
            },
        ])
        expect(await heldNotices(request.id)).toEqual([])
    })

    it("a person's own request with no -requested event, asked for again in the grace, then an operator's start: one -requested (theirs), one -approved and one -held (the operator's)", async () => {
        const self = {
            tenantId: harbor,
            orgId: orgs['depot']!,
            actor: { userId: person, credential: { kind: 'session' as const, id: null } },
            by: 'self' as const,
            subjectUserId: person,
        }
        await forgetStart((await requestErasure(deps(), { ...self, now: T0 })).request.id)
        const again = await requestErasure(deps(), { ...self, now: at(3_000) })
        expect(again.created).toBe(false)
        expect(again.request.state).toBe('requested')
        expect(await actions(again.request.id)).toEqual([])
        // The operator's start wins the move to held: it writes what the person's start left out, then the hold's.
        const started = await operatorRequest(person, undefined, undefined, at(10_000))
        expect(started.request.state).toBe('held')
        expect((await auditRows(started.request.id)).map((row) => [row.action, row.actor_user_id, row.detail])).toEqual(
            [
                ['personal-data.erasure-requested', again.request.pseudonym, { by: 'self' }],
                ['personal-data.erasure-approved', 'fixture-steward', null],
                ['personal-data.erasure-held', 'fixture-steward', null],
            ],
        )
        expect(await heldNotices(started.request.id)).toHaveLength(3)
    })

    it('a move whose event cannot be written is not made: a start opens nothing and its retry starts anew, and a pause, a resume and a cancel leave the request where it was', async () => {
        const refused = async (attempt: () => Promise<unknown>) => {
            auditFault.calls = 0
            auditFault.failAt = new Set([1])
            await expect(attempt()).rejects.toThrow('connection reset')
            auditFault.failAt = new Set()
        }
        const notices = async () =>
            (
                await db
                    .selectFrom('notifications')
                    .select('id')
                    .where('kind', '=', 'personal-data.erasure-held')
                    .execute()
            ).length
        const before = await notices()
        await refused(() => operatorRequest(person))
        expect(await notices()).toBe(before)
        expect(
            await db.selectFrom('personal_data_requests').select('id').where('subject_user_id', '=', person).execute(),
        ).toEqual([])
        const { request, created } = await operatorRequest(person)
        expect(created).toBe(true)
        expect(await actions(request.id)).toEqual(REQUESTED_HELD)

        const input = { tenantId: harbor, requestId: request.id, actor: OPERATOR }
        const pause = () => pauseRequest(deps(), { ...input, reason: 'handover', by: 'operator' })
        await refused(pause)
        expect(await reread(request.id)).toMatchObject({ state: 'held', pauseReason: null })
        await pause()
        await refused(() => resumeRequest(deps(), input))
        expect(await reread(request.id)).toMatchObject({ state: 'paused', pauseReason: 'handover' })
        await resumeRequest(deps(), input)
        await refused(() => cancelRequest(deps(), input))
        expect((await reread(request.id)).state).toBe('held')
        await cancelRequest(deps(), input)
        expect(await actions(request.id)).toEqual([
            ...REQUESTED_HELD,
            'personal-data.erasure-paused',
            'personal-data.erasure-resumed',
            'personal-data.erasure-cancelled',
        ])
    })

    it.each(['pause', 'cancel'] as const)(
        'a %s records a missing -requested event in its own transaction: both events, or neither and no move',
        async (kind) => {
            const { request } = await requestErasure(deps(withPolicy({ selfErase: 'request' })), {
                tenantId: harbor,
                orgId: orgs['depot']!,
                actor: { userId: person },
                by: 'self',
                subjectUserId: person,
                now: T0,
            })
            await forgetStart(request.id)
            const input = { tenantId: harbor, requestId: request.id, actor: OPERATOR }
            const move = () =>
                kind === 'pause'
                    ? pauseRequest(deps(), { ...input, reason: 'handover', by: 'operator' })
                    : cancelRequest(deps(), input)
            // The missing event is written first, then the move's own, which fails.
            auditFault.calls = 0
            auditFault.failAt = new Set([2])
            await expect(move()).rejects.toThrow('connection reset')
            auditFault.failAt = new Set()
            expect(await actions(request.id)).toEqual([])
            expect((await reread(request.id)).state).toBe('requested')
            await move()
            expect((await auditRows(request.id)).map((row) => [row.action, row.actor_user_id])).toEqual([
                ['personal-data.erasure-requested', request.pseudonym],
                [`personal-data.erasure-${kind === 'pause' ? 'paused' : 'cancelled'}`, 'fixture-steward'],
            ])
        },
    )

    it("an operator's start of a person's request with no -requested event records it in the org they act in", async () => {
        const own = await requestErasure(deps(), {
            tenantId: harbor,
            orgId: orgs['depot']!,
            actor: { userId: person },
            by: 'self',
            subjectUserId: person,
            now: T0,
        })
        await forgetStart(own.request.id)
        // Not the tenant's operator org, which a request that names none would fall back to.
        await operatorRequest(person, undefined, orgs['annex']!, at(10_000))
        expect((await auditRows(own.request.id)).map((row) => [row.action, row.org_id])).toEqual([
            ['personal-data.erasure-requested', orgs['annex']],
            ['personal-data.erasure-approved', orgs['annex']],
            ['personal-data.erasure-held', orgs['annex']],
        ])
    })

    it("two operators starting the person's pending request a day after it opened: one -approved, one -held, one notice per recipient", async () => {
        const list = auth.auth.listMembers
        // Each list takes a moment, so a second start lands while the first is still announcing the hold.
        auth.auth.listMembers = async (orgSlug: string) => {
            await new Promise((resolve) => setTimeout(resolve, 5))
            return list(orgSlug)
        }
        const second = { userId: 'fixture-steward-2', credential: { kind: 'session' as const, id: null } }
        for (const offset of [0, 5, 20]) {
            if (offset > 0) {
                person = await newPerson()
                auth.auth.listMembers = async (orgSlug: string) => {
                    await new Promise((resolve) => setTimeout(resolve, 5))
                    return list(orgSlug)
                }
            }
            const { request } = await requestErasure(deps(), {
                tenantId: harbor,
                orgId: orgs['depot']!,
                actor: { userId: person },
                by: 'self',
                subjectUserId: person,
                now: T0,
            })
            const [a, b] = await Promise.all([
                operatorRequest(person, undefined, undefined, at(DAY_MS)),
                new Promise((resolve) => setTimeout(resolve, offset)).then(() =>
                    operatorRequest(person, undefined, undefined, at(DAY_MS), second),
                ),
            ])
            expect([a.request.id, b.request.id]).toEqual([request.id, request.id])
            // One approval: the move that won records it, the one that lost records nothing.
            expect(await actions(request.id), `offset ${offset}`).toEqual(REQUESTED_APPROVED_HELD)
            const told = (await heldNotices(request.id)).map((row) => row.recipient_user_id)
            expect(new Set(told).size, `offset ${offset}: each recipient once`).toBe(told.length)
            expect(told.length).toBeGreaterThan(0)
        }
    })

    it('an audit write that fails on -held: a retry changes nothing; the run announces again (told twice, accepted) and records it once', async () => {
        auditFault.failAt.add(2)
        await expect(operatorRequest(person)).rejects.toThrow('connection reset')
        const id = await openId()
        for (const when of [at(PERSONAL_DATA_ANNOUNCE_GRACE_MS), PAST_GRACE]) {
            const retry = await operatorRequest(person, undefined, undefined, when)
            expect(retry.created).toBe(false)
            expect(await actions(id)).toEqual(['personal-data.erasure-requested'])
            expect(await heldNotices(id)).toHaveLength(3)
        }
        expect(await runPersonalDataRequest(port, harbor, id, deps(), at(3 * DAY_MS))).toEqual({ outcome: 'announced' })
        expect(await actions(id)).toEqual(REQUESTED_HELD)
        expect(await heldNotices(id)).toHaveLength(6)
    })

    it('a start whose notices fail: the caller gets the error, a retry changes nothing, the run announces and restarts the hold, and erases only after it', async () => {
        auth.failures.listMembers = 1
        await expect(operatorRequest(person)).rejects.toThrow('provider 503')
        const id = await openId()
        const before = await reread(id)
        expect(await operatorRequest(person, undefined, undefined, PAST_GRACE)).toEqual({
            request: before,
            created: false,
        })
        expect(await actions(id)).toEqual(['personal-data.erasure-requested'])
        expect(await heldNotices(id)).toEqual([])
        expect(await runPersonalDataRequest(port, harbor, id, deps(), at(3 * DAY_MS))).toEqual({ outcome: 'announced' })
        expect(await reread(id)).toMatchObject({ state: 'held', holdUntil: at(6 * DAY_MS).toISOString() })
        expect(await actions(id)).toEqual(REQUESTED_HELD)
        expect(await heldNotices(id)).toHaveLength(3)
        expect((await runPersonalDataRequest(port, harbor, id, deps(), at(5 * DAY_MS))).outcome).toBe('skipped')
        expect(await dockets(person)).toHaveLength(1)
        expect((await runPersonalDataRequest(port, harbor, id, deps(), at(6 * DAY_MS))).outcome).toBe('settling')
    })

    // An admin due nothing (in-app turned off for themselves, and no address for the email) never holds the hold's
    // announcement back: were they counted unreached, every run would fail to announce it (the Fable review of #568).
    it('a start is announced when a recipient is due nothing: in-app turned off, and no address', async () => {
        const { setPref } = await import('../db/notifications')
        for (const channel of ['in_app', 'sms'] as const) {
            await setPref(
                port,
                {
                    tenantId: harbor,
                    orgId: orgs['depot']!,
                    userId: 'fixture-lead',
                    kind: 'personal-data.erasure-held',
                    channel,
                    enabled: false,
                },
                T0,
            )
        }
        auth.roster['depot'] = auth.roster['depot']!.map((m) => (m.id === 'fixture-lead' ? { ...m, email: '' } : m))
        auth.roster['annex'] = auth.roster['annex']!.map((m) => (m.id === 'fixture-lead' ? { ...m, email: '' } : m))
        const { request } = await operatorRequest(person)
        expect(await actions(request.id)).toEqual(REQUESTED_HELD)
        expect((await heldNotices(request.id)).map((row) => row.recipient_user_id)).not.toContain('fixture-lead')
        await db.deleteFrom('notification_prefs').where('user_id', '=', 'fixture-lead').execute()
    })

    // A notice whose in-app row could not be written was not sent: the hold is not marked announced (#568).
    it('a start whose in-app notice cannot be written is not marked announced, and the run announces it', async () => {
        insertFault.set('fixture-lead', 1)
        await expect(operatorRequest(person)).rejects.toThrow('a notice of the hold could not be sent')
        const id = await openId()
        expect(await actions(id)).toEqual(['personal-data.erasure-requested'])
        expect(await runPersonalDataRequest(port, harbor, id, deps(), at(3 * DAY_MS))).toEqual({ outcome: 'announced' })
        expect(await actions(id)).toEqual(REQUESTED_HELD)
        expect((await heldNotices(id)).map((row) => row.recipient_user_id)).toContain('fixture-lead')
    })

    it('an approval whose notices fail: the run waits out the grace from the approval, not from the opening, then announces', async () => {
        const zero = withPolicy({ selfErase: 'request', holdDays: 0 })
        const { request } = await requestErasure(deps(zero), {
            tenantId: harbor,
            orgId: orgs['depot']!,
            actor: { userId: person },
            by: 'self',
            subjectUserId: person,
            now: T0,
        })
        auth.failures.listMembers = 1
        const approvedAt = at(DAY_MS)
        await expect(operatorRequest(person, zero, undefined, approvedAt)).rejects.toThrow('provider 503')
        const held = await reread(request.id)
        expect(held).toMatchObject({ state: 'held', holdUntil: approvedAt.toISOString() })
        // A retry finds it held: unchanged.
        expect((await operatorRequest(person, zero, undefined, at(DAY_MS + 5_000))).request).toEqual(held)
        // A day after the request opened, but 30 seconds after the hold started: the approval may still be announcing.
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(zero), at(DAY_MS + 30_000))).toEqual({
            outcome: 'skipped',
            state: 'held',
        })
        expect(await reread(request.id)).toMatchObject({ nextRunAt: approvedAt.toISOString(), attempts: 0 })
        expect(await heldNotices(request.id)).toEqual([])
        const after = at(DAY_MS + PERSONAL_DATA_ANNOUNCE_GRACE_MS + 1_000)
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(zero), after)).toEqual({
            outcome: 'announced',
        })
        expect(await actions(request.id)).toEqual(REQUESTED_APPROVED_HELD)
        // The run does not know who approved it, so the approving operator is told too; the person never is.
        expect((await heldNotices(request.id)).map((row) => row.recipient_user_id).sort()).toEqual([
            'fixture-desk',
            'fixture-hand',
            'fixture-lead',
            'fixture-steward',
        ])
        expect(await reread(request.id)).toMatchObject({ holdUntil: after.toISOString() })
    })

    it('two overlapping runs on an unannounced held request announce it once', async () => {
        auth.failures.listMembers = 1
        await expect(operatorRequest(person)).rejects.toThrow('provider 503')
        const id = await openId()
        const outcomes = await Promise.all([
            runPersonalDataRequest(port, harbor, id, deps(), at(3 * DAY_MS)),
            runPersonalDataRequest(port, harbor, id, deps(), at(3 * DAY_MS)),
        ])
        expect(outcomes.map((o) => o.outcome).sort()).toEqual(['announced', 'skipped'])
        expect(await actions(id)).toEqual(REQUESTED_HELD)
        expect(await heldNotices(id)).toHaveLength(3)
    })

    it("an operator converging on the person's own request with no -requested event records it as the person's", async () => {
        const own = await requestErasure(deps(), {
            tenantId: harbor,
            orgId: orgs['depot']!,
            actor: { userId: person, credential: { kind: 'session', id: null } },
            by: 'self',
            subjectUserId: person,
            now: T0,
        })
        await forgetStart(own.request.id)
        const { request, created } = await operatorRequest(person, undefined, undefined, PAST_GRACE)
        expect(created).toBe(false)
        // The operator's start also approves it (`-approved` and `-held`, as the operator), in the org the -requested
        // event names.
        expect(await auditRows(request.id)).toEqual([
            {
                action: 'personal-data.erasure-requested',
                actor_user_id: request.pseudonym,
                org_id: orgs['steward'],
                credential_kind: null,
                detail: { by: 'self' },
            },
            {
                action: 'personal-data.erasure-approved',
                actor_user_id: 'fixture-steward',
                org_id: orgs['steward'],
                credential_kind: 'session',
                detail: null,
            },
            {
                action: 'personal-data.erasure-held',
                actor_user_id: 'fixture-steward',
                org_id: orgs['steward'],
                credential_kind: 'session',
                detail: null,
            },
        ])
    })

    it('a caller that leaves out notify is refused before the hold is marked announced', async () => {
        const { db: given, auth: provider, storage, inventory } = deps()
        // @ts-expect-error `notify` is required: null says nobody is told, on purpose (a test, the conformance check).
        const forgot: PersonalDataDeps = { db: given, auth: provider, storage, inventory, erasureLog: null }
        await expect(
            requestErasure(forgot, {
                tenantId: harbor,
                orgId: orgs['steward']!,
                actor: OPERATOR,
                by: 'operator',
                subjectUserId: person,
                now: T0,
            }),
        ).rejects.toThrow(/notify/)
        const [open] = await db
            .selectFrom('personal_data_requests')
            .select('id')
            .where('subject_user_id', '=', person)
            .execute()
        expect(await actions(open!.id)).toEqual(['personal-data.erasure-requested'])
        // The run refuses alike: the hold stays unannounced.
        const outcome = await runPersonalDataRequest(port, harbor, open!.id, forgot, at(3 * DAY_MS))
        expect(outcome).toMatchObject({ outcome: 'failed', code: 'announce' })
        expect(await actions(open!.id)).toEqual(['personal-data.erasure-requested'])
    })

    it('approving a request already held returns it unchanged, announced or not: the run announces one whose approval failed', async () => {
        const { request } = await requestErasure(deps(), {
            tenantId: harbor,
            orgId: orgs['depot']!,
            actor: { userId: person },
            by: 'self',
            subjectUserId: person,
            now: T0,
        })
        auth.failures.listMembers = 1
        const move = { tenantId: harbor, requestId: request.id, actor: OPERATOR, now: at(DAY_MS) }
        await expect(approveRequest(deps(), move)).rejects.toThrow('provider 503')
        const held = await reread(request.id)
        expect(held.state).toBe('held')
        expect(await approveRequest(deps(), { ...move, now: at(2 * DAY_MS) })).toEqual(held)
        // The approval committed with the move, naming the operator, though its notices failed (#644).
        expect(await actions(request.id)).toEqual(['personal-data.erasure-requested', 'personal-data.erasure-approved'])
        expect(await heldNotices(request.id)).toEqual([])
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(), at(4 * DAY_MS))).toEqual({
            outcome: 'announced',
        })
        // The run announces it as whoever started the request; the operator who approved it is still on the trail.
        expect((await auditRows(request.id)).map((row) => [row.action, row.actor_user_id])).toEqual([
            ['personal-data.erasure-requested', request.pseudonym],
            ['personal-data.erasure-approved', 'fixture-steward'],
            ['personal-data.erasure-held', request.pseudonym],
        ])
        expect(await heldNotices(request.id)).not.toEqual([])
    })

    it('a held request with no -held event is not erased at its hold_until: the run announces it and restarts the hold', async () => {
        auth.failures.listMembers = 1
        await expect(operatorRequest(person)).rejects.toThrow('provider 503')
        const [open] = await db
            .selectFrom('personal_data_requests')
            .select('id')
            .where('subject_user_id', '=', person)
            .execute()
        const id = open!.id
        const oldEnd = at(3 * DAY_MS)
        expect(await runPersonalDataRequest(port, harbor, id, deps(), oldEnd)).toEqual({ outcome: 'announced' })
        const restarted = await reread(id)
        expect(restarted).toMatchObject({
            state: 'held',
            holdUntil: at(6 * DAY_MS).toISOString(),
            nextRunAt: at(6 * DAY_MS).toISOString(),
        })
        expect(await actions(id)).toEqual(REQUESTED_HELD)
        expect(await heldNotices(id)).toHaveLength(3)
        expect((await heldNotices(id))[0]!.payload).toMatchObject({
            holdUntil: at(6 * DAY_MS).toISOString(),
        })
        // Nothing erased, and nothing runs before the new end.
        expect((await runPersonalDataRequest(port, harbor, id, deps(), at(5 * DAY_MS))).outcome).toBe('skipped')
        expect(await dockets(person)).toHaveLength(1)
        expect((await runPersonalDataRequest(port, harbor, id, deps(), at(6 * DAY_MS))).outcome).toBe('settling')
    })

    it('a run inside the grace does not announce a hold whose start may still be in flight, and leaves it due', async () => {
        const zero = withPolicy({ holdDays: 0 })
        auditFault.failAt.add(2)
        await expect(operatorRequest(person, zero)).rejects.toThrow('connection reset')
        const [open] = await db
            .selectFrom('personal_data_requests')
            .select('id')
            .where('subject_user_id', '=', person)
            .execute()
        const id = open!.id
        expect(await runPersonalDataRequest(port, harbor, id, deps(zero), at(30_000))).toEqual({
            outcome: 'skipped',
            state: 'held',
        })
        expect(await actions(id)).toEqual(['personal-data.erasure-requested'])
        expect(await heldNotices(id)).toHaveLength(3)
        expect((await reread(id)).nextRunAt).toBe(T0.toISOString())
        expect(await runPersonalDataRequest(port, harbor, id, deps(zero), PAST_GRACE)).toEqual({ outcome: 'announced' })
        expect(await actions(id)).toEqual(REQUESTED_HELD)
    })

    it('a run past its erase deadline does not repair an unannounced hold: released, due at once, to be repaired next', async () => {
        const zero = withPolicy({ holdDays: 0 })
        auditFault.failAt.add(2)
        await expect(operatorRequest(person, zero)).rejects.toThrow('connection reset')
        const [open] = await db
            .selectFrom('personal_data_requests')
            .select('id')
            .where('subject_user_id', '=', person)
            .execute()
        const id = open!.id
        const notices = (await heldNotices(id)).length
        expect(
            await runPersonalDataRequest(
                port,
                harbor,
                id,
                { ...deps(zero), eraseDeadline: Date.now() - 1 },
                PAST_GRACE,
            ),
        ).toEqual({ outcome: 'skipped', state: 'held', reason: 'erase.deadline' })
        expect(await actions(id)).toEqual(['personal-data.erasure-requested'])
        expect(await heldNotices(id)).toHaveLength(notices)
        expect(await reread(id)).toMatchObject({ attempts: 0, lastError: 'erase.deadline' })
        expect(await runPersonalDataRequest(port, harbor, id, deps(zero), PAST_GRACE)).toEqual({ outcome: 'announced' })
        expect(await actions(id)).toEqual(REQUESTED_HELD)
    })

    it("under notifyDuringHold 'none' the run's announcement sends nothing and still records -held", async () => {
        const quiet = withPolicy({ notifyDuringHold: 'none' })
        auditFault.failAt.add(2)
        await expect(operatorRequest(person, quiet)).rejects.toThrow('connection reset')
        const [open] = await db
            .selectFrom('personal_data_requests')
            .select('id')
            .where('subject_user_id', '=', person)
            .execute()
        expect(await runPersonalDataRequest(port, harbor, open!.id, deps(quiet), at(3 * DAY_MS))).toEqual({
            outcome: 'announced',
        })
        expect(await actions(open!.id)).toEqual(REQUESTED_HELD)
        expect(await heldNotices(open!.id)).toEqual([])
    })
})

describe('the hold notice names the address the recipient already sees, and only one the erasure erases', () => {
    it("a team admin's: the person's address in that team's member list; an operator's: theirs in the operator org, else the request's", async () => {
        auth.accounts.set(person, {
            id: person,
            name: null,
            emails: [`p${counter}@example.test`, 'annex-alias@example.test'],
        })
        // depot lists an identifier the erasure does not hold (`${person}@example.test`); annex one it does, in capitals.
        auth.roster['annex']!.push({ ...member(person, 'member'), email: 'Annex-Alias@Example.test' })
        const { request } = await operatorRequest(person)
        const byRecipient = Object.fromEntries(
            (await heldNotices(request.id)).map((row) => [
                row.recipient_user_id,
                (row.payload as { email: string }).email,
            ]),
        )
        expect(byRecipient).toEqual({
            'fixture-hand': `p${counter}@example.test`,
            'fixture-lead': 'annex-alias@example.test',
            'fixture-desk': `p${counter}@example.test`,
        })

        const other = await newPerson([`p${counter + 1}@example.test`, 'desk-view@example.test'])
        auth.roster['steward']!.push({ ...member(other, 'member'), email: 'desk-view@example.test' })
        const operators = await operatorRequest(other, withPolicy({ notifyDuringHold: 'operators' }))
        expect((await heldNotices(operators.request.id)).map((row) => row.payload)).toEqual([
            expect.objectContaining({ email: 'desk-view@example.test' }),
        ])
    })

    it('a member list that shows a username: no notice names it, then or once the person is erased', async () => {
        const zero = withPolicy({ holdDays: 0 })
        auth.roster['depot'] = auth.roster['depot']!.map((m) => (m.id === person ? { ...m, email: 'gone-handle' } : m))
        const { request } = await operatorRequest(person, zero)
        const naming = async (text: string) =>
            (await db.selectFrom('notifications').select('payload').execute()).filter((row) =>
                JSON.stringify(row.payload).includes(text),
            )
        expect(await heldNotices(request.id)).toHaveLength(3)
        expect(await naming('gone-handle')).toEqual([])
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(zero), T0)).outcome).toBe('settling')
        expect(
            (await runPersonalDataRequest(port, harbor, request.id, deps(zero), at(PERSONAL_DATA_SETTLE_MS))).outcome,
        ).toBe('done')
        expect(await naming('gone-handle')).toEqual([])
        expect(await naming(`p${counter}@example.test`)).toEqual([])
    })
})

describe("the person's addresses at run time", () => {
    const zero = withPolicy({ holdDays: 0 })

    it('fails the run, keeping every address, when a lookup by address throws', async () => {
        const own = `p${counter}@example.test`
        auth.accounts.set(person, { id: person, name: null, emails: [own, 'shared@example.test'] })
        const { request } = await operatorRequest(person, zero)
        // The port throws alike for an address several accounts hold and for an unreachable provider.
        auth.accounts.set(person, { id: person, name: null, emails: [own] })
        auth.holders.set('shared@example.test', 'ambiguous')
        const outcome = await runPersonalDataRequest(port, harbor, request.id, deps(zero), T0)
        expect(outcome).toMatchObject({ outcome: 'failed', code: 'subject' })
        const after = await reread(request.id)
        expect(after.subjectEmails).toEqual([own, 'shared@example.test'])
        expect(auth.calls.filter((call) => call.includes('shared@example.test'))).toEqual([])
    })

    it('drops a stored address another account now holds, and persists the narrower list', async () => {
        const own = `p${counter}@example.test`
        auth.accounts.set(person, {
            id: person,
            name: null,
            emails: [own, 'moved@example.test'],
        })
        const { request } = await operatorRequest(person, zero)
        expect(request.subjectEmails).toEqual([own, 'moved@example.test'])
        // The person gives the address up, and someone else verifies it.
        auth.accounts.set(person, { id: person, name: null, emails: [own] })
        auth.holders.set('moved@example.test', 'fixture-crew')
        await db
            .insertInto('notifications')
            .values({
                tenant_id: harbor,
                org_id: orgs['depot']!,
                recipient_user_id: 'fixture-lead',
                kind: 'org.invited',
                payload: { email: 'moved@example.test', role: 'member', orgName: 'depot' },
            })
            .execute()
        expect((await runPersonalDataRequest(port, harbor, request.id, deps(zero), T0)).outcome).toBe('settling')
        expect((await reread(request.id)).subjectEmails).toEqual([own])
        expect(auth.calls.filter((call) => call.includes('moved@example.test'))).toEqual([])
        const kept = await db
            .selectFrom('notifications')
            .select('payload')
            .where('recipient_user_id', '=', 'fixture-lead')
            .execute()
        expect(kept.some((row) => (row.payload as { email?: string }).email === 'moved@example.test')).toBe(true)
    })
})

// An operator erases a person the identity provider does not hold (safeinsights/sssb#400): by address, under a stand-in
// id, the run asking the provider nothing about that id and still revoking the address's invitations.
describe('an erasure of a person the identity provider does not hold', () => {
    const zero = withPolicy({ holdDays: 0 })
    const eraseWithout = (emails: string[], reason = 'invitee') =>
        requestErasureWithoutAccount(deps(zero), {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            emails,
            reason,
            now: T0,
        })
    const runToDone = async (requestId: string) => {
        expect((await runPersonalDataRequest(port, harbor, requestId, deps(zero), T0)).outcome).toBe('settling')
        expect(
            (await runPersonalDataRequest(port, harbor, requestId, deps(zero), at(PERSONAL_DATA_SETTLE_MS))).outcome,
        ).toBe('done')
    }

    it('erases an invitee who never signed up: the notices naming their address, and their invitations', async () => {
        const invitee = 'invitee-400@example.test'
        // Another admin was told of the invitation: the notice names the address.
        await db
            .insertInto('notifications')
            .values({
                tenant_id: harbor,
                org_id: orgs['depot']!,
                recipient_user_id: 'fixture-lead',
                kind: 'org.invited',
                payload: { email: invitee, role: 'member', orgName: 'depot' },
            })
            .execute()
        // Every lookup by id the provider is asked: none may name the stand-in.
        const byId: string[] = []
        const lookup = auth.auth.findAccount
        auth.auth.findAccount = async (tenantSlug, query) => {
            if ('id' in query) byId.push(query.id)
            return lookup(tenantSlug, query)
        }
        const { request, created } = await eraseWithout(['Invitee-400@Example.test '], 'invitee')
        expect(created).toBe(true)
        expect(request).toMatchObject({ state: 'held', subjectEmails: [invitee] })
        expect(request.subjectUserId).toMatch(/^no-account-/)
        expect((await auditRows(request.id))[0]).toMatchObject({
            action: 'personal-data.erasure-requested',
            actor_user_id: 'fixture-steward',
            detail: { by: 'operator', account: 'none', reason: 'invitee' },
        })
        const standIn = request.subjectUserId!
        await runToDone(request.id)
        // The provider was asked about the address only: its invitations revoked in every team, nothing of the id.
        // In every team, on the first pass and again on the settle pass.
        expect([...new Set(auth.calls.filter((call) => call.startsWith(`revoke:${invitee}@`)))].sort()).toEqual(
            ['annex', 'depot', 'steward'].map((slug) => `revoke:${invitee}@${slug}`),
        )
        expect(auth.calls).not.toContain('member-orgs')
        expect(byId.filter((id) => id.startsWith('no-account-'))).toEqual([])
        expect(auth.calls).not.toContain('delete')
        expect((await auditRows(request.id)).at(-1)).toMatchObject({
            action: 'personal-data.erased',
            detail: { account: 'absent' },
        })
        await expectPersonErased(db, harbor, { id: standIn, emails: [invitee] })
    })

    it('erases an outside sender of inbound mail', async () => {
        const sender = 'outside-400@example.test'
        await db
            .insertInto('inbound_emails')
            .values({ tenant_id: harbor, org_id: orgs['depot']!, from_email: sender, to_email: 'desk@example.test' })
            .execute()
        const { request } = await eraseWithout([sender], 'inbound-sender')
        await runToDone(request.id)
        await expectPersonErased(db, harbor, { id: request.subjectUserId ?? '', emails: [sender] })
        const left = await db
            .selectFrom('inbound_emails')
            .select('from_email')
            .where('from_email', '=', sender)
            .execute()
        expect(left).toEqual([])
    })

    it('is refused where the provider holds the person by any of the addresses: they are erased by their account', async () => {
        const held = `p${counter}@example.test`
        await expect(eraseWithout([held])).rejects.toBeInstanceOf(PreconditionFailedError)
        await expect(eraseWithout(['nobody-400@example.test', held])).rejects.toBeInstanceOf(PreconditionFailedError)
        const opened = (
            await db.selectFrom('personal_data_requests').select(['subject_emails', 'requested_by']).execute()
        ).filter((row) => row.requested_by === OPERATOR.userId && (row.subject_emails ?? []).includes(held))
        expect(opened).toEqual([])
    })

    it("refuses an address someone else's open erasure holds, and converges only on one without an account holding them all", async () => {
        const self = await requestErasure(deps(), {
            tenantId: harbor,
            orgId: orgs['depot']!,
            actor: { userId: person },
            by: 'self',
            subjectUserId: person,
            now: T0,
        })
        // The person's own erasure still lists an address their account has since dropped.
        auth.accounts.set(person, { id: person, name: 'Gone', emails: ['kept-400@example.test'] })
        const listed = self.request.subjectEmails![0]!
        await expect(eraseWithout([listed], 'other')).rejects.toBeInstanceOf(PreconditionFailedError)
        // One without an account holding only some of the addresses is not this one either.
        const { request } = await eraseWithout(['one-400@example.test'], 'inbound-sender')
        await expect(eraseWithout(['one-400@example.test', 'two-400@example.test'])).rejects.toBeInstanceOf(
            PreconditionFailedError,
        )
        expect(await eraseWithout(['ONE-400@example.test'], 'other')).toEqual({ request, created: false })
    })

    it("never opens an account's erasure under an id of the reserved form", async () => {
        auth.accounts.set('no-account-real', { id: 'no-account-real', name: null, emails: ['real-400@example.test'] })
        await expect(operatorRequest('no-account-real')).rejects.toBeInstanceOf(ForbiddenError)
    })

    it('refuses a reason that is not a code, an address that is not one, and nothing to erase by', async () => {
        await expect(eraseWithout(['x-400@example.test'], 'Because they asked')).rejects.toBeInstanceOf(ForbiddenError)
        await expect(eraseWithout(['not an address'])).rejects.toBeInstanceOf(ForbiddenError)
        await expect(eraseWithout(['a@b c'])).rejects.toBeInstanceOf(ForbiddenError)
        await expect(eraseWithout([])).rejects.toBeInstanceOf(ForbiddenError)
    })

    // An account the lookup does not place in the tenant (no tenant claim, an unverified address) that is a member of one
    // of its teams: not this path's. A pending invitation is not a member (the third Fable review).
    it("is refused for an active member's address the lookup misses, and not for a pending invitee's", async () => {
        expect(auth.accounts.has('fixture-crew')).toBe(false)
        await expect(eraseWithout(['fixture-crew@example.test'])).rejects.toBeInstanceOf(PreconditionFailedError)
        auth.roster['annex']!.push({ ...member('fixture-pending-400', 'member'), status: 'invited' })
        const { created } = await eraseWithout(['fixture-pending-400@example.test'])
        expect(created).toBe(true)
    })

    it.each([
        ['two accounts come to hold it', (address: string) => auth.holders.set(address, 'ambiguous')],
        [
            'a member of a team comes to go by it',
            (address: string) => auth.roster['depot']!.push(member(address.split('@')[0]!, 'member')),
        ],
        ['one of two addresses is taken', (address: string) => auth.holders.set(address, 'fixture-taken-400')],
    ])('is blocked before it erases anything when %s', async (_how, take) => {
        const taken = `taken-${counter}-400@example.test`
        const free = `free-${counter}-400@example.test`
        const { request } = await eraseWithout([taken, free], 'inbound-sender')
        take(taken)
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(zero), T0)).toEqual({
            outcome: 'blocked',
            reason: 'account-exists',
        })
        expect((await reread(request.id)).subjectEmails?.slice().sort()).toEqual([free, taken].sort())
    })

    it('fails, and is retried, rather than finish, when an address is taken once it has started erasing', async () => {
        let hookThrows = true
        const inventory = withPolicy(
            { holdDays: 0 },
            {
                erase: async () => {
                    if (hookThrows) throw new Error('outside tool down')
                    return 'done'
                },
            },
        )
        const address = `started-${counter}-400@example.test`
        const { request } = await requestErasureWithoutAccount(deps(inventory), {
            tenantId: harbor,
            orgId: orgs['steward']!,
            actor: OPERATOR,
            emails: [address],
            reason: 'invitee',
            now: T0,
        })
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(inventory), T0)).toMatchObject({
            outcome: 'failed',
            state: 'running',
        })
        hookThrows = false
        auth.holders.set(address, 'fixture-signed-up-late-400')
        const when = new Date((await reread(request.id)).nextRunAt!)
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(inventory), when)).toEqual({
            outcome: 'failed',
            state: 'running',
            code: 'subject',
        })
        expect(await reread(request.id)).toMatchObject({ state: 'running', subjectEmails: [address] })
    })

    // An invitee who signed up during the hold: their address is now an account's, so the stand-in would erase nothing
    // and finish, telling the operator the person is gone (the second Fable review).
    it('is blocked, nothing erased, when an account comes to hold every address before it runs', async () => {
        const late = 'late-400@example.test'
        await db
            .insertInto('inbound_emails')
            .values({ tenant_id: harbor, org_id: orgs['depot']!, from_email: late, to_email: 'desk@example.test' })
            .execute()
        const { request } = await eraseWithout([late], 'invitee')
        auth.accounts.set('fixture-signed-up-400', { id: 'fixture-signed-up-400', name: 'Late', emails: [late] })
        expect(await runPersonalDataRequest(port, harbor, request.id, deps(zero), T0)).toEqual({
            outcome: 'blocked',
            reason: 'account-exists',
        })
        expect(await reread(request.id)).toMatchObject({ state: 'blocked', subjectEmails: [late] })
        const kept = await db.selectFrom('inbound_emails').select('from_email').where('from_email', '=', late).execute()
        expect(kept).toEqual([{ from_email: late }])
        // An operator cancels it, and erases the person by their account.
        await cancelRequest(deps(), { tenantId: harbor, requestId: request.id, actor: OPERATOR })
        expect((await reread(request.id)).state).toBe('cancelled')
    })
})
