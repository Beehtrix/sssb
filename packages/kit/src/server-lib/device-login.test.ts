// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest'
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
    /** Run while the trade asks whether the person is still a member: the app's change landing mid-trade. */
    duringGetMember: null as (() => Promise<unknown>) | null,
}))
vi.mock('../adapters/index', async () => ({
    db: (await import('../adapters/fake/db')).fakeDb,
    auth: {
        requireUser: () => Promise.resolve(h.user),
        getMember: async () => {
            await h.duringGetMember?.()
            return h.member
        },
        listMembers: () => Promise.resolve([]),
        secondFactorCoversPerson: () => Promise.resolve(h.covers),
    },
}))
vi.mock('./second-factor', () => ({
    requireRecentSecondFactor: () => {
        if (h.stepUp) throw h.stepUp
    },
}))

/** The identity seam's `personalTokens`, the deployment's cap: undefined declares none. */
const capSeam = vi.hoisted(() => ({ value: undefined as unknown }))
vi.mock('@sssb/app-config/identity', async (original) => ({
    ...(await original<Record<string, unknown>>()),
    get personalTokens() {
        return capSeam.value
    },
}))

const handlers = await import('./device-login-handlers')
const { deviceNetworkKey } = await import('./device-login')
const { requirePersonCaller } = await import('./person-caller')
const { personalTokens, listOwnPersonalTokens, revokePersonalTokensIn } = await import('./personal-tokens')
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
    h.duringGetMember = null
    capSeam.value = undefined
})

/** An app's change that takes away a role of its own: `revokePersonalTokensIn` on its transaction, committed. */
function appRevokes(personId: string): Promise<number> {
    return fakeDb.withTenant(harbor, (trx) =>
        revokePersonalTokensIn(fakeDb, trx, { personId, code: 'role-removed', by: { actorUserId: 'app-admin' } }),
    )
}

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

/**
 * Holds `Date` for the rest of the test at second 5 of a minute no other test holds: the device login counts in fixed
 * one-minute windows of the server's clock (`windowStartOf`, ../db/device-logins.ts), so a test that counts up to a cap
 * on the real clock and crosses a minute boundary starts again from nothing and never reaches it
 * (safeinsights/sssb#1106).
 */
function holdClockInAMinuteOfItsOwn(): void {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(Date.UTC(2031, 0, 1, Math.floor(n / 60), n % 60, 5)))
    onTestFinished(() => {
        vi.useRealTimers()
    })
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
        const decided = await decide({
            userCode: started.userCode,
            approve: true,
            label: 'sandbox',
            expiresInDays: 30,
            team: 'depot',
        })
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

    test('the token carries whether the approving session had passed a second factor (safeinsights/sssb#985)', async () => {
        const marks: boolean[] = []
        const plain = h.user!
        const enrolled = { factors: ['authenticator' as const], backupCodes: false }
        for (const user of [
            plain,
            // A check the provider counts that is no factor of theirs (an emailed code for a new device): no mark.
            { ...plain, sessionSecondFactor: { ageMinutes: 1 } },
            { ...plain, secondFactor: enrolled, sessionSecondFactor: { ageMinutes: 1 } },
        ]) {
            h.user = user
            const started = await start()
            const decided = await decide({
                userCode: started.userCode,
                approve: true,
                label: 'sandbox',
                expiresInDays: 30,
                team: 'depot',
            })
            expect(decided.status).toBe(200)
            await rewind(started.deviceCode)
            const { row } = (await (await poll(started.deviceCode)).json()) as { row: { id: string } }
            const stored = await fakeDb
                .getDb()
                .selectFrom('personal_tokens')
                .select('second_factor')
                .where('id', '=', row.id)
                .executeTakeFirstOrThrow()
            marks.push(stored.second_factor)
        }
        expect(marks).toEqual([false, false, true])
    })

    test("collecting applies the deployment's cap, under either policy (safeinsights/sssb#1075)", async () => {
        const collect = async () => {
            const started = await start()
            const decision = { userCode: started.userCode, approve: true, label: 'sandbox', expiresInDays: 30 }
            expect((await decide({ ...decision, team: 'depot' })).status).toBe(200)
            await rewind(started.deviceCode)
            return poll(started.deviceCode)
        }
        capSeam.value = { maxLivePerPerson: 1 }
        expect((await collect()).status).toBe(200)
        const refused = await collect()
        expect(refused.status).toBe(409)
        expect(await refused.json()).toEqual({ error: 'too-many' })
        capSeam.value = { maxLivePerPerson: 1, onCap: 'revoke-least-recently-used' }
        expect((await collect()).status).toBe(200)
        const listed = await listOwnPersonalTokens(harbor, h.user!.id)
        expect(listed.map((t) => t.revokedReason)).toEqual([null, 'cap'])
    })

    test('polling within the interval is slow_down', async () => {
        const started = await start()
        expect(await errorOf(await poll(started.deviceCode))).toBe('authorization_pending')
        expect(await errorOf(await poll(started.deviceCode))).toBe('slow_down')
    })

    test('a denial is access_denied, and the code then names nothing', async () => {
        const started = await start()
        expect((await decide({ userCode: started.userCode, approve: false, team: 'depot' })).status).toBe(200)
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
        await decide({ userCode: started.userCode, approve: true, label: 'x', expiresInDays: null, team: 'depot' })
        h.member = null
        await rewind(started.deviceCode)
        expect(await errorOf(await poll(started.deviceCode))).toBe('access_denied')
        expect(await listOwnPersonalTokens(harbor, h.user!.id)).toEqual([])
    })

    test("an app's revocation after the approval leaves nothing to collect (safeinsights/sssb#1124)", async () => {
        const started = await start()
        await decide({ userCode: started.userCode, approve: true, label: 'x', expiresInDays: null, team: 'depot' })
        expect(await appRevokes(h.user!.id)).toBe(0)
        await rewind(started.deviceCode)
        expect(await errorOf(await poll(started.deviceCode))).toBe('invalid_grant')
        expect(await listOwnPersonalTokens(harbor, h.user!.id)).toEqual([])
    })

    test("an app's revocation landing while the poll checks the person makes no token (safeinsights/sssb#1124)", async () => {
        const started = await start()
        await decide({ userCode: started.userCode, approve: true, label: 'x', expiresInDays: null, team: 'depot' })
        h.duringGetMember = () => appRevokes(h.user!.id)
        await rewind(started.deviceCode)
        expect(await errorOf(await poll(started.deviceCode))).toBe('invalid_grant')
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
            (await decide({ userCode: started.userCode, approve: true, label: 'x', expiresInDays: 30, team: 'depot' }))
                .status,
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
            (await decide({ userCode: started.userCode, approve: true, label: 'x', expiresInDays: 30, team: 'depot' }))
                .status,
        ).toBe(403)
        expect((await decide({ userCode: started.userCode, approve: false, team: 'depot' })).status).toBe(200)
    })

    test("a person's decisions share the cap, wrong codes included", async () => {
        holdClockInAMinuteOfItsOwn()
        let last = 0
        for (let i = 0; i < 21; i++)
            last = (await decide({ userCode: 'BCDF-GHJK', approve: false, team: 'depot' })).status
        expect(last).toBe(429)
    })

    test('an expired request cannot be decided', async () => {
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
        expect(
            (await decide({ userCode: started.userCode, approve: true, label: 'x', expiresInDays: 30, team: 'depot' }))
                .status,
        ).toBe(404)
    })

    test('no step-up where the deployment requires no second factor of the person', async () => {
        const started = await start()
        h.covers = false
        h.stepUp = new SecondFactorStepUpError(10, false)
        expect(
            (await decide({ userCode: started.userCode, approve: true, label: 'x', expiresInDays: 30, team: 'depot' }))
                .status,
        ).toBe(200)
    })

    test('a provider failure while collecting leaves the approval for the next poll', async () => {
        const started = await start()
        await decide({ userCode: started.userCode, approve: true, label: 'x', expiresInDays: 30, team: 'depot' })
        const member = h.member
        h.member = null
        // A thrown read (the provider down), not a refusal: the approval stays.
        const { auth } = await import('../adapters/index')
        const original = auth.getMember
        ;(auth as { getMember: unknown }).getMember = () => Promise.reject(new Error('provider down'))
        await rewind(started.deviceCode)
        await expect(poll(started.deviceCode)).rejects.toThrow('provider down')
        ;(auth as { getMember: unknown }).getMember = original
        h.member = member
        await rewind(started.deviceCode)
        expect((await poll(started.deviceCode)).status).toBe(200)
    })

    test("a person's lookups are capped", async () => {
        holdClockInAMinuteOfItsOwn()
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
        expect(deviceNetworkKey('::1')).not.toBe(null)
        expect(deviceNetworkKey(undefined)).toBe(null)
        expect(deviceNetworkKey('not an address')).toBe(null)
    })
})

describe('behind the distribution, where each request has an address', () => {
    // `clientAddress` reads the viewer address SssbApp's function writes, only behind it (SSSB_EDGE on a Lambda).
    beforeEach(() => {
        process.env['SSSB_EDGE'] = 'cloudfront'
        process.env['AWS_LAMBDA_FUNCTION_NAME'] = 'test'
        process.env['PUBLIC_ORIGIN'] = 'https://app.example.org'
    })
    afterAll(() => {
        delete process.env['SSSB_EDGE']
        delete process.env['AWS_LAMBDA_FUNCTION_NAME']
        delete process.env['PUBLIC_ORIGIN']
    })
    const from = (address: string) => ({ 'x-sssb-viewer-address': address })
    const startFrom = (address: string, label = 'cli') =>
        post(handlers.startDeviceLoginPOST, '/api/cli-login/device', { label, tenant: 'harbor' }, from(address))
    const pollFrom = (address: string, deviceCode: string) =>
        post(handlers.deviceLoginTokenPOST, '/api/cli-login/device/token', { deviceCode }, from(address))

    test('a network asks for at most 30 a minute (429, Retry-After); another network is unaffected', async () => {
        holdClockInAMinuteOfItsOwn()
        const net = `203.0.113.${n % 200}`
        for (let i = 0; i < 30; i++) expect((await startFrom(net)).status).toBe(200)
        const over = await startFrom(net)
        expect(over.status).toBe(429)
        expect(over.headers.get('retry-after')).toBe('60')
        expect(await over.json()).toEqual({ error: 'too-many' })
        expect((await startFrom(`2001:db8:${n}::1`)).status).toBe(200)
    })

    test("polls of codes that name nothing are capped per network; a real request's polls are not charged", async () => {
        holdClockInAMinuteOfItsOwn()
        const net = `198.18.${n % 200}.1`
        const started = (await (await startFrom(net)).json()) as Started
        const junk = `sssb_dvc_${harbor.replaceAll('-', '')}_${'0'.repeat(64)}`
        let last = ''
        for (let i = 0; i < 121; i++) last = await errorOf(await pollFrom(net, junk))
        expect(last).toBe('slow_down')
        // The neighbour's misses leave the real CLI's polls alone.
        expect(await errorOf(await pollFrom(net, started.deviceCode))).toBe('authorization_pending')
    })

    // One holder of an IPv6 /48 has 65,536 /64s: each refused or missed request must not leave a rate row of its own,
    // or the table grows faster than the tick's sweep deletes it (safeinsights/sssb#1003).
    describe('one holder rotating /64s inside a /48', () => {
        beforeEach(holdClockInAMinuteOfItsOwn)
        const addressesIn = (site: string, count: number) =>
            Array.from({ length: count }, (_, i) => `2001:db8:${site}:${(i + 1).toString(16)}::1`)
        async function rateRows(buckets: string[]): Promise<number> {
            const rows = await fakeDb
                .getDb()
                .selectFrom('device_login_rates')
                .select('bucket')
                .where('bucket', 'in', buckets)
                .execute()
            return rows.length
        }

        test('writes a network row only for a start the site lets through', async () => {
            const addresses = addressesIn((0x1000 + n).toString(16), 200)
            const statuses: number[] = []
            for (const address of addresses) statuses.push((await startFrom(address)).status)
            expect(statuses.filter((status) => status === 200)).toHaveLength(120)
            expect(statuses.slice(120).every((status) => status === 429)).toBe(true)
            expect(await rateRows(addresses.map((address) => `start:${deviceNetworkKey(address)}`))).toBe(120)
        })

        // The /48 counts only the starts a /64 let through, so one /64 can use its own 30 of the /48's 120 and no more.
        test('one /64 at its own limit leaves its neighbours in the /48 their starts', async () => {
            const site = (0x3000 + n).toString(16)
            const [busy, neighbour] = addressesIn(site, 2)
            const statuses: number[] = []
            for (let i = 0; i < 121; i++) statuses.push((await startFrom(busy!)).status)
            expect(statuses.filter((status) => status === 200)).toHaveLength(30)
            expect((await startFrom(neighbour!)).status).toBe(200)
        })

        test('misses are capped per /48, and leave no row per /64', async () => {
            const addresses = addressesIn((0x2000 + n).toString(16), 200)
            const junk = `sssb_dvc_${harbor.replaceAll('-', '')}_${'0'.repeat(64)}`
            const answers: string[] = []
            for (const address of addresses) answers.push(await errorOf(await pollFrom(address, junk)))
            expect(answers.slice(0, 120).every((answer) => answer === 'invalid_grant')).toBe(true)
            expect(answers.slice(120).every((answer) => answer === 'slow_down')).toBe(true)
            expect(await rateRows(addresses.map((address) => `poll:${deviceNetworkKey(address)}`))).toBe(0)
        })
    })

    test('a device code naming a tenant that does not exist is invalid_grant, not an error', async () => {
        const response = await pollFrom('192.0.2.9', `sssb_dvc_${'f'.repeat(32)}_${'a'.repeat(64)}`)
        expect(await errorOf(response)).toBe('invalid_grant')
    })
})

describe('the decision', () => {
    test("is refused when the session's team is no longer the one the page showed", async () => {
        const started = await start()
        const response = await decide({
            userCode: started.userCode,
            approve: true,
            label: 'x',
            expiresInDays: 30,
            team: 'annex',
        })
        expect(response.status).toBe(409)
        expect(await response.json()).toEqual({ error: 'team-changed' })
        expect((await lookUp(started.userCode)).status).toBe(200)
    })
})
