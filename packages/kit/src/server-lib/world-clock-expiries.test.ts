// @vitest-environment node
import { createHash, randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'

// The Simulator's world clock reaches every expiry the kit judges (`family.currentTime()`): advancing it past a
// personal token's expiry, a device login's or a command-line login code's refuses each, over the fake database (the
// fixture seam's world: tenant `harbor`, its org `depot`), as production's clock would after the wait. A token, a
// login or a code made AFTER the advance is alive (its expiry is set on the same clock), and a column default
// (`created_at`, `DEFAULT now()`) stays on real time.
const tmp = makeTestTmpDir('app-world-clock-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

vi.mock('../adapters/index', async () => ({
    db: (await import('../adapters/fake/db')).fakeDb,
    auth: {
        getMember: () => Promise.resolve({ role: 'member', restricted: false }),
        listMembers: () => Promise.resolve([]),
        secondFactorCoversAccount: () => Promise.resolve(false),
    },
}))

const { fakeDb } = await import('../adapters/fake/db')
const { advanceClockMs, resetClock } = await import('../adapters/fake/clock')
const { issuePersonalToken, personalTokens } = await import('./personal-tokens')
const { insertDeviceLogin, pollDeviceLoginRow } = await import('../db/device-logins')
const { findCliLoginCode, insertCliLoginCode } = await import('../db/cli-login-codes')
const { tenantIdForSlug } = await import('../db/tenant-lookup')
const { orgIdForSlug } = await import('../db/org-lookup')

const MINUTE = 60_000
const DAY = 86_400_000
const sha = (text: string) => createHash('sha256').update(text).digest('hex')

let harbor = ''
let depot = ''
let n = 0
beforeAll(async () => {
    harbor = (await tenantIdForSlug(fakeDb, 'harbor'))!
    depot = (await orgIdForSlug(fakeDb, harbor, 'depot'))!
})
// A world's clock is shared by the whole fake database: every case starts from real time and leaves it there.
const realTime = () => resetClock()
afterAll(realTime)

const mint = (expiresInMs: number | null) =>
    issuePersonalToken({
        tenantId: harbor,
        orgId: depot,
        userId: `clock-person-${++n}`,
        label: 'laptop',
        expiresAt: expiresInMs === null ? null : new Date(fakeDb.now!().getTime() + expiresInMs),
    })

async function deviceLogin(lifetimeMs: number): Promise<string> {
    const deviceCode = randomBytes(16).toString('hex')
    const stored = await insertDeviceLogin(fakeDb, {
        tenantId: harbor,
        deviceHash: sha(deviceCode),
        userHash: sha(`user-${deviceCode}`),
        label: 'sandbox agent',
        networkKey: null,
        intervalSeconds: 5,
        lifetimeMs,
    })
    expect(stored).toBe('stored')
    return sha(deviceCode)
}

async function cliCode(lifetimeMs: number): Promise<string> {
    const hash = sha(randomBytes(16).toString('hex'))
    const stored = await insertCliLoginCode(fakeDb, {
        tenantId: harbor,
        orgId: depot,
        userId: `clock-person-${++n}`,
        hash,
        codeChallenge: 'A'.repeat(43),
        redirectUri: 'http://127.0.0.1:53682/callback',
        label: 'cli',
        expiresInDays: 30,
        secondFactor: false,
        lifetimeMs,
    })
    expect(stored).toBe('stored')
    return hash
}

describe('the world clock reaches the expiries the kit judges', () => {
    test('a personal token is refused once the world is past its expiry, and not before', async () => {
        realTime()
        const { token } = await mint(10 * DAY)
        expect(await personalTokens.verify(token)).not.toBeNull()
        advanceClockMs(9 * DAY)
        expect(await personalTokens.verify(token)).not.toBeNull()
        advanceClockMs(2 * DAY)
        expect(await personalTokens.verify(token)).toBeNull()
        realTime()
    })

    test('a device login expires, and a poll of it says so', async () => {
        realTime()
        const device = await deviceLogin(10 * MINUTE)
        expect((await pollDeviceLoginRow(fakeDb, harbor, device)).state).toBe('pending')
        advanceClockMs(11 * MINUTE)
        expect((await pollDeviceLoginRow(fakeDb, harbor, device)).state).toBe('expired')
        realTime()
    })

    test("a command-line login's code expires, and its trade finds nothing", async () => {
        realTime()
        const live = await cliCode(5 * MINUTE)
        const lapsed = await cliCode(5 * MINUTE)
        expect((await findCliLoginCode(fakeDb, harbor, live))?.live).toBe(true)
        advanceClockMs(6 * MINUTE)
        expect((await findCliLoginCode(fakeDb, harbor, lapsed))?.live).toBe(false)
        realTime()
    })

    test('what is made after the advance is alive: its expiry is set on the same clock', async () => {
        realTime()
        advanceClockMs(3 * DAY)
        const { token, row } = await mint(DAY)
        expect(await personalTokens.verify(token)).not.toBeNull()
        // A column default is real time: the row was made now, though the world is three days on.
        expect(Math.abs(Date.parse(row.createdAt) - Date.now())).toBeLessThan(MINUTE)
        const device = await deviceLogin(10 * MINUTE)
        expect((await pollDeviceLoginRow(fakeDb, harbor, device)).state).toBe('pending')
        const code = await cliCode(5 * MINUTE)
        expect((await findCliLoginCode(fakeDb, harbor, code))?.live).toBe(true)
        realTime()
    })
})
