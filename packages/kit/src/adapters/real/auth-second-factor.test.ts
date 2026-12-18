import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * `AuthUser.secondFactor` as the Clerk adapter reads it, with Clerk's server SDK replaced: an authenticator only when
 * `totpEnabled` is exactly `true`, a phone only when a number on the account is reserved for second factor (exactly
 * `true`), backup codes only when `backupCodeEnabled` is exactly `true` and only behind a factor, on the two reads that
 * carry it (the signed-in user, and the identity source's). Never run against a real Clerk instance (cutover row
 * `auth-dev`).
 */
const h = vi.hoisted(() => ({
    totpEnabled: undefined as unknown,
    backupCodeEnabled: undefined as unknown,
    phoneNumbers: undefined as unknown,
    privateMetadata: {} as Record<string, unknown>,
    sessionCreatedAt: 0,
    writes: [] as unknown[],
    banned: false,
    sessionReads: 0,
    listed: [] as Array<Record<string, unknown>>,
    /** What a fresh read of a user answers, by id, where it differs from the list's copy. */
    fresh: {} as Record<string, Record<string, unknown>>,
    /** What a metadata write throws, by user id. */
    writeErrors: {} as Record<string, unknown>,
    listCalls: [] as unknown[],
}))

const account = () => ({
    banned: h.banned,
    fullName: 'Ada Lane',
    primaryEmailAddress: { emailAddress: 'ada@example.test', verification: { status: 'verified' } },
    emailAddresses: [],
    publicMetadata: {},
    unsafeMetadata: {},
    totpEnabled: h.totpEnabled,
    backupCodeEnabled: h.backupCodeEnabled,
    phoneNumbers: h.phoneNumbers,
    id: 'user_1',
    updatedAt: 0,
    privateMetadata: h.privateMetadata,
})

vi.mock('@clerk/nextjs/server', () => ({
    auth: async () => ({ userId: 'user_1', sessionId: 'sess_1' }),
    currentUser: async () => account(),
    clerkClient: async () => ({
        organizations: {
            getOrganization: async () => ({ id: 'org_1' }),
            getOrganizationMembershipList: async () => ({ data: [], totalCount: 0 }),
        },
        users: {
            getOrganizationMembershipList: async () => ({
                data: [
                    { organization: { slug: 'depot', id: 'org_1', name: 'Depot' }, publicMetadata: { role: 'member' } },
                ],
                totalCount: 1,
            }),
            getUser: async (userId?: string) =>
                (userId !== undefined && (h.fresh[userId] ?? h.listed.find((user) => user['id'] === userId))) ||
                account(),
            getUserListWithoutCount: async (params: { offset: number; limit: number }) => {
                h.listCalls.push(params)
                return { data: h.listed.slice(params.offset, params.offset + params.limit) }
            },
            updateUserMetadata: async (userId: string, update: { privateMetadata: Record<string, unknown> }) => {
                if (h.writeErrors[userId]) throw h.writeErrors[userId]
                h.writes.push([userId, update])
                Object.assign(h.privateMetadata, update.privateMetadata)
            },
        },
        sessions: {
            getSession: async (sessionId: string) => {
                h.sessionReads++
                return { id: sessionId, userId: 'user_1', createdAt: h.sessionCreatedAt }
            },
        },
    }),
}))
vi.mock('@clerk/nextjs/errors', () => ({
    // A Clerk API error, as the tests below throw one: tagged, with its HTTP status.
    isClerkAPIResponseError: (error: unknown) =>
        typeof error === 'object' && error !== null && (error as { clerkError?: unknown }).clerkError === true,
}))

beforeEach(() => {
    h.totpEnabled = undefined
    h.backupCodeEnabled = undefined
    h.phoneNumbers = undefined
    h.privateMetadata = {}
    h.sessionCreatedAt = 0
    h.writes = []
    h.banned = false
    h.sessionReads = 0
    h.listed = []
    h.fresh = {}
    h.writeErrors = {}
    h.listCalls = []
    vi.stubEnv('CLERK_SECRET_KEY', 'sk_test_1')
    vi.stubEnv('NEXT_PUBLIC_CLERK_KEYLESS_DISABLED', '1')
})
afterEach(async () => {
    vi.unstubAllEnvs()
    ;(await import('./second-factors-seen')).forgetSecondFactorsSeen()
})

async function reads() {
    const { realAuth, clerkIdentitySource } = await import('./auth')
    return {
        user: (await realAuth.getCurrentUser())?.secondFactor,
        current: (await clerkIdentitySource.current())?.secondFactor,
    }
}

const NONE = { factors: [], backupCodes: false }
const both = (state: unknown) => ({ user: state, current: state })

describe('the Clerk adapter says which second factors the account has', () => {
    it('is no factor for an account that says nothing of them', async () => {
        expect(await reads()).toEqual(both(NONE))
    })

    it('is an authenticator when totpEnabled is true, on both reads', async () => {
        h.totpEnabled = true
        expect(await reads()).toEqual(both({ factors: ['authenticator'], backupCodes: false }))
    })

    it('is a phone when a number is reserved for second factor, whichever number it is', async () => {
        h.phoneNumbers = [{ reservedForSecondFactor: false }, { reservedForSecondFactor: true }]
        expect(await reads()).toEqual(both({ factors: ['phone'], backupCodes: false }))
    })

    it('lists both in a fixed order, with the backup codes behind them', async () => {
        h.totpEnabled = true
        h.phoneNumbers = [{ reservedForSecondFactor: true }]
        h.backupCodeEnabled = true
        expect(await reads()).toEqual(both({ factors: ['authenticator', 'phone'], backupCodes: true }))
    })

    it('says backup codes only behind a factor: codes alone are no second factor', async () => {
        h.backupCodeEnabled = true
        expect(await reads()).toEqual(both(NONE))
    })

    it.each([
        ['false', false],
        ['null', null],
        ['undefined', undefined],
        ['the string "true"', 'true'],
        ['the number 1', 1],
        ['an object', {}],
    ])('does not count %s as an authenticator, a phone or backup codes', async (_, value) => {
        h.totpEnabled = value
        h.backupCodeEnabled = value
        h.phoneNumbers = [{ reservedForSecondFactor: value }]
        expect(await reads()).toEqual(both(NONE))
    })

    it.each([
        ['no list', undefined],
        ['a null list', null],
        ['an empty list', []],
        ['a list holding a null', [null]],
        ['numbers that say nothing', [{}, { reservedForSecondFactor: null }]],
        ['a string where a list should be', 'reservedForSecondFactor'],
        ['an object where a list should be', { some: () => true }],
    ])('is no phone for %s', async (_, phoneNumbers) => {
        h.phoneNumbers = phoneNumbers
        h.backupCodeEnabled = true
        expect(await reads()).toEqual(both(NONE))
    })
})

describe('the Clerk adapter says whether this session began before a second factor on the account (safeinsights/sssb#806)', () => {
    async function predates() {
        const { realAuth, clerkIdentitySource } = await import('./auth')
        return {
            user: (await realAuth.getCurrentUser())?.sessionPredatesSecondFactor,
            current: (await clerkIdentitySource.current())?.sessionPredatesSecondFactor,
        }
    }

    it('says nothing for an account with no factor, and writes nothing', async () => {
        expect(await predates()).toEqual(both(undefined))
        expect(h.writes).toEqual([])
    })

    it("records an app it sees for the first time in the account's private metadata, and refuses the session", async () => {
        h.totpEnabled = true
        h.sessionCreatedAt = Date.now() - 60_000
        expect(await predates()).toEqual(both(true))
        expect(h.writes).toEqual([
            ['user_1', { privateMetadata: { sssbSecondFactorsSeen: { at: expect.any(Number), factors: 'totp' } } }],
        ])
    })

    it('records a phone a stolen session added, by its id, and refuses the session (#806)', async () => {
        h.phoneNumbers = [{ id: 'idn_thief', reservedForSecondFactor: true }]
        h.privateMetadata = { sssbSecondFactorsSeen: { at: 1_000, factors: 'phone:idn_victim' } }
        h.sessionCreatedAt = 2_000
        expect(await predates()).toEqual(both(true))
        expect(h.writes).toEqual([
            [
                'user_1',
                { privateMetadata: { sssbSecondFactorsSeen: { at: expect.any(Number), factors: 'phone:idn_thief' } } },
            ],
        ])
    })

    it('passes a session Clerk created after the recorded moment, on both reads', async () => {
        h.totpEnabled = true
        h.privateMetadata = { sssbSecondFactorsSeen: { at: 1_000, factors: 'totp' } }
        h.sessionCreatedAt = 2_000
        expect(await predates()).toEqual(both(false))
        expect(h.writes).toEqual([])
    })

    it('reads and writes nothing for a banned account, which is no one', async () => {
        h.banned = true
        h.totpEnabled = true
        expect(await predates()).toEqual(both(undefined))
        expect(h.writes).toEqual([])
        expect(h.sessionReads).toBe(0)
    })

    it('clears the record once every factor is gone', async () => {
        h.privateMetadata = { sssbSecondFactorsSeen: { at: 1_000, factors: 'totp' } }
        expect(await predates()).toEqual(both(undefined))
        expect(h.writes).toEqual([['user_1', { privateMetadata: { sssbSecondFactorsSeen: null } }]])
    })
})

/**
 * One page of the one-time sweep (safeinsights/sssb#956): the instance's users oldest first, each account with factors
 * and no record written, outside any session; and then a person who signs in passes the step-up's check.
 */
describe("the Clerk adapter's page of the second-factor sweep", () => {
    const user = (id: string, extra: Record<string, unknown> = {}) => ({
        id,
        updatedAt: 0,
        privateMetadata: {},
        totpEnabled: false,
        backupCodeEnabled: false,
        phoneNumbers: [],
        ...extra,
    })

    it('reads the users oldest first from the offset, records those with factors and no record, and says the last page', async () => {
        const { realAuth } = await import('./auth')
        h.listed = [
            user('user_a', { totpEnabled: true }),
            user('user_b'),
            user('user_c', {
                totpEnabled: true,
                privateMetadata: { sssbSecondFactorsSeen: { at: 5, factors: 'totp' } },
            }),
            user('user_d', { phoneNumbers: [{ id: 'idn_1', reservedForSecondFactor: true }] }),
        ]
        const page = await realAuth.sweepSecondFactorsSeen!({ offset: 0, limit: 3, keepGoing: () => true })
        expect(page).toEqual({ read: 3, recorded: 1, last: false })
        expect(h.listCalls).toEqual([{ orderBy: '+created_at', offset: 0, limit: 3 }])
        expect((h.writes as Array<[string, unknown]>).map(([userId]) => userId)).toEqual(['user_a'])

        const next = await realAuth.sweepSecondFactorsSeen!({ offset: 3, limit: 3, keepGoing: () => true })
        expect(next).toEqual({ read: 1, recorded: 1, last: true })
        expect((h.writes as Array<[string, unknown]>).map(([userId]) => userId)).toEqual(['user_a', 'user_d'])
    })

    it('reads an account again before recording it, and records nothing for a factor removed since the list', async () => {
        const { realAuth } = await import('./auth')
        h.listed = [user('user_a', { totpEnabled: true }), user('user_b', { totpEnabled: true })]
        // user_a removed their app after the list was read.
        h.fresh['user_a'] = user('user_a')
        const page = await realAuth.sweepSecondFactorsSeen!({ offset: 0, limit: 10, keepGoing: () => true })
        expect(page).toEqual({ read: 2, recorded: 1, last: true })
        expect((h.writes as Array<[string, unknown]>).map(([userId]) => userId)).toEqual(['user_b'])
    })

    it('skips an account Clerk refuses for good, with a warning, and stops on a rate limit for a later tick', async () => {
        const { realAuth } = await import('./auth')
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        h.listed = [user('user_a', { totpEnabled: true }), user('user_b', { totpEnabled: true })]
        h.writeErrors['user_a'] = { clerkError: true, status: 422 }
        expect(await realAuth.sweepSecondFactorsSeen!({ offset: 0, limit: 10, keepGoing: () => true })).toEqual({
            read: 2,
            recorded: 1,
            last: true,
        })
        expect(warn.mock.calls.flat().join('\n')).toContain('skipped user_a')

        h.writes = []
        h.writeErrors['user_a'] = { clerkError: true, status: 429 }
        await expect(
            realAuth.sweepSecondFactorsSeen!({ offset: 0, limit: 10, keepGoing: () => true }),
        ).rejects.toMatchObject({ status: 429 })
        expect(h.writes).toEqual([])
        // The key's refusal says nothing about the account: the page stops, and skips nobody.
        h.writeErrors['user_a'] = { clerkError: true, status: 403 }
        await expect(
            realAuth.sweepSecondFactorsSeen!({ offset: 0, limit: 10, keepGoing: () => true }),
        ).rejects.toMatchObject({ status: 403 })
        expect(h.writes).toEqual([])
        warn.mockRestore()
    })

    it('skips an account Clerk says is gone (404), and goes on to the next', async () => {
        const { realAuth } = await import('./auth')
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        h.listed = [user('user_gone', { totpEnabled: true }), user('user_b', { totpEnabled: true })]
        h.writeErrors['user_gone'] = { clerkError: true, status: 404 }
        expect(await realAuth.sweepSecondFactorsSeen!({ offset: 0, limit: 10, keepGoing: () => true })).toEqual({
            read: 2,
            recorded: 1,
            last: true,
        })
        warn.mockRestore()
    })

    it('stops at the account where the time runs out, and that page is not the last', async () => {
        const { realAuth } = await import('./auth')
        h.listed = [user('user_a', { totpEnabled: true }), user('user_b', { totpEnabled: true })]
        let left = 1
        const page = await realAuth.sweepSecondFactorsSeen!({ offset: 0, limit: 10, keepGoing: () => left-- > 0 })
        expect(page).toEqual({ read: 1, recorded: 1, last: false })
    })

    it("lets a person who signs in after the sweep reached their account pass the step-up's check", async () => {
        const { realAuth } = await import('./auth')
        h.totpEnabled = true
        h.listed = [{ ...account(), privateMetadata: {} }]
        vi.useFakeTimers({ toFake: ['Date'] })
        try {
            const swept = Date.now()
            await realAuth.sweepSecondFactorsSeen!({ offset: 0, limit: 10, keepGoing: () => true })
            // The person signs in a second after the sweep, and their first request comes a minute later: without the
            // sweep's record that first read would stamp the factor then, after the session began, and refuse it.
            h.sessionCreatedAt = swept + 1_000
            vi.setSystemTime(swept + 60_000)
            const current = await realAuth.getCurrentUser()
            expect(current?.sessionPredatesSecondFactor).toBe(false)
        } finally {
            vi.useRealTimers()
        }
    })
})
