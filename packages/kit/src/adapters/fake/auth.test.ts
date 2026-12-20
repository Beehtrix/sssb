import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '../../testing/tmp-dir'
import { APP_SLUG } from '@sssb/app-config/identity'

// No fake-auth unit tests existed before Simulator slice 1 — devSignIn/session both round-trip
// through next/headers' cookies(), which throws outside a request scope, so both need the same
// throwaway-dir + mocked-cookie-jar setup as simulator.test.ts.
const tmp = makeTestTmpDir('app-auth-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

const cookieStore = new Map<string, { value: string }>()
vi.mock('next/headers', () => ({
    cookies: async () => ({
        get: (name: string) => cookieStore.get(name),
        set: (name: string, value: string) => cookieStore.set(name, { value }),
        delete: (name: string) => cookieStore.delete(name),
    }),
}))

describe('devSignIn — Simulator continuity', () => {
    test('restores the remembered active org when the person still belongs to it', async () => {
        const { devSignIn, fakeAuth } = await import('./auth')
        const { updatePersonState } = await import('./simulator')

        // fixture-lead belongs to both harbor orgs; 'annex' isn't their FIRST membership, so restoring
        // it can only come from the remembered state rather than from the fallback.
        updatePersonState('person:fixture-lead', { activeOrgSlug: 'annex' })
        await devSignIn('fixture-lead')

        const user = await fakeAuth.getCurrentUser()
        expect(user?.orgSlug).toBe('annex')
    })

    test('falls back to the first membership once the remembered org is no longer valid', async () => {
        const { devSignIn, fakeAuth } = await import('./auth')
        const { updatePersonState } = await import('./simulator')

        // fixture-hand belongs to depot + annex only — 'wharf' is the OTHER tenant's org, so a
        // stale/foreign remembered org must not stick.
        updatePersonState('person:fixture-hand', { activeOrgSlug: 'wharf' })
        await devSignIn('fixture-hand')

        const user = await fakeAuth.getCurrentUser()
        expect(user?.orgSlug).toBe('depot')
    })

    test('also sets the Simulator viewpoint cookie', async () => {
        const { devSignIn } = await import('./auth')

        await devSignIn('fixture-crew')

        expect(cookieStore.get(`${APP_SLUG}_simulator_viewpoint`)?.value).toBe('person:fixture-crew')
    })
})

describe('acceptInvite — Simulator dynamic people (Bob lifecycle)', () => {
    test('throws when the invite does not exist', async () => {
        const { acceptInvite } = await import('./auth')

        await expect(acceptInvite('does-not-exist', { name: 'Bob' })).rejects.toThrow(/unknown invite/)
    })

    test('throws when the trimmed name is empty', async () => {
        const { fakeAuth, acceptInvite } = await import('./auth')
        const membership = await fakeAuth.createInvite({
            email: 'blank-name@example.test',
            role: 'member',
            orgSlug: 'depot',
            acceptPageUrl: 'http://localhost:3000/en/accept-invite',
        })

        await expect(acceptInvite(membership.id, { name: '   ' })).rejects.toThrow(/name is required/)
    })

    test.each(['x'.repeat(257), { a: 1 }, 42])('refuses the name %j and leaves the invite pending', async (name) => {
        const { fakeAuth, acceptInvite } = await import('./auth')
        const membership = await fakeAuth.createInvite({
            email: 'bad-name@example.test',
            role: 'member',
            orgSlug: 'depot',
            acceptPageUrl: 'http://localhost:3000/en/accept-invite',
        })
        const profile = { name } as unknown as { name: string }
        await expect(acceptInvite(membership.id, profile)).rejects.toThrow('invalid name')
        const invited = (await fakeAuth.listMembers('depot')).filter((m) => m.id === membership.id)
        expect(invited.map((m) => m.status)).toEqual(['invited'])
    })

    test('creates a person, removes the invite, signs them in, and sets the viewpoint cookie', async () => {
        const { fakeAuth, acceptInvite, findInvite, listAllPeople } = await import('./auth')
        const membership = await fakeAuth.createInvite({
            email: 'bob@example.test',
            role: 'member',
            orgSlug: 'depot',
            acceptPageUrl: 'http://localhost:3000/en/accept-invite',
        })

        await acceptInvite(membership.id, { name: '  Bob Newperson  ' })

        // the invite is gone once accepted
        expect(findInvite(membership.id)).toBeUndefined()

        // the new person is a first-class member of listAllPeople — trimmed name, invite's
        // email/role/org carried over, ambient tenant derived from the org, id from the invite id
        const created = listAllPeople().find((p) => p.email === 'bob@example.test')
        expect(created).toMatchObject({
            id: `person-invited-${membership.id.slice(0, 8)}`,
            name: 'Bob Newperson',
            tenantSlug: 'harbor',
            restricted: false,
            memberships: [{ orgSlug: 'depot', role: 'member' }],
        })
        // seeded people are untouched
        expect(listAllPeople().some((p) => p.id === 'fixture-lead')).toBe(true)

        // acceptInvite also signs them straight in and points the viewpoint at them
        const user = await fakeAuth.getCurrentUser()
        expect(user?.name).toBe('Bob Newperson')
        expect(cookieStore.get(`${APP_SLUG}_simulator_viewpoint`)?.value).toBe(`person:${created!.id}`)
    })

    test('the accepted person can devSignIn like any seeded person, and shows active in listMembers', async () => {
        const { devSignIn, fakeAuth, listAllPeople } = await import('./auth')
        const created = listAllPeople().find((p) => p.email === 'bob@example.test')!

        await devSignIn(created.id)
        const signedIn = await fakeAuth.getCurrentUser()
        expect(signedIn?.id).toBe(created.id)

        const members = await fakeAuth.listMembers('depot')
        const member = members.find((m) => m.email === 'bob@example.test')
        expect(member?.status).toBe('active')
        expect(member?.name).toBe('Bob Newperson')
    })
})

describe("getMember — a person's standing, for a caller who is not them", () => {
    test("reports an active member's role in THAT org and their own restricted flag", async () => {
        const { fakeAuth } = await import('./auth')
        expect(await fakeAuth.getMember('depot', 'fixture-lead')).toMatchObject({ role: 'admin', restricted: false })
        expect(await fakeAuth.getMember('wharf', 'fixture-limited')).toMatchObject({
            role: 'restricted',
            restricted: true,
        })
    })

    test('says how to reach them: their name and address', async () => {
        const { fakeAuth } = await import('./auth')
        const standing = await fakeAuth.getMember('depot', 'fixture-lead')
        expect(standing?.email).toMatch(/@/)
        expect(standing?.name).toEqual(expect.any(String))
    })

    test('is null for someone who is not an active member of that org, or does not exist', async () => {
        const { fakeAuth } = await import('./auth')
        expect(await fakeAuth.getMember('wharf', 'fixture-hand')).toBeNull()
        expect(await fakeAuth.getMember('depot', 'nobody-at-all')).toBeNull()
        expect(await fakeAuth.getMember('no-such-org', 'fixture-lead')).toBeNull()
    })
})

describe('updateProfile', () => {
    const bad = [{ a: 1 }, '', '   ', 'x'.repeat(257), 42, null]
    test.each(bad)('refuses the name %j and stores nothing', async (name) => {
        const { devSignIn, fakeAuth } = await import('./auth')
        await devSignIn('fixture-crew')
        const before = await fakeAuth.getCurrentUser()
        const update = { name } as unknown as Parameters<typeof fakeAuth.updateProfile>[0]
        await expect(fakeAuth.updateProfile(update)).rejects.toThrow('invalid name')
        expect((await fakeAuth.getCurrentUser())?.name).toBe(before?.name)
    })

    test('refuses an empty locale, and stores only the fields the port names', async () => {
        const { devSignIn, fakeAuth } = await import('./auth')
        await devSignIn('fixture-crew')
        const empty = { locale: '' } as unknown as Parameters<typeof fakeAuth.updateProfile>[0]
        await expect(fakeAuth.updateProfile(empty)).rejects.toThrow('unknown locale')
        const extra = { name: 'Renamed Crew', role: 'admin' } as unknown as Parameters<typeof fakeAuth.updateProfile>[0]
        const user = await fakeAuth.updateProfile(extra)
        expect(user.name).toBe('Renamed Crew')
        expect(user.role).not.toBe('admin')
        const { readFileSync } = await import('node:fs')
        const { dataDir } = await import('./data-dir')
        const stored = JSON.parse(readFileSync(`${dataDir('auth')}/profile-overrides.json`, 'utf8'))
        expect(Object.values(stored)).toContainEqual({ name: 'Renamed Crew' })
    })
})

describe("updateProfile, the person's display time zone", () => {
    test('is stored beside their locale, read back on every session read, and cleared with null', async () => {
        const { devSignIn, fakeAuth, fakeIdentitySource } = await import('./auth')
        await devSignIn('fixture-crew')
        expect(await fakeAuth.getCurrentUser()).not.toHaveProperty('timeZone')
        expect(await fakeAuth.updateProfile({ timeZone: 'asia/tokyo' })).toMatchObject({ timeZone: 'Asia/Tokyo' })
        expect(await fakeAuth.getCurrentUser()).toMatchObject({ timeZone: 'Asia/Tokyo' })
        expect(await fakeIdentitySource.current()).toMatchObject({ timeZone: 'Asia/Tokyo' })
        // Absent leaves it; `browser` is a setting too; null clears it.
        expect(await fakeAuth.updateProfile({ name: 'Crew Renamed' })).toMatchObject({ timeZone: 'Asia/Tokyo' })
        expect(await fakeAuth.updateProfile({ timeZone: 'browser' })).toMatchObject({ timeZone: 'browser' })
        expect(await fakeAuth.updateProfile({ timeZone: null })).not.toHaveProperty('timeZone')
        // '' is the profile screen's "none of my own": it clears too, so the screen's values save as they are.
        await fakeAuth.updateProfile({ timeZone: 'Asia/Tokyo' })
        expect(await fakeAuth.updateProfile({ name: 'Crew Renamed', locale: 'en', timeZone: '' })).not.toHaveProperty(
            'timeZone',
        )
        expect((await fakeAuth.getCurrentUser())?.name).toBe('Crew Renamed')
    })

    test("is what the notification fan-out reads as the person's own zone, outside their session (#460)", async () => {
        const { devSignIn, fakeAuth, personTimeZone } = await import('./auth')
        // The registry is `server-only`: stand in the simulated-mode answer `makeNotifyDeps` reads from it.
        vi.doMock('../index', () => ({ db: {}, email: {}, isSimulated: true }))
        const { makeNotifyDeps } = await import('../../server-lib/notify-deps')
        vi.doUnmock('../index')
        await devSignIn('fixture-crew')
        const crew = (await fakeAuth.getCurrentUser())!.id
        await fakeAuth.updateProfile({ timeZone: 'America/Chicago' })
        expect(personTimeZone(crew)).toBe('America/Chicago')
        // Simulated mode wires it into the fan-out's deps, beside the locale.
        expect((await makeNotifyDeps()).resolveTimeZone?.(crew)).toBe('America/Chicago')
        await fakeAuth.updateProfile({ timeZone: 'browser' })
        expect(personTimeZone(crew)).toBe('browser')
        await fakeAuth.updateProfile({ timeZone: null })
        expect(personTimeZone(crew)).toBeUndefined()
        expect(personTimeZone('nobody')).toBeUndefined()
    })

    test.each(['Mars/Olympus', '+05:00', ' ', 42])('refuses %j and stores nothing', async (timeZone) => {
        const { devSignIn, fakeAuth } = await import('./auth')
        await devSignIn('fixture-crew')
        const before = await fakeAuth.getCurrentUser()
        const update = { name: 'Never Stored', timeZone } as unknown as Parameters<typeof fakeAuth.updateProfile>[0]
        await expect(fakeAuth.updateProfile(update)).rejects.toThrow('unknown time zone')
        expect((await fakeAuth.getCurrentUser())?.name).toBe(before?.name)
    })
})

// safeinsights/sssb#332: the fake reads a person with no membership as the real adapter reads such an account, the role
// `none` in no org (''), rather than throwing, so a simulated test can sign one in. Added through the dynamic-people
// overlay (where an accepted invite lives), since the fixture's seed people all belong somewhere.
describe('a person with no membership', () => {
    test('signs in as none in no org, lists no orgs, cannot switch into one, and has no org-scoped ability', async () => {
        const { existsSync, mkdirSync, readFileSync, writeFileSync } = await import('node:fs')
        const { dataDir } = await import('./data-dir')
        const { devSignIn, fakeAuth } = await import('./auth')
        const { authorize, canInActiveOrg } = await import('../../authz/authorize')
        const dir = dataDir('auth')
        mkdirSync(dir, { recursive: true })
        const file = `${dir}/people.json`
        const existing = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as unknown[]) : []
        const memberless = {
            id: 'fixture-memberless',
            name: 'Memberless Person',
            email: 'memberless@example.test',
            locale: 'en',
            tenantSlug: 'harbor',
            memberships: [],
            restricted: false,
        }
        writeFileSync(file, JSON.stringify([...existing, memberless]))

        await devSignIn('fixture-memberless')
        const user = await fakeAuth.getCurrentUser()
        expect(user).toMatchObject({ id: 'fixture-memberless', role: 'none', orgSlug: '', restricted: true })
        expect(await fakeAuth.listMyOrgs()).toEqual([])
        await expect(fakeAuth.setActiveOrg('depot')).rejects.toThrow(/no membership/)
        for (const type of ['Job', 'Membership', 'Org', 'WebhookEndpoint', 'Docket'] as const) {
            for (const action of ['read', 'create', 'update', 'manage'] as const) {
                expect(canInActiveOrg(user!, action, type), `${action} ${type}`).toBe(false)
            }
        }
        expect(() => authorize(user!, user!.orgSlug, 'read', { type: 'Membership', orgId: user!.orgSlug })).toThrow()
        expect(() => authorize(user!, user!.orgSlug, 'update', { type: 'User', ownerId: user!.id })).not.toThrow()
    })
})

// A seeded person is verified unless the seed says otherwise (`SeedPerson.emailVerified: false`), so an app's grant by
// email address can be exercised on its refusing path. An unverified person is added through the dynamic-people overlay,
// as above, since the fixture's seed people are all verified.
describe('emailVerified', () => {
    async function addUnverifiedPerson() {
        const { existsSync, mkdirSync, readFileSync, writeFileSync } = await import('node:fs')
        const { dataDir } = await import('./data-dir')
        const dir = dataDir('auth')
        mkdirSync(dir, { recursive: true })
        const file = `${dir}/people.json`
        const existing = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { id: string }[]) : []
        const person = {
            id: 'fixture-unconfirmed',
            name: 'Unconfirmed Person',
            email: 'unconfirmed@example.test',
            emailVerified: false,
            locale: 'en',
            tenantSlug: 'harbor',
            memberships: [{ orgSlug: 'depot', role: 'member' }],
            restricted: false,
        }
        writeFileSync(file, JSON.stringify([...existing.filter((p) => p.id !== person.id), person]))
    }

    test('is true for a seeded person who says nothing of it, on the user, the standing and the identity source', async () => {
        const { devSignIn, fakeAuth, fakeIdentitySource } = await import('./auth')
        await devSignIn('fixture-lead')
        expect(await fakeAuth.getCurrentUser()).toMatchObject({ id: 'fixture-lead', emailVerified: true })
        expect(await fakeAuth.getMember('depot', 'fixture-lead')).toMatchObject({ emailVerified: true })
        expect(await fakeIdentitySource.current()).toMatchObject({ emailVerified: true })
        expect(await fakeIdentitySource.account('fixture-lead')).toMatchObject({ emailVerified: true })
    })

    test('is false for a person the seed marks unverified, everywhere it is read', async () => {
        await addUnverifiedPerson()
        const { devSignIn, fakeAuth, fakeIdentitySource } = await import('./auth')
        await devSignIn('fixture-unconfirmed')
        expect(await fakeAuth.getCurrentUser()).toMatchObject({ id: 'fixture-unconfirmed', emailVerified: false })
        expect(await fakeAuth.getMember('depot', 'fixture-unconfirmed')).toMatchObject({ emailVerified: false })
        expect(await fakeIdentitySource.current()).toMatchObject({ emailVerified: false })
        expect(await fakeIdentitySource.account('fixture-unconfirmed')).toMatchObject({ emailVerified: false })
    })

    test("a personal-data request finds a person the seed marks unverified by id only, as Clerk's adapter does", async () => {
        await addUnverifiedPerson()
        const { fakeAuth, fakeIdentitySource } = await import('./auth')
        // Clerk's account record keeps only verified addresses, so an address nobody proved finds no one, and the
        // account found by id carries none: the erasure and the export never take it as the person's.
        expect(await fakeAuth.findAccount('harbor', { email: 'unconfirmed@example.test' })).toBeNull()
        expect(await fakeAuth.findAccount('harbor', { id: 'fixture-unconfirmed' })).toMatchObject({
            id: 'fixture-unconfirmed',
            emails: [],
        })
        // A verified seed person is still found by address.
        const lead = (await fakeIdentitySource.account('fixture-lead'))!.email!
        expect(await fakeAuth.findAccount('harbor', { email: lead })).toMatchObject({
            id: 'fixture-lead',
            emails: [lead.toLowerCase()],
        })
    })

    test('is true for a person who accepted an invitation: the ticket proves they control the address', async () => {
        const { fakeAuth, acceptInvite } = await import('./auth')
        const invite = await fakeAuth.createInvite({
            email: 'accepted@example.test',
            role: 'member',
            orgSlug: 'depot',
            acceptPageUrl: 'http://localhost:3000/en/accept-invite',
        })
        await acceptInvite(invite.id, { name: 'Accepted Person' })
        expect(await fakeAuth.getCurrentUser()).toMatchObject({ email: 'accepted@example.test', emailVerified: true })
    })
})

// What the fake identity provider says a person has set up (./second-factor-store.ts), on the user and on the identity
// source, which a single tenancy or a fixed org source reads it through.
describe('secondFactor', () => {
    async function store(value: unknown) {
        const { mkdirSync, writeFileSync } = await import('node:fs')
        const { dataDir } = await import('./data-dir')
        mkdirSync(dataDir('auth'), { recursive: true })
        writeFileSync(`${dataDir('auth')}/second-factor.json`, JSON.stringify(value))
    }

    test('is no factor for a person who set none up, on the user and on the identity source', async () => {
        await store({})
        const { devSignIn, fakeAuth, fakeIdentitySource } = await import('./auth')
        await devSignIn('fixture-lead')
        expect(await fakeAuth.getCurrentUser()).toMatchObject({ secondFactor: { factors: [], backupCodes: false } })
        expect(await fakeIdentitySource.current()).toMatchObject({ secondFactor: { factors: [], backupCodes: false } })
    })

    test('says the authenticator and the backup codes of the signed-in person, and no one else', async () => {
        await store({ 'fixture-lead': { secret: 'JBSWY3DPEHPK3PXP', backupCodeHashes: ['h'] } })
        const { devSignIn, fakeAuth, fakeIdentitySource } = await import('./auth')
        const { signInAsWorldControl } = await import('./world-sign-in')
        // The world's own control: devSignIn would ask this person for a code.
        cookieStore.clear()
        await signInAsWorldControl('fixture-lead')
        const expected = { factors: ['authenticator'], backupCodes: true }
        expect(await fakeAuth.getCurrentUser()).toMatchObject({ id: 'fixture-lead', secondFactor: expected })
        expect(await fakeIdentitySource.current()).toMatchObject({ secondFactor: expected })
        await devSignIn('fixture-hand')
        expect(await fakeAuth.getCurrentUser()).toMatchObject({
            id: 'fixture-hand',
            secondFactor: { factors: [], backupCodes: false },
        })
    })

    test('does not count backup codes held with no factor behind them', async () => {
        await store({ 'fixture-lead': { backupCodeHashes: ['h'] } })
        const { devSignIn, fakeAuth } = await import('./auth')
        await devSignIn('fixture-lead')
        expect(await fakeAuth.getCurrentUser()).toMatchObject({ secondFactor: { factors: [], backupCodes: false } })
    })
})

// The fake's sign-in twin: a person who set up an authenticator is signed in only with a code the store takes.
describe('devSignIn — the second factor', () => {
    const T = Date.now()

    async function reset(): Promise<void> {
        const { rmSync } = await import('node:fs')
        const { dataDir } = await import('./data-dir')
        rmSync(`${dataDir('auth')}/second-factor.json`, { force: true })
        cookieStore.clear()
    }

    async function enrol(personId: string): Promise<{ secret: string; backupCodes: string[] }> {
        const { startAuthenticator, confirmAuthenticator } = await import('./second-factor-store')
        const { totpCode } = await import('../../core/totp')
        const started = await startAuthenticator(personId, `${personId}@example.test`)
        if (started.status !== 'done') throw new Error('start refused')
        const confirmed = await confirmAuthenticator(personId, totpCode(started.value.secret, T))
        if (confirmed.status !== 'done') throw new Error('confirm refused')
        return { secret: started.value.secret, backupCodes: confirmed.value.backupCodes }
    }

    const signedIn = async () => (await (await import('./auth')).fakeAuth.getCurrentUser())?.id ?? null

    test('signs a person with no second factor straight in, any proof unread', async () => {
        await reset()
        const { devSignIn } = await import('./auth')
        expect(await devSignIn('fixture-crew')).toEqual({ status: 'complete' })
        expect(await signedIn()).toBe('fixture-crew')
        cookieStore.clear()
        expect(await devSignIn('fixture-crew', { code: 'anything' })).toEqual({ status: 'complete' })
    })

    test('asks a person with an authenticator for a code, and writes no session without one', async () => {
        await reset()
        await enrol('fixture-lead')
        const { devSignIn } = await import('./auth')
        expect(await devSignIn('fixture-lead')).toEqual({
            status: 'needs-second-factor',
            factors: ['authenticator', 'backup'],
        })
        expect(cookieStore.size).toBe(0)
        expect(await signedIn()).toBeNull()
    })

    test('signs them in with the next code, once: the same code again is refused', async () => {
        await reset()
        const { secret } = await enrol('fixture-lead')
        const { totpCode } = await import('../../core/totp')
        const { devSignIn } = await import('./auth')
        const code = totpCode(secret, T + 30_000)
        expect(await devSignIn('fixture-lead', { code })).toEqual({ status: 'complete' })
        expect(await signedIn()).toBe('fixture-lead')
        cookieStore.clear()
        expect(await devSignIn('fixture-lead', { code })).toEqual({ status: 'refused', reason: 'invalid-code' })
        expect(cookieStore.size).toBe(0)
    })

    test('signs them in with a backup code once, and refuses a wrong code without a session', async () => {
        await reset()
        const { backupCodes } = await enrol('fixture-lead')
        const { devSignIn } = await import('./auth')
        expect(await devSignIn('fixture-lead', { code: '000000' })).toEqual({
            status: 'refused',
            reason: 'invalid-code',
        })
        expect(cookieStore.size).toBe(0)
        expect(await devSignIn('fixture-lead', { code: backupCodes[0]!, kind: 'backup' })).toEqual({
            status: 'complete',
        })
        cookieStore.clear()
        expect(await devSignIn('fixture-lead', { code: backupCodes[0]! })).toEqual({
            status: 'refused',
            reason: 'invalid-code',
        })
    })

    test('locks a person out after too many wrong codes', async () => {
        await reset()
        const { secret } = await enrol('fixture-lead')
        const { MAX_FAILED_ATTEMPTS } = await import('./second-factor-store')
        const { totpCode } = await import('../../core/totp')
        const { devSignIn } = await import('./auth')
        for (let i = 0; i < MAX_FAILED_ATTEMPTS; i++) await devSignIn('fixture-lead', { code: '000000' })
        expect(await devSignIn('fixture-lead', { code: totpCode(secret, T + 30_000) })).toEqual({
            status: 'refused',
            reason: 'too-many-attempts',
        })
        expect(cookieStore.size).toBe(0)
    })

    test('decides from the store, never from what the person says: a broken entry is asked, and refused', async () => {
        await reset()
        const { mkdirSync, writeFileSync } = await import('node:fs')
        const { dataDir } = await import('./data-dir')
        mkdirSync(dataDir('auth'), { recursive: true })
        writeFileSync(`${dataDir('auth')}/second-factor.json`, JSON.stringify({ 'fixture-lead': { secret: 7 } }))
        const { devSignIn } = await import('./auth')
        expect(await devSignIn('fixture-lead')).toMatchObject({ status: 'needs-second-factor' })
        expect((await devSignIn('fixture-lead', { code: '123456' })).status).toBe('refused')
        expect(cookieStore.size).toBe(0)
    })

    test("the world's own control signs anyone in without a code", async () => {
        await reset()
        await enrol('fixture-lead')
        const { signInAsWorldControl } = await import('./world-sign-in')
        await signInAsWorldControl('fixture-lead')
        expect(await signedIn()).toBe('fixture-lead')
        await expect(signInAsWorldControl('nobody')).rejects.toThrow(/unknown person/)
    })
})

// An erasure that deletes the account (`AUTH_ACCOUNT_ERASURE=delete`) leaves nothing of the person with the fake
// provider: their second factor, its backup-code hashes and its lockout go with the account, as a real provider's
// record of them would. An erasure that keeps the account leaves the account's factor as it is.
describe('deleting an account', () => {
    async function enrolledNewcomer(email: string) {
        const { mkdirSync, writeFileSync, existsSync, readFileSync } = await import('node:fs')
        const { dataDir } = await import('./data-dir')
        const { fakeAuth, acceptInvite } = await import('./auth')
        const invite = await fakeAuth.createInvite({
            email,
            role: 'member',
            orgSlug: 'depot',
            acceptPageUrl: 'http://localhost:3000/en/accept-invite',
        })
        const accepted = await acceptInvite(invite.id, { name: 'Newcomer' })
        if (accepted.status !== 'complete') throw new Error(`not accepted: ${accepted.status}`)
        const { id } = accepted
        mkdirSync(dataDir('auth'), { recursive: true })
        const file = `${dataDir('auth')}/second-factor.json`
        const store = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>) : {}
        writeFileSync(file, JSON.stringify({ ...store, [id]: { secret: 'JBSWY3DPEHPK3PXP', backupCodeHashes: ['h'] } }))
        return id
    }

    test('forgets the second factor when the erasure deletes the account', async () => {
        vi.stubEnv('AUTH_ACCOUNT_ERASURE', 'delete')
        try {
            const id = await enrolledNewcomer('deleted-newcomer@example.test')
            const { fakeAuth } = await import('./auth')
            const { readSecondFactorStore } = await import('./second-factor-store')
            expect(Object.hasOwn(readSecondFactorStore(), id)).toBe(true)
            await fakeAuth.deleteAccount('harbor', id, ['depot'])
            expect(Object.hasOwn(readSecondFactorStore(), id)).toBe(false)
        } finally {
            vi.unstubAllEnvs()
        }
    })

    test('finishes the deletion, the factor included, on a later run when an earlier one stopped after the tombstone', async () => {
        vi.stubEnv('AUTH_ACCOUNT_ERASURE', 'delete')
        try {
            const id = await enrolledNewcomer('stopped-newcomer@example.test')
            const { existsSync, readFileSync, writeFileSync } = await import('node:fs')
            const { dataDir } = await import('./data-dir')
            const { fakeAuth } = await import('./auth')
            const { readSecondFactorStore } = await import('./second-factor-store')
            // What the first run left: the account tombstoned, its second factor not yet forgotten.
            const overlayFile = `${dataDir('auth')}/erasure.json`
            const overlay = existsSync(overlayFile)
                ? (JSON.parse(readFileSync(overlayFile, 'utf8')) as { deleted: string[]; leftOrgs: object })
                : { deleted: [], leftOrgs: {} }
            writeFileSync(overlayFile, JSON.stringify({ ...overlay, deleted: [...overlay.deleted, id] }))
            expect(Object.hasOwn(readSecondFactorStore(), id)).toBe(true)

            expect(await fakeAuth.deleteAccount('harbor', id, ['depot'])).toBe('absent')
            expect(Object.hasOwn(readSecondFactorStore(), id)).toBe(false)
            // The rest of what the deletion removes is finished too: the invitee's own record.
            const people = JSON.parse(readFileSync(`${dataDir('auth')}/people.json`, 'utf8')) as { id: string }[]
            expect(people.some((person) => person.id === id)).toBe(false)
        } finally {
            vi.unstubAllEnvs()
        }
    })

    test('leaves the factor of an id that is absent without ever having been deleted', async () => {
        vi.stubEnv('AUTH_ACCOUNT_ERASURE', 'delete')
        try {
            const { readFileSync, writeFileSync, existsSync } = await import('node:fs')
            const { dataDir } = await import('./data-dir')
            const { fakeAuth } = await import('./auth')
            const { readSecondFactorStore } = await import('./second-factor-store')
            const file = `${dataDir('auth')}/second-factor.json`
            const store = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>) : {}
            writeFileSync(file, JSON.stringify({ ...store, 'not-an-account': { secret: 'JBSWY3DPEHPK3PXP' } }))
            expect(await fakeAuth.deleteAccount('harbor', 'not-an-account', ['depot'])).toBe('absent')
            expect(Object.hasOwn(readSecondFactorStore(), 'not-an-account')).toBe(true)
        } finally {
            vi.unstubAllEnvs()
        }
    })

    test('leaves the second factor with an account the erasure keeps', async () => {
        vi.stubEnv('AUTH_ACCOUNT_ERASURE', 'keep')
        try {
            const id = await enrolledNewcomer('kept-newcomer@example.test')
            const { fakeAuth } = await import('./auth')
            const { readSecondFactorStore } = await import('./second-factor-store')
            await fakeAuth.deleteAccount('harbor', id, ['depot'])
            expect(Object.hasOwn(readSecondFactorStore(), id)).toBe(true)
        } finally {
            vi.unstubAllEnvs()
        }
    })
})

// Team management (safeinsights/sssb#123): what an admin's change leaves in the simulated world, through the overlays
// (`team.json`, `org-names.json`) over the static seed. The people changed here are ones no later test reads.
describe('team management (safeinsights/sssb#123)', () => {
    const ACTOR = 'fixture-lead'

    test('updateMemberRole changes the role everywhere it is read, persistently, and returns the membership', async () => {
        const { devSignIn, fakeAuth } = await import('./auth')
        const result = await fakeAuth.updateMemberRole({
            orgSlug: 'depot',
            userId: 'fixture-crew',
            role: 'staff',
            actorUserId: ACTOR,
        })
        expect(result).toMatchObject({ id: 'fixture-crew', role: 'staff', status: 'active' })
        expect(await fakeAuth.getMember('depot', 'fixture-crew')).toMatchObject({ role: 'staff' })
        const listed = (await fakeAuth.listMembers('depot')).find((m) => m.id === 'fixture-crew')
        expect(listed).toMatchObject({ role: 'staff', status: 'active' })
        await devSignIn('fixture-crew')
        expect((await fakeAuth.listMyOrgs()).find((o) => o.slug === 'depot')?.role).toBe('staff')
        // Read again: the change is in the overlay file, not in memory.
        const { readFileSync } = await import('node:fs')
        const { dataDir } = await import('./data-dir')
        const stored = JSON.parse(readFileSync(`${dataDir('auth')}/team.json`, 'utf8'))
        expect(stored.roles['fixture-crew']).toEqual({ depot: 'staff' })
        expect(await fakeAuth.getMember('depot', 'fixture-crew')).toMatchObject({ role: 'staff' })
    })

    test('updateMemberRole is null for someone who is no active member of that org, and for an unknown id', async () => {
        const { fakeAuth } = await import('./auth')
        const base = { role: 'member', actorUserId: ACTOR } as const
        expect(await fakeAuth.updateMemberRole({ ...base, orgSlug: 'wharf', userId: 'fixture-crew' })).toBeNull()
        expect(await fakeAuth.updateMemberRole({ ...base, orgSlug: 'depot', userId: 'nobody-at-all' })).toBeNull()
        expect(await fakeAuth.updateMemberRole({ ...base, orgSlug: 'no-such-org', userId: 'fixture-crew' })).toBeNull()
    })

    test('updateMemberRole refuses self, the role none and a non-role, as Forbidden', async () => {
        const { fakeAuth } = await import('./auth')
        const { ForbiddenError } = await import('../../ports/errors')
        const change = { orgSlug: 'depot', userId: 'fixture-crew', role: 'member', actorUserId: ACTOR } as const
        await expect(fakeAuth.updateMemberRole({ ...change, actorUserId: 'fixture-crew' })).rejects.toBeInstanceOf(
            ForbiddenError,
        )
        await expect(fakeAuth.updateMemberRole({ ...change, role: 'none' })).rejects.toBeInstanceOf(ForbiddenError)
        const bad = { ...change, role: 'overlord' } as unknown as typeof change
        await expect(fakeAuth.updateMemberRole(bad)).rejects.toBeInstanceOf(ForbiddenError)
        expect(await fakeAuth.getMember('depot', 'fixture-crew')).toMatchObject({ role: 'staff' })
    })

    test('removeMember takes the person out of that org only, and returns true', async () => {
        const { fakeAuth } = await import('./auth')
        expect(await fakeAuth.getMember('annex', 'fixture-hand')).not.toBeNull()
        expect(await fakeAuth.removeMember({ orgSlug: 'annex', userId: 'fixture-hand', actorUserId: ACTOR })).toBe(true)
        expect(await fakeAuth.getMember('annex', 'fixture-hand')).toBeNull()
        expect((await fakeAuth.listMembers('annex')).some((m) => m.id === 'fixture-hand')).toBe(false)
        expect(await fakeAuth.getMember('depot', 'fixture-hand')).toMatchObject({ role: 'staff' })
        // A removed member has no role to change there.
        expect(
            await fakeAuth.updateMemberRole({
                orgSlug: 'annex',
                userId: 'fixture-hand',
                role: 'staff',
                actorUserId: ACTOR,
            }),
        ).toBeNull()
    })

    test('removeMember is false for a non-member and refuses self', async () => {
        const { fakeAuth } = await import('./auth')
        const { ForbiddenError } = await import('../../ports/errors')
        expect(await fakeAuth.removeMember({ orgSlug: 'wharf', userId: 'fixture-crew', actorUserId: ACTOR })).toBe(
            false,
        )
        // `fixture-crew` was never in `annex`: false whatever the earlier cases did.
        expect(await fakeAuth.removeMember({ orgSlug: 'annex', userId: 'fixture-crew', actorUserId: ACTOR })).toBe(
            false,
        )
        expect(await fakeAuth.removeMember({ orgSlug: 'depot', userId: 'nobody-at-all', actorUserId: ACTOR })).toBe(
            false,
        )
        await expect(
            fakeAuth.removeMember({ orgSlug: 'depot', userId: ACTOR, actorUserId: ACTOR }),
        ).rejects.toBeInstanceOf(ForbiddenError)
        expect(await fakeAuth.getMember('depot', ACTOR)).not.toBeNull()
    })

    test('revokeInvite revokes a pending invitation, which then leaves listMembers', async () => {
        const { fakeAuth } = await import('./auth')
        const invite = await fakeAuth.createInvite({
            email: 'revoked@example.test',
            role: 'guest',
            orgSlug: 'depot',
            acceptPageUrl: 'http://localhost:3000/en/accept-invite',
        })
        expect(await fakeAuth.revokeInvite({ orgSlug: 'depot', inviteId: invite.id })).toMatchObject({
            id: invite.id,
            email: 'revoked@example.test',
            role: 'guest',
            status: 'invited',
        })
        expect((await fakeAuth.listMembers('depot')).some((m) => m.id === invite.id)).toBe(false)
        // Already gone.
        expect(await fakeAuth.revokeInvite({ orgSlug: 'depot', inviteId: invite.id })).toBeNull()
    })

    test("revokeInvite is null for an unknown id, and for another org's invitation, which stays", async () => {
        const { fakeAuth } = await import('./auth')
        expect(await fakeAuth.revokeInvite({ orgSlug: 'depot', inviteId: 'no-such-invite' })).toBeNull()
        const other = await fakeAuth.createInvite({
            email: 'annex-invitee@example.test',
            role: 'member',
            orgSlug: 'annex',
            acceptPageUrl: 'http://localhost:3000/en/accept-invite',
        })
        expect(await fakeAuth.revokeInvite({ orgSlug: 'depot', inviteId: other.id })).toBeNull()
        expect((await fakeAuth.listMembers('annex')).find((m) => m.id === other.id)).toMatchObject({
            status: 'invited',
        })
    })

    test('updateOrgName renames what listMyOrgs shows, and does nothing for an org the seed lacks', async () => {
        const { devSignIn, fakeAuth } = await import('./auth')
        await devSignIn('fixture-crew')
        expect((await fakeAuth.listMyOrgs()).find((o) => o.slug === 'depot')?.name).toBe('Harbor Depot')
        await fakeAuth.updateOrgName('depot', 'Depot Renamed')
        expect((await fakeAuth.listMyOrgs()).find((o) => o.slug === 'depot')?.name).toBe('Depot Renamed')
        await expect(fakeAuth.updateOrgName('no-such-org', 'Nothing')).resolves.toBeUndefined()
        const { readFileSync } = await import('node:fs')
        const { dataDir } = await import('./data-dir')
        const names = JSON.parse(readFileSync(`${dataDir('auth')}/org-names.json`, 'utf8'))
        expect(names).toEqual({ depot: 'Depot Renamed' })
    })

    test('an invitation to an address an account of the tenant holds gives that account the membership', async () => {
        const { fakeAuth, acceptInvite, listAllPeople } = await import('./auth')
        // `fixture-crew` belongs to `depot` alone (an earlier case changed its role there): invited into `annex`.
        const invite = await fakeAuth.createInvite({
            email: 'Cy.Rigger@example.test',
            role: 'guest',
            orgSlug: 'annex',
            acceptPageUrl: 'http://localhost:3000/en/accept-invite',
        })
        const accepted = await acceptInvite(invite.id, { name: 'Someone Else' })
        expect(accepted).toMatchObject({ status: 'complete', id: 'fixture-crew', tenantSlug: 'harbor' })
        // Never a second account of one address.
        expect(listAllPeople().filter((p) => p.email === 'cy.rigger@example.test')).toHaveLength(1)
        expect((await fakeAuth.getMember('annex', 'fixture-crew'))?.role).toBe('guest')
        expect(await fakeAuth.getMember('depot', 'fixture-crew')).not.toBeNull()

        // Removed from it and invited back: the same account, with the role the new invitation offers.
        await fakeAuth.removeMember({ orgSlug: 'annex', userId: 'fixture-crew', actorUserId: ACTOR })
        const again = await fakeAuth.createInvite({
            email: 'cy.rigger@example.test',
            role: 'member',
            orgSlug: 'annex',
            acceptPageUrl: 'http://localhost:3000/en/accept-invite',
        })
        expect(await acceptInvite(again.id, { name: 'Cy Rigger' })).toMatchObject({
            status: 'complete',
            id: 'fixture-crew',
        })
        expect((await fakeAuth.getMember('annex', 'fixture-crew'))?.role).toBe('member')
    })
})

describe('the session a sign-in starts (safeinsights/sssb#959)', () => {
    test('names one session, kept across a team switch and a step-up, and a new one at the next sign-in', async () => {
        const { fakeAuth, fakeIdentitySource, markSessionSecondFactorPassed } = await import('./auth')
        // The world's own control, which asks no second factor whatever an earlier test enrolled.
        const { signInAsWorldControl } = await import('./world-sign-in')
        await signInAsWorldControl('fixture-lead')
        const first = (await fakeAuth.getCurrentUser())?.session
        expect(first?.id).toMatch(/^sess_sim_[0-9a-f]{24}$/)
        expect(Number.isNaN(Date.parse(first?.startedAt ?? ''))).toBe(false)
        expect((await fakeIdentitySource.current())?.session).toEqual(first)
        await fakeAuth.setActiveOrg('annex')
        expect((await fakeAuth.getCurrentUser())?.orgSlug).toBe('annex')
        expect((await fakeAuth.getCurrentUser())?.session).toEqual(first)
        expect(await markSessionSecondFactorPassed('fixture-lead')).toBe(true)
        expect((await fakeAuth.getCurrentUser())?.session).toEqual(first)
        await signInAsWorldControl('fixture-lead')
        const second = (await fakeAuth.getCurrentUser())?.session
        expect(second?.id).toMatch(/^sess_sim_/)
        expect(second?.id).not.toBe(first?.id)
    })
})

describe('acceptInvite — an existing account is a sign-in as it (safeinsights/sssb#194)', () => {
    const T = Date.now()
    const invited = async (email: string, orgSlug = 'steward') => {
        const { fakeAuth } = await import('./auth')
        return fakeAuth.createInvite({
            email,
            role: 'member',
            orgSlug,
            acceptPageUrl: 'http://localhost:3000/en/accept-invite',
        })
    }
    const pending = async (id: string) => (await import('./auth')).findInvite(id) !== undefined

    async function enrol(personId: string): Promise<{ secret: string; backupCodes: string[] }> {
        const { rmSync } = await import('node:fs')
        const { dataDir } = await import('./data-dir')
        rmSync(`${dataDir('auth')}/second-factor.json`, { force: true })
        const { startAuthenticator, confirmAuthenticator } = await import('./second-factor-store')
        const { totpCode } = await import('../../core/totp')
        const started = await startAuthenticator(personId, `${personId}@example.test`)
        if (started.status !== 'done') throw new Error('start refused')
        const confirmed = await confirmAuthenticator(personId, totpCode(started.value.secret, T))
        if (confirmed.status !== 'done') throw new Error('confirm refused')
        return { secret: started.value.secret, backupCodes: confirmed.value.backupCodes }
    }

    test('asks an account with a second factor for a code, and changes nothing without one', async () => {
        const { secret } = await enrol('fixture-hand')
        const { acceptInvite, fakeAuth } = await import('./auth')
        const { totpCode } = await import('../../core/totp')
        const invite = await invited('bo.deckhand@example.test')
        cookieStore.clear()

        expect(await acceptInvite(invite.id, { name: 'Bo' })).toEqual({
            status: 'needs-second-factor',
            factors: ['authenticator', 'backup'],
            personId: 'fixture-hand',
        })
        expect(cookieStore.size).toBe(0)
        expect(await pending(invite.id)).toBe(true)
        expect(await fakeAuth.getMember('steward', 'fixture-hand')).toBeNull()

        expect(await acceptInvite(invite.id, { name: 'Bo' }, { code: '000000' })).toEqual({
            status: 'refused',
            reason: 'invalid-code',
        })
        expect(cookieStore.size).toBe(0)
        expect(await pending(invite.id)).toBe(true)

        expect(await acceptInvite(invite.id, { name: 'Bo' }, { code: totpCode(secret, T + 30_000) })).toEqual({
            status: 'complete',
            id: 'fixture-hand',
            tenantSlug: 'harbor',
        })
        expect(await pending(invite.id)).toBe(false)
        expect((await fakeAuth.getMember('steward', 'fixture-hand'))?.role).toBe('member')
        const user = await fakeAuth.getCurrentUser()
        expect(user).toMatchObject({ id: 'fixture-hand', orgSlug: 'steward' })
        // The session passed the factor it was asked for, as `devSignIn`'s does.
        expect(user?.sessionSecondFactor).toBeDefined()
    })

    test('takes a backup code too, once', async () => {
        const { backupCodes } = await enrol('fixture-lead')
        const { acceptInvite } = await import('./auth')
        const first = await invited('ada.keeper@example.test')
        expect(await acceptInvite(first.id, { name: 'Ada' }, { code: backupCodes[0]!, kind: 'backup' })).toMatchObject({
            status: 'complete',
            id: 'fixture-lead',
        })
        await (
            await import('./auth')
        ).fakeAuth.removeMember({
            orgSlug: 'steward',
            userId: 'fixture-lead',
            actorUserId: 'fixture-steward',
        })
        const second = await invited('ada.keeper@example.test')
        expect(await acceptInvite(second.id, { name: 'Ada' }, { code: backupCodes[0]!, kind: 'backup' })).toEqual({
            status: 'refused',
            reason: 'invalid-code',
        })
        expect(await pending(second.id)).toBe(true)
    })

    test('an account of another tenant gains the membership and keeps its own tenant: never a second account', async () => {
        const { rmSync } = await import('node:fs')
        const { dataDir } = await import('./data-dir')
        rmSync(`${dataDir('auth')}/second-factor.json`, { force: true })
        const { acceptInvite, fakeIdentitySource, listAllPeople } = await import('./auth')
        // `fixture-limited` is lakeside's; `depot` is harbor's.
        const invite = await invited('Eli.Landsman@example.test', 'depot')
        // Joined no team it can act in: no tenant whose agreements the page showed, and signed in to its own team.
        expect(await acceptInvite(invite.id, { name: 'Eli Again' })).toEqual({
            status: 'complete',
            id: 'fixture-limited',
            tenantSlug: null,
        })
        expect(await (await import('./auth')).fakeAuth.getCurrentUser()).toMatchObject({
            id: 'fixture-limited',
            tenantSlug: 'lakeside',
            orgSlug: 'wharf',
        })
        expect(listAllPeople().filter((p) => p.email.toLowerCase() === 'eli.landsman@example.test')).toHaveLength(1)
        // Its claim still names its own tenant, as a Clerk account's does: under a multi tenancy it acts in no team
        // of the invitation's tenant (the configured port's binding and claim checks).
        expect((await fakeIdentitySource.account('fixture-limited'))?.tenantClaim).toBe('lakeside')
    })

    test("in a world written before, with an account of the address in each tenant, the team's own comes first", async () => {
        const { readFileSync, writeFileSync, existsSync } = await import('node:fs')
        const { dataDir } = await import('./data-dir')
        const { acceptInvite } = await import('./auth')
        const file = `${dataDir('auth')}/people.json`
        const dynamic = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as unknown[]) : []
        // What the old acceptInvite left: a second account of a seed person's address, in another tenant.
        writeFileSync(
            file,
            JSON.stringify([
                ...dynamic,
                {
                    id: 'person-invited-old',
                    name: 'Di Again',
                    email: 'di.steward@example.test',
                    tenantSlug: 'lakeside',
                    memberships: [],
                    restricted: false,
                },
            ]),
        )
        const invite = await invited('di.steward@example.test', 'wharf')
        expect(await acceptInvite(invite.id, { name: 'Di' })).toMatchObject({
            status: 'complete',
            id: 'person-invited-old',
            tenantSlug: 'lakeside',
        })
    })
})

describe('a session cookie written before sessions had ids (no sid or sst)', () => {
    test('is rewritten as it was by a step-up or a password: no new session, so no new reverification window', async () => {
        const { writeSession } = await import('./session')
        const { fakeAuth, markSessionPasswordPassed, markSessionSecondFactorPassed, sessionFirstFactorCheckMs } =
            await import('./auth')
        cookieStore.clear()
        await writeSession('fixture-crew', 'depot', undefined, null)
        expect((await fakeAuth.getCurrentUser())?.session).toBeUndefined()
        expect(await sessionFirstFactorCheckMs('fixture-crew')).toBeUndefined()
        expect(await markSessionSecondFactorPassed('fixture-crew')).toBe(true)
        expect((await fakeAuth.getCurrentUser())?.session).toBeUndefined()
        expect(await sessionFirstFactorCheckMs('fixture-crew')).toBeUndefined()
        expect(await markSessionPasswordPassed('fixture-crew')).toBe(true)
        expect((await fakeAuth.getCurrentUser())?.session).toBeUndefined()
        // The password itself is a first-factor check, which the window counts.
        expect(await sessionFirstFactorCheckMs('fixture-crew')).toBeGreaterThan(0)
    })
})
