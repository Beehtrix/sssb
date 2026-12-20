// @vitest-environment node
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'
import type {
    SimulatorAgreements,
    SimulatorAudit,
    SimulatorEvents,
    SimulatorFlags,
    SimulatorHooks,
    SimulatorInbound,
    SimulatorLlm,
    SimulatorMessages,
    SimulatorMail,
    SimulatorSchedules,
    SimulatorSnapshots,
    SimulatorSummary,
} from './simulator-api'

// The Simulator's server host against SSSB's OWN seam (the fixture's seed world). Same throwaway data directory and
// mocked cookie jar as ./demo-presets.test.ts, and the `server-only` registry replaced by the simulated-mode one it
// would build, with a switch for the run mode so the real-mode 404 is tested on the same module.
const tmp = makeTestTmpDir('app-simulator-api-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

const mode = vi.hoisted(() => ({ simulated: true, demo: false }))
const cookieStore = new Map<string, { value: string }>()
vi.mock('next/headers', () => ({
    cookies: async () => ({
        get: (name: string) => cookieStore.get(name),
        set: (name: string, value: string) => cookieStore.set(name, { value }),
        delete: (name: string) => cookieStore.delete(name),
    }),
}))
vi.mock('../adapters/index', async () => ({
    get isSimulated() {
        return mode.simulated
    },
    get isDemoMode() {
        return mode.demo
    },
    auth: (await import('../adapters/fake/auth')).fakeAuth,
    db: (await import('../adapters/fake/db')).fakeDb,
    jobs: (await import('../adapters/fake/jobs')).fakeJobs,
    email: (await import('../adapters/fake/email')).fakeEmail,
    analytics: (await import('../adapters/fake/analytics')).fakeAnalytics,
    // The personal-data half of a clock move (a replay needs a log, which these tests keep none of).
    storageInUse: (await import('../adapters/fake/storage')).fakeStorage,
    erasureLog: null,
    personalDataExportMaxBytes: 1_000_000,
}))
// A preset's invite email is rendered with the server translator; its copy is not what is under test here.
vi.mock('next-intl/server', () => ({
    getTranslations: async () => (key: string) => key,
}))

const ORIGIN = 'http://localhost:3000/api/simulator'

async function call(path: string, init: RequestInit & { json?: unknown } = {}): Promise<Response> {
    const { simulatorApi } = await import('./simulator-api')
    const { json, ...rest } = init
    const request = new Request(`${ORIGIN}/${path}`, {
        ...rest,
        ...(json === undefined
            ? {}
            : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) }),
    })
    const segments = path.split('?')[0]!.split('/')
    return simulatorApi(request, { params: Promise.resolve({ path: segments }) })
}

// The module and everything it imports load once, here, not inside the first test's own timeout.
beforeAll(async () => {
    await import('./simulator-api')
}, 120_000)

beforeEach(() => {
    mode.simulated = true
    mode.demo = false
    cookieStore.clear()
})

describe('dispatch', () => {
    test('a real build answers 404 on every path, the known ones included', async () => {
        mode.simulated = false
        expect((await call('summary')).status).toBe(404)
        expect((await call('mail/clear', { json: {} })).status).toBe(404)
        expect((await call('snapshots')).status).toBe(404)
        expect((await call('reset', { json: {} })).status).toBe(404)
        expect((await call('presets', { json: { name: 'busy-harbor', locale: 'en' } })).status).toBe(404)
        expect((await call('events')).status).toBe(404)
        expect((await call('error-scenario')).status).toBe(404)
        expect(
            (
                await call('inbound/compose', {
                    json: { from: 'a@b.test', tenantSlug: 'harbor', orgSlug: 'depot', handler: 'support' },
                })
            ).status,
        ).toBe(404)
        expect(cookieStore.size).toBe(0)
    })

    test('a path it does not serve is 404, a prototype key included', async () => {
        expect((await call('hooks')).status).toBe(404)
        expect((await call('constructor')).status).toBe(404)
        expect((await call('mail/clear/extra', { json: {} })).status).toBe(404)
    })

    test('a known path with the wrong method is 405 and names the one it takes', async () => {
        const response = await call('summary', { method: 'POST', headers: { 'content-type': 'application/json' } })
        expect(response.status).toBe(405)
        expect(response.headers.get('allow')).toBe('GET')
        expect((await call('mail/clear')).status).toBe(405)
    })

    test('a POST that is not JSON is refused before it runs', async () => {
        const response = await call('viewpoint', {
            method: 'POST',
            headers: { 'content-type': 'text/plain' },
            body: JSON.stringify({ person: 'person:fixture-lead', locale: 'en' }),
        })
        expect(response.status).toBe(415)
        expect(cookieStore.size).toBe(0)
    })

    test.each(['cross-site', 'same-site'])('a JSON POST a browser marks %s is refused before it runs', async (site) => {
        const response = await call('viewpoint', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'sec-fetch-site': site },
            body: JSON.stringify({ person: 'person:fixture-lead', locale: 'en' }),
        })
        expect(response.status).toBe(403)
        expect(await response.json()).toEqual({ error: 'cross-site' })
        expect(cookieStore.size).toBe(0)
    })

    test.each([
        'reset',
        'snapshots',
        'snapshots/restore',
        'snapshots/delete',
        'flags',
        'agreements/bump',
        'presets',
        'inbound/compose',
        'webhooks/fail',
        'webhooks/run-due',
    ])('a %s POST that is not JSON is refused before it runs', async (path) => {
        const response = await call(path, {
            method: 'POST',
            headers: { 'content-type': 'text/plain' },
            body: JSON.stringify({ name: 'busy-harbor', locale: 'en', flag: 'jobs-held', enabled: true }),
        })
        expect(response.status).toBe(415)
    })
})

describe('where the people directory has seen someone', () => {
    const seenOf = async (id: string) =>
        ((await (await call('summary')).json()) as SimulatorSummary).people.find((p) => p.key === `person:${id}`)
            ?.lastSeen

    async function record(userId: string, tenantSlug: string, orgSlug: string, providerOrgId?: string) {
        const { fakeDb } = await import('../adapters/fake/db')
        const { orgBindingsForSlugs } = await import('../db/org-lookup')
        const { recordSighting } = await import('../db/people-directory')
        const [org] = await orgBindingsForSlugs(fakeDb, [orgSlug], tenantSlug)
        const sighting = {
            tenantId: org!.tenantId,
            orgId: org!.id,
            userId,
            providerOrgId: providerOrgId ?? org!.providerOrgId,
            name: null,
            email: null,
        }
        expect(await recordSighting(fakeDb, sighting, new Date(Date.now() + 60_000))).toBe(true)
    }

    test('the summary says where each person was last seen, and nothing for one never seen', async () => {
        await record('fixture-hand', 'harbor', 'depot')
        await record('fixture-hand', 'harbor', 'annex')
        const seen = await seenOf('fixture-hand')
        expect(seen).toEqual([
            { orgSlug: 'annex', at: expect.any(String) },
            { orgSlug: 'depot', at: expect.any(String) },
        ])
        expect(Date.now() - Date.parse(seen![0]!.at)).toBeLessThan(60_000)
        expect(await seenOf('fixture-crew')).toEqual([])
        // Seen in one team is seen there alone.
        await record('fixture-lead', 'harbor', 'annex')
        expect((await seenOf('fixture-lead'))?.map((s) => s.orgSlug)).toEqual(['annex'])
    })

    test("a row under a binding the team no longer has, or in another tenant, is not the person's sighting", async () => {
        await record('fixture-steward', 'harbor', 'steward', 'org_previous')
        // A harbor person's id on a row of lakeside's team: it is never asked there.
        await record('fixture-steward', 'lakeside', 'wharf')
        // A row of annex that carries steward's binding is annex's, not steward's, and annex does not read it.
        const { simulatedProviderOrgId } = await import('../core/org-binding')
        await record('fixture-steward', 'harbor', 'annex', simulatedProviderOrgId('steward'))
        expect(await seenOf('fixture-steward')).toEqual([])
    })
})

describe('a people directory that cannot be read', () => {
    test('leaves the summary its people, with no sightings', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { peopleDirectoryOf } = await import('../adapters/people-directory')
        const read = vi.spyOn(peopleDirectoryOf(fakeDb), 'lastSeen').mockRejectedValue(new Error('unreadable'))
        const log = vi.spyOn(console, 'error').mockImplementation(() => {})
        try {
            const response = await call('summary')
            expect(response.status).toBe(200)
            const { people } = (await response.json()) as SimulatorSummary
            expect(people.find((p) => p.key === 'person:fixture-hand')?.lastSeen).toEqual([])
            expect(log).toHaveBeenCalled()
        } finally {
            read.mockRestore()
            log.mockRestore()
        }
    })
})

describe('people', () => {
    test('the summary lists every seeded person, signed out', async () => {
        const body = (await (await call('summary')).json()) as SimulatorSummary
        expect(body.signedIn).toBe(false)
        expect(body.viewpoint).toBeNull()
        expect(body.people.map((person) => person.key)).toContain('person:fixture-lead')
        // The seeded accounts: an invite another test made is a row too, so it is not counted here.
        const seeded = body.people.filter((person) => person.key.startsWith('person:'))
        expect(seeded.length).toBeGreaterThan(0)
        expect(seeded.every((person) => person.status === 'active' && person.hasAccount)).toBe(true)
    })

    test('becoming a person signs this browser in as them', async () => {
        const response = await call('viewpoint', { json: { person: 'person:fixture-hand', locale: 'es' } })
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ redirectTo: '/es/dashboard' })
        const body = (await (await call('summary')).json()) as SimulatorSummary
        expect(body).toMatchObject({ signedIn: true, viewpoint: 'person:fixture-hand' })
    })

    test.each([
        ['/es/dockets?open=1', '/es/dockets?open=1'],
        ['https://elsewhere.example/', '/en/dashboard'],
        ['//elsewhere.example/', '/en/dashboard'],
        ['/\\elsewhere.example/', '/en/dashboard'],
        ['/\t/elsewhere.example/', '/en/dashboard'],
        ['javascript:alert(1)', '/en/dashboard'],
    ])('a remembered path %j lands on %j: only a path on this origin is answered', async (lastPath, redirectTo) => {
        const { updatePersonState } = await import('../adapters/fake/simulator')
        updatePersonState('person:fixture-crew', { lastPath })
        const response = await call('viewpoint', { json: { person: 'person:fixture-crew', locale: 'en' } })
        expect(await response.json()).toEqual({ redirectTo })
    })

    test.each([
        [{ person: 'person:fixture-lead', locale: 'xx' }, 'unknown locale'],
        [{ person: 'person:nobody', locale: 'en' }, 'unknown person'],
        [{ person: 'invited:nobody', locale: 'en' }, 'unknown invite'],
        [{ person: 'admin', locale: 'en' }, 'unsupported person key'],
        [{ locale: 'en' }, 'unsupported person key'],
    ])('an invalid viewpoint %j is 400 %s', async (json, error) => {
        const response = await call('viewpoint', { json })
        expect(response.status).toBe(400)
        expect(await response.json()).toEqual({ error })
    })
})

describe('an invited person', () => {
    test('is a People row without an account, and becoming them signs this browser out onto the welcome page', async () => {
        const { fakeAuth } = await import('../adapters/fake/auth')
        const { id } = await fakeAuth.createInvite({
            email: 'new.hand@example.test',
            role: 'member',
            orgSlug: 'wharf',
            acceptPageUrl: 'http://localhost:3000/en/accept-invite',
        })
        await call('viewpoint', { json: { person: 'person:fixture-lead', locale: 'en' } })

        const summary = (await (await call('summary')).json()) as SimulatorSummary
        expect(summary.people.find((person) => person.key === `invited:${id}`)).toMatchObject({
            name: null,
            status: 'invited',
            hasAccount: false,
            tenantSlug: 'lakeside',
        })

        const response = await call('viewpoint', { json: { person: `invited:${id}`, locale: 'es' } })
        expect(await response.json()).toEqual({ redirectTo: '/es' })
        const after = (await (await call('summary')).json()) as SimulatorSummary
        expect(after).toMatchObject({ signedIn: false, viewpoint: `invited:${id}` })

        // Their inbox is marked seen like an account's.
        expect((await call('mail/seen', { json: { person: `invited:${id}` } })).status).toBe(200)
        const { readSimulatorState } = await import('../adapters/fake/simulator')
        expect(readSimulatorState().people[`invited:${id}`]?.mailSeenAt).toEqual(expect.any(String))
    })
})

describe('mail', () => {
    test('scopes to one inbox, counts every inbox, and clears', async () => {
        const { fakeEmail } = await import('../adapters/fake/email')
        await fakeEmail.send({ to: 'ada.keeper@example.test', subject: 'For Ada', html: '<p>a</p>', text: 'a' })
        await fakeEmail.send({ to: 'bo.deckhand@example.test', subject: 'For Bo', html: '<p>b</p>', text: 'b' })

        const ada = (await (await call('mail?person=person:fixture-lead')).json()) as SimulatorMail
        expect(ada.emails.map((email) => email.subject)).toEqual(['For Ada'])
        expect(ada.allCount).toBe(2)
        const all = (await (await call('mail?all=1')).json()) as SimulatorMail
        expect(all.emails).toHaveLength(2)

        // Unread until seen.
        const unread = (await (await call('summary')).json()) as SimulatorSummary
        expect(unread.people.find((person) => person.key === 'person:fixture-lead')?.unreadMail).toBe(1)
        expect((await call('mail/seen', { json: { person: 'person:fixture-lead' } })).status).toBe(200)
        const seen = (await (await call('summary')).json()) as SimulatorSummary
        expect(seen.people.find((person) => person.key === 'person:fixture-lead')?.unreadMail).toBe(0)
        const adaSeen = (await (await call('mail?person=person:fixture-lead')).json()) as SimulatorMail
        expect(adaSeen.mailSeenAt).toEqual(expect.any(String))

        expect((await call('mail/clear', { json: {} })).status).toBe(204)
        expect(((await (await call('mail?all=1')).json()) as SimulatorMail).emails).toEqual([])
    })

    test.each(['{', 'null'])('mail/seen answers a body of %j with 400, never a 500', async (body) => {
        const response = await call('mail/seen', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body,
        })
        expect(response.status).toBe(400)
    })

    test('mail/seen refuses a key that names no one in the world, and writes nothing for it', async () => {
        expect((await call('mail/seen', { json: { person: 'everyone' } })).status).toBe(400)
        expect((await call('mail/seen', { json: { person: 'person:nobody' } })).status).toBe(400)
        expect((await call('mail/seen', { json: { person: 'invited:nobody' } })).status).toBe(400)
        const { readSimulatorState } = await import('../adapters/fake/simulator')
        expect(Object.keys(readSimulatorState().people)).not.toContain('person:nobody')
    })
})

describe('jobs and the clock', () => {
    // The world's database boots (pglite, migrations, seed) on first use: here, not inside the test's own timeout.
    beforeAll(async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        await fakeDb.ready()
    }, 120_000)

    test('lists the world, moves the clock within its bound, and resets it', async () => {
        const jobs = await call('jobs')
        expect(await jobs.json()).toMatchObject({ held: false })
        const { setFlag } = await import('../adapters/fake/analytics')
        const { JOBS_HELD_FLAG } = await import('../adapters/fake/jobs')
        setFlag(JOBS_HELD_FLAG, true)
        expect(await (await call('jobs')).json()).toMatchObject({ held: true })
        // A job held at queued, then run: run-pending says how many ran.
        const { fakeDb } = await import('../adapters/fake/db')
        const { fakeJobs } = await import('../adapters/fake/jobs')
        const { submitJob } = await import('../db/jobs')
        const tenant = await fakeDb
            .getDb()
            .selectFrom('tenants')
            .select('id')
            .where('slug', '=', 'harbor')
            .executeTakeFirstOrThrow()
        await submitJob(fakeDb, fakeJobs, { tenantId: tenant.id, orgId: null, kind: 'export-dockets', payload: {} })
        setFlag(JOBS_HELD_FLAG, false)
        expect(await (await call('jobs/run-pending', { json: {} })).json()).toEqual({ ran: 1 })

        expect((await call('clock', { json: { action: 'advance', deltaMs: 367 * 86_400_000 } })).status).toBe(400)
        expect((await call('clock', { json: { action: 'advance', deltaMs: -1 } })).status).toBe(400)
        expect((await call('clock', { json: { action: 'rewind' } })).status).toBe(400)
        expect((await call('clock', { json: [] })).status).toBe(400)

        const advanced = await call('clock', { json: { action: 'advance', deltaMs: 3_600_000 } })
        expect(advanced.status).toBe(200)
        // Due webhook deliveries run with due schedules, at the world's new "now".
        expect(await advanced.json()).toMatchObject({
            ok: true,
            clockOffsetMs: 3_600_000,
            spawned: expect.any(Number),
            deliveries: expect.any(Object),
            // Due erasures and copies run beside them (safeinsights/sssb#101); no log is kept here, so no replay.
            personalData: { ran: expect.any(Number), failed: expect.any(Number) },
            erasureReplay: null,
        })
        const schedules = (await (await call('schedules')).json()) as SimulatorSchedules
        expect(schedules.clockOffsetMs).toBe(3_600_000)

        expect(await (await call('clock', { json: { action: 'reset' } })).json()).toMatchObject({ clockOffsetMs: 0 })

        // A year at a time, but never past a century ahead in all.
        const YEAR = 366 * 86_400_000
        for (let year = 0; year < 100; year++) {
            expect((await call('clock', { json: { action: 'advance', deltaMs: YEAR } })).status).toBe(200)
        }
        expect((await call('clock', { json: { action: 'advance', deltaMs: 1 } })).status).toBe(400)
        expect(await (await call('clock', { json: { action: 'reset' } })).json()).toMatchObject({ clockOffsetMs: 0 })
        expect(await (await call('schedules/run-due', { json: {} })).json()).toMatchObject({ ok: true, spawned: 0 })
    })

    // safeinsights/sssb#135 through this host, which is what the Simulator moves time with since it took over the clock
    // and run-due routes: moving the clock past a failed attempt's backoff starts its next attempt.
    test("moving the clock past a failed attempt's backoff starts its next attempt, and run-due alone does not", async () => {
        // Its own starting point, whatever an earlier test in this block left: jobs not held, the clock at real time.
        const { setFlag } = await import('../adapters/fake/analytics')
        const { JOBS_HELD_FLAG } = await import('../adapters/fake/jobs')
        setFlag(JOBS_HELD_FLAG, false)
        expect(await (await call('clock', { json: { action: 'reset' } })).json()).toMatchObject({ clockOffsetMs: 0 })
        const { fakeDb } = await import('../adapters/fake/db')
        const { fakeJobs } = await import('../adapters/fake/jobs')
        const { submitJob } = await import('../db/jobs')
        const db = fakeDb.getDb()
        const tenant = await db
            .selectFrom('tenants')
            .select('id')
            .where('slug', '=', 'harbor')
            .executeTakeFirstOrThrow()
        const org = await db
            .selectFrom('organizations')
            .select('id')
            .where('tenant_id', '=', tenant.id)
            .where('slug', '=', 'depot')
            .executeTakeFirstOrThrow()
        // `flaky-dockets` retries after a minute (the fixture's `jobRetry`); this one fails its first attempt only.
        const { id } = await submitJob(fakeDb, fakeJobs, {
            tenantId: tenant.id,
            orgId: org.id,
            kind: 'flaky-dockets',
            payload: { failTimes: 1 },
        })
        const attempts = () =>
            db
                .selectFrom('jobs')
                .select(['attempt', 'status'])
                .where((eb) => eb.or([eb('id', '=', id), eb('retry_of', '=', id)]))
                .orderBy('attempt', 'asc')
                .execute()
        expect(await attempts()).toEqual([
            { attempt: 1, status: 'failed' },
            { attempt: 2, status: 'queued' },
        ])

        // Not due yet: running what is due without moving the clock leaves the retry waiting.
        expect(await (await call('schedules/run-due', { json: {} })).json()).toMatchObject({
            retries: { started: 0, failed: 0 },
        })
        expect((await attempts())[1]).toEqual({ attempt: 2, status: 'queued' })

        // Past its delay, the clock route starts it, and the simulated runner runs it to its end.
        const moved = await call('clock', { json: { action: 'advance', deltaMs: 120_000 } })
        expect(await moved.json()).toMatchObject({ ok: true, retries: { started: 1, failed: 0 } })
        expect(await attempts()).toEqual([
            { attempt: 1, status: 'failed' },
            { attempt: 2, status: 'completed' },
        ])
        expect(await (await call('clock', { json: { action: 'reset' } })).json()).toMatchObject({ clockOffsetMs: 0 })
    })
})

describe('the subsystem tabs', () => {
    beforeAll(async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        await fakeDb.ready()
    }, 120_000)

    test('events lists what the world captured, and carries no flags', async () => {
        const { fakeAnalytics } = await import('../adapters/fake/analytics')
        await fakeAnalytics.capture('docket_opened', { org: 'depot' }, 'fixture-lead')
        const body = (await (await call('events')).json()) as SimulatorEvents
        expect(body.events.map((event) => event.event)).toContain('docket_opened')
        expect(Object.keys(body)).toEqual(['events'])
        expect(Array.isArray(((await (await call('audit')).json()) as SimulatorAudit).audit)).toBe(true)
    })

    test('messages lists every caught SMS', async () => {
        const { fakeSendSms } = await import('../adapters/fake/sms')
        await fakeSendSms({
            to: 'Ada Keeper',
            body: 'The crane is fixed.',
            kind: 'fixture.notice',
            recipientId: 'x',
        } as never)
        const body = (await (await call('messages')).json()) as SimulatorMessages
        expect(body.messages.map((message) => message.body)).toContain('The crane is fixed.')
    })

    test('llm shows which fixture answered each recent call, newest first, beside every fixture', async () => {
        const { clearCaughtLlmRequests, fakeLlm } = await import('../adapters/fake/llm')
        clearCaughtLlmRequests()
        await fakeLlm.complete({ purpose: 'fixture-echo', messages: [{ role: 'user', content: 'first' }] })
        await expect(
            fakeLlm.complete({ purpose: 'fixture-unrecorded', messages: [{ role: 'user', content: 'second' }] }),
        ).rejects.toThrow()
        const body = (await (await call('llm')).json()) as SimulatorLlm
        expect(body.calls.map((c) => [c.question, c.call])).toEqual([
            ['second', 'complete'],
            ['first', 'complete'],
        ])
        expect(body.calls[0]!.answer).toMatchObject({ error: expect.stringMatching(/fixture-unrecorded/) })
        expect(body.calls[1]!.answer).toMatchObject({ entry: 'default', match: 'default', failure: null })
        // The fixture's own directory (APP_FIXTURES_DIR, the `kit` project's), every purpose in it.
        expect(body.fixtures.map((f) => f.purpose)).toEqual(['fixture-echo'])
        expect(body.fixtures[0]!.entries.map((e) => e.name)).toEqual(['default'])
        expect(Object.keys(body)).toEqual(['calls', 'fixtures', 'recordCommand'])
    })

    test('llm calls an unanswered call pending only while it is fresh, and never one from before answers', async () => {
        const { clearCaughtLlmRequests } = await import('../adapters/fake/llm')
        clearCaughtLlmRequests()
        const dir = path.join(tmp, 'llm-requests')
        const caught = (id: string, at: string, call?: string) => ({
            id,
            at,
            purpose: 'fixture-echo',
            ...(call ? { call } : {}),
            system: null,
            messages: [{ role: 'user', content: id }],
            tools: null,
        })
        const { writeFileSync } = await import('node:fs')
        const now = new Date().toISOString()
        writeFileSync(
            path.join(dir, '1-1-000001.json'),
            JSON.stringify(caught('1-1-000001', '2026-01-01T00:00:00.000Z', 'complete')),
        )
        writeFileSync(path.join(dir, '1-1-000002.json'), JSON.stringify(caught('1-1-000002', now)))
        writeFileSync(path.join(dir, '1-1-000003.json'), JSON.stringify(caught('1-1-000003', now, 'stream')))
        const body = (await (await call('llm')).json()) as SimulatorLlm
        expect(body.calls.map((c) => [c.question, c.pending])).toEqual([
            ['1-1-000003', true],
            ['1-1-000002', false],
            ['1-1-000001', false],
        ])
    })

    test('inbound offers the fixture handler, and compose takes mail in through it', async () => {
        const offered = (await (await call('inbound')).json()) as SimulatorInbound
        expect(offered.handlers).toEqual(['support'])
        expect(offered.orgs).toContainEqual(expect.objectContaining({ slug: 'depot', tenantSlug: 'harbor' }))
        expect(offered.domain).toEqual(expect.any(String))

        const response = await call('inbound/compose', {
            json: {
                from: 'bo.deckhand@example.test',
                tenantSlug: 'harbor',
                orgSlug: 'depot',
                handler: 'support',
                subject: 'Bollard seven is loose',
                body: 'It wobbles at high tide.',
            },
        })
        expect(response.status).toBe(200)
        expect(await response.json()).toMatchObject({ ok: true, outcome: { status: 'handled', handler: 'support' } })
        const after = (await (await call('inbound')).json()) as SimulatorInbound
        expect(after.inbound.map((row) => row.subject)).toContain('Bollard seven is loose')

        // Composed as not signed by its domain, the same member's mail reaches the handler with no sender to match: the
        // fixture's handler files it unmatched, as a deployment does for a domain that does not sign its mail.
        const unsigned = await call('inbound/compose', {
            json: {
                from: 'bo.deckhand@example.test',
                tenantSlug: 'harbor',
                orgSlug: 'depot',
                handler: 'support',
                subject: 'Unsigned',
                body: '',
                senderAuthenticated: false,
            },
        })
        expect(await unsigned.json()).toMatchObject({ outcome: { status: 'unmatched', handler: 'support' } })

        // A handler the app does not register is intake's to judge: kept, unmatched, never a server error.
        const unknown = await call('inbound/compose', {
            json: {
                from: 'bo.deckhand@example.test',
                tenantSlug: 'harbor',
                orgSlug: 'depot',
                handler: 'nobody',
                subject: 'Hi',
                body: '',
            },
        })
        expect(await unknown.json()).toMatchObject({ outcome: { status: 'unmatched' } })

        // The address names the team's tenant: the same slug under another tenant reaches no team, and files nothing.
        const elsewhere = await call('inbound/compose', {
            json: {
                from: 'bo.deckhand@example.test',
                tenantSlug: 'lakeside',
                orgSlug: 'depot',
                handler: 'support',
                subject: 'Wrong harbour',
                body: '',
            },
        })
        expect(await elsewhere.json()).toMatchObject({ outcome: { status: 'unmatched', stored: false } })
    })

    test.each([
        [{}],
        [{ from: 'a@b.test', tenantSlug: 'harbor', orgSlug: 'depot' }],
        [{ from: 'a@b.test', orgSlug: 'depot', handler: 'support' }],
        [{ from: '  ', tenantSlug: 'harbor', orgSlug: 'depot', handler: 'support' }],
        [[]],
        [{ from: 'a@b.test', tenantSlug: 'harbor', orgSlug: 'depot', handler: 'support', body: 'x'.repeat(100_001) }],
        [{ from: 'a@b.test', tenantSlug: 'harbor', orgSlug: 'depot', handler: 'support', subject: 'x'.repeat(1_001) }],
        [{ from: `${'x'.repeat(320)}@b.test`, tenantSlug: 'harbor', orgSlug: 'depot', handler: 'support' }],
    ])('compose refuses %j', async (json) => {
        expect((await call('inbound/compose', { json })).status).toBe(400)
    })

    test('webhooks delivers what is due with its signature, and a failing endpoint fails its delivery', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { createEndpoint, enqueueWebhookEvent } = await import('../db/webhooks')
        const { worldNow } = await import('../adapters/fake/clock')
        const raw = fakeDb.getDb()
        const tenant = await raw
            .selectFrom('tenants')
            .select('id')
            .where('slug', '=', 'harbor')
            .executeTakeFirstOrThrow()
        const org = await raw
            .selectFrom('organizations')
            .select('id')
            .where('slug', '=', 'depot')
            .executeTakeFirstOrThrow()
        const { id: endpointId } = await createEndpoint(fakeDb, {
            tenantId: tenant.id,
            orgId: org.id,
            url: 'https://harbor.example.test/hook',
            eventKinds: ['docket.filed'],
            secret: 'whsec_fixture',
            createdBy: 'test',
        })
        const emit = () =>
            enqueueWebhookEvent(
                fakeDb,
                {
                    tenantId: tenant.id,
                    orgId: org.id,
                    kind: 'docket.filed',
                    payload: { docketId: 'd1', label: 'crane', orgId: org.id },
                },
                worldNow(),
            )

        await emit()
        const ran = (await (await call('webhooks/run-due', { json: {} })).json()) as { deliveries: unknown }
        expect(ran.deliveries).toMatchObject({ delivered: 1, failed: 0 })
        const listed = (await (await call('webhooks')).json()) as SimulatorHooks
        expect(listed.endpoints.map((endpoint) => endpoint.id)).toContain(endpointId)
        const delivered = listed.deliveries.find((delivery) => delivery.status === 'delivered')
        expect(delivered?.signature).toEqual(expect.stringContaining('v1='))
        expect(JSON.parse(delivered?.body ?? '{}')).toMatchObject({ kind: 'docket.filed' })

        expect(await (await call('webhooks/fail', { json: { endpointId, failing: true } })).json()).toEqual({
            ok: true,
            failing: true,
        })
        expect(((await (await call('webhooks')).json()) as SimulatorHooks).failingEndpointIds).toEqual([endpointId])
        await emit()
        expect(await (await call('webhooks/run-due', { json: {} })).json()).toMatchObject({
            deliveries: { delivered: 0, failed: 1 },
        })
        await call('webhooks/fail', { json: { endpointId, failing: false } })
        expect(((await (await call('webhooks')).json()) as SimulatorHooks).failingEndpointIds).toEqual([])
    })

    test.each([
        [{ endpointId: '6f1c2a3e-0b4d-4e5f-8a9b-1c2d3e4f5a6b' }],
        [{ endpointId: 7, failing: true }],
        [{ endpointId: 'x'.repeat(10_000), failing: true }],
    ])('webhooks/fail refuses %j and stores nothing', async (json) => {
        expect((await call('webhooks/fail', { json })).status).toBe(400)
        expect(((await (await call('webhooks')).json()) as SimulatorHooks).failingEndpointIds).toEqual([])
    })

    test('error-scenario shows an event before and after scrubbing', async () => {
        const body = (await (await call('error-scenario')).json()) as {
            raw: { request: { headers: Record<string, string> } }
            scrubbed: unknown
        }
        expect(body.raw.request.headers['authorization']).toEqual(expect.stringContaining('Bearer'))
        expect(JSON.stringify(body.scrubbed)).not.toContain('SECRET_')
        expect(JSON.stringify(body.scrubbed)).not.toContain('user@example.com')
    })
})

describe('bounds (safeinsights/sssb#203)', () => {
    test.each(['ticker', 'webhook-secret', 'service-token', 'actors/builds'])(
        'never serves %s, which only a route of the app may, behind gates of its own',
        async (path) => {
            expect((await call(path)).status).toBe(404)
            expect((await call(path, { json: { action: 'start', seconds: 5 } })).status).toBe(404)
        },
    )

    describe('on every simulated server but a hosted demo: next dev, an e2e build', () => {
        test.each(['rebound.example', 'devbox.local', 'localhost.rebound.example'])(
            'refuses every call addressed to %s, a read and a POST alike, before it runs',
            async (host) => {
                const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
                const read = await call('mail?all=1', { headers: { host: `${host}:3000` } })
                expect(read.status).toBe(403)
                expect(await read.json()).toEqual({ error: 'dev-host' })
                const viewpoint = await call('viewpoint', {
                    method: 'POST',
                    headers: {
                        host: `${host}:3000`,
                        'content-type': 'application/json',
                        origin: `http://${host}:3000`,
                    },
                    body: JSON.stringify({ person: 'person:fixture-lead', locale: 'en' }),
                })
                expect(viewpoint.status).toBe(403)
                expect(cookieStore.size).toBe(0)
                warn.mockRestore()
            },
        )

        test.each([
            'localhost:3000',
            'showcase.app.localhost:3000',
            '127.0.0.1:3000',
            '[::1]:3000',
            '192.168.1.20:3000',
        ])('answers a call addressed to %s', async (host) => {
            expect((await call('snapshots', { headers: { host } })).status).toBe(200)
        })
    })

    test('a hosted demo, served under a name of its own, is asked neither its host nor an Origin', async () => {
        mode.demo = true
        expect((await call('snapshots', { headers: { host: 'demo.example.org' } })).status).toBe(200)
        const response = await call('mail/clear', {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                host: 'demo.example.org',
                origin: 'https://demo.example.org',
            },
            body: '{}',
        })
        expect(response.status).toBeLessThan(300)
    })

    test.each([
        ['another host', 'http://evil.example:3000'],
        ['another port of the same host', 'http://localhost:8080'],
        ['no origin at all', 'null'],
        ['one that does not parse', 'not a url'],
    ])('a POST whose Origin is %s (%s) is refused before it runs', async (_, origin) => {
        const response = await call('viewpoint', {
            method: 'POST',
            headers: { 'content-type': 'application/json', host: 'localhost:3000', origin },
            body: JSON.stringify({ person: 'person:fixture-lead', locale: 'en' }),
        })
        expect(response.status).toBe(403)
        expect(await response.json()).toEqual({ error: 'cross-origin' })
        expect(cookieStore.size).toBe(0)
    })

    test.each([
        ['localhost:3000', 'http://localhost:3000'],
        ['192.168.1.20:3000', 'http://192.168.1.20:3000'],
        ['localhost:80', 'http://localhost'],
        ['localhost:3000', undefined],
        // The scheme is not compared: behind a local TLS proxy the server cannot tell it.
        ['localhost:3000', 'https://localhost:3000'],
    ])('a POST addressed to %s from %s runs', async (host, origin) => {
        const response = await call('mail/clear', {
            method: 'POST',
            headers: { 'content-type': 'application/json', host, ...(origin ? { origin } : {}) },
            body: '{}',
        })
        expect(response.status).toBeLessThan(300)
    })
})

// Last, because a reset, a restore and a preset each rewrite the whole world under the tests above.
describe('snapshots, flags, agreements and presets', () => {
    beforeAll(async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        await fakeDb.ready()
    }, 120_000)

    async function flagOn(flag: string): Promise<boolean | undefined> {
        const body = (await (await call('flags')).json()) as SimulatorFlags
        return body.flags.find((candidate) => candidate.flag === flag)?.enabled
    }

    test('flags lists every known flag and sets one, and refuses one it does not know', async () => {
        const { KNOWN_FLAGS } = await import('../adapters/fake/analytics')
        const body = (await (await call('flags')).json()) as SimulatorFlags
        expect(body.flags.map((flag) => flag.flag)).toEqual(KNOWN_FLAGS)
        expect(await flagOn('jobs-held')).toBe(false)

        expect(await (await call('flags', { json: { flag: 'jobs-held', enabled: true } })).json()).toEqual({ ok: true })
        expect(await flagOn('jobs-held')).toBe(true)

        expect((await call('flags', { json: { flag: 'no-such-flag', enabled: true } })).status).toBe(400)
        expect((await call('flags', { json: { flag: 'jobs-held', enabled: 'yes' } })).status).toBe(400)
        expect((await call('flags', { json: [] })).status).toBe(400)
    })

    test('a refused POST changes nothing', async () => {
        await call('flags', { json: { flag: 'jobs-held', enabled: true } })
        const refused = await call('flags', {
            method: 'POST',
            headers: { 'content-type': 'text/plain' },
            body: JSON.stringify({ flag: 'jobs-held', enabled: false }),
        })
        expect(refused.status).toBe(415)
        expect(await flagOn('jobs-held')).toBe(true)
    })

    test('a reset puts the world back to the seed', async () => {
        await call('flags', { json: { flag: 'jobs-held', enabled: true } })
        expect((await call('reset', { json: {} })).status).toBe(204)
        expect(await flagOn('jobs-held')).toBe(false)
    })

    test('a snapshot saves the world, restores it, and is deleted', async () => {
        await call('flags', { json: { flag: 'demo-banner', enabled: true } })
        expect((await call('snapshots', { json: { name: 'harbor-noon' } })).status).toBe(204)
        const listed = (await (await call('snapshots')).json()) as SimulatorSnapshots
        expect(listed.snapshots).toEqual([{ name: 'harbor-noon', at: expect.any(String) }])

        await call('flags', { json: { flag: 'demo-banner', enabled: false } })
        expect((await call('snapshots/restore', { json: { name: 'harbor-noon' } })).status).toBe(204)
        expect(await flagOn('demo-banner')).toBe(true)

        expect((await call('snapshots/delete', { json: { name: 'harbor-noon' } })).status).toBe(204)
        expect(((await (await call('snapshots')).json()) as SimulatorSnapshots).snapshots).toEqual([])
        expect((await call('snapshots/restore', { json: { name: 'harbor-noon' } })).status).toBe(404)
        expect((await call('snapshots/delete', { json: { name: 'harbor-noon' } })).status).toBe(404)
    })

    test.each([
        [{}, 400],
        [{ name: 7 }, 400],
        // A name outside the world-start pattern, and one a tour reads as another start: the reset, or a preset.
        [{ name: 'Harbor Noon' }, 403],
        [{ name: '../escape' }, 403],
        [{ name: 'reset' }, 403],
        [{ name: 'busy-harbor' }, 403],
    ])('saving a snapshot as %j is refused with %i', async (json, status) => {
        expect((await call('snapshots', { json })).status).toBe(status)
        expect(((await (await call('snapshots')).json()) as SimulatorSnapshots).snapshots).toEqual([])
    })

    test('a hosted demo saves and deletes no snapshot, and still restores one and resets', async () => {
        expect((await call('snapshots', { json: { name: 'kept-start' } })).status).toBe(204)
        mode.demo = true
        const save = await call('snapshots', { json: { name: 'visitor-made' } })
        expect(save.status).toBe(403)
        expect(await save.json()).toEqual({ error: 'hosted-demo' })
        expect((await call('snapshots', { json: { name: 'kept-start' } })).status).toBe(403)
        expect((await call('snapshots/delete', { json: { name: 'kept-start' } })).status).toBe(403)
        expect(((await (await call('snapshots')).json()) as SimulatorSnapshots).snapshots.map((s) => s.name)).toEqual([
            'kept-start',
        ])
        expect((await call('snapshots/restore', { json: { name: 'kept-start' } })).status).toBe(204)
        expect((await call('reset', { json: {} })).status).toBe(204)
        mode.demo = false
        expect((await call('snapshots/delete', { json: { name: 'kept-start' } })).status).toBe(204)
    })

    test('a save under a new name past the cap is 409 and writes nothing; an overwrite is not', async () => {
        const { MAX_SNAPSHOTS } = await import('../adapters/fake/simulator-admin')
        // Directories stand in for saved snapshots: the cap counts what the store holds, however it got there.
        const root = path.join(tmp, 'snapshots')
        const fillers = Array.from({ length: MAX_SNAPSHOTS }, (_, i) => `filler-${i}`)
        for (const name of fillers) mkdirSync(path.join(root, name), { recursive: true })
        try {
            const refused = await call('snapshots', { json: { name: 'one-more' } })
            expect(refused.status).toBe(409)
            expect(await refused.json()).toEqual({ error: 'snapshot-limit', limit: MAX_SNAPSHOTS })
            expect(existsSync(path.join(root, 'one-more'))).toBe(false)
            expect((await call('snapshots', { json: { name: 'filler-0' } })).status).toBe(204)
        } finally {
            for (const name of fillers) rmSync(path.join(root, name), { recursive: true, force: true })
        }
    })

    test("agreements lists every tenant's, and a bump moves one to its next version", async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        // A reset above closed the world's database; it opens again on first use.
        await fakeDb.ready()
        const raw = fakeDb.getDb()
        const tenant = await raw
            .selectFrom('tenants')
            .select('id')
            .where('slug', '=', 'harbor')
            .executeTakeFirstOrThrow()
        const { id } = await raw
            .insertInto('agreements')
            .values({
                tenant_id: tenant.id,
                kind: 'tos',
                title: 'Harbor rules',
                body_md: 'Mind the lines.',
                gating: 'block-all',
            })
            .returning('id')
            .executeTakeFirstOrThrow()

        const before = (await (await call('agreements')).json()) as SimulatorAgreements
        expect(before.agreements).toEqual([
            expect.objectContaining({
                id,
                tenantSlug: 'harbor',
                version: 1,
                currentAcceptances: 0,
                totalAcceptances: 0,
            }),
        ])
        expect(await (await call('agreements/bump', { json: { agreementId: id } })).json()).toEqual({ version: 2 })
        const after = (await (await call('agreements')).json()) as SimulatorAgreements
        expect(after.agreements[0]?.version).toBe(2)

        expect((await call('agreements/bump', { json: {} })).status).toBe(400)
        expect((await call('agreements/bump', { json: { agreementId: 'a1' } })).status).toBe(400)
        const unknown = await call('agreements/bump', { json: { agreementId: '00000000-0000-4000-8000-000000000000' } })
        expect(unknown.status).toBe(404)
    })

    test('a preset replays its script and signs this browser in as its viewpoint', async () => {
        const response = await call('presets', { json: { name: 'busy-harbor', locale: 'es' } })
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ redirectTo: '/es/dashboard' })
        const summary = (await (await call('summary')).json()) as SimulatorSummary
        expect(summary).toMatchObject({ signedIn: true, viewpoint: 'person:fixture-hand' })
        // Its `flag` step, through the fixture's own half of that kind.
        expect(await flagOn('jobs-held')).toBe(true)
    })

    test("a preset's invite links name the app's public origin, never the request's own host", async () => {
        const { clearCaughtEmails, listCaughtEmails } = await import('../adapters/fake/email')
        clearCaughtEmails()
        vi.stubEnv('PUBLIC_ORIGIN', 'https://app.example.org')
        try {
            expect((await call('presets', { json: { name: 'busy-harbor', locale: 'en' } })).status).toBe(200)
        } finally {
            vi.unstubAllEnvs()
        }
        const links = listCaughtEmails().flatMap(
            (mail) => mail.html.match(/https?:\/\/[^"'\s<]*accept-invite[^"'\s<]*/g) ?? [],
        )
        expect(links.length).toBeGreaterThan(0)
        for (const link of links) expect(link.startsWith('https://app.example.org/')).toBe(true)
    })

    test.each([
        [{ name: 'no-such-preset', locale: 'en' }, 404],
        [{ name: 'Busy Harbor', locale: 'en' }, 400],
        [{ locale: 'en' }, 400],
        [{ name: 'busy-harbor', locale: 'xx' }, 400],
    ])('a preset load of %j is refused with %i', async (json, status) => {
        expect((await call('presets', { json })).status).toBe(status)
    })
})

describe('a hosted demo composes a bounded number of inbound messages (safeinsights/sssb#203)', () => {
    test('past HOSTED_DEMO_INBOUND_LIMIT, inbound/compose is 409 and stores nothing; elsewhere it is not counted', async () => {
        const { HOSTED_DEMO_INBOUND_LIMIT } = await import('./simulator-api')
        const inboundEmail = await import('../db/inbound-email')
        const count = vi.spyOn(inboundEmail, 'countInboundForWorld').mockResolvedValue(HOSTED_DEMO_INBOUND_LIMIT)
        const compose = { from: 'someone@outside.test', tenantSlug: 'harbor', orgSlug: 'depot', handler: 'support' }
        try {
            const before = (await (await call('inbound')).json()) as SimulatorInbound
            mode.demo = true
            const refused = await call('inbound/compose', { json: compose })
            expect(refused.status).toBe(409)
            expect(await refused.json()).toEqual({ error: 'inbound-limit', limit: HOSTED_DEMO_INBOUND_LIMIT })
            mode.demo = false
            expect(((await (await call('inbound')).json()) as SimulatorInbound).inbound).toHaveLength(
                before.inbound.length,
            )
            count.mockClear()
            expect((await call('inbound/compose', { json: compose })).status).toBe(200)
            expect(count).not.toHaveBeenCalled()
        } finally {
            count.mockRestore()
        }
    })

    test('a burst of calls at the limit stores one message, not one per call', async () => {
        const { HOSTED_DEMO_INBOUND_LIMIT } = await import('./simulator-api')
        const inboundEmail = await import('../db/inbound-email')
        const real = inboundEmail.countInboundForWorld
        const before = await real((await import('../adapters/fake/db')).fakeDb)
        // One place left: the count is the real one, offset so the next stored message reaches the limit.
        const count = vi
            .spyOn(inboundEmail, 'countInboundForWorld')
            .mockImplementation(async (db) => (await real(db)) - before + HOSTED_DEMO_INBOUND_LIMIT - 1)
        const compose = { from: 'someone@outside.test', tenantSlug: 'harbor', orgSlug: 'depot', handler: 'support' }
        mode.demo = true
        try {
            const statuses = await Promise.all(
                Array.from({ length: 5 }, async () => (await call('inbound/compose', { json: compose })).status),
            )
            expect(statuses.sort()).toEqual([200, 409, 409, 409, 409])
        } finally {
            mode.demo = false
            count.mockRestore()
        }
    })

    test('countInboundForWorld counts what compose stores, in the real database', async () => {
        const { countInboundForWorld } = await import('../db/inbound-email')
        const { fakeDb } = await import('../adapters/fake/db')
        const before = await countInboundForWorld(fakeDb)
        const compose = { from: 'someone@outside.test', tenantSlug: 'harbor', orgSlug: 'depot', handler: 'support' }
        expect((await call('inbound/compose', { json: compose })).status).toBe(200)
        expect(await countInboundForWorld(fakeDb)).toBe(before + 1)
    })
})

describe("a hosted demo's world at its size bound (safeinsights/sssb#829)", () => {
    test('shows no LLM tab: GET llm is 404 there', async () => {
        mode.demo = true
        expect((await call('llm')).status).toBe(404)
    })

    test("a Simulator write the database refuses is 507 demo-world-full, and the world's reads still answer", async () => {
        const { forgetDemoWorldUsage } = await import('../adapters/fake/world-budget')
        // The world is open and seeded before the bound is set: a fresh world's seed is its own first write.
        await (await import('../adapters/fake/db')).fakeDb.ready()
        const compose = { from: 'someone@outside.test', tenantSlug: 'harbor', orgSlug: 'depot', handler: 'support' }
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        // Any world is past a bound of one byte.
        vi.stubEnv('DEMO_MODE', '1')
        vi.stubEnv('DEMO_WORLD_MAX_BYTES', '1')
        forgetDemoWorldUsage()
        try {
            const refused = await call('inbound/compose', { json: compose })
            expect(refused.status).toBe(507)
            expect(await refused.json()).toEqual({ error: 'demo-world-full' })
            expect((await call('inbound')).status).toBe(200)
        } finally {
            vi.unstubAllEnvs()
            forgetDemoWorldUsage()
            warn.mockRestore()
        }
        expect((await call('inbound/compose', { json: compose })).status).toBe(200)
    })

    test('a reset empties a full world, and its writes run again', async () => {
        const { demoWorldUsage, forgetDemoWorldUsage } = await import('../adapters/fake/world-budget')
        const { dataDir } = await import('../adapters/fake/data-dir')
        const { writeFileSync } = await import('node:fs')
        await (await import('../adapters/fake/db')).fakeDb.ready()
        const compose = { from: 'someone@outside.test', tenantSlug: 'harbor', orgSlug: 'depot', handler: 'support' }
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        forgetDemoWorldUsage()
        vi.stubEnv('DEMO_MODE', '1')
        // Room for the world as it is and a fresh one, not for an upload of 20 MB a visitor left in the store.
        vi.stubEnv('DEMO_WORLD_MAX_BYTES', String(demoWorldUsage().bytes + 10_000_000))
        writeFileSync(path.join(dataDir('storage'), 'filler'), Buffer.alloc(20_000_000))
        forgetDemoWorldUsage()
        try {
            expect((await call('inbound/compose', { json: compose })).status).toBe(507)
            expect((await call('reset', { json: {} })).status).toBe(204)
            expect((await call('inbound/compose', { json: compose })).status).toBe(200)
        } finally {
            vi.unstubAllEnvs()
            forgetDemoWorldUsage()
            warn.mockRestore()
        }
    })

    test("a full world's server that starts again still opens it: its reads answer, its writes are 507", async () => {
        const { forgetDemoWorldUsage } = await import('../adapters/fake/world-budget')
        const { closeFakeDb, fakeDb } = await import('../adapters/fake/db')
        await fakeDb.ready()
        const compose = { from: 'someone@outside.test', tenantSlug: 'harbor', orgSlug: 'depot', handler: 'support' }
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        vi.stubEnv('DEMO_MODE', '1')
        vi.stubEnv('DEMO_WORLD_MAX_BYTES', '1')
        forgetDemoWorldUsage()
        // A new process: the database opens again, migrating and seeding as it does on every start.
        await closeFakeDb()
        try {
            await fakeDb.ready()
            expect((await call('inbound')).status).toBe(200)
            expect((await call('inbound/compose', { json: compose })).status).toBe(507)
        } finally {
            vi.unstubAllEnvs()
            forgetDemoWorldUsage()
            warn.mockRestore()
        }
    })
})
