// @vitest-environment node
import { rmSync } from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { formatBackupCode } from '../core/second-factor'
import { totpCode } from '../core/totp'
import { makeTestTmpDir } from '../testing/tmp-dir'
import {
    REVERIFICATION_SCENARIOS,
    SESSION_AGE_MINUTES,
    scenarioName,
    walk,
} from '../adapters/reverification.test.table'

// The simulated identity provider's second-factor routes, through the Simulator's catch-all (./simulator-api.ts), with
// the same throwaway data directory, mocked cookie jar and run-mode switch as ./simulator-api.test.ts. Every route acts
// on the session's person: a body naming anyone else changes nothing but the caller's own record.
const tmp = makeTestTmpDir('app-simulated-second-factor-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

const mode = vi.hoisted(() => ({ simulated: true }))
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
    isDemoMode: false,
    auth: (await import('../adapters/fake/auth')).fakeAuth,
    db: (await import('../adapters/fake/db')).fakeDb,
    jobs: (await import('../adapters/fake/jobs')).fakeJobs,
    email: (await import('../adapters/fake/email')).fakeEmail,
    analytics: (await import('../adapters/fake/analytics')).fakeAnalytics,
}))
vi.mock('next-intl/server', () => ({
    getTranslations: async () => (key: string) => key,
}))

const ORIGIN = 'http://localhost:3000/api/simulator'

async function call(route: string, json?: unknown): Promise<Response> {
    const { simulatorApi } = await import('./simulator-api')
    const request = new Request(`${ORIGIN}/${route}`, {
        ...(json === undefined
            ? {}
            : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) }),
    })
    const segments = route.split('?')[0]!.split('/')
    return simulatorApi(request, { params: Promise.resolve({ path: segments }) })
}

async function signInAs(personId: string): Promise<void> {
    cookieStore.clear()
    const { signInAsWorldControl } = await import('../adapters/fake/world-sign-in')
    await signInAsWorldControl(personId)
}

/** Sets the signed-in person up through the routes, and answers their secret and backup codes. */
async function enrolThroughRoutes(): Promise<{ secret: string; backupCodes: string[] }> {
    const started = (await (await call('second-factor/start', {})).json()) as { value: { secret: string } }
    const confirmed = await call('second-factor/confirm', { code: totpCode(started.value.secret, Date.now()) })
    expect(confirmed.status).toBe(200)
    const body = (await confirmed.json()) as { value: { backupCodes: string[] } }
    return { secret: started.value.secret, backupCodes: body.value.backupCodes }
}

async function emailOf(personId: string): Promise<string> {
    const { listAllPeople } = await import('../adapters/fake/auth')
    return listAllPeople().find((person) => person.id === personId)!.email
}

async function stateOf(personId: string) {
    const { secondFactorStateFor } = await import('../adapters/fake/second-factor-store')
    return secondFactorStateFor(personId)
}

const NAMES_SOMEONE_ELSE = { personId: 'fixture-hand', userId: 'fixture-hand', email: 'hand@example.test' }

beforeAll(async () => {
    await import('./simulator-api')
}, 120_000)

beforeEach(async () => {
    mode.simulated = true
    cookieStore.clear()
    const { dataDir } = await import('../adapters/fake/data-dir')
    rmSync(path.join(dataDir('auth'), 'second-factor.json'), { force: true })
    rmSync(path.join(dataDir('auth'), 'backup-code-notebook.json'), { force: true })
})

const ROUTES: [string, unknown][] = [
    ['second-factor/state', undefined],
    ['second-factor/start', {}],
    ['second-factor/confirm', { code: '123456' }],
    ['second-factor/remove', {}],
    ['second-factor/backup-codes', {}],
    ['second-factor/verify', {}],
]

describe('the gate', () => {
    test.each(ROUTES)('%s is 404 when the world is not simulated', async (route, json) => {
        await signInAs('fixture-lead')
        mode.simulated = false
        expect((await call(route, json)).status).toBe(404)
    })

    test.each(ROUTES)('%s is 401 signed out', async (route, json) => {
        expect((await call(route, json)).status).toBe(401)
    })
})

describe('setting up', () => {
    test('start, confirm and state act on the session person, and the codes come back once', async () => {
        await signInAs('fixture-lead')
        expect(await (await call('second-factor/state')).json()).toEqual({ factors: [], backupCodes: false })
        const started = await call('second-factor/start', {})
        expect(started.status).toBe(200)
        const key = (await started.json()) as { status: string; value: { secret: string; uri: string } }
        expect(key.status).toBe('done')
        expect(key.value.uri).toContain(encodeURIComponent(await emailOf('fixture-lead')))
        const { backupCodes } = await (async () => {
            const confirmed = await call('second-factor/confirm', { code: totpCode(key.value.secret, Date.now()) })
            return ((await confirmed.json()) as { value: { backupCodes: string[] } }).value
        })()
        expect(backupCodes).toHaveLength(10)
        expect(await (await call('second-factor/state')).json()).toEqual({
            factors: ['authenticator'],
            backupCodes: true,
        })
    })

    test('a wrong code is refused with 422, and a body that is not a code with 400', async () => {
        await signInAs('fixture-lead')
        await call('second-factor/start', {})
        const wrong = await call('second-factor/confirm', { code: '000000' })
        expect(wrong.status).toBe(422)
        expect(await wrong.json()).toEqual({ status: 'refused', reason: 'invalid-code' })
        expect((await call('second-factor/confirm', { code: 7 })).status).toBe(400)
        // A code that cannot be one is a wrong code, answered as one.
        for (const code of ['', 'x'.repeat(65)]) {
            const answer = await call('second-factor/confirm', { code })
            expect(answer.status).toBe(422)
            expect(await answer.json()).toEqual({ status: 'refused', reason: 'invalid-code' })
        }
    })

    test('a body naming another person sets up the caller alone', async () => {
        await signInAs('fixture-lead')
        const started = (await (await call('second-factor/start', NAMES_SOMEONE_ELSE)).json()) as {
            value: { secret: string; uri: string }
        }
        expect(started.value.uri).toContain(encodeURIComponent(await emailOf('fixture-lead')))
        expect(started.value.uri).not.toContain(encodeURIComponent(await emailOf('fixture-hand')))
        const confirmed = await call('second-factor/confirm', {
            ...NAMES_SOMEONE_ELSE,
            code: totpCode(started.value.secret, Date.now()),
        })
        expect(confirmed.status).toBe(200)
        expect((await stateOf('fixture-lead')).factors).toEqual(['authenticator'])
        expect((await stateOf('fixture-hand')).factors).toEqual([])
    })

    test('state answers the caller, whatever the query names', async () => {
        await signInAs('fixture-lead')
        await enrolThroughRoutes()
        await signInAs('fixture-hand')
        const answer = await call('second-factor/state?personId=fixture-lead&person=person:fixture-lead')
        expect(await answer.json()).toEqual({ factors: [], backupCodes: false })
    })
})

describe('removing and renewing', () => {
    test('remove asks for a code first, and with one removes the caller only, whatever the body names', async () => {
        await signInAs('fixture-hand')
        await enrolThroughRoutes()
        await signInAs('fixture-lead')
        const { backupCodes } = await enrolThroughRoutes()

        const first = await call('second-factor/remove', NAMES_SOMEONE_ELSE)
        expect(first.status).toBe(200)
        expect(await first.json()).toEqual({ status: 'confirm', needs: ['code'] })
        expect((await stateOf('fixture-lead')).factors).toEqual(['authenticator'])

        const done = await call('second-factor/remove', { ...NAMES_SOMEONE_ELSE, proof: { code: backupCodes[0] } })
        expect(await done.json()).toEqual({ status: 'done' })
        expect((await stateOf('fixture-lead')).factors).toEqual([])
        expect((await stateOf('fixture-hand')).factors).toEqual(['authenticator'])
    })

    test('a wrong proof is refused and changes nothing; a proof of the wrong shape is 400', async () => {
        await signInAs('fixture-lead')
        await enrolThroughRoutes()
        const wrong = await call('second-factor/remove', { proof: { code: '000000' } })
        expect(wrong.status).toBe(422)
        expect(await wrong.json()).toEqual({ status: 'refused', reason: 'invalid-code' })
        expect((await call('second-factor/remove', { proof: 'abc' })).status).toBe(400)
        expect((await call('second-factor/remove', { proof: { code: '123456', kind: 'sms' } })).status).toBe(400)
        expect((await call('second-factor/remove', { proof: { code: '' } })).status).toBe(422)
    })

    test("a code that cannot be one is judged after the store's own checks: locked out stays locked out", async () => {
        await signInAs('fixture-lead')
        await enrolThroughRoutes()
        for (let i = 0; i < 5; i++) await call('second-factor/remove', { proof: { code: 'x'.repeat(65) } })
        const locked = await call('second-factor/remove', { proof: { code: '' } })
        expect(locked.status).toBe(429)
        expect(await locked.json()).toEqual({ status: 'refused', reason: 'too-many-attempts' })
        expect((await stateOf('fixture-lead')).factors).toEqual(['authenticator'])
    })

    test('backup codes: a code first, then a new set for the caller only', async () => {
        await signInAs('fixture-hand')
        const hand = await enrolThroughRoutes()
        await signInAs('fixture-lead')
        const { backupCodes } = await enrolThroughRoutes()

        expect(await (await call('second-factor/backup-codes', NAMES_SOMEONE_ELSE)).json()).toEqual({
            status: 'confirm',
            needs: ['code'],
        })
        const renewed = await call('second-factor/backup-codes', {
            ...NAMES_SOMEONE_ELSE,
            proof: { code: backupCodes[0], kind: 'backup' },
        })
        const body = (await renewed.json()) as { status: string; value: { backupCodes: string[] } }
        expect(body.status).toBe('done')
        expect(body.value.backupCodes).toHaveLength(10)

        // The other person's codes are as they were: one still signs them in.
        const { checkProof } = await import('../adapters/fake/second-factor-store')
        expect(await checkProof('fixture-hand', { code: hand.backupCodes[0]! })).toEqual({ ok: true })
    })

    test('retries through one continuation count each wrong code: the client sees the lockout, then a right code is refused', async () => {
        await signInAs('fixture-lead')
        const { backupCodes } = await enrolThroughRoutes()
        const { simulatedSecondFactorClient } = await import('../adapters/fake/second-factor-client')
        vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) =>
            call(url.replace('/api/simulator/', ''), init.body ? JSON.parse(init.body as string) : undefined),
        )
        try {
            const first = await simulatedSecondFactorClient().regenerateBackupCodes()
            if (first.status !== 'confirm') throw new Error('expected a confirm')
            for (let i = 0; i < 5; i++) {
                expect(await first.confirm({ code: '000000' })).toEqual({ status: 'refused', reason: 'invalid-code' })
            }
            // Normalised as the security screen hands it over: a right backup code, refused while locked out.
            const typed = backupCodes[0]!
            expect(await first.confirm({ code: typed, kind: 'backup' })).toEqual({
                status: 'refused',
                reason: 'too-many-attempts',
            })
        } finally {
            vi.unstubAllGlobals()
        }
    })

    test('a person with nothing set up is refused at once, never asked for a code', async () => {
        await signInAs('fixture-lead')
        for (const route of ['second-factor/remove', 'second-factor/backup-codes']) {
            const answer = await call(route, {})
            expect(answer.status).toBe(409)
            expect(await answer.json()).toEqual({ status: 'refused', reason: 'failed' })
        }
    })
})

describe('a step-up (verify)', () => {
    async function sessionSecondFactor() {
        const { fakeAuth } = await import('../adapters/fake/auth')
        return (await fakeAuth.getCurrentUser())?.sessionSecondFactor
    }

    test('asks for a code, refuses a wrong one, and once one is taken the session passed a second factor now', async () => {
        await signInAs('fixture-lead')
        const { secret } = await enrolThroughRoutes()
        // Setting one up in this session passed none (the world's control signed in a person with nothing set up).
        expect(await sessionSecondFactor()).toBeUndefined()

        const first = await call('second-factor/verify', NAMES_SOMEONE_ELSE)
        expect(first.status).toBe(200)
        expect(await first.json()).toEqual({ status: 'confirm', needs: ['code'] })
        expect(await sessionSecondFactor()).toBeUndefined()

        const wrong = await call('second-factor/verify', { proof: { code: '000000' } })
        expect(wrong.status).toBe(422)
        expect(await sessionSecondFactor()).toBeUndefined()

        const code = totpCode(secret, Date.now() + 30_000)
        const done = await call('second-factor/verify', { ...NAMES_SOMEONE_ELSE, proof: { code } })
        expect(done.status).toBe(200)
        expect(await done.json()).toEqual({ status: 'done', value: null })
        expect(await sessionSecondFactor()).toEqual({ ageMinutes: 0 })

        // The same code is not taken twice.
        expect((await call('second-factor/verify', { proof: { code } })).status).toBe(422)
    })

    test("the session's mark is written only for the session's own person", async () => {
        const { markSessionSecondFactorPassed } = await import('../adapters/fake/auth')
        await signInAs('fixture-lead')
        expect(await markSessionSecondFactorPassed('fixture-hand')).toBe(false)
        expect(await sessionSecondFactor()).toBeUndefined()
        cookieStore.clear()
        expect(await markSessionSecondFactorPassed('fixture-lead')).toBe(false)
        await signInAs('fixture-lead')
        expect(await markSessionSecondFactorPassed('fixture-lead')).toBe(true)
        expect(await sessionSecondFactor()).toEqual({ ageMinutes: 0 })
    })

    test('a person with nothing set up is refused at once, and their session passes nothing', async () => {
        await signInAs('fixture-lead')
        const refused = await call('second-factor/verify', {})
        expect(refused.status).toBe(409)
        expect(await refused.json()).toEqual({ status: 'refused', reason: 'failed' })
        expect((await call('second-factor/verify', { proof: { code: '123456' } })).status).toBe(409)
        expect(await sessionSecondFactor()).toBeUndefined()
    })

    test("a code proves the caller's own factor and marks the caller's own session, never another's", async () => {
        await signInAs('fixture-hand')
        const hand = await enrolThroughRoutes()
        await signInAs('fixture-lead')
        await enrolThroughRoutes()
        // fixture-hand's code, sent by fixture-lead's session, is checked against fixture-lead's factor: refused.
        const theirs = await call('second-factor/verify', {
            ...NAMES_SOMEONE_ELSE,
            proof: { code: totpCode(hand.secret, Date.now() + 30_000) },
        })
        expect(theirs.status).toBe(422)
        expect(await sessionSecondFactor()).toBeUndefined()
    })
})

describe('the People tab readout (the world control)', () => {
    test('says who has an authenticator, and the code it shows now, which signs them in', async () => {
        await signInAs('fixture-lead')
        await enrolThroughRoutes()
        const summary = (await (await call('summary')).json()) as {
            people: { key: string; authenticator?: boolean }[]
        }
        expect(summary.people.find((person) => person.key === 'person:fixture-lead')?.authenticator).toBe(true)
        expect(summary.people.find((person) => person.key === 'person:fixture-hand')?.authenticator).toBe(false)

        const code = (await (await call('second-factor/code?person=person:fixture-lead')).json()) as {
            code: string | null
        }
        expect(code.code).toMatch(/^\d{6}$/)
        const { checkProof } = await import('../adapters/fake/second-factor-store')
        expect(await checkProof('fixture-lead', { code: code.code! })).toEqual({ ok: true })

        expect(await (await call('second-factor/code?person=person:fixture-hand')).json()).toEqual({ code: null })
        expect((await call('second-factor/code?person=person:nobody')).status).toBe(400)
        expect((await call('second-factor/code?person=invited:x')).status).toBe(400)
    })

    test('is 404 when the world is not simulated', async () => {
        mode.simulated = false
        expect((await call('second-factor/code?person=person:fixture-lead')).status).toBe(404)
    })
})

describe("the demo fill's codes (the world control)", () => {
    async function codeOf(query: string): Promise<string | null> {
        const response = await call(`second-factor/code?${query}`)
        expect(response.status).toBe(200)
        return ((await response.json()) as { code: string | null }).code
    }

    test("without a person, the session's own: the code their app shows now, and nobody's when signed out", async () => {
        await signInAs('fixture-lead')
        expect(await codeOf('kind=authenticator')).toBeNull()
        await enrolThroughRoutes()
        const code = await codeOf('kind=authenticator')
        expect(code).toMatch(/^\d{6}$/)
        // The default kind is the authenticator's.
        expect(await codeOf('')).toBe(code)
        const { checkProof } = await import('../adapters/fake/second-factor-store')
        expect(await checkProof('fixture-lead', { code: code! })).toEqual({ ok: true })

        cookieStore.clear()
        expect(await codeOf('kind=authenticator')).toBeNull()
        expect(await codeOf('kind=backup')).toBeNull()
        expect(await codeOf('kind=setup')).toBeNull()
    })

    test("a set-up: the code for the pending secret, which finishes it; only ever the session's own", async () => {
        await signInAs('fixture-lead')
        expect(await codeOf('kind=setup')).toBeNull()
        const started = (await (await call('second-factor/start', {})).json()) as { value: { secret: string } }
        const code = await codeOf('kind=setup')
        expect(code).toBe(totpCode(started.value.secret, Date.now()))
        expect((await call('second-factor/confirm', { code })).status).toBe(200)
        // Set up: nothing is pending any more.
        expect(await codeOf('kind=setup')).toBeNull()
        expect((await call('second-factor/code?kind=setup&person=person:fixture-lead')).status).toBe(400)
    })

    test("the password: the session's own account's simulated one, never another person's", async () => {
        const { simulatedPassword } = await import('../core/simulated-identity')
        await signInAs('fixture-crew')
        expect(await codeOf('kind=password')).toBe(simulatedPassword('fixture-crew'))
        expect((await call('second-factor/code?kind=password&person=person:fixture-lead')).status).toBe(400)
        cookieStore.clear()
        expect(await codeOf('kind=password')).toBeNull()
    })

    test("a session that lacks only a required second factor is the session's own person, who sets one up", async () => {
        await signInAs('fixture-lead')
        const started = (await (await call('second-factor/start', {})).json()) as { value: { secret: string } }
        // Signed in but for the factor the deployment requires: `getCurrentUser` answers no one, the pending check them.
        cookieStore.clear()
        const { auth } = await import('../adapters/index')
        const pending = auth as { pendingSecondFactor?: () => Promise<{ id: string; email: string } | null> }
        pending.pendingSecondFactor = async () => ({ id: 'fixture-lead', email: await emailOf('fixture-lead') })
        try {
            expect(await codeOf('kind=setup')).toBe(totpCode(started.value.secret, Date.now()))
        } finally {
            delete pending.pendingSecondFactor
        }
        expect(await codeOf('kind=setup')).toBeNull()
    })

    test('a backup code the person wrote down, unspent and of the current set; the store keeps only hashes', async () => {
        await signInAs('fixture-lead')
        const { backupCodes } = await enrolThroughRoutes()
        // As the backup-codes panel showed them, which is how the person wrote them down.
        const shown = (codes: string[]) => codes.map(formatBackupCode)
        const first = await codeOf('kind=backup')
        expect(shown(backupCodes)).toContain(first)

        const { checkProof } = await import('../adapters/fake/second-factor-store')
        expect(await checkProof('fixture-lead', { code: first!, kind: 'backup' })).toEqual({ ok: true })
        const next = await codeOf('kind=backup')
        expect(next).not.toBe(first)
        expect(shown(backupCodes)).toContain(next)

        // A renewal replaces the set: no earlier code is offered again.
        const renewed = await call('second-factor/backup-codes', {
            proof: { code: next!, kind: 'backup' },
        })
        const fresh = ((await renewed.json()) as { value: { backupCodes: string[] } }).value.backupCodes
        const offered = await codeOf('kind=backup')
        expect(shown(fresh)).toContain(offered)
        expect(shown(backupCodes)).not.toContain(offered)

        // The provider's store still holds no code; the notebook is the person's, beside it.
        const { readFileSync } = await import('node:fs')
        const { dataDir } = await import('../adapters/fake/data-dir')
        const stored = readFileSync(path.join(dataDir('auth'), 'second-factor.json'), 'utf8')
        for (const code of fresh) expect(stored).not.toContain(code)
    })

    test('a notebook that cannot be read fails no change of the factor, and is written afresh', async () => {
        const { writeFileSync } = await import('node:fs')
        const { dataDir } = await import('../adapters/fake/data-dir')
        writeFileSync(path.join(dataDir('auth'), 'backup-code-notebook.json'), '{ not json')
        await signInAs('fixture-lead')
        const { backupCodes } = await enrolThroughRoutes()
        expect(backupCodes.map(formatBackupCode)).toContain(await codeOf('kind=backup'))
    })

    test("a sign-in's code step names the person, who has no session yet", async () => {
        await signInAs('fixture-lead')
        const { backupCodes } = await enrolThroughRoutes()
        cookieStore.clear()
        expect(backupCodes.map(formatBackupCode)).toContain(await codeOf('kind=backup&person=person:fixture-lead'))
        expect(await codeOf('kind=authenticator&person=person:fixture-lead')).toMatch(/^\d{6}$/)
        expect(await codeOf('kind=backup&person=person:fixture-hand')).toBeNull()
        expect((await call('second-factor/code?kind=backup&person=person:nobody')).status).toBe(400)
        expect((await call('second-factor/code?kind=pin')).status).toBe(400)
    })

    test('nothing once the factor is removed, and an erasure that forgets the factor drops the notebook page', async () => {
        await signInAs('fixture-lead')
        const { backupCodes } = await enrolThroughRoutes()
        const removed = await call('second-factor/remove', { proof: { code: backupCodes[0]!, kind: 'backup' } })
        expect(removed.status).toBe(200)
        expect(await codeOf('kind=backup')).toBeNull()
        // The codes are worth nothing now, and their page of the notebook went with them.
        const notebook = path.join(
            (await import('../adapters/fake/data-dir')).dataDir('auth'),
            'backup-code-notebook.json',
        )
        expect(JSON.parse((await import('node:fs')).readFileSync(notebook, 'utf8'))).toEqual({})

        await enrolThroughRoutes()
        const { forgetSecondFactor } = await import('../adapters/fake/second-factor-store')
        await forgetSecondFactor('fixture-lead')
        const { readFileSync } = await import('node:fs')
        const { dataDir } = await import('../adapters/fake/data-dir')
        expect(JSON.parse(readFileSync(path.join(dataDir('auth'), 'backup-code-notebook.json'), 'utf8'))).toEqual({})
    })
})

describe("the reverification window (Clerk's, as SSSB models it)", () => {
    const ELEVEN_MINUTES = 11 * 60_000

    /** Signs `personId` in now, then moves the clock `ms` on. */
    async function signedInAgo(personId: string, ms: number): Promise<void> {
        await signInAs(personId)
        vi.setSystemTime(Date.now() + ms)
    }

    const outcomeOf = async (response: Response) => ({ status: response.status, body: await response.json() })

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] })
    })
    afterEach(() => {
        vi.useRealTimers()
        delete process.env['SIMULATED_REVERIFICATION_MINUTES']
    })

    test('a set-up inside the window asks nothing', async () => {
        await signedInAgo('fixture-crew', 9 * 60_000)
        expect((await outcomeOf(await call('second-factor/start', {}))).body).toMatchObject({ status: 'done' })
    })

    test('a set-up past it asks for the password, refuses a wrong one uncounted, and goes on with the right one', async () => {
        await signedInAgo('fixture-crew', ELEVEN_MINUTES)
        expect(await outcomeOf(await call('second-factor/start', {}))).toEqual({
            status: 200,
            body: { status: 'confirm', needs: ['password'] },
        })
        // Wrong passwords are refused as a wrong code would be, and never lock the person out.
        for (let i = 0; i < 7; i++) {
            expect(await outcomeOf(await call('second-factor/start', { proof: { password: 'nope' } }))).toEqual({
                status: 422,
                body: { status: 'refused', reason: 'invalid-code' },
            })
        }
        const { simulatedPassword } = await import('../core/simulated-identity')
        const right = await call('second-factor/start', { proof: { password: simulatedPassword('fixture-crew') } })
        expect((await outcomeOf(right)).body).toMatchObject({ status: 'done', value: { secret: expect.any(String) } })
        // The password is the session's fresh check: the next set-up asks nothing, and it is no second factor.
        expect((await outcomeOf(await call('second-factor/start', {}))).body).toMatchObject({ status: 'done' })
        const { fakeAuth } = await import('../adapters/fake/auth')
        expect(await fakeAuth.getCurrentUser()).not.toHaveProperty('sessionSecondFactor')
    })

    test('a proof that is not a password is a malformed body', async () => {
        await signedInAgo('fixture-crew', ELEVEN_MINUTES)
        for (const proof of [{ password: 7 }, 'secret', { password: 'x'.repeat(257) }]) {
            expect((await call('second-factor/start', { proof })).status, JSON.stringify(proof)).toBe(400)
        }
    })

    test('the window is SIMULATED_REVERIFICATION_MINUTES when it is set', async () => {
        process.env['SIMULATED_REVERIFICATION_MINUTES'] = '30'
        await signedInAgo('fixture-crew', ELEVEN_MINUTES)
        expect((await outcomeOf(await call('second-factor/start', {}))).body).toMatchObject({ status: 'done' })
        vi.setSystemTime(Date.now() + 20 * 60_000)
        expect((await outcomeOf(await call('second-factor/start', {}))).body).toEqual({
            status: 'confirm',
            needs: ['password'],
        })
    })

    test('a removal asks one code inside the window and past it, and the code refreshes the session', async () => {
        await signInAs('fixture-lead')
        const { secret } = await enrolThroughRoutes()
        vi.setSystemTime(Date.now() + ELEVEN_MINUTES)
        const { fakeAuth } = await import('../adapters/fake/auth')
        expect((await fakeAuth.getCurrentUser())?.sessionSecondFactor).toBeUndefined()
        expect((await outcomeOf(await call('second-factor/remove', {}))).body).toEqual({
            status: 'confirm',
            needs: ['code'],
        })
        const removed = await call('second-factor/remove', { proof: { code: totpCode(secret, Date.now()) } })
        expect((await outcomeOf(removed)).body).toEqual({ status: 'done' })
        expect((await fakeAuth.getCurrentUser())?.sessionSecondFactor).toEqual({ ageMinutes: 0 })
    })
})

describe('the reverification table, which the real client walks the same way (SSSB’s model of Clerk)', () => {
    /** The simulated client, its `fetch` answered by the Simulator's catch-all, as the browser's would be. */
    async function simulatedClient() {
        vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
            const { simulatorApi } = await import('./simulator-api')
            const route = url.slice(`${ORIGIN}/`.length)
            return simulatorApi(new Request(url, init), { params: Promise.resolve({ path: route.split('/') }) })
        })
        const { simulatedSecondFactorClient } = await import('../adapters/fake/second-factor-client')
        return simulatedSecondFactorClient(`${ORIGIN}/second-factor`)
    }

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] })
    })
    afterEach(() => {
        vi.useRealTimers()
        vi.unstubAllGlobals()
    })

    test.each(REVERIFICATION_SCENARIOS.map((row) => [scenarioName(row), row] as const))('%s', async (_, row) => {
        await signInAs('fixture-crew')
        const secret = row.person === 'authenticator' ? (await enrolThroughRoutes()).secret : null
        vi.setSystemTime(Date.now() + SESSION_AGE_MINUTES[row.age] * 60_000)
        const { simulatedPassword } = await import('../core/simulated-identity')
        const walked = await walk(await simulatedClient(), row.action, (needs) =>
            needs.includes('password')
                ? { password: simulatedPassword('fixture-crew') }
                : { code: totpCode(secret ?? '', Date.now()) },
        )
        expect(walked).toEqual({ asked: row.asks, ended: 'done' })
    })
})
