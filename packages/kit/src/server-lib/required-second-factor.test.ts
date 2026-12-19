// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { totpCode } from '../core/totp'
import { makeTestTmpDir } from '../testing/tmp-dir'

/**
 * A simulated world that requires a second factor of every session (`AUTH_SECOND_FACTOR=all`, safeinsights/sssb#421):
 * the fake identity provider records which sessions passed one (the `sf` claim), the configured port
 * (`simulatedAuth`) makes every other session nobody to the app, and the Simulator's enrolment routes still serve the
 * person, so they can set one up and sign in again with it.
 */
const tmp = makeTestTmpDir('app-required-second-factor-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
    process.env['AUTH_SECOND_FACTOR'] = 'all'
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
    delete process.env['AUTH_SECOND_FACTOR']
})

const cookieStore = new Map<string, { value: string }>()
vi.mock('next/headers', () => ({
    cookies: async () => ({
        get: (name: string) => cookieStore.get(name),
        set: (name: string, value: string) => cookieStore.set(name, { value }),
        delete: (name: string) => cookieStore.delete(name),
    }),
}))
vi.mock('../adapters/index', async () => ({
    isSimulated: true,
    isDemoMode: false,
    get auth() {
        return simulatedAuthNow()
    },
    db: (await import('../adapters/fake/db')).fakeDb,
    jobs: (await import('../adapters/fake/jobs')).fakeJobs,
    email: (await import('../adapters/fake/email')).fakeEmail,
    analytics: (await import('../adapters/fake/analytics')).fakeAnalytics,
}))
vi.mock('next-intl/server', () => ({
    getTranslations: async () => (key: string) => key,
}))

// Read when the routes first ask, after `beforeAll` has set the requirement.
let simulated: import('../ports/auth').AuthPort | undefined
function simulatedAuthNow(): import('../ports/auth').AuthPort {
    if (!simulated) throw new Error('the simulated auth port is read before the test set it up')
    return simulated
}
beforeAll(async () => {
    simulated = (await import('../adapters/fake/simulated-auth')).simulatedAuth()
})

const ORIGIN = 'http://localhost:3000/api/simulator'

async function call(route: string, json?: unknown): Promise<Response> {
    const { simulatorApi } = await import('./simulator-api')
    const request = new Request(`${ORIGIN}/${route}`, {
        ...(json === undefined
            ? {}
            : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) }),
    })
    return simulatorApi(request, { params: Promise.resolve({ path: route.split('/') }) })
}

async function becomeByWorldControl(personId: string): Promise<void> {
    cookieStore.clear()
    const { signInAsWorldControl } = await import('../adapters/fake/world-sign-in')
    await signInAsWorldControl(personId)
}

beforeEach(async () => {
    cookieStore.clear()
    const { forgetSecondFactor } = await import('../adapters/fake/second-factor-store')
    await forgetSecondFactor('fixture-lead')
})

describe('a simulated world that requires a second factor of every session', () => {
    test('a person with none is nobody to the app, and only the security routes serve them', async () => {
        const { SecondFactorRequiredError } = await import('../ports/errors')
        await becomeByWorldControl('fixture-lead')
        const { fakeAuth } = await import('../adapters/fake/auth')
        expect(await fakeAuth.getCurrentUser()).not.toHaveProperty('sessionSecondFactor')
        const auth = simulatedAuthNow()
        expect(await auth.getCurrentUser()).toBeNull()
        await expect(auth.requireUser()).rejects.toBeInstanceOf(SecondFactorRequiredError)
        expect(await auth.refusal?.()).toEqual({ reason: 'second-factor-required' })
        expect(await auth.pendingSecondFactor?.()).toMatchObject({ id: 'fixture-lead' })
        const state = await call('second-factor/state')
        expect(state.status).toBe(200)
        expect(await state.json()).toEqual({ factors: [], backupCodes: false })
    })

    test('sets one up, stays pending in that session, and signs in again with it to get through', async () => {
        const { devSignIn } = await import('../adapters/fake/auth')
        await becomeByWorldControl('fixture-lead')
        const started = (await (await call('second-factor/start', {})).json()) as { value: { secret: string } }
        const confirmed = await call('second-factor/confirm', { code: totpCode(started.value.secret, Date.now()) })
        expect(confirmed.status).toBe(200)
        // Setting one up is not passing one: the session that did it has still passed none.
        expect(await simulatedAuthNow().getCurrentUser()).toBeNull()
        expect(await simulatedAuthNow().pendingSecondFactor?.()).toMatchObject({
            secondFactor: { factors: ['authenticator'] },
        })
        // A sign-in that asks for it and is given it is a session that passed one.
        expect(await devSignIn('fixture-lead')).toMatchObject({ status: 'needs-second-factor' })
        const code = totpCode(started.value.secret, Date.now() + 30_000)
        expect(await devSignIn('fixture-lead', { code, kind: 'authenticator' })).toEqual({ status: 'complete' })
        expect(await simulatedAuthNow().getCurrentUser()).toMatchObject({
            id: 'fixture-lead',
            sessionSecondFactor: { ageMinutes: 0 },
        })
        // The same session in another of their teams keeps what it passed.
        await simulatedAuthNow().setActiveOrg('annex')
        expect(await simulatedAuthNow().getCurrentUser()).toMatchObject({
            orgSlug: 'annex',
            sessionSecondFactor: { ageMinutes: 0 },
        })
    })

    test('sets one up, then gives a code in the same session and gets through without signing in again', async () => {
        await becomeByWorldControl('fixture-lead')
        const started = (await (await call('second-factor/start', {})).json()) as { value: { secret: string } }
        await call('second-factor/confirm', { code: totpCode(started.value.secret, Date.now()) })
        expect(await simulatedAuthNow().getCurrentUser()).toBeNull()
        // The security screen's way on: the step-up's check, which serves a pending person as it does a user.
        expect(await (await call('second-factor/verify', {})).json()).toEqual({ status: 'confirm', needs: ['code'] })
        const wrong = await call('second-factor/verify', { proof: { code: '000000' } })
        expect(wrong.status).toBe(422)
        expect(await simulatedAuthNow().getCurrentUser()).toBeNull()
        const code = totpCode(started.value.secret, Date.now() + 30_000)
        const done = await call('second-factor/verify', { proof: { code } })
        expect(await done.json()).toEqual({ status: 'done', value: null })
        expect(await simulatedAuthNow().getCurrentUser()).toMatchObject({
            id: 'fixture-lead',
            sessionSecondFactor: { ageMinutes: 0 },
        })
        expect(await simulatedAuthNow().pendingSecondFactor?.()).toBeNull()
    })

    test('a pending person with nothing set up cannot get through with a code', async () => {
        await becomeByWorldControl('fixture-lead')
        const refused = await call('second-factor/verify', { proof: { code: '123456' } })
        expect(refused.status).toBe(409)
        expect(await simulatedAuthNow().getCurrentUser()).toBeNull()
        expect(await simulatedAuthNow().pendingSecondFactor?.()).toMatchObject({ id: 'fixture-lead' })
    })

    test("the world's own control stands in for the sign-in of a person with one, and for nothing else", async () => {
        const { startAuthenticator, confirmAuthenticator } = await import('../adapters/fake/second-factor-store')
        await becomeByWorldControl('fixture-lead')
        expect(await simulatedAuthNow().getCurrentUser()).toBeNull()
        const started = await startAuthenticator('fixture-lead', 'lead@example.test')
        if (started.status !== 'done') throw new Error('could not start')
        await confirmAuthenticator('fixture-lead', totpCode(started.value.secret, Date.now()))
        await becomeByWorldControl('fixture-lead')
        expect(await simulatedAuthNow().getCurrentUser()).toMatchObject({ sessionSecondFactor: { ageMinutes: 0 } })
    })

    test('a sign-in that asked for no second factor is a session that passed none', async () => {
        const { devSignIn, fakeAuth } = await import('../adapters/fake/auth')
        expect(await devSignIn('fixture-lead')).toEqual({ status: 'complete' })
        // The fake records none for it, whatever the port would make of one.
        expect(await fakeAuth.getCurrentUser()).not.toHaveProperty('sessionSecondFactor')
        expect(await simulatedAuthNow().getCurrentUser()).toBeNull()
        expect(await simulatedAuthNow().pendingSecondFactor?.()).toMatchObject({ id: 'fixture-lead' })
    })

    test('a person who accepts an invitation arrives without one', async () => {
        const { acceptInvite, fakeAuth } = await import('../adapters/fake/auth')
        const invite = await fakeAuth.createInvite({
            email: 'newcomer@example.test',
            role: 'member',
            orgSlug: 'depot',
            acceptPageUrl: 'http://localhost:3000/en/accept-invite',
        })
        const accepted = await acceptInvite(invite.id, { name: 'Newcomer' })
        if (accepted.status !== 'complete') throw new Error(`not accepted: ${accepted.status}`)
        expect(await simulatedAuthNow().getCurrentUser()).toBeNull()
        expect(await simulatedAuthNow().pendingSecondFactor?.()).toMatchObject({ id: accepted.id })
    })
})
