import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { orgIdForSlug } from '../db/org-lookup'
import { tenantIdForSlug } from '../db/tenant-lookup'
import type { PeopleDirectoryRule } from '../core/people-directory'
import type { AuthUser } from '../ports/auth'
import { DatabaseUnavailableError } from '../ports/errors'
import type { DbPort } from '../ports/db'
import { makeTestTmpDir } from '../testing/tmp-dir'
import { DECLINED_TTL_MS, type SeenSession } from './people-directory'
import { FAILED_PROCESS_MS, forgetSignIns, REMEMBERED, sessionHash, signInAudit } from './sign-in-audit'

// The audit trail's sign-in recorder (safeinsights/sssb#959): who it records, once per session per team, what the row
// holds, and that it never holds a request beyond its budget, nor fails one. On the fixture's seed world: harbor's
// `depot` and `annex`, and its member Cy (`fixture-crew`).

const tmp = makeTestTmpDir('app-sign-in-audit-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

const SESSION_ID = 'sess_fixture_0123456789'

const cookieStore = new Map<string, { value: string }>()
vi.mock('next/headers', () => ({
    cookies: async () => ({
        get: (name: string) => cookieStore.get(name),
        set: (name: string, value: string) => cookieStore.set(name, { value }),
        delete: (name: string) => cookieStore.delete(name),
    }),
}))

const CY: AuthUser = {
    id: 'fixture-crew',
    name: 'Cy Rigger',
    email: 'cy.rigger@example.test',
    emailVerified: true,
    locale: 'en',
    role: 'member',
    tenantSlug: 'harbor',
    orgSlug: 'depot',
    restricted: false,
    session: { id: SESSION_ID, startedAt: '2026-12-18T09:00:00.000Z' },
}

let fakeDb: DbPort
let ids: { tenantId: string; depot: string; annex: string }
/** How many tenant-scoped transactions the recorder opened: one per write. */
let writes = 0
/** What the next write does instead of writing, when set. */
let instead: (() => Promise<never>) | null = null

beforeAll(async () => {
    fakeDb = (await import('./fake/db')).fakeDb
    await (fakeDb as unknown as { ready(): Promise<void> }).ready()
    const tenantId = (await tenantIdForSlug(fakeDb, 'harbor'))!
    ids = {
        tenantId,
        depot: (await orgIdForSlug(fakeDb, tenantId, 'depot'))!,
        annex: (await orgIdForSlug(fakeDb, tenantId, 'annex'))!,
    }
})

beforeEach(async () => {
    writes = 0
    instead = null
    await fakeDb.getDb().deleteFrom('audit_events').where('action', '=', 'sign-in.succeeded').execute()
})

/** The fake database, counting its tenant transactions, and failing or stalling them when a test says so. */
function counted(): DbPort {
    return {
        ...fakeDb,
        withTenant: async (tenant, fn) => {
            writes += 1
            if (instead) return instead()
            return fakeDb.withTenant(tenant, fn)
        },
    }
}

const inTeam = (user: AuthUser, orgId: string): SeenSession => ({
    user,
    org: { tenantId: ids.tenantId, orgId, providerOrgId: null },
})

async function rows() {
    return fakeDb
        .getDb()
        .selectFrom('audit_events')
        .select(['org_id', 'actor_user_id', 'subject_type', 'subject_id', 'credential_kind', 'detail'])
        .where('action', '=', 'sign-in.succeeded')
        .execute()
}

describe('the sign-in recorder', () => {
    it('records a session once per team, by a hash of its id, and asks the database nothing after that', async () => {
        const logged: string[] = []
        const recorder = signInAudit(counted(), { fixed: false, log: (line) => logged.push(line) })
        await recorder.seen(inTeam(CY, ids.depot))
        await recorder.seen(inTeam(CY, ids.depot))
        await recorder.seen(inTeam(CY, ids.depot))
        expect(writes).toBe(1)
        await recorder.seen(inTeam({ ...CY, orgSlug: 'annex' }, ids.annex))
        expect(writes).toBe(2)
        const written = await rows()
        expect(written.map((row) => row.org_id).sort()).toEqual([ids.depot, ids.annex].sort())
        expect(written[0]).toMatchObject({
            actor_user_id: 'fixture-crew',
            subject_type: 'User',
            subject_id: 'fixture-crew',
            credential_kind: 'session',
            detail: { session: sessionHash(SESSION_ID), startedAt: '2026-12-18T09:00:00.000Z' },
        })
        expect(sessionHash(SESSION_ID)).toMatch(/^[0-9a-f]{16}$/)
        // The session's id is nowhere in what was written, nor in a log line.
        expect(JSON.stringify(written)).not.toContain(SESSION_ID)
        expect(logged).toEqual([])
    })

    it('writes one row however many processes see the session first, each settling it', async () => {
        const one = signInAudit(counted(), { fixed: false })
        const two = signInAudit(counted(), { fixed: false })
        await Promise.all([one.seen(inTeam(CY, ids.depot)), two.seen(inTeam(CY, ids.depot))])
        await one.seen(inTeam(CY, ids.depot))
        await two.seen(inTeam(CY, ids.depot))
        expect(writes).toBe(2)
        expect(await rows()).toHaveLength(1)
    })

    it('records nobody without a session id, in no team, by machine id, or without standing in an unbound team', async () => {
        const recorder = signInAudit(counted(), { fixed: false })
        const noSession: AuthUser = { ...CY }
        delete noSession.session
        await recorder.seen(inTeam(noSession, ids.depot))
        await recorder.seen(inTeam({ ...CY, session: { id: '' } }, ids.depot))
        await recorder.seen(inTeam({ ...CY, orgSlug: '' }, ids.depot))
        await recorder.seen(inTeam({ ...CY, id: 'service-key:key-1' }, ids.depot))
        await recorder.seen(inTeam({ ...CY, role: 'none' }, ids.depot))
        await recorder.seen({ user: CY, org: null })
        expect(await rows()).toEqual([])
    })

    describe('under a fixed org source', () => {
        /** A rule admitting `admitted`, counting what it is asked. */
        const asked: string[] = []
        const admitting =
            (...admitted: string[]): PeopleDirectoryRule =>
            (person) => {
                asked.push(person.userId)
                return admitted.includes(person.userId)
            }
        beforeEach(() => {
            asked.length = 0
        })

        it("records a person the app's rule admits, in the home org it looks up", async () => {
            const recorder = signInAudit(counted(), { fixed: true, rule: admitting('fixture-crew') })
            await recorder.seen({ user: { ...CY, role: 'none' }, org: null })
            const written = await rows()
            expect(written.map((row) => row.org_id)).toEqual([ids.depot])
            expect(asked).toEqual(['fixture-crew'])
        })

        it('records nobody the rule does not admit, and asks again only after a while', async () => {
            let clock = 0
            const recorder = signInAudit(counted(), { fixed: true, rule: admitting(), now: () => clock })
            await recorder.seen({ user: { ...CY, role: 'none' }, org: null })
            await recorder.seen({ user: { ...CY, role: 'none' }, org: null })
            expect(await rows()).toEqual([])
            expect(asked).toEqual(['fixture-crew'])
            // The rule may come to admit the person (a row of the app's own written on their first action).
            clock += DECLINED_TTL_MS
            await recorder.seen({ user: { ...CY, role: 'none' }, org: null })
            expect(asked).toEqual(['fixture-crew', 'fixture-crew'])
            expect(writes).toBe(0)
        })

        it('records nobody when the app exports no rule', async () => {
            const recorder = signInAudit(counted(), { fixed: true })
            await recorder.seen({ user: { ...CY, role: 'none' }, org: null })
            await recorder.seen({ user: { ...CY, role: 'restricted', restricted: true }, org: null })
            expect(await rows()).toEqual([])
            expect(writes).toBe(0)
            // A rule that answers nothing records nobody either.
            const silent = signInAudit(counted(), { fixed: true, rule: () => undefined })
            await silent.seen({ user: { ...CY, role: 'none' }, org: null })
            expect(await rows()).toEqual([])
        })

        it('records nobody whose rule threw, logs no message of the rule, and holds off only that session', async () => {
            const logged: string[] = []
            const recorder = signInAudit(counted(), {
                fixed: true,
                rule: (person) => {
                    if (person.userId === 'fixture-crew') throw new Error(`no ${person.userId}`)
                    return true
                },
                log: (line) => logged.push(line),
            })
            await recorder.seen({ user: { ...CY, role: 'none' }, org: null })
            expect(logged).toEqual(['[sign-in-audit] peopleDirectoryRecords threw: Error'])
            await recorder.seen({ user: { ...CY, role: 'none' }, org: null })
            expect(logged).toHaveLength(1)
            // Another person's sign-in is not held off by it.
            await recorder.seen({
                user: { ...CY, id: 'fixture-lead', role: 'none', session: { id: 'sess_fixture_lead' } },
                org: null,
            })
            expect((await rows()).map((row) => row.actor_user_id)).toEqual(['fixture-lead'])
        })
    })

    it('a new session of the same person in the same team is a row of its own', async () => {
        const recorder = signInAudit(counted(), { fixed: false })
        await recorder.seen(inTeam(CY, ids.depot))
        await recorder.seen(inTeam({ ...CY, session: { id: 'sess_fixture_later' } }, ids.depot))
        expect(await rows()).toHaveLength(2)
    })

    it('never holds a request past its second, nor fails it, and tries again on a later request', async () => {
        // The process's clock stands still, so a pause, had there been one, would still hold.
        const logged: string[] = []
        const recorder = signInAudit(counted(), { fixed: false, now: () => 0, log: (line) => logged.push(line) })
        // A database that does not answer: the request goes on after a second.
        instead = () => new Promise<never>(() => undefined)
        const started = Date.now()
        await recorder.seen(inTeam(CY, ids.depot))
        expect(Date.now() - started).toBeLessThan(2_500)
        expect(logged).toEqual(["[sign-in-audit] a sign-in's write failed or ran over: no answer within 1000 ms"])
        // One key's overrun holds off nothing but itself: the session's next request writes it, at once.
        instead = null
        await recorder.seen(inTeam(CY, ids.depot))
        expect(writes).toBe(2)
        expect(await rows()).toHaveLength(1)
        // No log line ever holds the session's id or its hash.
        for (const line of logged) {
            expect(line).not.toContain(SESSION_ID)
            expect(line).not.toContain(sessionHash(SESSION_ID))
        }
    })

    it('holds off the process only when the database could not answer', async () => {
        for (const unavailable of [
            Object.assign(new Error('connection lost'), { code: '08006' }),
            Object.assign(new Error('too many connections'), { code: '53300' }),
            new DatabaseUnavailableError('resuming'),
            Object.assign(new Error('wrapped'), { cause: Object.assign(new Error('reset'), { code: 'ECONNRESET' }) }),
        ]) {
            writes = 0
            let clock = 0
            const recorder = signInAudit(counted(), { fixed: false, now: () => clock, log: () => undefined })
            instead = () => Promise.reject(unavailable)
            await recorder.seen(inTeam(CY, ids.depot))
            // Nothing is tried while the process holds off, by anyone, then the session's next request writes it.
            instead = null
            await recorder.seen(inTeam(CY, ids.depot))
            await recorder.seen(inTeam({ ...CY, orgSlug: 'annex' }, ids.annex))
            expect(writes, unavailable.message).toBe(1)
            clock += FAILED_PROCESS_MS
            await recorder.seen(inTeam(CY, ids.depot))
            expect(writes, unavailable.message).toBe(2)
            await fakeDb.getDb().deleteFrom('audit_events').where('action', '=', 'sign-in.succeeded').execute()
        }
    })

    it('a write the database refused for its data is logged by its code alone, and tried again next time', async () => {
        const logged: string[] = []
        const recorder = signInAudit(counted(), { fixed: false, log: (line) => logged.push(line) })
        instead = () =>
            Promise.reject(
                Object.assign(new Error(`duplicate ${SESSION_ID}`), { code: '23514', constraint: 'x_check' }),
            )
        await recorder.seen(inTeam(CY, ids.depot))
        expect(logged).toEqual(["[sign-in-audit] a sign-in's write failed or ran over: SQLSTATE 23514 (x_check)"])
        instead = null
        await recorder.seen(inTeam(CY, ids.depot))
        expect(writes).toBe(2)
        expect(await rows()).toHaveLength(1)
    })

    it('retries a write that came back late after a freeze, and does not remember it', async () => {
        let clock = 0
        let wall = Date.now() - 10 * 60_000
        const frozen: DbPort = {
            ...counted(),
            // The process is frozen for longer than the write budget while the database sees the deadline pass.
            withTenant: async (tenant, fn) => {
                writes += 1
                clock += 5_000
                return fakeDb.withTenant(tenant, fn)
            },
        }
        const recorder = signInAudit(frozen, { fixed: false, wallClock: () => wall, now: () => clock })
        await recorder.seen(inTeam(CY, ids.depot))
        expect(writes).toBe(1)
        expect(await rows()).toEqual([])
        wall = Date.now()
        await recorder.seen(inTeam(CY, ids.depot))
        expect(writes).toBe(2)
        expect(await rows()).toHaveLength(1)
        await recorder.seen(inTeam(CY, ids.depot))
        expect(writes).toBe(2)
    })

    it("pauses writes, logging once, when the database's clock differs from the server's", async () => {
        let clock = 0
        const logged: string[] = []
        const recorder = signInAudit(counted(), {
            fixed: false,
            wallClock: () => Date.now() - 10 * 60_000,
            now: () => clock,
            log: (line) => logged.push(line),
        })
        await recorder.seen(inTeam(CY, ids.depot))
        await recorder.seen(inTeam(CY, ids.depot))
        expect(writes).toBe(1)
        expect(logged).toEqual([
            "SSSB sign-ins: the database's clock differs from the server's by more than the write window; sign-ins are not recorded",
        ])
        clock += FAILED_PROCESS_MS
        await recorder.seen(inTeam(CY, ids.depot))
        expect(writes).toBe(2)
        // Logged once, however often it is tried again.
        expect(logged).toHaveLength(1)
        expect(await rows()).toEqual([])
    })

    it('remembers a sign-in the database declined for an erasure of the person', async () => {
        const db = fakeDb.getDb()
        const [erasure] = await db
            .insertInto('personal_data_requests')
            .values({
                tenant_id: ids.tenantId,
                kind: 'erase',
                state: 'running',
                subject_user_id: CY.id,
                subject_emails: [CY.email],
                requested_by: CY.id,
            })
            .returning('id')
            .execute()
        try {
            const recorder = signInAudit(counted(), { fixed: false })
            await recorder.seen(inTeam(CY, ids.depot))
            await recorder.seen(inTeam(CY, ids.depot))
            expect(writes).toBe(1)
            expect(await rows()).toEqual([])
        } finally {
            await db.deleteFrom('personal_data_requests').where('id', '=', erasure!.id).execute()
        }
    })

    it('does not remember a session first seen in a team with no standing, so it is recorded once it has some', async () => {
        const recorder = signInAudit(counted(), { fixed: false })
        await recorder.seen({ user: CY, org: null })
        await recorder.seen(inTeam({ ...CY, role: 'none' }, ids.depot))
        expect(writes).toBe(0)
        await recorder.seen(inTeam(CY, ids.depot))
        expect(writes).toBe(1)
        expect(await rows()).toHaveLength(1)
    })

    it('forgets what it settled when the Simulator resets the world, and past its bound', async () => {
        const recorder = signInAudit(counted(), { fixed: false })
        await recorder.seen(inTeam(CY, ids.depot))
        forgetSignIns()
        await recorder.seen(inTeam(CY, ids.depot))
        expect(writes).toBe(2)
        // Still one row: the index holds it once whatever the process remembers.
        expect(await rows()).toHaveLength(1)
        expect(REMEMBERED).toBe(10_000)
    })
})

describe('a simulated sign-in, through the configured auth port', () => {
    it('records the session once in the team it acts in, from getCurrentUser and requireUser alike', async () => {
        const { simulatedAuth } = await import('./fake/simulated-auth')
        const { signInAsWorldControl } = await import('./fake/world-sign-in')
        await signInAsWorldControl('fixture-crew')
        const auth = simulatedAuth()
        const user = await auth.getCurrentUser()
        await auth.requireUser()
        await auth.getCurrentUser()
        const written = await rows()
        expect(written).toHaveLength(1)
        expect(written[0]).toMatchObject({
            org_id: ids.depot,
            actor_user_id: 'fixture-crew',
            detail: { session: sessionHash(user!.session!.id), startedAt: user!.session!.startedAt },
        })
        expect(JSON.stringify(written)).not.toContain(user!.session!.id)
        // A member list read for a credential is no sign-in.
        await auth.getMember('depot', 'fixture-lead', { tenantSlug: 'harbor' })
        expect(await rows()).toHaveLength(1)
        // A new sign-in is a new session: a row of its own.
        await signInAsWorldControl('fixture-crew')
        await auth.getCurrentUser()
        expect(await rows()).toHaveLength(2)
    })
})
