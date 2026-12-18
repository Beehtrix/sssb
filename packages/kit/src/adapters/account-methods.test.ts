import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { people } from '@sssb/app-config/seed'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'
import type { AuthPort } from '../ports/auth'
import { AmbiguousAccountError } from '../ports/errors'
import type { AuthSettings } from './auth-tenancy'
import type { StoredInvite } from './fake/auth'
import { accountMethods, configuredAuth, type ProviderAccountRecord, type ProviderAccounts } from './configured-auth'

/**
 * The auth port's personal-data methods (ADR-0016), held to ONE table of assertions over both adapters: the simulated
 * world's fake, and Clerk's adapter with Clerk's server SDK replaced by an in-memory instance seeded with the same
 * people. Then `accountMethods` alone, over a stand-in provider, for what only the settings decide (a single tenancy,
 * a fixed org source, two accounts on one address). Clerk's half is AUTHORED — CUTOVER (`auth-erasure`): it pins what
 * the adapter asks Clerk for, never what a real instance answers.
 */

// ---- An in-memory Clerk instance, seeded from the fixture's people ----

interface ClerkUserRow {
    id: string
    fullName: string | null
    emailAddresses: { emailAddress: string; verification: { status: string } | null }[]
    publicMetadata: Record<string, unknown>
    unsafeMetadata: Record<string, unknown>
    banned: boolean
}
interface ClerkInvitation {
    id: string
    organizationId: string
    emailAddress: string
    status: 'pending' | 'revoked' | 'accepted'
    publicMetadata: Record<string, unknown>
}

const clerk = vi.hoisted(() => ({
    NotFound: class extends Error {
        readonly status = 404
        readonly clerkError = true
    },
    users: new Map<string, unknown>(),
    // organizationId -> member user ids
    members: new Map<string, Set<string>>(),
    invitations: [] as unknown[],
    calls: [] as string[],
    // What the in-memory Clerk serves at most per page of users, whatever `limit` asks.
    userPageCap: 500,
}))

vi.mock('@clerk/nextjs/errors', () => ({
    isClerkAPIResponseError: (error: unknown) =>
        typeof error === 'object' && error !== null && (error as { clerkError?: boolean }).clerkError === true,
}))

vi.mock('@clerk/nextjs/server', () => {
    const paged = <T>(rows: T[], { limit = 10, offset = 0 }: { limit?: number; offset?: number }) => ({
        data: rows.slice(offset, offset + limit),
        totalCount: rows.length,
    })
    const orgId = (slug: string) => `org_${slug}`
    const knownOrgs = () => new Set(clerk.members.keys())
    return {
        auth: async () => ({ userId: null, sessionId: null }),
        currentUser: async () => null,
        clerkClient: async () => ({
            organizations: {
                getOrganization: async ({ slug }: { slug: string }) => {
                    if (!knownOrgs().has(orgId(slug))) throw new clerk.NotFound(`no org ${slug}`)
                    return { id: orgId(slug) }
                },
                getOrganizationInvitationList: async (params: {
                    organizationId: string
                    status?: string[]
                    limit?: number
                    offset?: number
                }) => {
                    clerk.calls.push('getOrganizationInvitationList')
                    const rows = (clerk.invitations as ClerkInvitation[]).filter(
                        (i) => i.organizationId === params.organizationId && (params.status ?? []).includes(i.status),
                    )
                    return paged(rows, params)
                },
                revokeOrganizationInvitation: async ({
                    organizationId,
                    invitationId,
                }: {
                    organizationId: string
                    invitationId: string
                }) => {
                    clerk.calls.push('revokeOrganizationInvitation')
                    const invitation = (clerk.invitations as ClerkInvitation[]).find(
                        (i) => i.id === invitationId && i.organizationId === organizationId,
                    )
                    if (!invitation) throw new clerk.NotFound('no invitation')
                    invitation.status = 'revoked'
                    return invitation
                },
                getOrganizationMembershipList: async (params: { organizationId: string; userId?: string[] }) => {
                    const ids = [...(clerk.members.get(params.organizationId) ?? [])].filter(
                        (id) => !params.userId || params.userId.includes(id),
                    )
                    return {
                        data: ids.map((id) => ({ publicUserData: { userId: id }, publicMetadata: { role: 'member' } })),
                        totalCount: ids.length,
                    }
                },
                deleteOrganizationMembership: async ({
                    organizationId,
                    userId,
                }: {
                    organizationId: string
                    userId: string
                }) => {
                    clerk.calls.push('deleteOrganizationMembership')
                    if (!clerk.members.get(organizationId)?.delete(userId)) throw new clerk.NotFound('no membership')
                    return {}
                },
                createOrganizationInvitation: async (params: {
                    organizationId: string
                    emailAddress: string
                    publicMetadata: Record<string, unknown>
                }) => {
                    const row: ClerkInvitation = {
                        id: `orginv_${clerk.invitations.length + 1}`,
                        organizationId: params.organizationId,
                        emailAddress: params.emailAddress,
                        status: 'pending',
                        publicMetadata: params.publicMetadata,
                    }
                    clerk.invitations.push(row)
                    return { ...row, url: null }
                },
            },
            users: {
                getUser: async (userId: string) => {
                    const user = clerk.users.get(userId)
                    if (!user) throw new clerk.NotFound(`no user ${userId}`)
                    return user
                },
                getUserList: async (params: { emailAddress?: string[]; limit?: number; offset?: number }) => {
                    // Clerk matches an address case-insensitively, on any address the account holds.
                    const wanted = (params.emailAddress ?? []).map((email) => email.toLowerCase())
                    const rows = ([...clerk.users.values()] as ClerkUserRow[]).filter((user) =>
                        user.emailAddresses.some((address) => wanted.includes(address.emailAddress.toLowerCase())),
                    )
                    return paged(rows, { ...params, limit: Math.min(params.limit ?? 10, clerk.userPageCap) })
                },
                getOrganizationMembershipList: async (params: { userId: string; limit?: number; offset?: number }) => {
                    const slugs = [...clerk.members.entries()]
                        .filter(([, ids]) => ids.has(params.userId))
                        .map(([id]) => id.slice('org_'.length))
                    return paged(
                        slugs.map((slug) => ({ organization: { slug, id: `org_${slug}` } })),
                        params,
                    )
                },
                updateUserMetadata: async (
                    userId: string,
                    update: { unsafeMetadata?: Record<string, unknown>; publicMetadata?: Record<string, unknown> },
                ) => {
                    clerk.calls.push('updateUserMetadata')
                    const user = clerk.users.get(userId) as ClerkUserRow | undefined
                    if (!user) throw new clerk.NotFound(`no user ${userId}`)
                    // Clerk merges, and a null value removes the key.
                    for (const [key, value] of Object.entries(update.unsafeMetadata ?? {})) {
                        if (value === null) delete user.unsafeMetadata[key]
                        else user.unsafeMetadata[key] = value
                    }
                    return user
                },
                deleteUser: async (userId: string) => {
                    clerk.calls.push('deleteUser')
                    if (!clerk.users.delete(userId)) throw new clerk.NotFound(`no user ${userId}`)
                    for (const members of clerk.members.values()) members.delete(userId)
                    return {}
                },
            },
        }),
    }
})

const cookieStore = new Map<string, { value: string }>()
vi.mock('next/headers', () => ({
    cookies: async () => ({
        get: (name: string) => cookieStore.get(name),
        set: (name: string, value: string) => cookieStore.set(name, { value }),
        delete: (name: string) => cookieStore.delete(name),
    }),
}))

function seedClerk(): void {
    clerk.users.clear()
    clerk.members.clear()
    clerk.invitations.length = 0
    clerk.calls.length = 0
    clerk.userPageCap = 500
    for (const person of people) {
        const row: ClerkUserRow = {
            id: person.id,
            fullName: person.name,
            emailAddresses: [{ emailAddress: person.email, verification: { status: 'verified' } }],
            publicMetadata: { tenantSlug: person.tenantSlug },
            unsafeMetadata: { currentOrgSlug: person.memberships[0]?.orgSlug },
            banned: false,
        }
        clerk.users.set(person.id, row)
        for (const membership of person.memberships) {
            const id = `org_${membership.orgSlug}`
            if (!clerk.members.has(id)) clerk.members.set(id, new Set())
            clerk.members.get(id)!.add(person.id)
        }
    }
}

// ---- The two adapters, each with what the table needs from its world ----

interface World {
    port: AuthPort
    /** Record a pending invitation, as the provider would hold one. */
    invite(email: string, orgSlug: string): Promise<void>
    /**
     * Record many at once, straight into the provider's store. The fake's `createInvite` rewrites its whole file per
     * invitation, so seeding a few hundred through it is that many file writes, each longer than the last: on a loaded
     * CI runner the test that did so ran past 30 s (safeinsights/sssb#752). Clerk's world writes its store directly for
     * both; the fake's `invite` still goes through `createInvite`.
     */
    inviteMany(invitations: { email: string; orgSlug: string }[]): Promise<void>
    /** The pending invitations' addresses in one org. */
    pendingIn(orgSlug: string): Promise<string[]>
}

const ADAPTERS: [string, () => Promise<World>][] = [
    [
        'the fake',
        async () => {
            const { fakeAuth, readInvites } = await import('./fake/auth')
            return {
                port: fakeAuth,
                async invite(email, orgSlug) {
                    await fakeAuth.createInvite({ email, orgSlug, role: 'member', acceptPageUrl: 'http://h/a' })
                },
                async inviteMany(invitations) {
                    const { dataDir } = await import('./fake/data-dir')
                    const added: StoredInvite[] = invitations.map(({ email, orgSlug }) => ({
                        id: crypto.randomUUID(),
                        email,
                        role: 'member',
                        orgSlug,
                        invitedAt: new Date().toISOString(),
                    }))
                    writeFileSync(
                        path.join(dataDir('auth'), 'invites.json'),
                        JSON.stringify([...readInvites(), ...added]),
                    )
                },
                async pendingIn(orgSlug) {
                    return readInvites()
                        .filter((invite) => invite.orgSlug === orgSlug)
                        .map((invite) => invite.email)
                },
            }
        },
    ],
    [
        'Clerk',
        async () => {
            const { realAuth } = await import('./real/auth')
            const invite = (email: string, orgSlug: string) => {
                ;(clerk.invitations as ClerkInvitation[]).push({
                    id: `orginv_${clerk.invitations.length + 1}`,
                    organizationId: `org_${orgSlug}`,
                    emailAddress: email,
                    status: 'pending',
                    publicMetadata: { role: 'member' },
                })
            }
            return {
                port: realAuth,
                async invite(email, orgSlug) {
                    invite(email, orgSlug)
                },
                async inviteMany(invitations) {
                    for (const { email, orgSlug } of invitations) invite(email, orgSlug)
                },
                async pendingIn(orgSlug) {
                    return (clerk.invitations as ClerkInvitation[])
                        .filter((i) => i.organizationId === `org_${orgSlug}` && i.status === 'pending')
                        .map((i) => i.emailAddress)
                },
            }
        },
    ],
]

const HARBOR_ORGS = ['depot', 'annex', 'steward']

beforeEach(() => {
    // A world of its own per test: the fake's erasure overlay and invitations live under the data directory.
    vi.stubEnv('APP_DATA_DIR', makeTestTmpDir('account-methods-'))
    // What Clerk's adapter requires before it calls Clerk outside next dev (./real/clerk-keyless.ts).
    vi.stubEnv('CLERK_SECRET_KEY', 'sk_test_1')
    cookieStore.clear()
    seedClerk()
})
afterEach(() => {
    vi.unstubAllEnvs()
})

describe.each(ADAPTERS)('the personal-data methods of %s', (_name, make) => {
    it('finds an account by id, with every address lower-cased', async () => {
        const { port } = await make()
        const account = await port.findAccount('harbor', { id: 'fixture-hand' })
        expect(account).toEqual({ id: 'fixture-hand', name: expect.any(String), emails: ['bo.deckhand@example.test'] })
    })

    it('finds an account by any address, case-insensitively', async () => {
        const { port } = await make()
        expect((await port.findAccount('harbor', { email: '  BO.Deckhand@Example.TEST ' }))?.id).toBe('fixture-hand')
    })

    it("does not find another tenant's account, by id or by address", async () => {
        const { port } = await make()
        expect(await port.findAccount('harbor', { id: 'fixture-limited' })).toBeNull()
        expect(await port.findAccount('harbor', { email: 'eli.landsman@example.test' })).toBeNull()
        expect(await port.findAccount('lakeside', { id: 'fixture-limited' })).not.toBeNull()
    })

    it('answers null for an unknown id or address, and for no tenant at all', async () => {
        const { port } = await make()
        expect(await port.findAccount('harbor', { id: 'nobody' })).toBeNull()
        expect(await port.findAccount('harbor', { email: 'nobody@example.test' })).toBeNull()
        expect(await port.findAccount('', { id: 'fixture-hand' })).toBeNull()
    })

    it("revokes every pending invitation to the address in the tenant's orgs, past one page", async () => {
        const world = await make()
        // 250 to the address in one org: three pages at Clerk's adapter's page size of 100 (the fake has no pages).
        await world.inviteMany(
            Array.from({ length: 250 }, (_, i) => ({
                email: i % 2 ? 'Gone@Example.test' : 'gone@example.test',
                orgSlug: 'depot',
            })),
        )
        await world.invite('gone@example.test', 'annex')
        await world.invite('stays@example.test', 'depot')
        // Another tenant's org is not in the list the caller passes, so its invitation stays.
        await world.invite('gone@example.test', 'wharf')

        expect(await world.port.revokeInvites('GONE@example.test', HARBOR_ORGS)).toBe(251)
        expect(await world.pendingIn('depot')).toEqual(['stays@example.test'])
        expect(await world.pendingIn('annex')).toEqual([])
        expect(await world.pendingIn('wharf')).toEqual(['gone@example.test'])
        // Again: nothing left to revoke.
        expect(await world.port.revokeInvites('gone@example.test', HARBOR_ORGS)).toBe(0)
    })

    it('skips an org the provider does not have', async () => {
        const world = await make()
        await world.invite('gone@example.test', 'depot')
        expect(await world.port.revokeInvites('gone@example.test', ['no-such-org', 'depot'])).toBe(1)
    })

    it("removes the account from the tenant's orgs it belongs to, once", async () => {
        const { port } = await make()
        expect(await port.getMember('depot', 'fixture-hand')).not.toBeNull()
        expect(await port.removeFromOrgs('harbor', 'fixture-hand', HARBOR_ORGS)).toBe(2)
        expect(await port.getMember('depot', 'fixture-hand')).toBeNull()
        expect(await port.getMember('annex', 'fixture-hand')).toBeNull()
        expect(await port.removeFromOrgs('harbor', 'fixture-hand', HARBOR_ORGS)).toBe(0)
        // Nobody else lost a membership.
        expect(await port.getMember('depot', 'fixture-lead')).not.toBeNull()
    })

    it("removes nobody from an org through another tenant's call", async () => {
        const { port } = await make()
        expect(await port.removeFromOrgs('lakeside', 'fixture-hand', HARBOR_ORGS)).toBe(0)
        expect(await port.getMember('depot', 'fixture-hand')).not.toBeNull()
    })

    it('answers which of the given orgs the account belongs to, in their order, and none through another tenant', async () => {
        const { port } = await make()
        expect(await port.memberOrgs('harbor', 'fixture-hand', ['steward', 'annex', 'depot', 'no-such-org'])).toEqual([
            'annex',
            'depot',
        ])
        expect(await port.memberOrgs('harbor', 'fixture-hand', ['steward'])).toEqual([])
        expect(await port.memberOrgs('lakeside', 'fixture-hand', HARBOR_ORGS)).toEqual([])
        expect(await port.memberOrgs('harbor', 'nobody', HARBOR_ORGS)).toEqual([])
    })

    it('revokes the invitations to two addresses in calls made at once, losing neither', async () => {
        const world = await make()
        await world.invite('gone@example.test', 'depot')
        await world.invite('also-gone@example.test', 'annex')
        await world.invite('stays@example.test', 'depot')
        // The erasure's run makes a few revocations at once (an address and a team per call): two calls at once, here
        // each over every team, must lose neither.
        const counts = await Promise.all([
            world.port.revokeInvites('Gone@example.test', HARBOR_ORGS),
            world.port.revokeInvites('also-gone@example.test', HARBOR_ORGS),
        ])
        expect(counts).toEqual([1, 1])
        expect(await world.pendingIn('depot')).toEqual(['stays@example.test'])
        expect(await world.pendingIn('annex')).toEqual([])
    })

    it('keeps the account by default, and says so', async () => {
        const { port } = await make()
        expect(await port.deleteAccount('harbor', 'fixture-crew', HARBOR_ORGS)).toBe('kept')
        expect(await port.findAccount('harbor', { id: 'fixture-crew' })).not.toBeNull()
        expect(await port.deleteAccount('harbor', 'nobody', HARBOR_ORGS)).toBe('absent')
    })

    it('deletes the account under AUTH_ACCOUNT_ERASURE=delete, idempotently', async () => {
        vi.stubEnv('AUTH_ACCOUNT_ERASURE', 'delete')
        const { port } = await make()
        expect(await port.deleteAccount('harbor', 'fixture-crew', HARBOR_ORGS)).toBe('deleted')
        expect(await port.findAccount('harbor', { id: 'fixture-crew' })).toBeNull()
        expect(await port.findAccount('harbor', { email: 'cy.rigger@example.test' })).toBeNull()
        expect(await port.getMember('depot', 'fixture-crew')).toBeNull()
        expect(await port.deleteAccount('harbor', 'fixture-crew', HARBOR_ORGS)).toBe('absent')
        // Nobody else was deleted.
        expect(await port.findAccount('harbor', { id: 'fixture-hand' })).not.toBeNull()
    })

    it('keeps, under delete, an account that belongs to an org outside the ones it is given', async () => {
        vi.stubEnv('AUTH_ACCOUNT_ERASURE', 'delete')
        const { port } = await make()
        // fixture-hand is in depot and annex: deleting the account would take it from annex too.
        expect(await port.deleteAccount('harbor', 'fixture-hand', ['depot'])).toBe('kept')
        expect(await port.findAccount('harbor', { id: 'fixture-hand' })).not.toBeNull()
        expect(await port.deleteAccount('harbor', 'fixture-hand', HARBOR_ORGS)).toBe('deleted')
    })

    it("never deletes another tenant's account", async () => {
        vi.stubEnv('AUTH_ACCOUNT_ERASURE', 'delete')
        const { port } = await make()
        expect(await port.deleteAccount('harbor', 'fixture-limited', HARBOR_ORGS)).toBe('absent')
        expect(await port.findAccount('lakeside', { id: 'fixture-limited' })).not.toBeNull()
    })
})

describe("the fake's erased person", () => {
    it('is signed out and gone from every list once deleted', async () => {
        vi.stubEnv('AUTH_ACCOUNT_ERASURE', 'delete')
        const { devSignIn, fakeAuth, listAllPeople } = await import('./fake/auth')
        await devSignIn('fixture-crew')
        expect((await fakeAuth.getCurrentUser())?.id).toBe('fixture-crew')
        await fakeAuth.deleteAccount('harbor', 'fixture-crew', HARBOR_ORGS)
        expect(await fakeAuth.getCurrentUser()).toBeNull()
        expect(listAllPeople().some((person) => person.id === 'fixture-crew')).toBe(false)
        expect((await fakeAuth.listMembers('depot')).some((member) => member.id === 'fixture-crew')).toBe(false)
    })

    it('deletes, under delete, a person who was first taken off the orgs outside the ones given', async () => {
        vi.stubEnv('AUTH_ACCOUNT_ERASURE', 'delete')
        const { fakeAuth } = await import('./fake/auth')
        // fixture-hand is in depot and annex; once off annex, depot is all it holds.
        expect(await fakeAuth.deleteAccount('harbor', 'fixture-hand', ['depot'])).toBe('kept')
        await fakeAuth.removeFromOrgs('harbor', 'fixture-hand', ['annex'])
        expect(await fakeAuth.deleteAccount('harbor', 'fixture-hand', ['depot'])).toBe('deleted')
    })

    it('is a person with no team once kept and removed from every org, as Clerk reads one', async () => {
        const { devSignIn, fakeAuth } = await import('./fake/auth')
        await devSignIn('fixture-crew')
        await fakeAuth.removeFromOrgs('harbor', 'fixture-crew', HARBOR_ORGS)
        const user = await fakeAuth.getCurrentUser()
        expect(user).toMatchObject({ id: 'fixture-crew', orgSlug: '', role: 'none' })
        expect(await fakeAuth.listMyOrgs()).toEqual([])
    })
})

describe("Clerk's kept account", () => {
    it('loses only the remembered team SSSB wrote, never its name or metadata', async () => {
        const { realAuth } = await import('./real/auth')
        const before = structuredClone(clerk.users.get('fixture-crew')) as ClerkUserRow
        expect(await realAuth.deleteAccount('harbor', 'fixture-crew', HARBOR_ORGS)).toBe('kept')
        const after = clerk.users.get('fixture-crew') as ClerkUserRow
        expect(after.unsafeMetadata).toEqual({})
        expect(after.publicMetadata).toEqual(before.publicMetadata)
        expect(after.fullName).toBe(before.fullName)
        expect(clerk.calls).not.toContain('deleteUser')
    })
})

describe("the fake's kept and deleted people in the Simulator", () => {
    it("forgets the remembered team only when it is one of the tenant's, and everything once deleted", async () => {
        const { fakeAuth } = await import('./fake/auth')
        const { readSimulatorState, updatePersonState } = await import('./fake/simulator')
        updatePersonState('person:fixture-crew', { activeOrgSlug: 'elsewhere', lastPath: '/en/dashboard' })
        await fakeAuth.deleteAccount('harbor', 'fixture-crew', HARBOR_ORGS)
        expect(readSimulatorState().people['person:fixture-crew']?.activeOrgSlug).toBe('elsewhere')
        updatePersonState('person:fixture-crew', { activeOrgSlug: 'depot' })
        await fakeAuth.deleteAccount('harbor', 'fixture-crew', HARBOR_ORGS)
        expect(readSimulatorState().people['person:fixture-crew']).toEqual({ lastPath: '/en/dashboard' })

        vi.stubEnv('AUTH_ACCOUNT_ERASURE', 'delete')
        await fakeAuth.deleteAccount('harbor', 'fixture-crew', HARBOR_ORGS)
        expect(readSimulatorState().people['person:fixture-crew']).toBeUndefined()
    })
})

describe("Clerk's account records", () => {
    it('count only verified addresses, so an address added without proof finds no one', async () => {
        const { realAuth } = await import('./real/auth')
        const crew = clerk.users.get('fixture-crew') as ClerkUserRow
        crew.emailAddresses.push({ emailAddress: 'victim@example.test', verification: { status: 'unverified' } })
        crew.emailAddresses.push({ emailAddress: 'never-tried@example.test', verification: null })
        expect((await realAuth.findAccount('harbor', { id: 'fixture-crew' }))?.emails).toEqual([
            'cy.rigger@example.test',
        ])
        expect(await realAuth.findAccount('harbor', { email: 'victim@example.test' })).toBeNull()
        expect(await realAuth.findAccount('harbor', { email: 'never-tried@example.test' })).toBeNull()
    })

    it('read every page of the accounts holding an address', async () => {
        const { realAuth } = await import('./real/auth')
        // Another tenant's account holds the address too, first: on a one-row page, a single read would see only it.
        const other: ClerkUserRow = {
            id: 'a-other',
            fullName: null,
            emailAddresses: [{ emailAddress: 'cy.rigger@example.test', verification: { status: 'verified' } }],
            publicMetadata: { tenantSlug: 'lakeside' },
            unsafeMetadata: {},
            banned: false,
        }
        const users = new Map([['a-other', other as unknown], ...clerk.users])
        clerk.users.clear()
        for (const [id, user] of users) clerk.users.set(id, user)
        clerk.userPageCap = 1
        expect((await realAuth.findAccount('harbor', { email: 'cy.rigger@example.test' }))?.id).toBe('fixture-crew')
    })

    it('take an account with no tenant claim off the tenant teams it holds, never one claiming another tenant', async () => {
        const { realAuth } = await import('./real/auth')
        const crew = clerk.users.get('fixture-crew') as ClerkUserRow
        crew.publicMetadata = {}
        expect(await realAuth.findAccount('harbor', { id: 'fixture-crew' })).toBeNull()
        expect(await realAuth.removeFromOrgs('harbor', 'fixture-crew', HARBOR_ORGS)).toBe(1)
        crew.publicMetadata = { tenantSlug: 'lakeside' }
        clerk.members.get('org_depot')!.add('fixture-crew')
        expect(await realAuth.removeFromOrgs('harbor', 'fixture-crew', HARBOR_ORGS)).toBe(0)
        expect(clerk.members.get('org_depot')!.has('fixture-crew')).toBe(true)
    })

    it("leave another app's remembered team alone", async () => {
        const { realAuth } = await import('./real/auth')
        const crew = clerk.users.get('fixture-crew') as ClerkUserRow
        crew.unsafeMetadata = { currentOrgSlug: 'another-apps-team' }
        expect(await realAuth.deleteAccount('harbor', 'fixture-crew', HARBOR_ORGS)).toBe('kept')
        expect(crew.unsafeMetadata).toEqual({ currentOrgSlug: 'another-apps-team' })
        expect(clerk.calls).not.toContain('updateUserMetadata')
    })

    it('treat an invitation revoked meanwhile as done', async () => {
        const world = await import('./real/auth')
        ;(clerk.invitations as ClerkInvitation[]).push({
            id: 'orginv_gone',
            organizationId: 'org_depot',
            emailAddress: 'gone@example.test',
            status: 'pending',
            publicMetadata: {},
        })
        // Listed as pending, then revoked by a second run before this one reaches it.
        const all = clerk.invitations as ClerkInvitation[]
        const realFind = all.find.bind(all)
        all.find = ((predicate: (i: ClerkInvitation) => boolean) => {
            const found = realFind(predicate)
            return found?.id === 'orginv_gone' ? undefined : found
        }) as typeof all.find
        expect(await world.realAuth.revokeInvites('gone@example.test', ['depot'])).toBe(0)
    })

    it("read every page of an account's orgs before deleting it", async () => {
        vi.stubEnv('AUTH_ACCOUNT_ERASURE', 'delete')
        const { realAuth } = await import('./real/auth')
        for (let i = 0; i < 150; i += 1) clerk.members.set(`org_t${i}`, new Set(['fixture-crew']))
        const slugs = Array.from({ length: 150 }, (_, i) => `t${i}`)
        // The 150th org is past the first page: missing it would delete an account that is still a member there.
        expect(await realAuth.deleteAccount('harbor', 'fixture-crew', ['depot', ...slugs.slice(0, 149)])).toBe('kept')
        expect(await realAuth.deleteAccount('harbor', 'fixture-crew', ['depot', ...slugs])).toBe('deleted')
    })

    it('treat a membership removed meanwhile as done', async () => {
        const { realAuth } = await import('./real/auth')
        // A membership listed and then removed before the call reaches it (a second run of the same request).
        const members = clerk.members.get('org_depot')!
        const realDelete = members.delete.bind(members)
        members.delete = (id: string) => (realDelete(id), false)
        expect(await realAuth.removeFromOrgs('harbor', 'fixture-crew', ['depot'])).toBe(0)
    })
})

// ---- accountMethods alone: what only the settings decide ----

function standIn(records: ProviderAccountRecord[], orgs: string[] = []): ProviderAccounts & { calls: string[] } {
    const calls: string[] = []
    return {
        calls,
        byId: async (id) => records.find((r) => r.id === id) ?? null,
        byEmail: async (email) => records.filter((r) => r.emails.some((e) => e.toLowerCase() === email)),
        revokeInvites: async () => {
            calls.push('revokeInvites')
            return 3
        },
        removeFromOrgs: async () => {
            calls.push('removeFromOrgs')
            return 2
        },
        orgsOf: async () => orgs,
        clearAppData: async (_userId, orgSlugs) => {
            calls.push(`clearAppData:${orgSlugs.join(',')}`)
        },
        deleteAccount: async () => {
            calls.push('deleteAccount')
            return 'deleted'
        },
    }
}

const settings = (over: Partial<AuthSettings>): AuthSettings => ({
    tenancy: { kind: 'multi' },
    orgSource: { kind: 'provider' },
    tenantMetadataKey: 'tenantSlug',
    accountErasure: 'keep',
    secondFactor: { kind: 'off' },
    ...over,
})

const SHARED: ProviderAccountRecord = { id: 'u1', name: 'U', emails: ['U@Example.test'], tenantClaim: undefined }
const CLAIMED: ProviderAccountRecord = { id: 'u2', name: 'V', emails: ['v@example.test'], tenantClaim: 'harbor' }
const OTHER: ProviderAccountRecord = { id: 'u3', name: 'W', emails: ['w@example.test'], tenantClaim: 'lakeside' }

describe('accountMethods', () => {
    it('in a multi tenancy, places an account with no claim in no tenant', async () => {
        const methods = accountMethods(standIn([SHARED, CLAIMED]), settings({}))
        expect(await methods.findAccount('harbor', { id: 'u1' })).toBeNull()
        expect(await methods.findAccount('harbor', { id: 'u2' })).not.toBeNull()
    })

    it("in a single tenancy, admits no claim or the tenant's own, and only for the configured tenant", async () => {
        const methods = accountMethods(
            standIn([SHARED, CLAIMED, OTHER]),
            settings({ tenancy: { kind: 'single', tenantSlug: 'harbor' } }),
        )
        expect(await methods.findAccount('harbor', { id: 'u1' })).toEqual({
            id: 'u1',
            name: 'U',
            emails: ['u@example.test'],
        })
        expect(await methods.findAccount('harbor', { id: 'u2' })).not.toBeNull()
        expect(await methods.findAccount('harbor', { id: 'u3' })).toBeNull()
        // A call for any other tenant finds nothing, even an account with no claim.
        expect(await methods.findAccount('lakeside', { id: 'u1' })).toBeNull()
        expect(await methods.findAccount('lakeside', { id: 'u3' })).toBeNull()
    })

    it('under a fixed org source, revokes and removes nothing, and never asks the provider to', async () => {
        const provider = standIn([SHARED])
        const methods = accountMethods(
            provider,
            settings({
                tenancy: { kind: 'single', tenantSlug: 'harbor' },
                orgSource: { kind: 'fixed', homeOrgSlug: 'depot', role: 'none' },
            }),
        )
        expect(await methods.revokeInvites('u@example.test', ['depot'])).toBe(0)
        expect(await methods.removeFromOrgs('harbor', 'u1', ['depot'])).toBe(0)
        expect(await methods.memberOrgs('harbor', 'u1', ['depot'])).toEqual([])
        expect(provider.calls).toEqual([])
    })

    it('keeps by default: clears what SSSB wrote, never deletes', async () => {
        const provider = standIn([CLAIMED])
        expect(await accountMethods(provider, settings({})).deleteAccount('harbor', 'u2', ['depot'])).toBe('kept')
        expect(provider.calls).toEqual(['clearAppData:depot'])
    })

    it('deletes only under delete, and only an account of the tenant', async () => {
        const provider = standIn([CLAIMED, OTHER])
        const methods = accountMethods(provider, settings({ accountErasure: 'delete' }))
        expect(await methods.deleteAccount('harbor', 'u3', ['depot'])).toBe('absent')
        expect(provider.calls).toEqual([])
        expect(await methods.deleteAccount('harbor', 'u2', ['depot'])).toBe('deleted')
        expect(provider.calls).toEqual(['deleteAccount'])
    })

    it('refuses to choose between two accounts of the tenant on one address', async () => {
        const twin: ProviderAccountRecord = { ...CLAIMED, id: 'u4' }
        const methods = accountMethods(standIn([CLAIMED, twin]), settings({}))
        const refused = methods.findAccount('harbor', { email: 'v@example.test' })
        await expect(refused).rejects.toThrow(/more than one account/)
        // Typed, so a route answers it without matching the message (the showcase's find route: 409).
        await expect(refused).rejects.toBeInstanceOf(AmbiguousAccountError)
    })

    it("does not count another tenant's holder of the address as a second account", async () => {
        const elsewhere: ProviderAccountRecord = { ...OTHER, emails: ['v@example.test'] }
        const methods = accountMethods(standIn([CLAIMED, elsewhere]), settings({}))
        expect((await methods.findAccount('harbor', { email: 'v@example.test' }))?.id).toBe('u2')
    })

    it('trusts no provider filter: an account that does not hold the address is not it', async () => {
        const provider = standIn([CLAIMED])
        provider.byEmail = async () => [CLAIMED]
        const methods = accountMethods(provider, settings({}))
        expect(await methods.findAccount('harbor', { email: 'someone-else@example.test' })).toBeNull()
    })

    it('answers nothing for a provider that hands back a different account than the id asked for', async () => {
        const provider = standIn([CLAIMED])
        provider.byId = async () => CLAIMED
        const methods = accountMethods(provider, settings({ accountErasure: 'delete' }))
        expect(await methods.findAccount('harbor', { id: 'u2?x' })).toBeNull()
        expect(await methods.removeFromOrgs('harbor', 'u2?x', ['depot'])).toBe(0)
        expect(await methods.deleteAccount('harbor', 'u2?x', ['depot'])).toBe('absent')
        expect(provider.calls).toEqual([])
    })

    it('places an account whose claim is not a slug in no tenant, in either tenancy', async () => {
        const garbled: ProviderAccountRecord = { ...SHARED, tenantClaim: null }
        for (const tenancy of [{ kind: 'multi' } as const, { kind: 'single', tenantSlug: 'harbor' } as const]) {
            const provider = standIn([garbled])
            const methods = accountMethods(provider, settings({ tenancy, accountErasure: 'delete' }))
            expect(await methods.findAccount('harbor', { id: 'u1' })).toBeNull()
            expect(await methods.removeFromOrgs('harbor', 'u1', ['depot'])).toBe(0)
            expect(await methods.memberOrgs('harbor', 'u1', ['depot'])).toEqual([])
            expect(await methods.deleteAccount('harbor', 'u1', ['depot'])).toBe('absent')
            expect(provider.calls).toEqual([])
        }
    })

    it('in a single tenancy, removes and deletes an unclaimed account under the provider’s org source, never one of another tenant', async () => {
        const provider = standIn([SHARED, OTHER, CLAIMED])
        const methods = accountMethods(
            provider,
            settings({ tenancy: { kind: 'single', tenantSlug: 'harbor' }, accountErasure: 'delete' }),
        )
        expect(await methods.removeFromOrgs('harbor', 'u3', ['depot'])).toBe(0)
        expect(await methods.deleteAccount('harbor', 'u3', ['depot'])).toBe('absent')
        expect(provider.calls).toEqual([])
        // Under the provider's org source the provider's orgs say where an account belongs: one in no org outside the
        // tenant's goes, claimed or not (the coordinator's ruling of 2026-12-01 on safeinsights/sssb#101, A-4).
        expect(await methods.removeFromOrgs('harbor', 'u1', ['depot'])).toBe(2)
        expect(await methods.deleteAccount('harbor', 'u1', ['depot'])).toBe('deleted')
        expect(await methods.deleteAccount('harbor', 'u2', ['depot'])).toBe('deleted')
        expect(provider.calls).toEqual(['removeFromOrgs', 'deleteAccount', 'deleteAccount'])
    })

    // Who `deleteAccount` deletes under `delete`, by org source (the coordinator's ruling of 2026-12-01 on
    // safeinsights/sssb#101, A-4). A FIXED source has no provider orgs of the tenant's to tell an account of this app from
    // another product's on a shared instance, so only the claim does; the PROVIDER's source has them, so the merged rule
    // holds: delete unless the account belongs to an org outside the tenant's.
    const single = { kind: 'single', tenantSlug: 'harbor' } as const
    const fixedSource = { kind: 'fixed', homeOrgSlug: 'main', role: 'none' } as const
    it.each([
        ['fixed, single tenancy, unclaimed', fixedSource, SHARED, [], 'kept'],
        [
            'fixed, single tenancy, claiming the tenant',
            fixedSource,
            { ...SHARED, tenantClaim: 'harbor' },
            [],
            'deleted',
        ],
        ['provider, single tenancy, unclaimed', { kind: 'provider' } as const, SHARED, ['main'], 'deleted'],
        [
            'provider, single tenancy, in an org elsewhere',
            { kind: 'provider' } as const,
            CLAIMED,
            ['main', 'yard'],
            'kept',
        ],
    ] as const)('under delete, %s', async (_, orgSource, record, orgs, expected) => {
        const provider = standIn([record], [...orgs])
        const methods = accountMethods(provider, settings({ tenancy: single, orgSource, accountErasure: 'delete' }))
        expect(await methods.deleteAccount('harbor', record.id, ['main'])).toBe(expected)
        expect(provider.calls.includes('deleteAccount')).toBe(expected === 'deleted')
    })

    it('in a single tenancy, takes an unclaimed account off no team of a tenant it does not serve', async () => {
        const provider = standIn([SHARED])
        const methods = accountMethods(provider, settings({ tenancy: { kind: 'single', tenantSlug: 'harbor' } }))
        expect(await methods.removeFromOrgs('lakeside', 'u1', ['wharf'])).toBe(0)
        expect(provider.calls).toEqual([])
    })

    it('under a fixed org source, counts every provider org as elsewhere, and clears nothing of the remembered team', async () => {
        const provider = standIn([SHARED], ['main'])
        const methods = accountMethods(
            provider,
            settings({
                tenancy: { kind: 'single', tenantSlug: 'harbor' },
                orgSource: { kind: 'fixed', homeOrgSlug: 'main', role: 'none' },
                accountErasure: 'delete',
            }),
        )
        // `main` is the tenant's home org in its own rows, and another product's org of the same slug in the provider.
        expect(await methods.deleteAccount('harbor', 'u1', ['main'])).toBe('kept')
        expect(provider.calls).toEqual(['clearAppData:'])
        // An unclaimed account in no provider org is kept too, under a fixed source; one claiming the tenant goes.
        const unclaimed = standIn([SHARED])
        expect(
            await accountMethods(
                unclaimed,
                settings({
                    tenancy: { kind: 'single', tenantSlug: 'harbor' },
                    orgSource: { kind: 'fixed', homeOrgSlug: 'main', role: 'none' },
                    accountErasure: 'delete',
                }),
            ).deleteAccount('harbor', 'u1', ['main']),
        ).toBe('kept')
        const alone = standIn([{ ...SHARED, tenantClaim: 'harbor' }])
        const deleting = accountMethods(
            alone,
            settings({
                tenancy: { kind: 'single', tenantSlug: 'harbor' },
                orgSource: { kind: 'fixed', homeOrgSlug: 'main', role: 'none' },
                accountErasure: 'delete',
            }),
        )
        expect(await deleting.deleteAccount('harbor', 'u1', ['main'])).toBe('deleted')
    })

    it('under delete, keeps an account in any org it was not given', async () => {
        const provider = standIn([CLAIMED], ['depot', 'annex'])
        const methods = accountMethods(provider, settings({ accountErasure: 'delete' }))
        expect(await methods.deleteAccount('harbor', 'u2', ['depot'])).toBe('kept')
        expect(await methods.deleteAccount('harbor', 'u2', ['depot', 'annex'])).toBe('deleted')
        expect(provider.calls).toEqual(['clearAppData:depot', 'deleteAccount'])
    })

    it('in a multi tenancy, removes an unclaimed account from the given orgs, never deletes it', async () => {
        const provider = standIn([SHARED])
        const methods = accountMethods(provider, settings({ accountErasure: 'delete' }))
        expect(await methods.removeFromOrgs('harbor', 'u1', ['depot'])).toBe(2)
        expect(await methods.deleteAccount('harbor', 'u1', ['depot'])).toBe('absent')
        expect(provider.calls).toEqual(['removeFromOrgs'])
    })

    it('is what a configured port answers with, over its own source and settings', async () => {
        const provider = standIn([SHARED])
        const source = {
            current: async () => null,
            account: async () => null,
            orgId: async (slug: string) => `org_${slug}`,
            accounts: provider,
        }
        // `depot` bound to the provider organization holding its slug; `annex` unbound. The account belongs to neither,
        // so neither is a membership to check, and the remembered team is cleared over both, as before
        // (safeinsights/sssb#839).
        const rows = [
            { id: 'row-depot', tenantId: 'tenant-harbor', slug: 'depot', providerOrgId: 'org_depot' },
            { id: 'row-annex', tenantId: 'tenant-harbor', slug: 'annex', providerOrgId: null },
        ]
        const auth = configuredAuth(
            {} as AuthPort,
            settings({ tenancy: { kind: 'single', tenantSlug: 'harbor' } }),
            source,
            'staff',
            { bindings: async (slugs: readonly string[]) => rows.filter((row) => slugs.includes(row.slug)) },
        )
        expect((await auth.findAccount('harbor', { id: 'u1' }))?.id).toBe('u1')
        expect(await auth.deleteAccount('harbor', 'u1', ['depot', 'annex'])).toBe('kept')
        expect(provider.calls).toEqual(['clearAppData:depot,annex'])
    })

    it('refuses an empty address, rather than matching every account with none', async () => {
        const methods = accountMethods(standIn([CLAIMED]), settings({}))
        await expect(methods.findAccount('harbor', { email: '  ' })).rejects.toThrow(/address is required/)
        await expect(methods.revokeInvites('', ['depot'])).rejects.toThrow(/address is required/)
    })
})
