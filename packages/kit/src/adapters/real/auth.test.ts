import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The Clerk adapter with Clerk's server SDK replaced: what it asks Clerk for and what it hands back. The adapter has
 * never run against a real Clerk instance (cutover row `auth-dev`), so this pins its side of the contract: Clerk is told
 * to send an invitee to the app's accept page, and the link returned for the invitation mail is Clerk's own invitation
 * URL, which carries the ticket that page reads; every list is read past Clerk's page size; a membership with no role,
 * or one the app does not know, is `none`, and an account with no membership is `none` in no org (safeinsights/sssb#332);
 * a refused profile update writes nothing; and a server render reads the person from Clerk once (safeinsights/sssb#200),
 * with React's per-render `cache` simulated here, since outside a server render it shares nothing.
 */
const h = vi.hoisted(() => ({
    created: [] as Record<string, unknown>[],
    url: 'https://accounts.example.clerk/v1/tickets/accept?ticket=t-1' as string | null,
    // Clerk's lists, served a page at a time as Clerk serves them (`limit`, `offset`; `totalCount` is the whole list).
    orgMembers: [] as unknown[],
    invitations: [] as unknown[],
    myMemberships: [] as unknown[],
    user: null as null | Record<string, unknown>,
    writes: [] as string[],
    // What the mocked Clerk serves at most per page, whatever `limit` asks, and a totalCount that lies when set.
    serverPageCap: 500,
    reportedTotal: null as number | null,
    // A broken server that answers every page with a row and never reaches its count.
    endless: false,
    // Every Backend API call, by name (`auth()` is local, and counted apart), and a read that fails once when set.
    calls: [] as string[],
    authCalls: 0,
    clientCalls: 0,
    failNextUserRead: false,
    // Org slugs Clerk has no org for (its 404), and an error every org lookup throws when set.
    missingOrgs: new Set<string>(),
    orgLookupError: null as unknown,
    // How many times the adapter asked Clerk for an org by slug, the id Clerk gives a slug when set (else `org_<slug>`),
    // the org ids whose lists were asked for, and org ids Clerk answers 404 for.
    orgLookups: 0,
    // The session token's factor-verification age, `[firstFactorAge, secondFactorAge]` in minutes (Clerk's `fva`).
    fva: null as unknown,
    orgIds: {} as Record<string, string>,
    listedOrgIds: [] as string[],
    deletedOrgIds: new Set<string>(),
    // Team management (safeinsights/sssb#123): each write Clerk was asked for, the invitation Clerk serves by id, and the
    // calls Clerk answers 404 for.
    teamCalls: [] as { name: string; args: unknown }[],
    /** The user filters an org's membership list was read with. */
    memberListFilters: [] as unknown[],
    invitation: null as unknown,
    notFoundCalls: new Set<string>(),
}))

/**
 * React's `cache`, as a server render gives it: inside `render.scope` every cached function answers once per scope
 * (the adapter caches only functions of no arguments); with no scope, as in a route handler, it calls through.
 */
const render = vi.hoisted(() => ({ scope: null as Map<unknown, unknown> | null }))
vi.mock('react', async (importOriginal) => ({
    ...(await importOriginal<typeof import('react')>()),
    cache:
        <T>(fn: () => T) =>
        (): T => {
            const scope = render.scope
            if (!scope) return fn()
            if (!scope.has(fn)) scope.set(fn, fn())
            return scope.get(fn) as T
        },
}))

vi.mock('@clerk/nextjs/server', () => {
    const paged = (rows: unknown[], { limit = 10, offset = 0 }: { limit?: number; offset?: number }) => ({
        data: h.endless ? rows.slice(0, 1) : rows.slice(offset, offset + Math.min(limit, h.serverPageCap)),
        totalCount: h.reportedTotal ?? rows.length,
    })
    return {
        auth: async () => {
            h.authCalls += 1
            return { userId: 'user_inviter', sessionId: 'sess_1', factorVerificationAge: h.fva }
        },
        currentUser: async () => {
            h.calls.push('currentUser')
            if (h.failNextUserRead) {
                h.failNextUserRead = false
                throw new Error('Clerk is down')
            }
            return h.user
        },
        clerkClient: async () => {
            h.clientCalls += 1
            return {
                organizations: {
                    getOrganization: async ({ slug }: { slug: string }) => {
                        h.orgLookups += 1
                        if (h.orgLookupError) throw h.orgLookupError
                        if (h.missingOrgs.has(slug)) throw { clerkError: true, status: 404 }
                        return { id: h.orgIds[slug] ?? `org_${slug}` }
                    },
                    createOrganizationInvitation: async (params: Record<string, unknown>) => {
                        h.created.push(params)
                        return { id: 'orginv_1', emailAddress: params['emailAddress'], url: h.url }
                    },
                    getOrganizationMembershipList: async (params: {
                        organizationId?: string
                        userId?: string[]
                        limit?: number
                        offset?: number
                    }) => {
                        h.memberListFilters.push(params.userId)
                        if (params.organizationId && h.deletedOrgIds.has(params.organizationId))
                            throw { clerkError: true, status: 404 }
                        return paged(h.orgMembers, params)
                    },
                    updateOrganizationMembershipMetadata: async (args: Record<string, unknown>) => {
                        h.teamCalls.push({ name: 'updateOrganizationMembershipMetadata', args })
                        return { ...member(7, 'x'), publicMetadata: (args['publicMetadata'] as object) ?? {} }
                    },
                    deleteOrganizationMembership: async (args: Record<string, unknown>) => {
                        h.teamCalls.push({ name: 'deleteOrganizationMembership', args })
                        if (h.notFoundCalls.has('deleteOrganizationMembership')) throw { clerkError: true, status: 404 }
                        return {}
                    },
                    getOrganizationInvitation: async (args: Record<string, unknown>) => {
                        h.teamCalls.push({ name: 'getOrganizationInvitation', args })
                        if (h.notFoundCalls.has('getOrganizationInvitation')) throw { clerkError: true, status: 404 }
                        return h.invitation
                    },
                    revokeOrganizationInvitation: async (args: Record<string, unknown>) => {
                        h.teamCalls.push({ name: 'revokeOrganizationInvitation', args })
                        return {}
                    },
                    updateOrganization: async (id: string, args: Record<string, unknown>) => {
                        h.teamCalls.push({ name: 'updateOrganization', args: [id, args] })
                        return {}
                    },
                    getOrganizationInvitationList: async (params: {
                        organizationId?: string
                        limit?: number
                        offset?: number
                    }) => {
                        if (params.organizationId) h.listedOrgIds.push(params.organizationId)
                        if (params.organizationId && h.deletedOrgIds.has(params.organizationId))
                            throw { clerkError: true, status: 404 }
                        return paged(h.invitations, params)
                    },
                },
                users: {
                    getUser: async (userId: string) => ({
                        id: userId,
                        banned: false,
                        fullName: 'Pat',
                        primaryEmailAddress: null,
                        publicMetadata: {},
                        emailAddresses: [],
                    }),
                    getOrganizationMembershipList: async (params: { limit?: number; offset?: number }) => {
                        h.calls.push('users.getOrganizationMembershipList')
                        return paged(h.myMemberships, params)
                    },
                    updateUser: async (_userId: string, update: { firstName: string; lastName: string }) => {
                        h.writes.push('name')
                        if (h.user) h.user = { ...h.user, fullName: `${update.firstName} ${update.lastName}`.trim() }
                    },
                    updateUserMetadata: async (
                        _userId: string,
                        update: {
                            unsafeMetadata?: unknown
                            publicMetadata?: Record<string, unknown>
                            privateMetadata?: Record<string, unknown>
                        },
                    ) => {
                        h.writes.push('metadata')
                        if (h.user && update.unsafeMetadata)
                            h.user = { ...h.user, unsafeMetadata: update.unsafeMetadata }
                        for (const target of ['publicMetadata', 'privateMetadata'] as const) {
                            const values = update[target]
                            if (!h.user || !values) continue
                            // Clerk merges public and private metadata, and a null removes the key.
                            const merged: Record<string, unknown> = {
                                ...(h.user[target] as Record<string, unknown> | undefined),
                                ...values,
                            }
                            for (const [key, value] of Object.entries(values)) if (value === null) delete merged[key]
                            h.user = { ...h.user, [target]: merged }
                        }
                    },
                },
            }
        },
    }
})
vi.mock('@clerk/nextjs/errors', () => ({
    isClerkAPIResponseError: (error: unknown) => typeof error === 'object' && error !== null && 'clerkError' in error,
}))

beforeEach(() => {
    h.created.length = 0
    h.url = 'https://accounts.example.clerk/v1/tickets/accept?ticket=t-1'
    h.orgMembers = []
    h.invitations = []
    h.myMemberships = []
    h.user = null
    h.writes = []
    h.serverPageCap = 500
    h.reportedTotal = null
    h.endless = false
    h.calls = []
    h.authCalls = 0
    h.clientCalls = 0
    h.failNextUserRead = false
    h.missingOrgs = new Set()
    h.orgLookupError = null
    h.fva = null
    h.orgIds = {}
    h.listedOrgIds = []
    h.deletedOrgIds = new Set()
    h.teamCalls = []
    h.memberListFilters = []
    h.invitation = null
    h.notFoundCalls = new Set()
    render.scope = null
    // What the adapter requires before it reads a session under next dev, and in any process without a secret key
    // (./clerk-keyless.ts).
    vi.stubEnv('CLERK_SECRET_KEY', 'sk_test_1')
    vi.stubEnv('NEXT_PUBLIC_CLERK_KEYLESS_DISABLED', '1')
})
afterEach(() => {
    vi.unstubAllEnvs()
})

const member = (n: number, role?: string) => ({
    id: `orgmem_${n}`,
    publicMetadata: role === undefined ? {} : { role },
    publicUserData: { userId: `user_${n}`, firstName: `P${n}`, lastName: null, identifier: `p${n}@example.test` },
})
const myMembership = (n: number, role?: string) => ({
    organization: { id: `org_${n}`, slug: `org-${n}`, name: `Org ${n}` },
    publicMetadata: role === undefined ? {} : { role },
})
const range = (count: number) => Array.from({ length: count }, (_, i) => i)

const INVITE = {
    email: 'invitee@example.test',
    role: 'member' as const,
    orgSlug: 'depot',
    // As the framework builds it behind SssbApp: on the server's own host, which Clerk must never be given.
    acceptPageUrl: 'https://localhost:3000/en/accept-invite',
}

describe('the Clerk adapter, inviting', () => {
    it("sends the invitee to the app's accept page, as a path, and returns Clerk's invitation URL as the link", async () => {
        const { realAuth } = await import('./auth')
        const invite = await realAuth.createInvite(INVITE)
        expect(h.created).toEqual([
            expect.objectContaining({
                organizationId: 'org_depot',
                emailAddress: 'invitee@example.test',
                inviterUserId: 'user_inviter',
                redirectUrl: '/en/accept-invite',
                publicMetadata: { role: 'member' },
            }),
        ])
        expect(invite).toEqual({
            id: 'orginv_1',
            name: null,
            email: 'invitee@example.test',
            role: 'member',
            status: 'invited',
            acceptUrl: 'https://accounts.example.clerk/v1/tickets/accept?ticket=t-1',
        })
    })

    it('returns no link when Clerk gives none, so the framework sends no mail of its own', async () => {
        h.url = null
        const { realAuth } = await import('./auth')
        expect((await realAuth.createInvite(INVITE)).acceptUrl).toBeNull()
    })
})

describe("the Clerk adapter, an invitee's tenant claim (safeinsights/sssb#1064)", () => {
    const invitedMembership = (metadata: Record<string, unknown>, slug = 'depot') => ({
        organization: { id: `org_${slug}`, slug, name: slug },
        publicMetadata: metadata,
    })
    const invitee = (publicMetadata: Record<string, unknown> = {}) => ({
        fullName: 'Ada Keeper',
        primaryEmailAddress: null,
        publicMetadata,
        unsafeMetadata: {},
    })

    it("carries the team's tenant on the invitation under a key of its own, beside the role", async () => {
        const { realAuth } = await import('./auth')
        await realAuth.createInvite({ ...INVITE, tenant: { tenantSlug: 'harbor' } })
        await realAuth.createInvite({ ...INVITE, tenant: { tenantId: 'tenant-1' } })
        await realAuth.createInvite(INVITE)
        expect(h.created.map((params) => params['publicMetadata'])).toEqual([
            { invitedTenantSlug: 'harbor', role: 'member' },
            { role: 'member' },
            { role: 'member' },
        ])
    })

    it('names the teams an invitation put an account with no claim in, with the tenant each named', async () => {
        h.user = invitee({ locale: 'en' })
        h.myMemberships = [
            invitedMembership({ role: 'member', invitedTenantSlug: 'harbor' }),
            invitedMembership({ role: 'member' }, 'annex'),
            invitedMembership({ role: 'member', invitedTenantSlug: '' }, 'steward'),
        ]
        const { clerkIdentitySource } = await import('./auth')
        expect(await clerkIdentitySource.invitedTenants!('user_inviter')).toEqual([
            { orgSlug: 'depot', providerOrgId: 'org_depot', tenantSlug: 'harbor' },
        ])
    })

    it('names none for an account that holds anything under the claim key, an empty value included', async () => {
        h.myMemberships = [invitedMembership({ role: 'member', invitedTenantSlug: 'harbor' })]
        const { clerkIdentitySource } = await import('./auth')
        for (const claim of ['lakeside', '', null, 7]) {
            h.user = invitee({ tenantSlug: claim })
            expect(await clerkIdentitySource.invitedTenants!('user_inviter'), String(claim)).toEqual([])
        }
        vi.stubEnv('AUTH_TENANT_METADATA_KEY', 'siteSlug')
        h.user = invitee({ siteSlug: 'lakeside' })
        expect(await clerkIdentitySource.invitedTenants!('user_inviter')).toEqual([])
    })

    it("writes the claim under the deployment's key, and the request's next read sees it", async () => {
        vi.stubEnv('AUTH_TENANT_METADATA_KEY', 'siteSlug')
        h.user = invitee()
        const { clerkIdentitySource, realAuth } = await import('./auth')
        render.scope = new Map()
        expect((await realAuth.getCurrentUser())?.tenantSlug).toBe('')
        await clerkIdentitySource.writeTenantClaim!('user_inviter', 'harbor')
        expect((h.user?.['publicMetadata'] as Record<string, unknown>)['siteSlug']).toBe('harbor')
        expect((await realAuth.getCurrentUser())?.tenantSlug).toBe('harbor')
    })

    it('never claims again from an invitation once it wrote a claim, however an operator removes it', async () => {
        h.myMemberships = [invitedMembership({ role: 'member', invitedTenantSlug: 'harbor' })]
        const { clerkIdentitySource } = await import('./auth')
        // Removed through Clerk's merge (a null deletes the key), and by a full replace that leaves no key at all.
        for (const removal of [{ tenantSlug: null }, null] as const) {
            h.user = invitee()
            expect(await clerkIdentitySource.invitedTenants!('user_inviter')).toHaveLength(1)
            await clerkIdentitySource.writeTenantClaim!('user_inviter', 'harbor')
            const client = await (await import('@clerk/nextjs/server')).clerkClient()
            if (removal) await client.users.updateUserMetadata('user_inviter', { publicMetadata: removal })
            else h.user = { ...h.user!, publicMetadata: {} }
            expect(await clerkIdentitySource.invitedTenants!('user_inviter'), JSON.stringify(removal)).toEqual([])
        }
    })

    it('marks a claim it finds held beside an invitation, so a later removal holds for a claim SSSB never wrote', async () => {
        // A claim written by hand, or before invitations marked one, beside a membership an invitation made.
        h.myMemberships = [invitedMembership({ role: 'member', invitedTenantSlug: 'harbor' })]
        const { clerkIdentitySource, realAuth } = await import('./auth')
        const client = await (await import('@clerk/nextjs/server')).clerkClient()
        for (const held of ['harbor', '']) {
            h.user = invitee({ tenantSlug: held })
            await realAuth.getCurrentUser() // one session
            await client.users.updateUserMetadata('user_inviter', { publicMetadata: { tenantSlug: null } })
            expect(await clerkIdentitySource.invitedTenants!('user_inviter'), JSON.stringify(held)).toEqual([])
        }
    })

    it('says once, by id alone, that an account it once claimed was invited again and is left for an operator', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        h.myMemberships = [invitedMembership({ role: 'member', invitedTenantSlug: 'harbor' })]
        h.user = { ...invitee(), privateMetadata: { 'sssbTenantClaimedAt:tenantSlug': 'then' } }
        const { clerkIdentitySource } = await import('./auth')
        expect(await clerkIdentitySource.invitedTenants!('user_invited_again')).toEqual([])
        expect(await clerkIdentitySource.invitedTenants!('user_invited_again')).toEqual([])
        expect(warn).toHaveBeenCalledOnce()
        expect(String(warn.mock.calls[0]?.[0])).toMatch(/^\[auth\] user_invited_again .*sssbTenantClaimedAt:tenantSlug/)
        warn.mockRestore()
    })

    it('writes no mark for a claim with no invitation beside it, nor for one already marked', async () => {
        const { realAuth } = await import('./auth')
        h.myMemberships = [invitedMembership({ role: 'member' })]
        h.user = invitee({ tenantSlug: 'harbor' })
        await realAuth.getCurrentUser()
        h.myMemberships = [invitedMembership({ role: 'member', invitedTenantSlug: 'harbor' })]
        h.user = { ...invitee({ tenantSlug: 'harbor' }), privateMetadata: { 'sssbTenantClaimedAt:tenantSlug': 'then' } }
        await realAuth.getCurrentUser()
        expect(h.writes).toEqual([])
    })

    it("marks the claim under the deployment's key, so another key's deployment still claims its own", async () => {
        h.myMemberships = [invitedMembership({ role: 'member', invitedTenantSlug: 'harbor' })]
        h.user = invitee()
        const { clerkIdentitySource } = await import('./auth')
        vi.stubEnv('AUTH_TENANT_METADATA_KEY', 'siteSlug')
        await clerkIdentitySource.writeTenantClaim!('user_inviter', 'harbor')
        vi.stubEnv('AUTH_TENANT_METADATA_KEY', 'tenantSlug')
        expect(await clerkIdentitySource.invitedTenants!('user_inviter')).toHaveLength(1)
    })
})

describe('the Clerk adapter, reading lists longer than one page', () => {
    it("lists every member and every pending invitation of a team, past Clerk's page size", async () => {
        h.orgMembers = range(250).map((n) => member(n, 'member'))
        h.invitations = range(120).map((n) => ({
            id: `orginv_${n}`,
            emailAddress: `i${n}@example.test`,
            publicMetadata: {},
        }))
        const { realAuth } = await import('./auth')
        const members = await realAuth.listMembers('depot')
        expect(members.filter((m) => m.status === 'active').map((m) => m.id)).toEqual(
            range(250).map((n) => `user_${n}`),
        )
        expect(members.filter((m) => m.status === 'invited')).toHaveLength(120)
    })

    it('lists every org a person belongs to, and finds their remembered org past the first page', async () => {
        h.myMemberships = range(130).map((n) => myMembership(n, n === 125 ? 'admin' : 'member'))
        h.user = {
            fullName: 'Pat',
            primaryEmailAddress: { emailAddress: 'pat@example.test' },
            publicMetadata: {},
            unsafeMetadata: { currentOrgSlug: 'org-125' },
        }
        const { realAuth } = await import('./auth')
        expect(await realAuth.listMyOrgs()).toHaveLength(130)
        const user = await realAuth.getCurrentUser()
        expect(user?.orgSlug).toBe('org-125')
        expect(user?.role).toBe('admin')
    })
})

describe('the Clerk adapter, a team Clerk does not have', () => {
    it('has no members, as an unknown org has none in the fake adapter', async () => {
        h.missingOrgs.add('gone')
        h.orgMembers = [member(1, 'member')]
        const { realAuth } = await import('./auth')
        expect(await realAuth.listMembers('gone')).toEqual([])
        expect(await realAuth.listMembers('depot')).toHaveLength(1)
    })

    it('still throws on any other failure to find the org', async () => {
        // Slugs no other test looks up: a found org's id is remembered for a few seconds.
        h.orgLookupError = { clerkError: true, status: 503 }
        const { realAuth } = await import('./auth')
        await expect(realAuth.listMembers('quay')).rejects.toMatchObject({ status: 503 })
        h.orgLookupError = new Error('network down')
        await expect(realAuth.listMembers('pier')).rejects.toThrow('network down')
    })
})

describe('the Clerk adapter, a server that serves fewer rows per page than asked', () => {
    it('still reads to the count: 50 per page of 120 lists all 120', async () => {
        h.serverPageCap = 50
        h.orgMembers = range(120).map((n) => member(n, 'member'))
        const { realAuth } = await import('./auth')
        expect(await realAuth.listMembers('depot')).toHaveLength(120)
    })

    it('stops on an empty page when the count is more than there is', async () => {
        h.orgMembers = range(3).map((n) => member(n, 'member'))
        h.reportedTotal = 10
        const { realAuth } = await import('./auth')
        expect(await realAuth.listMembers('depot')).toHaveLength(3)
    })

    it('throws rather than loop without end on a list that never reaches its count', async () => {
        h.orgMembers = [member(1, 'member')]
        h.reportedTotal = Number.MAX_SAFE_INTEGER
        h.endless = true
        const { realAuth } = await import('./auth')
        await expect(realAuth.listMembers('depot')).rejects.toThrow(/ran past 1000 pages/)
    })
})

// safeinsights/sssb#332: missing data fails closed. A role the membership does not record, or one this app does not
// know, is `none` (no standing), never `guest`, which has standing and creates Jobs; and an account with no membership
// at all is `none` in no org. Either way the person gets no org-scoped ability.
describe('the Clerk adapter, a membership that records no role', () => {
    it('is none everywhere: in the session, the switcher and the member list alike', async () => {
        h.orgMembers = [member(1), member(2, 'not-a-role')]
        h.invitations = [{ id: 'orginv_1', emailAddress: 'i@example.test', publicMetadata: {} }]
        h.myMemberships = [myMembership(1)]
        h.user = { fullName: 'Pat', primaryEmailAddress: null, publicMetadata: {}, unsafeMetadata: {} }
        const { realAuth } = await import('./auth')
        expect(await realAuth.getCurrentUser()).toMatchObject({ role: 'none', restricted: true, orgSlug: 'org-1' })
        expect((await realAuth.listMyOrgs()).map((o) => o.role)).toEqual(['none'])
        expect((await realAuth.listMembers('depot')).map((m) => m.role)).toEqual(['none', 'none', 'none'])
    })

    it.each([undefined, 'Restricted', 'read-only', 'viewer', 'ADMIN', 42, ['admin']])(
        'reads the role %j as none, with no org-scoped ability',
        async (role) => {
            h.myMemberships = [{ ...myMembership(1), publicMetadata: role === undefined ? {} : { role } }]
            h.user = { fullName: 'Pat', primaryEmailAddress: null, publicMetadata: {}, unsafeMetadata: {} }
            const { realAuth } = await import('./auth')
            const { canInActiveOrg } = await import('../../authz/authorize')
            const user = await realAuth.getCurrentUser()
            expect(user).toMatchObject({ role: 'none', orgSlug: 'org-1' })
            for (const type of ['Job', 'Membership', 'Org', 'WebhookEndpoint'] as const) {
                for (const action of ['read', 'create', 'update', 'manage'] as const) {
                    expect(canInActiveOrg(user!, action, type), `${action} ${type}`).toBe(false)
                }
            }
        },
    )

    it('reads a role it knows as that role, for contrast', async () => {
        h.myMemberships = [myMembership(1, 'member')]
        h.user = { fullName: 'Pat', primaryEmailAddress: null, publicMetadata: {}, unsafeMetadata: {} }
        const { realAuth } = await import('./auth')
        const { canInActiveOrg } = await import('../../authz/authorize')
        const user = await realAuth.getCurrentUser()
        expect(user).toMatchObject({ role: 'member', orgSlug: 'org-1', restricted: false })
        expect(canInActiveOrg(user!, 'create', 'Job')).toBe(true)
    })
})

describe("the Clerk adapter, the provider organization's own id (safeinsights/sssb#438)", () => {
    it('reports the id of the org it read with its slug, wherever it names one', async () => {
        h.myMemberships = [myMembership(1, 'admin'), myMembership(2, 'member')]
        h.orgMembers = [member(7, 'member')]
        h.user = {
            fullName: 'Pat',
            primaryEmailAddress: null,
            publicMetadata: {},
            unsafeMetadata: { currentOrgSlug: 'org-2' },
        }
        const { clerkIdentitySource, realAuth } = await import('./auth')
        // the session: the remembered org's id, read from the same membership as its slug
        expect(await realAuth.getCurrentUser()).toMatchObject({ orgSlug: 'org-2', providerOrgId: 'org_2' })
        // the switcher: each org's own id
        expect((await realAuth.listMyOrgs()).map((o) => [o.slug, o.providerOrgId])).toEqual([
            ['org-1', 'org_1'],
            ['org-2', 'org_2'],
        ])
        // a credential's standing: the id of the org whose membership was read (the mock's org for `depot`)
        expect(await realAuth.getMember('depot', 'user_7')).toMatchObject({
            role: 'member',
            providerOrgId: 'org_depot',
        })
        // the identity source: the org holding a slug now, or none
        expect(await clerkIdentitySource.orgId('depot')).toBe('org_depot')
        h.missingOrgs.add('nowhere')
        expect(await clerkIdentitySource.orgId('nowhere')).toBeNull()
    })

    it("says when a credential's membership began, from Clerk's membership (safeinsights/sssb#1009)", async () => {
        const createdAt = Date.UTC(2026, 11, 19, 12)
        h.orgMembers = [{ ...member(7, 'member'), createdAt }, member(8, 'member')]
        h.user = { fullName: 'Pat', primaryEmailAddress: null, publicMetadata: {}, unsafeMetadata: {} }
        const { realAuth } = await import('./auth')
        expect(await realAuth.getMember('depot', 'user_7')).toMatchObject({
            memberSince: '2026-12-19T12:00:00.000Z',
        })
        // A membership that does not say when it began says nothing, and is judged by membership alone.
        expect(await realAuth.getMember('depot', 'user_8')).not.toHaveProperty('memberSince')
    })

    it("asks Clerk once for the configured port's check and the call it checks, so both name one org", async () => {
        const { clerkIdentitySource, realAuth } = await import('./auth')
        const before = h.orgLookups
        expect(await clerkIdentitySource.orgId('berth')).toBe('org_berth')
        await realAuth.listMembers('berth')
        await realAuth.createInvite({ ...INVITE, orgSlug: 'berth' })
        expect(h.orgLookups - before).toBe(1)
        // an org Clerk does not have is not remembered: it is asked again
        h.missingOrgs.add('jetty')
        expect(await clerkIdentitySource.orgId('jetty')).toBeNull()
        expect(await clerkIdentitySource.orgId('jetty')).toBeNull()
        expect(h.orgLookups - before).toBe(3)
    })

    it('lists no members of a remembered org deleted since, and asks for the slug afresh next time', async () => {
        const { clerkIdentitySource, realAuth } = await import('./auth')
        expect(await clerkIdentitySource.orgId('slip')).toBe('org_slip')
        h.deletedOrgIds.add('org_slip')
        expect(await realAuth.listMembers('slip')).toEqual([])
        h.orgIds['slip'] = 'org_slip_new'
        expect(await clerkIdentitySource.orgId('slip')).toBe('org_slip_new')
    })

    it("asks Clerk afresh for an erasure's teams, never the remembered answer", async () => {
        const { clerkIdentitySource, realAuth } = await import('./auth')
        expect(await clerkIdentitySource.orgId('mole')).toBe('org_mole')
        // the slug moves to another org within the ten seconds
        h.orgIds['mole'] = 'org_mole_now'
        h.listedOrgIds = []
        await realAuth.revokeInvites('someone@example.test', ['mole'])
        expect(h.listedOrgIds).toEqual(['org_mole_now'])
    })

    it('reports no id for an account with no membership', async () => {
        h.myMemberships = []
        h.user = { fullName: 'Pat', primaryEmailAddress: null, publicMetadata: {}, unsafeMetadata: {} }
        const { realAuth } = await import('./auth')
        expect(await realAuth.getCurrentUser()).not.toHaveProperty('providerOrgId')
    })
})

describe('the Clerk adapter, whether the session passed a second factor (safeinsights/sssb#421)', () => {
    it("reads it from the session token's fva, never from what the account has set up", async () => {
        h.myMemberships = [myMembership(1, 'member')]
        // An account with an authenticator app set up, whose session has not used it.
        h.user = { ...PAT, totpEnabled: true, backupCodeEnabled: true }
        const { clerkIdentitySource, realAuth } = await import('./auth')
        for (const none of [null, [0, -1], [-1, -1], [0, 'x'], [0]]) {
            h.fva = none
            const user = await realAuth.getCurrentUser()
            expect(user?.secondFactor?.factors, JSON.stringify(none)).toEqual(['authenticator'])
            expect(user, JSON.stringify(none)).not.toHaveProperty('sessionSecondFactor')
            expect(await clerkIdentitySource.current()).not.toHaveProperty('sessionSecondFactor')
        }
        h.fva = [12, 3]
        expect(await realAuth.getCurrentUser()).toMatchObject({ sessionSecondFactor: { ageMinutes: 3 } })
        expect(await clerkIdentitySource.current()).toMatchObject({ sessionSecondFactor: { ageMinutes: 3 } })
    })
})

describe('the Clerk adapter, the session a user is read from (safeinsights/sssb#959)', () => {
    it("names the session token's sid, with no call to Clerk for its start", async () => {
        h.myMemberships = [myMembership(1, 'member')]
        h.user = PAT
        const { clerkIdentitySource, realAuth } = await import('./auth')
        const before = h.clientCalls
        expect((await realAuth.getCurrentUser())?.session).toEqual({ id: 'sess_1' })
        expect((await clerkIdentitySource.current())?.session).toEqual({ id: 'sess_1' })
        // The session's own read (`sessions.getSession`) is never asked for it: the client is built for the memberships alone.
        expect(h.clientCalls - before).toBeLessThanOrEqual(1)
    })
})

describe('the Clerk adapter, an account with no membership', () => {
    it('is signed in as none in no org, with no org-scoped ability', async () => {
        h.myMemberships = []
        h.user = {
            fullName: 'Pat',
            primaryEmailAddress: null,
            publicMetadata: {},
            unsafeMetadata: { currentOrgSlug: 'org-gone' },
        }
        const { realAuth } = await import('./auth')
        const { authorize, canInActiveOrg } = await import('../../authz/authorize')
        const user = await realAuth.getCurrentUser()
        expect(user).toMatchObject({ id: 'user_inviter', role: 'none', orgSlug: '', restricted: true })
        expect(await realAuth.listMyOrgs()).toEqual([])
        for (const type of ['Job', 'Membership', 'Org', 'WebhookEndpoint'] as const) {
            for (const action of ['read', 'create', 'update', 'manage'] as const) {
                expect(canInActiveOrg(user!, action, type), `${action} ${type}`).toBe(false)
            }
        }
        // The page gate the issue names: a slug-anchored authorize no longer passes on '' === ''.
        expect(() => authorize(user!, user!.orgSlug, 'read', { type: 'Membership', orgId: user!.orgSlug })).toThrow()
        // Their own profile stays theirs.
        expect(() => authorize(user!, user!.orgSlug, 'update', { type: 'User', ownerId: user!.id })).not.toThrow()
    })
})

describe('the Clerk adapter, updating a profile', () => {
    it('refuses an unknown locale before writing anything, the name included', async () => {
        const { realAuth } = await import('./auth')
        const update = { name: 'New Name', locale: 'xx' } as unknown as Parameters<typeof realAuth.updateProfile>[0]
        await expect(realAuth.updateProfile(update)).rejects.toThrow('unknown locale')
        expect(h.writes).toEqual([])
    })

    it("keeps the person's display time zone beside their locale, reads it back, and clears it with null", async () => {
        h.myMemberships = []
        h.user = { ...PAT, publicMetadata: { locale: 'es' } }
        const { realAuth, clerkIdentitySource } = await import('./auth')
        expect(await realAuth.getCurrentUser()).not.toHaveProperty('timeZone')
        expect(await realAuth.updateProfile({ timeZone: 'america/chicago' })).toMatchObject({
            timeZone: 'America/Chicago',
            locale: 'es',
        })
        expect(h.user?.['publicMetadata']).toEqual({ locale: 'es', timeZone: 'America/Chicago' })
        expect(await clerkIdentitySource.current()).toMatchObject({ timeZone: 'America/Chicago' })
        expect(await realAuth.updateProfile({ timeZone: 'browser' })).toMatchObject({ timeZone: 'browser' })
        // Absent leaves it as it is; null clears it.
        expect(await realAuth.updateProfile({ name: 'Pat Q' })).toMatchObject({ timeZone: 'browser' })
        expect(await realAuth.updateProfile({ timeZone: null })).not.toHaveProperty('timeZone')
        // '' is the profile screen's "none of my own": it clears too.
        await realAuth.updateProfile({ timeZone: 'Asia/Tokyo' })
        expect(await realAuth.updateProfile({ name: 'Pat Q', timeZone: '' })).not.toHaveProperty('timeZone')
        expect(h.user?.['publicMetadata']).toEqual({ locale: 'es' })
    })

    it('refuses a time zone that is no zone before writing anything, and reads a stored one that is no zone as none', async () => {
        h.myMemberships = []
        h.user = { ...PAT, publicMetadata: { timeZone: 'Mars/Olympus' } }
        const { realAuth } = await import('./auth')
        expect(await realAuth.getCurrentUser()).not.toHaveProperty('timeZone')
        for (const timeZone of ['Mars/Olympus', '+05:00', ' ', 42]) {
            const update = { name: 'New Name', timeZone } as unknown as Parameters<typeof realAuth.updateProfile>[0]
            await expect(realAuth.updateProfile(update)).rejects.toThrow('unknown time zone')
        }
        expect(h.writes).toEqual([])
    })

    it.each([{ a: 1 }, '', '   ', 'x'.repeat(257)])('refuses the name %j before writing anything', async (name) => {
        const { realAuth } = await import('./auth')
        const update = { name } as unknown as Parameters<typeof realAuth.updateProfile>[0]
        await expect(realAuth.updateProfile(update)).rejects.toThrow('invalid name')
        expect(h.writes).toEqual([])
    })
})

const PAT = {
    fullName: 'Pat',
    primaryEmailAddress: { emailAddress: 'pat@example.test' },
    publicMetadata: {},
    unsafeMetadata: { currentOrgSlug: 'org-1' },
}

describe('the Clerk adapter, reading the person once per server render', () => {
    beforeEach(() => {
        h.user = PAT
        h.myMemberships = [myMembership(1, 'admin'), myMembership(2, 'member')]
    })

    it('makes two Backend API calls however many layouts, pages and components ask', async () => {
        const { clerkIdentitySource, realAuth } = await import('./auth')
        render.scope = new Map()
        // A layout and a page at once, then a component, then a route-style guard: all in one render.
        await Promise.all([realAuth.getCurrentUser(), realAuth.listMyOrgs(), clerkIdentitySource.current()])
        await realAuth.requireUser()
        await realAuth.requireRole('admin')
        expect(await realAuth.listMyOrgs()).toHaveLength(2)
        expect(h.calls.sort()).toEqual(['currentUser', 'users.getOrganizationMembershipList'])
    })

    it('reads past the first page of memberships once too: one call per page, and no more', async () => {
        h.myMemberships = range(130).map((n) => myMembership(n, 'member'))
        const { realAuth } = await import('./auth')
        render.scope = new Map()
        await Promise.all([realAuth.getCurrentUser(), realAuth.listMyOrgs(), realAuth.getCurrentUser()])
        expect(h.calls.filter((call) => call === 'users.getOrganizationMembershipList')).toHaveLength(2)
    })

    it('shares nothing outside a render: a route handler reads on each call', async () => {
        const { realAuth } = await import('./auth')
        await realAuth.getCurrentUser()
        await realAuth.getCurrentUser()
        expect(h.calls).toHaveLength(4)
    })

    it('shares nothing between renders: a removal, a role change or a ban shows on the next request', async () => {
        const { realAuth } = await import('./auth')
        render.scope = new Map()
        expect((await realAuth.getCurrentUser())?.role).toBe('admin')
        // Removed from org-1 (so org-2 becomes the active one), between requests.
        h.myMemberships = [myMembership(2, 'member')]
        expect((await realAuth.getCurrentUser())?.role).toBe('admin')
        render.scope = new Map()
        expect(await realAuth.getCurrentUser()).toMatchObject({ orgSlug: 'org-2', role: 'member' })
        // Banned: Clerk ends the session, but a session token already issued still verifies until it lapses, and Clerk
        // still answers the account, marked banned. The next request reads no one.
        h.user = { ...PAT, banned: true }
        render.scope = new Map()
        expect(await realAuth.getCurrentUser()).toBeNull()
        const { clerkIdentitySource } = await import('./auth')
        expect(await clerkIdentitySource.current()).toBeNull()
    })

    it("sees the render's own writes: switching org, then reading, answers the new org", async () => {
        const { realAuth } = await import('./auth')
        render.scope = new Map()
        expect((await realAuth.getCurrentUser())?.orgSlug).toBe('org-1')
        await realAuth.setActiveOrg('org-2')
        expect(await realAuth.getCurrentUser()).toMatchObject({ orgSlug: 'org-2', role: 'member' })
    })

    it("sees the render's own profile update", async () => {
        const { realAuth } = await import('./auth')
        render.scope = new Map()
        expect((await realAuth.getCurrentUser())?.name).toBe('Pat')
        expect((await realAuth.updateProfile({ name: 'Pat Lane' })).name).toBe('Pat Lane')
        expect((await realAuth.getCurrentUser())?.name).toBe('Pat Lane')
    })

    it('keeps no failed read: the next call in the render asks Clerk again', async () => {
        const { realAuth } = await import('./auth')
        render.scope = new Map()
        h.failNextUserRead = true
        await expect(realAuth.getCurrentUser()).rejects.toThrow('Clerk is down')
        expect((await realAuth.getCurrentUser())?.name).toBe('Pat')
    })

    it.each<[string, (auth: typeof import('./auth')) => Promise<unknown>]>([
        ['getCurrentUser', ({ realAuth }) => realAuth.getCurrentUser()],
        ['requireUser', ({ realAuth }) => realAuth.requireUser()],
        ['signOut', ({ realAuth }) => realAuth.signOut()],
        ['updateProfile', ({ realAuth }) => realAuth.updateProfile({ name: 'Pat Lane' })],
        ['getMember', ({ realAuth }) => realAuth.getMember('depot', 'user_1')],
        ['listMembers', ({ realAuth }) => realAuth.listMembers('depot')],
        ['createInvite', ({ realAuth }) => realAuth.createInvite(INVITE)],
        ['listMyOrgs', ({ realAuth }) => realAuth.listMyOrgs()],
        ['setActiveOrg', ({ realAuth }) => realAuth.setActiveOrg('org-2')],
        ['the identity source, current', ({ clerkIdentitySource }) => clerkIdentitySource.current()],
        ['the identity source, account', ({ clerkIdentitySource }) => clerkIdentitySource.account('user_1')],
    ])('%s calls Clerk for nothing under next dev with keyless mode on, or with no secret key', async (_, call) => {
        const adapter = await import('./auth')
        vi.stubEnv('NODE_ENV', 'development')
        vi.stubEnv('NEXT_PUBLIC_CLERK_KEYLESS_DISABLED', '')
        await expect(call(adapter)).rejects.toThrow(/NEXT_PUBLIC_CLERK_KEYLESS_DISABLED=1/)
        vi.stubEnv('NEXT_PUBLIC_CLERK_KEYLESS_DISABLED', '1')
        vi.stubEnv('CLERK_SECRET_KEY', '')
        await expect(call(adapter)).rejects.toThrow(/Set CLERK_SECRET_KEY/)
        expect([h.authCalls, h.clientCalls, h.calls]).toEqual([0, 0, []])
    })

    // safeinsights/sssb#222's review, A3: a job program, an ops script or a test run is not `next dev`.
    it.each([['test'], [undefined]])(
        'a process with the secret key and NODE_ENV %s, no flag, reads the person and lists a team',
        async (nodeEnv) => {
            vi.stubEnv('NODE_ENV', nodeEnv)
            vi.stubEnv('NEXT_PUBLIC_CLERK_KEYLESS_DISABLED', '')
            h.user = PAT
            h.myMemberships = [myMembership(1, 'admin')]
            h.orgMembers = [member(1, 'member')]
            const { realAuth } = await import('./auth')
            expect((await realAuth.getCurrentUser())?.role).toBe('admin')
            expect(await realAuth.listMembers('depot')).toHaveLength(1)
        },
    )
})

describe('team management (safeinsights/sssb#123)', () => {
    const names = () => h.teamCalls.map((c) => c.name)
    const change = { orgSlug: 'depot', userId: 'user_1', role: 'staff' as const, actorUserId: 'user_9' }
    const removal = { orgSlug: 'depot', userId: 'user_1', actorUserId: 'user_9' }
    const invitation = (over: Record<string, unknown> = {}) => ({
        id: 'orginv_5',
        organizationId: 'org_depot',
        status: 'pending',
        emailAddress: 'pending@example.test',
        publicMetadata: { role: 'guest' },
        ...over,
    })

    describe('updateMemberRole', () => {
        it("writes the role into the member's metadata when the filtered list holds their row", async () => {
            h.orgMembers = [member(1, 'member')]
            const { realAuth } = await import('./auth')
            const result = await realAuth.updateMemberRole(change)
            expect(h.teamCalls).toEqual([
                {
                    name: 'updateOrganizationMembershipMetadata',
                    args: { organizationId: 'org_depot', userId: 'user_1', publicMetadata: { role: 'staff' } },
                },
            ])
            expect(result).toMatchObject({ role: 'staff', status: 'active' })
            // Asked of Clerk filtered to the member, as `getMember` asks: never a whole team's list read for one write.
            expect(h.memberListFilters).toEqual([['user_1']])
        })

        it.each([
            ['an empty list', []],
            ["only another user's row", [member(2, 'admin')]],
        ])('is null, and writes nothing, for %s', async (_label, rows) => {
            h.orgMembers = rows
            const { realAuth } = await import('./auth')
            expect(await realAuth.updateMemberRole(change)).toBeNull()
            expect(names()).toEqual([])
        })

        it.each([
            ['self', { ...change, actorUserId: 'user_1' }],
            ['the role none', { ...change, role: 'none' as const }],
        ])('refuses %s before any Clerk call', async (_label, bad) => {
            const { realAuth } = await import('./auth')
            const { ForbiddenError } = await import('../../ports/errors')
            h.orgMembers = [member(1, 'member')]
            const before = [h.orgLookups, h.clientCalls]
            await expect(realAuth.updateMemberRole(bad)).rejects.toBeInstanceOf(ForbiddenError)
            expect([h.orgLookups, h.clientCalls]).toEqual(before)
            expect(names()).toEqual([])
        })

        it('is null for a team Clerk does not have', async () => {
            h.missingOrgs.add('vanished-a')
            h.orgMembers = [member(1, 'member')]
            const { realAuth } = await import('./auth')
            expect(await realAuth.updateMemberRole({ ...change, orgSlug: 'vanished-a' })).toBeNull()
            expect(names()).toEqual([])
        })
    })

    describe('removeMember', () => {
        it('deletes the membership once a matching row is found', async () => {
            h.orgMembers = [member(1, 'member')]
            const { realAuth } = await import('./auth')
            expect(await realAuth.removeMember(removal)).toBe(true)
            expect(h.teamCalls).toEqual([
                { name: 'deleteOrganizationMembership', args: { organizationId: 'org_depot', userId: 'user_1' } },
            ])
        })

        it.each([
            ['an empty list', []],
            ["only another user's row", [member(2, 'admin')]],
        ])('is false, and deletes nothing, for %s', async (_label, rows) => {
            h.orgMembers = rows
            const { realAuth } = await import('./auth')
            expect(await realAuth.removeMember(removal)).toBe(false)
            expect(names()).toEqual([])
        })

        it('is false when Clerk answers the delete with a 404', async () => {
            h.orgMembers = [member(1, 'member')]
            h.notFoundCalls.add('deleteOrganizationMembership')
            const { realAuth } = await import('./auth')
            expect(await realAuth.removeMember(removal)).toBe(false)
            expect(names()).toEqual(['deleteOrganizationMembership'])
        })

        it('refuses self before any Clerk call', async () => {
            const { realAuth } = await import('./auth')
            const { ForbiddenError } = await import('../../ports/errors')
            const lookups = h.orgLookups
            await expect(realAuth.removeMember({ ...removal, actorUserId: 'user_1' })).rejects.toBeInstanceOf(
                ForbiddenError,
            )
            expect(names()).toEqual([])
            expect(h.orgLookups).toBe(lookups)
        })

        it('is false for a team Clerk does not have', async () => {
            h.missingOrgs.add('vanished-b')
            h.orgMembers = [member(1, 'member')]
            const { realAuth } = await import('./auth')
            expect(await realAuth.removeMember({ ...removal, orgSlug: 'vanished-b' })).toBe(false)
            expect(names()).toEqual([])
        })
    })

    describe('revokeInvite', () => {
        const revocation = { orgSlug: 'depot', inviteId: 'orginv_5' }

        it('revokes a pending invitation of the org and returns it as it was listed', async () => {
            h.invitation = invitation()
            const { realAuth } = await import('./auth')
            expect(await realAuth.revokeInvite(revocation)).toEqual({
                id: 'orginv_5',
                name: null,
                email: 'pending@example.test',
                role: 'guest',
                status: 'invited',
            })
            expect(h.teamCalls).toEqual([
                {
                    name: 'getOrganizationInvitation',
                    args: { organizationId: 'org_depot', invitationId: 'orginv_5' },
                },
                {
                    name: 'revokeOrganizationInvitation',
                    args: { organizationId: 'org_depot', invitationId: 'orginv_5' },
                },
            ])
        })

        it.each([
            ["another org's invitation", { organizationId: 'org_annex' }],
            ['an accepted invitation', { status: 'accepted' }],
            ['a revoked invitation', { status: 'revoked' }],
        ])('is null, and revokes nothing, for %s', async (_label, over) => {
            h.invitation = invitation(over)
            const { realAuth } = await import('./auth')
            expect(await realAuth.revokeInvite(revocation)).toBeNull()
            expect(names()).toEqual(['getOrganizationInvitation'])
        })

        it('is null when Clerk answers the read with a 404', async () => {
            h.notFoundCalls.add('getOrganizationInvitation')
            const { realAuth } = await import('./auth')
            expect(await realAuth.revokeInvite(revocation)).toBeNull()
            expect(names()).toEqual(['getOrganizationInvitation'])
        })

        it('is null for a team Clerk does not have', async () => {
            h.missingOrgs.add('vanished-c')
            h.invitation = invitation()
            const { realAuth } = await import('./auth')
            expect(await realAuth.revokeInvite({ ...revocation, orgSlug: 'vanished-c' })).toBeNull()
            expect(names()).toEqual([])
        })
    })

    describe('updateOrgName', () => {
        it('renames the org at Clerk by its id', async () => {
            const { realAuth } = await import('./auth')
            await realAuth.updateOrgName('depot', 'Depot Renamed')
            expect(h.teamCalls).toEqual([
                { name: 'updateOrganization', args: ['org_depot', { name: 'Depot Renamed' }] },
            ])
        })

        it('does nothing for a team Clerk does not have', async () => {
            h.missingOrgs.add('vanished-d')
            const { realAuth } = await import('./auth')
            await expect(realAuth.updateOrgName('vanished-d', 'Nope')).resolves.toBeUndefined()
            expect(names()).toEqual([])
        })
    })
})
