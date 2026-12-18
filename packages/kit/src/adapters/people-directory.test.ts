import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { simulatedProviderOrgId } from '../core/org-binding'
import { PEOPLE_DIRECTORY_MAX_IDS, type PeopleDirectoryRule } from '../core/people-directory'
import { orgIdForSlug } from '../db/org-lookup'
import { tenantIdForSlug } from '../db/tenant-lookup'
import type { AuthUser } from '../ports/auth'
import type { DbPort } from '../ports/db'
import { makeTestTmpDir } from '../testing/tmp-dir'
import {
    DECLINED_TTL_MS,
    FAILED_KEY_MS,
    FAILED_PROCESS_MS,
    noDirectory,
    peopleDirectoryOf,
    type PeopleDirectoryStrategy,
    type SeenSession,
    SIGHTING_TTL_MS,
    signInDirectory,
} from './people-directory'

// The people directory's `sign-in` strategy (safeinsights/sssb#474): who it records, what, how often, and how it
// fails; and its reader, by id, under the team's binding now.

/** The app's server-only seam, whose `peopleDirectoryRecords` a test sets (safeinsights/sssb#558). */
const serverSeam = vi.hoisted(() => ({ rule: undefined as unknown }))
vi.mock('@sssb/app-config/server', () => ({
    get peopleDirectoryRecords() {
        return serverSeam.rule
    },
}))
afterEach(() => {
    serverSeam.rule = undefined
})
const tmp = makeTestTmpDir('app-people-directory-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

const PERSON: AuthUser = {
    id: 'fixture-crew',
    name: 'Cy Rigger',
    email: 'cy.rigger@example.test',
    emailVerified: true,
    locale: 'es',
    role: 'member',
    tenantSlug: 'harbor',
    orgSlug: 'depot',
    restricted: false,
}

interface Ids {
    tenantId: string
    depot: string
    annex: string
}

let db: DbPort
let ids: Ids
/** How many tenant-scoped transactions the strategy opened: one per write. */
let writes = 0
/** What the next write does before it runs, when set. */
let beforeWrite: (() => Promise<void>) | null = null

beforeAll(async () => {
    const { fakeDb } = await import('./fake/db')
    await fakeDb.ready()
    const tenantId = (await tenantIdForSlug(fakeDb, 'harbor'))!
    ids = {
        tenantId,
        depot: (await orgIdForSlug(fakeDb, tenantId, 'depot'))!,
        annex: (await orgIdForSlug(fakeDb, tenantId, 'annex'))!,
    }
    db = {
        ...fakeDb,
        withTenant: async (tenant, fn) => {
            writes += 1
            if (beforeWrite) await beforeWrite()
            return fakeDb.withTenant(tenant, fn)
        },
    }
})

beforeEach(async () => {
    writes = 0
    beforeWrite = null
    await db.getDb().deleteFrom('people_directory').execute()
    await db.getDb().deleteFrom('personal_data_requests').execute()
})

/** A session under the provider's organizations, in the bound team `depot`. */
const inDepot = (user: Partial<AuthUser> = {}): SeenSession => ({
    user: { ...PERSON, ...user },
    org: { tenantId: ids.tenantId, orgId: ids.depot, providerOrgId: simulatedProviderOrgId('depot') },
})

const rows = () =>
    db
        .getDb()
        .selectFrom('people_directory')
        .select(['org_id', 'user_id', 'name', 'email', 'provider_org_id', 'first_seen_at', 'last_seen_at'])
        .orderBy('user_id')
        .execute()

function provider(options: { now?: () => number; log?: (message: string) => void } = {}): PeopleDirectoryStrategy {
    return signInDirectory(db, { orgSource: { kind: 'provider' }, ...options })
}

function fixed(rule?: PeopleDirectoryRule, options: { now?: () => number } = {}): PeopleDirectoryStrategy {
    return signInDirectory(db, {
        orgSource: { kind: 'fixed', homeOrgSlug: 'depot', role: 'none' },
        rule,
        ...options,
    })
}

describe('who the sign-in strategy records', () => {
    it('under the provider: a person with standing in the bound team, their name and verified address', async () => {
        await provider().seen!(inDepot())
        expect(await rows()).toMatchObject([
            {
                org_id: ids.depot,
                user_id: 'fixture-crew',
                name: 'Cy Rigger',
                email: 'cy.rigger@example.test',
                provider_org_id: simulatedProviderOrgId('depot'),
            },
        ])
    })

    it('never a name that is an address or their id, which a provider puts in place of a missing name', async () => {
        const strategy = provider()
        const cases: [string, Partial<AuthUser>][] = [
            ['fixture-a', { name: 'cy.rigger@example.test', email: 'cy.rigger@example.test', emailVerified: false }],
            ['fixture-b', { name: 'CY.RIGGER@example.test', email: 'cy.rigger@example.test' }],
            ['fixture-c', { name: 'someone.else@example.test' }],
            ['fixture-d', { name: 'fixture-d' }],
            ['fixture-e', { name: 'Ann\u0000 Bell\u0007' }],
        ]
        for (const [id, user] of cases) await strategy.seen!(inDepot({ id, ...user }))
        const names = Object.fromEntries((await rows()).map((row) => [row.user_id, row.name]))
        expect(names).toEqual({
            'fixture-a': null,
            'fixture-b': null,
            'fixture-c': null,
            'fixture-d': null,
            'fixture-e': 'Ann Bell',
        })
    })

    it('never an address the column would refuse, verified or not', async () => {
        await provider().seen!(inDepot({ email: 'not an address' }))
        expect((await rows())[0]!.email).toBe(null)
    })

    it('never an unverified address, and a name trimmed and held to 200 characters', async () => {
        await provider().seen!(inDepot({ emailVerified: false, name: `  ${'é'.repeat(250)}  ` }))
        const [row] = await rows()
        expect(row!.email).toBe(null)
        expect(Array.from(row!.name!).length).toBe(200)
        await provider().seen!(inDepot({ id: 'fixture-nameless', name: '   ' }))
        expect((await rows()).find((r) => r.user_id === 'fixture-nameless')!.name).toBe(null)
    })

    it('under the provider: nobody without standing, in no team, or without the bound row', async () => {
        const strategy = provider()
        await strategy.seen!(inDepot({ role: 'none' }))
        await strategy.seen!(inDepot({ id: 'fixture-a', orgSlug: '' }))
        await strategy.seen!({ user: { ...PERSON, id: 'fixture-b' }, org: null })
        await strategy.seen!(inDepot({ id: 'system:scheduler' }))
        expect(await rows()).toEqual([])
    })

    it('under a fixed org source: nobody without the app’s rule', async () => {
        await fixed().seen!({ user: PERSON, org: null })
        expect(await rows()).toEqual([])
    })

    it('under a fixed org source: only whom the rule admits with `true`, in the home org, under no binding', async () => {
        const asked: unknown[] = []
        const rule: PeopleDirectoryRule = (person) => {
            asked.push(person)
            if (person.userId === 'fixture-crew') return true
            if (person.userId === 'fixture-throws') throw new Error('the rule broke')
            return person.userId === 'fixture-false' ? false : undefined
        }
        const strategy = fixed(rule)
        for (const id of ['fixture-crew', 'fixture-false', 'fixture-undefined', 'fixture-throws']) {
            await strategy.seen!({ user: { ...PERSON, id, role: 'none' }, org: null })
        }
        expect(await rows()).toMatchObject([
            { org_id: ids.depot, user_id: 'fixture-crew', provider_org_id: null, name: 'Cy Rigger' },
        ])
        expect(asked[0]).toEqual({ userId: 'fixture-crew', tenantSlug: 'harbor', orgSlug: 'depot', role: 'none' })
    })

    it('off: records nothing and names nobody', async () => {
        expect(noDirectory.seen).toBeUndefined()
        expect(noDirectory.kind).toBe('off')
        expect(
            (await noDirectory.lookup({ tenantId: ids.tenantId, orgId: ids.depot, providerOrgId: null }, ['x'])).size,
        ).toBe(0)
    })
})

describe('a rule on the server-only seam (safeinsights/sssb#558)', () => {
    it('records an admin the deployment configures at their first sighting under a fixed org source', async () => {
        // What a deployment parameter holds: the user ids of the admins it configures. The abilities seam, which the
        // browser bundles, cannot read it; the server-only seam can.
        const configuredAdmins: readonly string[] = ['fixture-crew']
        // The deployment's strategy, built before the seam's rule is there, as the registry builds it while it loads:
        // the rule is looked up when a person is asked about, not when the strategy is built.
        const env = {
            AUTH_TENANCY: 'single',
            AUTH_TENANT_SLUG: 'harbor',
            AUTH_ORG_SOURCE: 'fixed',
            AUTH_HOME_ORG_SLUG: 'depot',
        }
        Object.assign(process.env, env)
        let strategy: PeopleDirectoryStrategy
        try {
            // A handle of its own, so the strategy is built here and not taken from another test's.
            strategy = peopleDirectoryOf({ ...db })
        } finally {
            for (const key of Object.keys(env)) delete process.env[key]
        }
        serverSeam.rule = ((person) => configuredAdmins.includes(person.userId)) satisfies PeopleDirectoryRule
        await strategy.seen!({ user: { ...PERSON, role: 'none' }, org: null })
        await strategy.seen!({ user: { ...PERSON, id: 'fixture-other', role: 'none' }, org: null })
        expect(await rows()).toMatchObject([
            { org_id: ids.depot, user_id: 'fixture-crew', provider_org_id: null, name: 'Cy Rigger' },
        ])
    })

    it('asks a declined person again after a few minutes, not an hour, so a rule that comes to admit them is heard', async () => {
        let at = 40_000_000
        const admitted = new Set<string>()
        const strategy = fixed((person) => admitted.has(person.userId), { now: () => at })
        const sighting = { user: { ...PERSON, role: 'none' as const }, org: null }
        await strategy.seen!(sighting)
        // The app's own data now names them (a row written on their first action), with the session unchanged.
        admitted.add(PERSON.id)
        at += DECLINED_TTL_MS - 1
        await strategy.seen!(sighting)
        expect(await rows()).toEqual([])
        at += 1
        await strategy.seen!(sighting)
        expect((await rows()).map((row) => row.user_id)).toEqual(['fixture-crew'])
        // A recorded sighting is still remembered for the hour.
        const before = writes
        at += DECLINED_TTL_MS
        await strategy.seen!(sighting)
        expect(writes).toBe(before)
        expect(DECLINED_TTL_MS).toBeLessThan(SIGHTING_TTL_MS)
    })
})

describe('how often it writes', () => {
    it('once per person per team per hour, again at once when the name or address changes', async () => {
        let at = 1_000_000
        const strategy = provider({ now: () => at })
        await strategy.seen!(inDepot())
        await strategy.seen!(inDepot())
        expect(writes).toBe(1)
        await strategy.seen!(inDepot({ name: 'Cy Rigger-Bell' }))
        expect(writes).toBe(2)
        expect((await rows())[0]!.name).toBe('Cy Rigger-Bell')
        at += SIGHTING_TTL_MS - 1
        await strategy.seen!(inDepot({ name: 'Cy Rigger-Bell' }))
        expect(writes).toBe(2)
        at += 1
        await strategy.seen!(inDepot({ name: 'Cy Rigger-Bell' }))
        expect(writes).toBe(3)
        // Another team is another sighting.
        await strategy.seen!({
            user: { ...PERSON, name: 'Cy Rigger-Bell', orgSlug: 'annex' },
            org: { tenantId: ids.tenantId, orgId: ids.annex, providerOrgId: simulatedProviderOrgId('annex') },
        })
        expect(writes).toBe(4)
        // Forgotten, it writes again.
        strategy.forget!()
        await strategy.seen!(inDepot({ name: 'Cy Rigger-Bell' }))
        expect(writes).toBe(5)
    })

    it('lands one person’s writes in order: a later sighting never comes before an earlier one', async () => {
        const strategy = provider()
        let release: () => void = () => {}
        beforeWrite = () => new Promise<void>((resolve) => (release = resolve))
        const first = strategy.seen!(inDepot({ name: 'First Name' }))
        await new Promise((resolve) => setTimeout(resolve, 20))
        beforeWrite = null
        const second = strategy.seen!(inDepot({ name: 'Second Name', emailVerified: false }))
        await new Promise((resolve) => setTimeout(resolve, 20))
        release()
        await Promise.all([first, second])
        expect((await rows()).map((row) => [row.name, row.email])).toEqual([['Second Name', null]])
    })

    it('writes nothing once its deadline has passed by the database’s clock', async () => {
        const { recordSighting } = await import('../db/people-directory')
        const sighting = {
            tenantId: ids.tenantId,
            orgId: ids.depot,
            userId: 'fixture-late',
            providerOrgId: null,
            name: 'Late',
            email: null,
        }
        expect(await recordSighting(db, sighting, new Date(Date.now() - 1_000))).toBe(false)
        expect(await rows()).toEqual([])
        // Nor one whose deadline is further ahead than a write is ever given (a server clock running ahead).
        expect(await recordSighting(db, sighting, new Date(Date.now() + 10 * 60_000))).toBe(false)
        expect(await rows()).toEqual([])
        expect(await recordSighting(db, sighting, new Date(Date.now() + 60_000))).toBe(true)
        expect((await rows()).length).toBe(1)
    })

    it('forgets on a Simulator reset in any copy of the module: every strategy in the process writes again', async () => {
        const { forgetSightings } = await import('./people-directory')
        const one = provider()
        const another = provider()
        await one.seen!(inDepot())
        await another.seen!(inDepot())
        expect(writes).toBe(2)
        await one.seen!(inDepot())
        await another.seen!(inDepot())
        expect(writes).toBe(2)
        forgetSightings()
        await one.seen!(inDepot())
        await another.seen!(inDepot())
        expect(writes).toBe(4)
    })

    it('shares one write among concurrent sightings of the same session', async () => {
        const strategy = provider()
        await Promise.all([strategy.seen!(inDepot()), strategy.seen!(inDepot()), strategy.seen!(inDepot())])
        expect(writes).toBe(1)
    })

    it('updates a row in place, keeps the first sighting, and never moves the last one back', async () => {
        await provider().seen!(inDepot())
        // A world clock that ran ahead (the Simulator's), then came back: the stored sightings are in the future.
        const ahead = new Date(Date.now() + 86_400_000)
        await db.getDb().updateTable('people_directory').set({ first_seen_at: ahead, last_seen_at: ahead }).execute()
        await provider().seen!(inDepot({ name: 'Cy Again' }))
        const [row] = await rows()
        expect(row!.name).toBe('Cy Again')
        expect(new Date(row!.first_seen_at).getTime()).toBe(ahead.getTime())
        expect(new Date(row!.last_seen_at).getTime()).toBe(ahead.getTime())
        expect((await rows()).length).toBe(1)
    })

    it('writes nothing while an erasure of the person is running or settling', async () => {
        for (const state of ['running', 'settling']) {
            await db.getDb().deleteFrom('personal_data_requests').execute()
            await db
                .getDb()
                .insertInto('personal_data_requests')
                .values({
                    tenant_id: ids.tenantId,
                    kind: 'erase',
                    state,
                    subject_user_id: PERSON.id,
                    subject_emails: [PERSON.email],
                    requested_by: PERSON.id,
                })
                .execute()
            await provider().seen!(inDepot())
            expect(`${state}: ${(await rows()).length}`).toBe(`${state}: 0`)
        }
        // Held, it has erased nothing yet: the sighting is recorded, and the erasure deletes it when it runs.
        await db.getDb().updateTable('personal_data_requests').set({ state: 'held' }).execute()
        await provider().seen!(inDepot())
        expect((await rows()).length).toBe(1)
    })
})

describe('how it fails', () => {
    it('logs a write the database refused by SQLSTATE and constraint alone, and holds off that person alone', async () => {
        let at = 5_000_000
        const logged: string[] = []
        const strategy = provider({ now: () => at, log: (message) => logged.push(message) })
        beforeWrite = async () => {
            throw Object.assign(new Error('Failing row contains (Cy Rigger, cy.rigger@example.test)'), {
                code: '23514',
                constraint: 'people_directory_seen_check',
                detail: 'Failing row contains (Cy Rigger, cy.rigger@example.test)',
            })
        }
        await expect(strategy.seen!(inDepot())).resolves.toBeUndefined()
        expect(logged).toEqual([
            '[people-directory] a sighting was not recorded: SQLSTATE 23514 (people_directory_seen_check)',
        ])
        beforeWrite = null
        // Everyone else is recorded as ever; the person is held off a while.
        await strategy.seen!(inDepot({ id: 'fixture-other' }))
        expect(writes).toBe(2)
        await strategy.seen!(inDepot())
        expect(writes).toBe(2)
        at += FAILED_KEY_MS
        await strategy.seen!(inDepot())
        expect(writes).toBe(3)
        expect(logged.length).toBe(1)
    })

    it('holds off the whole process a while when the database cannot take a write at all', async () => {
        for (const error of [
            Object.assign(new Error('connection lost'), { code: '08006' }),
            Object.assign(new Error('too many connections'), { code: '53300' }),
            new Error('socket hang up'),
        ]) {
            writes = 0
            let at = 9_000_000
            const logged: string[] = []
            const strategy = provider({ now: () => at, log: (message) => logged.push(message) })
            beforeWrite = async () => {
                throw error
            }
            await strategy.seen!(inDepot())
            beforeWrite = null
            at += FAILED_PROCESS_MS - 1
            await strategy.seen!(inDepot({ id: 'fixture-other' }))
            expect(`${error.message}: ${writes}`).toBe(`${error.message}: 1`)
            at += 1
            await strategy.seen!(inDepot({ id: 'fixture-other' }))
            expect(`${error.message}: ${writes}`).toBe(`${error.message}: 2`)
            expect(logged[0]).not.toContain(error.message)
        }
    })

    it('holds off only the person whose rule threw, unless the rule’s error says the database could not answer', async () => {
        let at = 12_000_000
        const logged: string[] = []
        const rule: PeopleDirectoryRule = (person) => {
            if (person.userId === 'fixture-broken') throw new TypeError('cannot read the rule’s own table of Cy Rigger')
            if (person.userId === 'fixture-down') throw Object.assign(new Error('connection lost'), { code: '08006' })
            return true
        }
        const strategy = signInDirectory(db, {
            orgSource: { kind: 'fixed', homeOrgSlug: 'depot', role: 'none' },
            rule,
            now: () => at,
            log: (message) => logged.push(message),
        })
        const as = (id: string) => ({ user: { ...PERSON, id, role: 'none' as const }, org: null })
        await strategy.seen!(as('fixture-broken'))
        // Logged as the rule's, by its class alone, never its message.
        expect(logged).toEqual(['[people-directory] peopleDirectoryRecords threw: TypeError'])
        // Everyone else is recorded at once; the person whose rule threw is held off a while, then asked again.
        await strategy.seen!(as('fixture-crew'))
        expect((await rows()).map((row) => row.user_id)).toEqual(['fixture-crew'])
        await strategy.seen!(as('fixture-broken'))
        expect(logged.length).toBe(1)
        at += FAILED_KEY_MS
        await strategy.seen!(as('fixture-broken'))
        expect(logged.length).toBe(2)
        // A rule whose own read lost the database holds off the process, as a write's would.
        await strategy.seen!(as('fixture-down'))
        await strategy.seen!(as('fixture-other'))
        expect((await rows()).map((row) => row.user_id)).toEqual(['fixture-crew'])
        at += FAILED_PROCESS_MS
        await strategy.seen!(as('fixture-other'))
        expect((await rows()).map((row) => row.user_id)).toEqual(['fixture-crew', 'fixture-other'])
    })

    it('reads a rule’s error for the database by SSSB’s own error or a code under it, never a code of Node’s or the app’s', async () => {
        const { DatabaseUnavailableError } = await import('../ports/errors')
        const cases: Array<[string, unknown, boolean]> = [
            ['the Data API resuming', new DatabaseUnavailableError('resuming'), true],
            ['a socket reset under a wrapper', new Error('read failed', { cause: { code: 'ECONNRESET' } }), true],
            ['a DNS lookup that will be retried', Object.assign(new Error('lookup'), { code: 'EAI_AGAIN' }), true],
            ['Node’s bad URL', Object.assign(new TypeError('Invalid URL'), { code: 'ERR_INVALID_URL' }), false],
            ['an app’s own code', Object.assign(new Error('not found'), { code: 'P2025' }), false],
            ['an app’s own E-code', Object.assign(new Error('invalid'), { code: 'EVALIDATION' }), false],
            ['a missing file', Object.assign(new Error('no such file'), { code: 'ENOENT' }), false],
            ['a refused row', Object.assign(new Error('check'), { code: '23514' }), false],
        ]
        for (const [what, thrown, pauses] of cases) {
            let at = 14_000_000
            const strategy = signInDirectory(db, {
                orgSource: { kind: 'fixed', homeOrgSlug: 'depot', role: 'none' },
                rule: (person) => {
                    if (person.userId === 'fixture-thrower') throw thrown
                    return true
                },
                now: () => at,
                log: () => {},
            })
            await db.getDb().deleteFrom('people_directory').execute()
            await strategy.seen!({ user: { ...PERSON, id: 'fixture-thrower', role: 'none' }, org: null })
            at += 1
            await strategy.seen!({ user: { ...PERSON, id: 'fixture-crew', role: 'none' }, org: null })
            expect(`${what}: ${(await rows()).length === 0}`).toBe(`${what}: ${pauses}`)
        }
    })

    it('holds a request at most a second, and logs the overrun once', async () => {
        const logged: string[] = []
        const strategy = provider({ log: (message) => logged.push(message) })
        beforeWrite = () => new Promise((resolve) => setTimeout(resolve, 1_500))
        const started = Date.now()
        await strategy.seen!(inDepot())
        expect(Date.now() - started).toBeLessThan(1_400)
        expect(logged).toEqual(['[people-directory] a sighting was not recorded: no answer within 1000 ms'])
        // The write lands later all the same.
        await new Promise((resolve) => setTimeout(resolve, 800))
        expect((await rows()).length).toBe(1)
        expect(logged.length).toBe(1)
    })
})

describe('the lifecycle of a write (round 2 of its review)', () => {
    it('remembers no stale write: the person is asked again a while later, not an hour', async () => {
        let at = 20_000_000
        let skew = -5 * 60_000
        const strategy = signInDirectory(db, {
            orgSource: { kind: 'provider' },
            now: () => at,
            wallClock: () => Date.now() + skew,
        })
        // A server clock five minutes behind the database's: the write's deadline has passed by the database's clock.
        await strategy.seen!(inDepot())
        expect(await rows()).toEqual([])
        skew = 0
        at += FAILED_KEY_MS
        await strategy.seen!(inDepot())
        expect((await rows()).length).toBe(1)
    })

    it('takes a rule that throws for no answer: asked again a while later, not an hour', async () => {
        let at = 30_000_000
        let broken = true
        const rule: PeopleDirectoryRule = () => {
            if (broken) throw new Error('the database is resuming')
            return true
        }
        const strategy = fixed(rule, { now: () => at })
        await strategy.seen!({ user: PERSON, org: null })
        expect(await rows()).toEqual([])
        broken = false
        at += FAILED_KEY_MS
        await strategy.seen!({ user: PERSON, org: null })
        expect((await rows()).length).toBe(1)
    })

    it('lets a Simulator reset reach a write already on its way: its failure is the old world’s', async () => {
        const { forgetSightings } = await import('./people-directory')
        const strategy = provider()
        let release: () => void = () => {}
        beforeWrite = () =>
            new Promise<void>((_resolve, reject) => {
                release = () => reject(Object.assign(new Error('the old world closed'), { code: '57P01' }))
            })
        const first = strategy.seen!(inDepot())
        await new Promise((resolve) => setTimeout(resolve, 20))
        forgetSightings()
        beforeWrite = null
        // A sighting after the reset does not join the write the reset let go of.
        await strategy.seen!(inDepot())
        expect(writes).toBe(2)
        release()
        await first
        await new Promise((resolve) => setTimeout(resolve, 20))
        // The old write's failure (the closed database) pauses nothing in the new world.
        await strategy.seen!(inDepot({ id: 'fixture-other' }))
        expect(writes).toBe(3)
    })

    it('joins a write on its way only while it is the person’s newest', async () => {
        const strategy = provider()
        let release: () => void = () => {}
        beforeWrite = () => new Promise<void>((resolve) => (release = resolve))
        const a = strategy.seen!(inDepot({ name: 'Name A' }))
        await new Promise((resolve) => setTimeout(resolve, 20))
        beforeWrite = null
        const b = strategy.seen!(inDepot({ name: 'Name B' }))
        const again = strategy.seen!(inDepot({ name: 'Name A' }))
        release()
        await Promise.all([a, b, again])
        expect((await rows()).map((row) => row.name)).toEqual(['Name A'])
    })

    it('takes a socket’s errno for a database it cannot reach, never for a SQLSTATE', async () => {
        let at = 40_000_000
        const logged: string[] = []
        const strategy = provider({ now: () => at, log: (message) => logged.push(message) })
        beforeWrite = async () => {
            throw Object.assign(new Error('write EPIPE'), { code: 'EPIPE', name: 'Error' })
        }
        await strategy.seen!(inDepot())
        beforeWrite = null
        expect(logged[0]).not.toContain('SQLSTATE')
        at += 1
        await strategy.seen!(inDepot({ id: 'fixture-other' }))
        expect(writes).toBe(1)
    })

    it('never a name holding an address anywhere, nor one made of invisible characters', async () => {
        const strategy = provider()
        await strategy.seen!(inDepot({ id: 'fixture-a', name: 'Ann <ann@example.test>' }))
        await strategy.seen!(inDepot({ id: 'fixture-b', name: '\u202e\u200b\u200d' }))
        await strategy.seen!(inDepot({ id: 'fixture-c', name: 'Ann\u200b Bell\u202e' }))
        const names = Object.fromEntries((await rows()).map((row) => [row.user_id, row.name]))
        expect(names).toEqual({ 'fixture-a': null, 'fixture-b': null, 'fixture-c': 'Ann Bell' })
    })
})

describe('the reader', () => {
    it('finds by id in one team, under the team’s binding now, and nothing else', async () => {
        const strategy = provider()
        await strategy.seen!(inDepot())
        await strategy.seen!(inDepot({ id: 'fixture-lead', name: 'Ada Keeper', email: 'ada.keeper@example.test' }))
        // A row recorded under a binding the team no longer has: an operator rebound it.
        await db
            .getDb()
            .updateTable('people_directory')
            .set({ provider_org_id: 'org_previous' })
            .where('user_id', '=', 'fixture-lead')
            .execute()
        const depot = { tenantId: ids.tenantId, orgId: ids.depot, providerOrgId: simulatedProviderOrgId('depot') }
        const found = await strategy.lookup(depot, ['fixture-crew', 'fixture-lead', 'erased:x', 'system:scheduler', ''])
        expect([...found.values()]).toEqual([
            { id: 'fixture-crew', name: 'Cy Rigger', email: 'cy.rigger@example.test' },
        ])
        // Another team of the tenant reads none of depot's rows.
        const annex = { tenantId: ids.tenantId, orgId: ids.annex, providerOrgId: simulatedProviderOrgId('annex') }
        expect((await strategy.lookup(annex, ['fixture-crew'])).size).toBe(0)
        // Under no binding (a fixed org source), only rows recorded under none.
        expect((await strategy.lookup({ ...depot, providerOrgId: null }, ['fixture-crew'])).size).toBe(0)
    })

    it(`takes at most ${PEOPLE_DIRECTORY_MAX_IDS} ids`, async () => {
        const scope = { tenantId: ids.tenantId, orgId: ids.depot, providerOrgId: null }
        const many = Array.from({ length: PEOPLE_DIRECTORY_MAX_IDS + 1 }, (_, i) => `user_${i}`)
        await expect(provider().lookup(scope, many)).rejects.toThrow(/at most 500 ids/)
        await expect(provider().lookup(scope, many.slice(1))).resolves.toBeInstanceOf(Map)
    })
})

describe("the Simulator's world", () => {
    it('is recorded again after a reset: the rows went with the world, so the memo goes too', async () => {
        const { fakeDb } = await import('./fake/db')
        const { peopleDirectoryOf } = await import('./people-directory')
        const { resetWorld } = await import('./fake/simulator-admin')
        const strategy = peopleDirectoryOf(fakeDb)
        expect(strategy.kind).toBe('sign-in')
        expect(peopleDirectoryOf(fakeDb)).toBe(strategy)
        const session = () => ({
            user: PERSON,
            org: { tenantId: ids.tenantId, orgId: ids.depot, providerOrgId: simulatedProviderOrgId('depot') },
        })
        await strategy.seen!(session())
        const count = async () =>
            (
                await fakeDb
                    .getDb()
                    .selectFrom('people_directory')
                    .select('id')
                    .where('user_id', '=', PERSON.id)
                    .execute()
            ).length
        expect(await count()).toBe(1)
        await resetWorld()
        await fakeDb.ready()
        // The reset world has new ids for its tenant and teams.
        const tenantId = (await tenantIdForSlug(fakeDb, 'harbor'))!
        ids = { ...ids, tenantId, depot: (await orgIdForSlug(fakeDb, tenantId, 'depot'))! }
        expect(await count()).toBe(0)
        await strategy.seen!(session())
        expect(await count()).toBe(1)
    })
})
