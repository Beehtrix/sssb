import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { staffOrgSlug } from '@sssb/app-config/abilities'
import { organizations, people } from '@sssb/app-config/seed'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { simulatedProviderOrgId } from '../core/org-binding'
import type { AuthPort } from '../ports/auth'
import { AuthRequiredError, ForbiddenError } from '../ports/errors'
import { authInTenant } from '../server-lib/auth-in-tenant'
import { makeTestTmpDir } from '../testing/tmp-dir'
import { authSettings } from './auth-tenancy'
import { configuredAuth, type OrgBinding, type ProviderIdentitySource } from './configured-auth'
import { dataDir } from './fake/data-dir'

/**
 * The auth port's contract, held to ONE table of assertions over both adapters (safeinsights/sssb#1064 and the fake
 * auth parity slice): the simulated world's fake, and Clerk's adapter with Clerk's server SDK replaced by an in-memory
 * instance seeded with the same people. Each runs bare and as a deployment wraps it (`configuredAuth`, a multi
 * tenancy over the provider's organizations, every fixture org row bound to the adapter's own organization), since the
 * wrapper is where a person is placed in a tenant and a team.
 *
 * It is written against the port, never against Clerk (ADR-0015's second addendum: "A port's contract suite is written
 * against the port"), and it is SSSB's own test, not the published `@sssb/kit/testing/ports` that ADR's body proposes
 * for app-supplied adapters, which waits on named adapters (`docs/decisions/2026-12-19-auth-port-contract-suite.md`).
 * Where the two adapters differ on purpose, the world says how (`differences`), with the reason, so the table states
 * the difference rather than hiding it. Clerk's half is AUTHORED — CUTOVER (`auth-dev`, `auth-tenancy`): it pins what the
 * adapter does with what Clerk documents, never what a real instance answers. The personal-data methods have their
 * own table (./account-methods.test.ts).
 */

// ---- An in-memory Clerk instance, seeded from the fixture's people ----

interface ClerkUserRow {
    id: string
    fullName: string | null
    emailAddresses: { emailAddress: string; verification: { status: string } | null }[]
    publicMetadata: Record<string, unknown>
    privateMetadata: Record<string, unknown>
    unsafeMetadata: Record<string, unknown>
    banned: boolean
}
interface ClerkMembership {
    userId: string
    organizationId: string
    publicMetadata: Record<string, unknown>
    createdAt: number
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
    memberships: [] as unknown[],
    invitations: [] as unknown[],
    /** The signed-in user's id, as Clerk's middleware hands `auth()` the session; null when signed out. */
    session: null as string | null,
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
    const user = (id: string) => clerk.users.get(id) as ClerkUserRow | undefined
    /** A Clerk user as the SDK hands it back: its primary address resolved. */
    const served = (row: ClerkUserRow) => ({ ...row, primaryEmailAddress: row.emailAddresses[0] ?? null })
    const memberships = () => clerk.memberships as ClerkMembership[]
    const orgOf = (organizationId: string) => {
        const slug = organizationId.slice('org_'.length)
        return { id: organizationId, slug, name: slug }
    }
    return {
        auth: async () => ({ userId: clerk.session, sessionId: clerk.session ? 'sess_1' : null }),
        currentUser: async () => {
            const row = clerk.session ? user(clerk.session) : undefined
            return row ? served(row) : null
        },
        clerkClient: async () => ({
            organizations: {
                getOrganization: async ({ slug }: { slug: string }) => {
                    if (!memberships().some((m) => m.organizationId === `org_${slug}`))
                        throw new clerk.NotFound(`no org ${slug}`)
                    return { id: `org_${slug}` }
                },
                getOrganizationMembershipList: async (params: {
                    organizationId: string
                    userId?: string[]
                    limit?: number
                    offset?: number
                }) => {
                    const rows = memberships()
                        .filter((m) => m.organizationId === params.organizationId)
                        .filter((m) => !params.userId || params.userId.includes(m.userId))
                        .map((m) => {
                            const row = user(m.userId)
                            const [firstName = null, ...rest] = (row?.fullName ?? '').split(' ')
                            return {
                                id: `orgmem_${m.userId}`,
                                publicMetadata: m.publicMetadata,
                                createdAt: m.createdAt,
                                publicUserData: {
                                    userId: m.userId,
                                    firstName: firstName || null,
                                    lastName: rest.join(' ') || null,
                                    identifier: row?.emailAddresses[0]?.emailAddress ?? '',
                                },
                            }
                        })
                    return paged(rows, params)
                },
                getOrganizationInvitationList: async (params: {
                    organizationId: string
                    status?: string[]
                    limit?: number
                    offset?: number
                }) => {
                    const rows = (clerk.invitations as ClerkInvitation[]).filter(
                        (i) => i.organizationId === params.organizationId && (params.status ?? []).includes(i.status),
                    )
                    return paged(rows, params)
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
                    return { ...row, url: `https://accounts.example.test/accept?ticket=${row.id}` }
                },
            },
            users: {
                getUser: async (userId: string) => {
                    const row = user(userId)
                    if (!row) throw new clerk.NotFound(`no user ${userId}`)
                    return served(row)
                },
                getOrganizationMembershipList: async (params: { userId: string; limit?: number; offset?: number }) =>
                    paged(
                        memberships()
                            .filter((m) => m.userId === params.userId)
                            .map((m) => ({ organization: orgOf(m.organizationId), publicMetadata: m.publicMetadata })),
                        params,
                    ),
                updateUser: async (userId: string, update: { firstName: string; lastName: string }) => {
                    const row = user(userId)
                    if (!row) throw new clerk.NotFound(`no user ${userId}`)
                    row.fullName = `${update.firstName} ${update.lastName}`.trim() || null
                    return served(row)
                },
                updateUserMetadata: async (
                    userId: string,
                    update: {
                        unsafeMetadata?: Record<string, unknown>
                        publicMetadata?: Record<string, unknown>
                        privateMetadata?: Record<string, unknown>
                    },
                ) => {
                    const row = user(userId)
                    if (!row) throw new clerk.NotFound(`no user ${userId}`)
                    // Clerk merges, and a null value removes the key.
                    for (const [target, values] of [
                        [row.publicMetadata, update.publicMetadata],
                        [row.privateMetadata, update.privateMetadata],
                        [row.unsafeMetadata, update.unsafeMetadata],
                    ] as const) {
                        for (const [key, value] of Object.entries(values ?? {})) {
                            if (value === null) delete target[key]
                            else target[key] = value
                        }
                    }
                    return served(row)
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

const JOINED_AT = Date.UTC(2026, 10, 1)

function seedClerk(): void {
    clerk.users.clear()
    clerk.memberships.length = 0
    clerk.invitations.length = 0
    clerk.session = null
    for (const person of people) {
        const row: ClerkUserRow = {
            id: person.id,
            fullName: person.name,
            emailAddresses: [{ emailAddress: person.email, verification: { status: 'verified' } }],
            publicMetadata: { tenantSlug: person.tenantSlug },
            privateMetadata: {},
            unsafeMetadata: { currentOrgSlug: person.memberships[0]?.orgSlug },
            banned: false,
        }
        clerk.users.set(person.id, row)
        for (const membership of person.memberships) {
            clerk.memberships.push({
                userId: person.id,
                organizationId: `org_${membership.orgSlug}`,
                publicMetadata: { role: membership.role },
                createdAt: JOINED_AT,
            } satisfies ClerkMembership)
        }
    }
}

/**
 * What Clerk does when an invitee completes its ticket flow, as its guide to organization invitations describes it:
 * a new address becomes a new account (with nothing in its public metadata: an organization invitation writes none to
 * the user), an address an account holds is that account, and the invitation's public metadata becomes the new
 * membership's. The adapter takes over from the session that follows.
 */
function clerkAccepts(invitationId: string, name: string): string {
    const invitation = (clerk.invitations as ClerkInvitation[]).find((i) => i.id === invitationId)
    if (!invitation || invitation.status !== 'pending') throw new Error(`no pending invitation ${invitationId}`)
    const holder = ([...clerk.users.values()] as ClerkUserRow[]).find((row) =>
        row.emailAddresses.some((a) => a.emailAddress.toLowerCase() === invitation.emailAddress.toLowerCase()),
    )
    const userId = holder?.id ?? `user_new_${clerk.users.size + 1}`
    if (!holder) {
        clerk.users.set(userId, {
            id: userId,
            fullName: name,
            emailAddresses: [{ emailAddress: invitation.emailAddress, verification: { status: 'verified' } }],
            publicMetadata: {},
            privateMetadata: {},
            unsafeMetadata: {},
            banned: false,
        } satisfies ClerkUserRow)
    }
    clerk.memberships.push({
        userId,
        organizationId: invitation.organizationId,
        publicMetadata: { ...invitation.publicMetadata },
        createdAt: Date.now(),
    } satisfies ClerkMembership)
    invitation.status = 'accepted'
    clerk.session = userId
    return userId
}

// ---- The two adapters, each with what the table needs from its world ----

interface World {
    /** The bare adapter. */
    port: AuthPort
    /** The adapter as a multi-tenancy deployment over the provider's organizations wraps it. */
    configured: AuthPort
    /** The provider's id for the organization a fixture org row is bound to. */
    providerOrgId(orgSlug: string): string
    /** Signs a fixture person in, with no second step; null signs out. */
    signIn(personId: string | null): Promise<void>
    /** The invitee completes the invitation (a new account, or the one holding the address), and is signed in. */
    accept(invitationId: string, name: string): Promise<string>
    /** The person's primary address is no longer verified. */
    unverify(personId: string): void
    /**
     * An operator takes the account's tenant claim away the way the provider's tools make easiest: Clerk's merge with a
     * null, which deletes the key; the fake's person left with no tenant.
     */
    removeClaim(personId: string): Promise<void>
    /** Where the two differ on purpose, and why. */
    differences: {
        /**
         * `getMember`'s `memberSince`: Clerk's membership says when it began; the fake's simulated memberships record no
         * time (`docs/decisions/2026-12-19-personal-token-hardening.md`, safeinsights/sssb#1034).
         */
        memberSince: 'given' | 'absent'
        /**
         * The bare adapter's `createInvite` with no session: Clerk reads the inviter from it and refuses; the fake
         * invites, as a demo preset's replay (which has no session) relies on. A handler's `ctx.auth` refuses in both
         * (below).
         */
        sessionlessInvite: 'refused' | 'allowed'
    }
}

/** Every fixture org row, bound to the provider organization `providerOrgId` names. */
function rowsBoundTo(providerOrgId: (orgSlug: string) => string) {
    const rows: OrgBinding[] = organizations.map((org) => ({
        id: `row-${org.slug}`,
        tenantId: `tenant-${org.tenantSlug}`,
        tenantSlug: org.tenantSlug,
        slug: org.slug,
        providerOrgId: providerOrgId(org.slug),
    }))
    return {
        bindings: async (slugs: readonly string[], tenantSlug?: string) =>
            rows.filter(
                (row) => slugs.includes(row.slug) && (tenantSlug === undefined || row.tenantSlug === tenantSlug),
            ),
    }
}

function wrapped(base: AuthPort, source: ProviderIdentitySource, providerOrgId: (orgSlug: string) => string) {
    return configuredAuth(base, authSettings({}), source, staffOrgSlug, rowsBoundTo(providerOrgId))
}

/** Seed people whose verification a test changed, restored after it. */
const unverified: { emailVerified?: boolean | undefined; person: (typeof people)[number] }[] = []

const ADAPTERS: [string, () => Promise<World>][] = [
    [
        'the fake',
        async () => {
            const { acceptInvite, fakeAuth, fakeIdentitySource } = await import('./fake/auth')
            const { signInAsWorldControl } = await import('./fake/world-sign-in')
            return {
                port: fakeAuth,
                configured: wrapped(fakeAuth, fakeIdentitySource, simulatedProviderOrgId),
                providerOrgId: simulatedProviderOrgId,
                async signIn(personId) {
                    cookieStore.clear()
                    if (personId) await signInAsWorldControl(personId)
                },
                async accept(invitationId, name) {
                    const accepted = await acceptInvite(invitationId, { name })
                    if (accepted.status !== 'complete') throw new Error(`not accepted: ${accepted.status}`)
                    return accepted.id
                },
                unverify(personId) {
                    const person = people.find((p) => p.id === personId)!
                    unverified.push({ person, emailVerified: person.emailVerified })
                    person.emailVerified = false
                },
                async removeClaim(personId) {
                    // Parity of outcome only: the fake writes an invitee's tenant at acceptance and never claims one
                    // again (it has no `invitedTenants`), so its row holds without Clerk's mark. The mark itself, and a
                    // claim written by hand, are held by ./real/auth.test.ts.
                    // An accepted invitee lives in the fake's people overlay (./fake/auth.ts `acceptInvite`).
                    const file = path.join(dataDir('auth'), 'people.json')
                    const overlay = JSON.parse(readFileSync(file, 'utf8')) as { id: string; tenantSlug: string }[]
                    for (const person of overlay) if (person.id === personId) person.tenantSlug = ''
                    writeFileSync(file, JSON.stringify(overlay))
                },
                differences: { memberSince: 'absent', sessionlessInvite: 'allowed' },
            }
        },
    ],
    [
        'Clerk',
        async () => {
            const { realAuth, clerkIdentitySource } = await import('./real/auth')
            const providerOrgId = (orgSlug: string) => `org_${orgSlug}`
            return {
                port: realAuth,
                configured: wrapped(realAuth, clerkIdentitySource, providerOrgId),
                providerOrgId,
                async signIn(personId) {
                    clerk.session = personId
                },
                async accept(invitationId, name) {
                    return clerkAccepts(invitationId, name)
                },
                unverify(personId) {
                    const row = clerk.users.get(personId) as ClerkUserRow
                    row.emailAddresses[0]!.verification = { status: 'unverified' }
                },
                async removeClaim(personId) {
                    const client = await (await import('@clerk/nextjs/server')).clerkClient()
                    await client.users.updateUserMetadata(personId, { publicMetadata: { tenantSlug: null } })
                },
                differences: { memberSince: 'given', sessionlessInvite: 'refused' },
            }
        },
    ],
]

const HARBOR = { tenantSlug: 'harbor' } as const
const INVITE = { role: 'member', acceptPageUrl: 'http://localhost:3000/en/accept-invite' } as const

beforeEach(() => {
    // A world of its own per test: the fake's people, invitations and overrides live under the data directory.
    vi.stubEnv('APP_DATA_DIR', makeTestTmpDir('auth-port-contract-'))
    // What Clerk's adapter requires before it calls Clerk outside next dev (./real/clerk-keyless.ts).
    vi.stubEnv('CLERK_SECRET_KEY', 'sk_test_1')
    vi.stubEnv('NEXT_PUBLIC_CLERK_KEYLESS_DISABLED', '1')
    cookieStore.clear()
    seedClerk()
})
afterEach(() => {
    for (const { person, emailVerified } of unverified.splice(0)) {
        if (emailVerified === undefined) delete person.emailVerified
        else person.emailVerified = emailVerified
    }
    vi.unstubAllEnvs()
})

describe.each(ADAPTERS)('the auth port of %s', (_name, make) => {
    describe('getMember', () => {
        it("gives a member's standing: role, name, address, verification and the provider organization", async () => {
            const world = await make()
            expect(await world.port.getMember('depot', 'fixture-hand')).toMatchObject({
                role: 'staff',
                restricted: false,
                name: expect.any(String),
                email: 'bo.deckhand@example.test',
                emailVerified: true,
                providerOrgId: world.providerOrgId('depot'),
            })
        })

        it('says when the membership began where the provider records it', async () => {
            const world = await make()
            const standing = await world.port.getMember('depot', 'fixture-hand')
            if (world.differences.memberSince === 'absent') {
                expect(standing).not.toHaveProperty('memberSince')
            } else {
                expect(standing?.memberSince).toBe(new Date(JOINED_AT).toISOString())
            }
        })

        it('is null for a person who is not a member, an org with no such team and a person who does not exist', async () => {
            const { port } = await make()
            expect(await port.getMember('annex', 'fixture-crew')).toBeNull()
            expect(await port.getMember('no-such-team', 'fixture-crew')).toBeNull()
            expect(await port.getMember('depot', 'nobody-at-all')).toBeNull()
        })

        it("is null, configured, for a member in a tenant whose team it is not: a tenant's slug names its own", async () => {
            const { configured } = await make()
            expect(await configured.getMember('depot', 'fixture-hand', HARBOR)).toMatchObject({ role: 'staff' })
            expect(await configured.getMember('depot', 'fixture-hand', { tenantSlug: 'lakeside' })).toBeNull()
        })
    })

    describe('listMembers', () => {
        it("lists a team's members, each by user id with address, role and status, and its pending invitations", async () => {
            const world = await make()
            await world.signIn('fixture-lead')
            const invited = await world.port.createInvite({
                ...INVITE,
                email: 'new.hand@example.test',
                orgSlug: 'depot',
            })
            const listed = await world.port.listMembers('depot')
            expect(listed.map(({ id, email, role, status }) => ({ id, email, role, status }))).toEqual(
                expect.arrayContaining([
                    { id: 'fixture-lead', email: 'ada.keeper@example.test', role: 'admin', status: 'active' },
                    { id: 'fixture-hand', email: 'bo.deckhand@example.test', role: 'staff', status: 'active' },
                    { id: 'fixture-crew', email: 'cy.rigger@example.test', role: 'member', status: 'active' },
                    { id: invited.id, email: 'new.hand@example.test', role: 'member', status: 'invited' },
                ]),
            )
            expect(listed).toHaveLength(4)
            expect(listed.find((m) => m.status === 'invited')?.name).toBeNull()
        })

        it('lists nobody for a team the provider does not have', async () => {
            const { port } = await make()
            expect(await port.listMembers('no-such-team')).toEqual([])
        })
    })

    describe('createInvite', () => {
        it('invites from a session: an invitation with the offered role and a link to mail', async () => {
            const world = await make()
            await world.signIn('fixture-lead')
            const invited = await world.configured.createInvite({
                ...INVITE,
                email: 'new.hand@example.test',
                orgSlug: 'depot',
                tenant: HARBOR,
            })
            expect(invited).toMatchObject({
                id: expect.any(String),
                name: null,
                email: 'new.hand@example.test',
                role: 'member',
                status: 'invited',
                acceptUrl: expect.stringMatching(/^https?:\/\//),
            })
        })

        it('with no session, as its world says: a demo preset replay invites in the fake, and Clerk refuses', async () => {
            const world = await make()
            await world.signIn(null)
            const invite = { ...INVITE, email: 'new.hand@example.test', orgSlug: 'depot' }
            if (world.differences.sessionlessInvite === 'refused') {
                await expect(world.port.createInvite(invite)).rejects.toBeInstanceOf(AuthRequiredError)
            } else {
                await expect(world.port.createInvite(invite)).resolves.toMatchObject({ status: 'invited' })
            }
        })

        it("is refused to a job's or an inbound handler's ctx.auth in every mode, session or not", async () => {
            const world = await make()
            for (const personId of [null, 'fixture-lead']) {
                await world.signIn(personId)
                await expect(
                    authInTenant(world.configured, HARBOR).createInvite({
                        ...INVITE,
                        email: 'new.hand@example.test',
                        orgSlug: 'depot',
                    }),
                ).rejects.toBeInstanceOf(ForbiddenError)
            }
            expect((await world.port.listMembers('depot')).filter((m) => m.status === 'invited')).toEqual([])
        })
    })

    describe('accepting an invitation (safeinsights/sssb#1064)', () => {
        it("places a new invitee in the team's tenant and the team, with the offered role, under a multi tenancy", async () => {
            const world = await make()
            await world.signIn('fixture-steward')
            const invited = await world.configured.createInvite({
                ...INVITE,
                email: 'new.steward@example.test',
                orgSlug: 'steward',
                tenant: HARBOR,
            })
            const id = await world.accept(invited.id, 'Nia Newcomer')
            expect(await world.configured.getCurrentUser()).toMatchObject({
                id,
                tenantSlug: 'harbor',
                orgSlug: 'steward',
                role: 'member',
            })
            expect(await world.configured.getMember('steward', id, HARBOR)).toMatchObject({ role: 'member' })
            const listed = await world.port.listMembers('steward')
            expect(listed.find((m) => m.email === 'new.steward@example.test')).toMatchObject({ id, status: 'active' })
        })

        it('gives an address an account of another tenant holds to that account, which keeps its own tenant', async () => {
            const world = await make()
            await world.signIn('fixture-lead')
            const invited = await world.configured.createInvite({
                ...INVITE,
                email: 'eli.landsman@example.test',
                orgSlug: 'depot',
                tenant: HARBOR,
            })
            expect(await world.accept(invited.id, 'Eli Again')).toBe('fixture-limited')
            expect((await world.configured.getCurrentUser())?.tenantSlug).toBe('lakeside')
            // No standing in the inviting tenant's team: its claim names another tenant (safeinsights/sssb#987).
            expect(await world.configured.getMember('depot', 'fixture-limited', HARBOR)).toBeNull()
        })

        it('never gives an invitee back a tenant claim an operator took away, while the membership stays', async () => {
            const world = await make()
            await world.signIn('fixture-steward')
            const invited = await world.configured.createInvite({
                ...INVITE,
                email: 'new.steward@example.test',
                orgSlug: 'steward',
                tenant: HARBOR,
            })
            const id = await world.accept(invited.id, 'Nia Newcomer')
            expect(await world.configured.getCurrentUser()).toMatchObject({ id, tenantSlug: 'harbor' })
            await world.removeClaim(id)
            // On every later request too: the invitation was a one-time bootstrap, never a standing grant.
            expect(await world.configured.getCurrentUser()).toMatchObject({ id, tenantSlug: '', orgSlug: '' })
            expect(await world.configured.getCurrentUser()).toMatchObject({ id, tenantSlug: '', orgSlug: '' })
        })
    })

    describe('updateProfile', () => {
        it('refuses a name, a locale or a time zone the port does not take, and stores nothing', async () => {
            const world = await make()
            await world.signIn('fixture-crew')
            const before = (await world.port.getCurrentUser())?.name
            for (const update of [
                { name: '' },
                { name: '   ' },
                { name: 'x'.repeat(257) },
                { locale: 'xx' },
                { timeZone: 'Mars/Olympus_Mons' },
            ]) {
                await expect(world.port.updateProfile(update as never), JSON.stringify(update)).rejects.toBeInstanceOf(
                    ForbiddenError,
                )
            }
            expect((await world.port.getCurrentUser())?.name).toBe(before)
        })

        it('stores a name it takes, and refuses everyone with no session', async () => {
            const world = await make()
            await world.signIn('fixture-crew')
            expect((await world.port.updateProfile({ name: 'Cy Renamed' })).name).toBe('Cy Renamed')
            expect((await world.port.getCurrentUser())?.name).toBe('Cy Renamed')
            await world.signIn(null)
            await expect(world.port.updateProfile({ name: 'Nobody' })).rejects.toBeInstanceOf(AuthRequiredError)
        })
    })

    describe('a verified address, which a grant by address needs', () => {
        it('reads the primary address as verified only while the provider says it is', async () => {
            const world = await make()
            await world.signIn('fixture-hand')
            expect((await world.port.getCurrentUser())?.emailVerified).toBe(true)
            expect((await world.port.getMember('depot', 'fixture-hand'))?.emailVerified).toBe(true)
            world.unverify('fixture-hand')
            expect((await world.port.getCurrentUser())?.emailVerified).toBe(false)
            expect((await world.port.getMember('depot', 'fixture-hand'))?.emailVerified).toBe(false)
        })
    })
})
