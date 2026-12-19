// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'
import type { AuthUser, MemberStanding } from '../ports/auth'
import { SecondFactorStepUpError } from '../ports/errors'

// The device login's whole loop (RFC 8628), through the four handlers as an app mounts them, over the fake database
// (the fixture seam's world: tenants `harbor` and `lakeside`, `harbor`'s team `depot`), with the auth port's session,
// standing and second-factor coverage stubbed.
const tmp = makeTestTmpDir('app-device-login-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

const h = vi.hoisted(() => ({
    user: null as AuthUser | null,
    covers: false,
    stepUp: null as Error | null,
    member: { role: 'member', restricted: false } as MemberStanding | null,
}))
vi.mock('../adapters/index', async () => ({
    db: (await import('../adapters/fake/db')).fakeDb,
    auth: {
        requireUser: () => Promise.resolve(h.user),
        getMember: () => Promise.resolve(h.member),
        listMembers: () => Promise.resolve([]),
        secondFactorCoversPerson: () => Promise.resolve(h.covers),
    },
}))
vi.mock('./second-factor', () => ({
    requireRecentSecondFactor: () => {
        if (h.stepUp) throw h.stepUp
    },
}))

const handlers = await import('./device-login-handlers')
const { deviceNetworkKey } = await import('./device-login')
const { requirePersonCaller } = await import('./person-caller')
const { personalTokens, listOwnPersonalTokens } = await import('./personal-tokens')
const { fakeDb } = await import('../adapters/fake/db')
const { tenantIdForSlug } = await import('../db/tenant-lookup')

let n = 0
let harbor = ''

beforeEach(async () => {
    harbor = (await tenantIdForSlug(fakeDb, 'harbor'))!
    h.user = {
        id: `device-person-${++n}`,
        name: 'Cy Rigger',
        email: 'cy.rigger@example.test',
        emailVerified: true,
        role: 'member',
        locale: 'en',
        tenantSlug: 'harbor',
        orgSlug: 'depot',
        restricted: false,
    }
    h.covers = false
    h.stepUp = null
    h.member = { role: 'member', restricted: false } as MemberStanding
})

function post(handler: (request: Request) => Promise<Response>, path: string, body: unknown, headers = {}) {
    return handler(
        new Request(`http://localhost${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...headers },
            body: JSON.stringify(body),
        }),
    )
}

interface Started {
    deviceCode: string
    userCode: string
    verificationUri: string
    expiresIn: number
    interval: number
}

async function start(body: Record<string, unknown> = { label: 'sandbox agent', tenant: 'harbor' }): Promise<Started> {
    const response = await post(handlers.startDeviceLoginPOST, '/api/cli-login/device', body)
    expect(response.status).toBe(200)
    return (await response.json()) as Started
}

const poll = (deviceCode: string) => post(handlers.deviceLoginTokenPOST, '/api/cli-login/device/token', { deviceCode })
const lookUp = (userCode: string) => post(handlers.deviceLoginLookupPOST, '/api/cli-login/device/lookup', { userCode })
const decide = (body: Record<string, unknown>) =>
    post(handlers.deviceLoginDecidePOST, '/api/cli-login/device/decide', body)

/** Lets the next poll through its interval, as time passing would. */
async function rewind(deviceCode: string): Promise<void> {
    const { createHash } = await import('node:crypto')
    await fakeDb
        .getDb()
        .updateTable('device_logins')
        .set({ last_polled_at: new Date(Date.now() - 120_000) })
        .where('device_code_hash', '=', createHash('sha256').update(deviceCode).digest('hex'))
        .execute()
}

async function errorOf(response: Response): Promise<string> {
    expect(response.status).toBe(400)
    return ((await response.json()) as { error: string }).error
}

describe('the device login, end to end', () => {
    test('ask, type the code, approve, collect: a token that acts as the person in their team', async () => {
        const started = await start()
        expect(started.deviceCode).toMatch(/^sssb_dvc_[0-9a-f]{32}_[0-9a-f]{64}$/)
        expect(started.userCode).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/)
        // No link carries the code: the person types it.
        expect(started.verificationUri).toBe('http://localhost/en/device')
        expect(started).toMatchObject({ expiresIn: 600, interval: 5 })

        expect(await errorOf(await poll(started.deviceCode))).toBe('authorization_pending')
        // Typed as a person types it: lower case, no separator.
        const found = await lookUp(started.userCode.replace('-', '').toLowerCase())
        expect(found.status).toBe(200)
        expect(await found.json()).toMatchObject({ label: 'sandbox agent' })
        const decided = await decide({ userCode: started.userCode, approve: true, label: 'sandbox', expiresInDays: 30 })
        expect(decided.status).toBe(200)

        await rewind(started.deviceCode)
        const collected = await poll(started.deviceCode)
        expect(collected.status).toBe(200)
        expect(collected.headers.get('cache-control')).toBe('no-store')
        const { token, row } = (await collected.json()) as { token: string; row: { label: string } }
        expect(row.label).toBe('sandbox')
        const caller = await requirePersonCaller(
            new Request('http://localhost/api/dockets', { headers: { 'x-sssb-token': token } }),
            personalTokens,
        )
        expect(caller.actor).toMatchObject({ userId: h.user!.id, credential: { kind: 'api-token' } })
        const audit = await fakeDb
            .getDb()
            .selectFrom('audit_events')
            .select(['action', 'detail'])
            .where('actor_user_id', '=', h.user!.id)
            .orderBy('at')
            .execute()
        expect(audit.map((r) => r.action)).toEqual(['device-login.approved', 'personal-token.created'])
        expect(audit[1]!.detail).toMatchObject({ via: 'device-login' })
        // Collected once.
        await rewind(started.deviceCode)
        expect(await errorOf(await poll(started.deviceCode))).toBe('invalid_grant')
    })

    test('polling within the interval is slow_down', async () => {
        const started = await start()
        expect(await errorOf(await poll(started.deviceCode))).toBe('authorization_pending')
        expect(await errorOf(await poll(started.deviceCode))).toBe('slow_down')
    })

    test('a denial is access_denied, and the code then names nothing', async () => {
        const started = await start()
        expect((await decide({ userCode: started.userCode, approve: false })).status).toBe(200)
        expect(await errorOf(await poll(started.deviceCode))).toBe('access_denied')
        expect(await errorOf(await poll(started.deviceCode))).toBe('invalid_grant')
    })

    test('an expired request is expired_token, and the page finds no code', async () => {
        const started = await start()
        const { createHash } = await import('node:crypto')
        await fakeDb
            .getDb()
            .updateTable('device_logins')
            .set({
                created_at: new Date('2020-01-01T00:00:00Z'),
                expires_at: new Date('2020-01-01T00:10:00Z'),
            } as never)
            .where('device_code_hash', '=', createHash('sha256').update(started.deviceCode).digest('hex'))
            .execute()
        expect((await lookUp(started.userCode)).status).toBe(404)
        expect(await errorOf(await poll(started.deviceCode))).toBe('expired_token')
    })

    test('a person removed from the team after approving gets nothing for it', async () => {
        const started = await start()
        await decide({ userCode: started.userCode, approve: true, label: 'x', expiresInDays: null })
        h.member = null
        await rewind(started.deviceCode)
        expect(await errorOf(await poll(started.deviceCode))).toBe('access_denied')
        expect(await listOwnPersonalTokens(harbor, h.user!.id)).toEqual([])
    })

    test('anything that is not a device code is invalid_grant', async () => {
        for (const deviceCode of ['nope', 7, `sssb_dvc_${'f'.repeat(32)}_${'a'.repeat(64)}`, undefined]) {
            expect(await errorOf(await poll(deviceCode as string))).toBe('invalid_grant')
        }
    })
})

describe('the request', () => {
    test('names its tenant where the deployment has several, and must', async () => {
        const response = await post(handlers.startDeviceLoginPOST, '/api/cli-login/device', { label: 'x' })
        expect(response.status).toBe(400)
        expect(await response.json()).toEqual({ error: 'unknown-tenant' })
        for (const tenant of ['no-such-tenant', 'Harbor', 7]) {
            const named = await post(handlers.startDeviceLoginPOST, '/api/cli-login/device', { label: 'x', tenant })
            expect(await named.json()).toEqual({ error: 'unknown-tenant' })
        }
    })

    test('a code made in one tenant is found by no session of another', async () => {
        const started = await start({ label: 'lake cli', tenant: 'lakeside' })
        expect((await lookUp(started.userCode)).status).toBe(404)
        expect(
            (await decide({ userCode: started.userCode, approve: true, label: 'x', expiresInDays: 30 })).status,
        ).toBe(404)
    })

    test('a label is required', async () => {
        const response = await post(handlers.startDeviceLoginPOST, '/api/cli-login/device', { tenant: 'harbor' })
        expect(await response.json()).toEqual({ error: 'invalid-label' })
    })
})

describe('the page', () => {
    test('approving asks for a recent second factor where the deployment requires one; denying does not', async () => {
        const started = await start()
        h.covers = true
        h.stepUp = new SecondFactorStepUpError(10, false)
        expect(
            (await decide({ userCode: started.userCode, approve: true, label: 'x', expiresInDays: 30 })).status,
        ).toBe(403)
        expect((await decide({ userCode: started.userCode, approve: false })).status).toBe(200)
    })

    test("a person's lookups are capped", async () => {
        let last = 0
        for (let i = 0; i < 21; i++) last = (await lookUp('BCDF-GHJK')).status
        expect(last).toBe(429)
    })

    test('a person in no team decides nothing; another site cannot post a decision', async () => {
        h.user = { ...h.user!, orgSlug: '' }
        expect((await lookUp('BCDF-GHJK')).status).toBe(404)
        h.user = { ...h.user, orgSlug: 'depot' }
        const crossSite = await post(
            handlers.deviceLoginDecidePOST,
            '/api/cli-login/device/decide',
            { userCode: 'BCDF-GHJK', approve: true },
            { 'sec-fetch-site': 'cross-site' },
        )
        expect(crossSite.status).toBe(403)
    })
})

describe('the network key', () => {
    test('an IPv4 address is its own network; an IPv6 address keys on its /64; an unknown one on nothing', () => {
        expect(deviceNetworkKey('198.51.100.7')).toBe(deviceNetworkKey('198.51.100.7'))
        expect(deviceNetworkKey('198.51.100.7')).not.toBe(deviceNetworkKey('198.51.100.8'))
        expect(deviceNetworkKey('2001:db8:1:2::1')).toBe(deviceNetworkKey('2001:db8:1:2:ffff::9'))
        expect(deviceNetworkKey('2001:db8:1:2::1')).toBe(deviceNetworkKey('2001:0db8:0001:0002:0:0:0:1'))
        expect(deviceNetworkKey('2001:db8:1:2::1')).not.toBe(deviceNetworkKey('2001:db8:1:3::1'))
        expect(deviceNetworkKey('::ffff:198.51.100.7')).toBe(deviceNetworkKey('198.51.100.7'))
        expect(deviceNetworkKey(undefined)).toBe(null)
        expect(deviceNetworkKey('not an address')).toBe(null)
    })
})
