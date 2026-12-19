import { staffOrgSlug } from '@sssb/app-config/abilities'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { abilityActorFromUser } from '../authz/authorize'
import { defineAbilitiesFor } from '../core/abilities'
import type { AuthPort, AuthUser, OrgTenant, SecondFactorPerson } from '../ports/auth'
import {
    AuthRequiredError,
    ForbiddenError,
    LastAdminError,
    PreconditionFailedError,
    SecondFactorRequiredError,
} from '../ports/errors'
import type { Role } from '../core/roles'
import type { AuthSettings } from './auth-tenancy'
import { secondFactorState } from '../core/second-factor'
import {
    configuredAuth,
    type InvitedTeam,
    type OrgBinding,
    type OrgBindingRefusal,
    type ProviderAccount,
    type ProviderIdentity,
} from './configured-auth'
import type { PeopleDirectoryStrategy, SeenSession } from './people-directory'
import type { SignInAudit } from './sign-in-audit'

/**
 * The auth port as the two settings place people, over a stand-in adapter and identity source. The person here has
 * no metadata and no organization, as a user of an identity-provider instance shared with another product would.
 * The stand-in adapter is the provider's organizations: it answers with a membership in `depot` as `member`.
 */
const SINGLE = { kind: 'single', tenantSlug: 'harbor' } as const
const MULTI = { kind: 'multi' } as const
const PROVIDER = { kind: 'provider' } as const
const FIXED = { kind: 'fixed', homeOrgSlug: 'depot', role: 'none' } as const
const STAFF_ORG = staffOrgSlug

const NOBODY_SPECIAL: ProviderIdentity = {
    id: 'user_shared',
    name: 'Someone From Elsewhere',
    email: 'someone@example.test',
    emailVerified: true,
    locale: 'en',
    tenantClaim: undefined,
}

const PROVIDER_USER: AuthUser = {
    id: 'user_shared',
    name: 'Someone From Elsewhere',
    email: 'someone@example.test',
    emailVerified: true,
    locale: 'en',
    role: 'member',
    tenantSlug: '',
    orgSlug: 'depot',
    providerOrgId: 'org_depot',
    restricted: false,
}

/**
 * The org rows the stand-in port reads: each team of `harbor` bound to the provider organization of its own name
 * (`org_<slug>`), as an operator binds them, and `wharf` of `lakeside` the same.
 */
const BOUND_ROWS: OrgBinding[] = [
    { id: 'row-depot', tenantId: 'tenant-harbor', slug: 'depot', providerOrgId: 'org_depot' },
    { id: 'row-annex', tenantId: 'tenant-harbor', slug: 'annex', providerOrgId: 'org_annex' },
    { id: 'row-wharf', tenantId: 'tenant-lakeside', slug: 'wharf', providerOrgId: 'org_wharf' },
]
const TENANT_OF_ROW: Record<string, string> = { 'tenant-harbor': 'harbor', 'tenant-lakeside': 'lakeside' }

function orgRowsOver(table: OrgBinding[], orgName?: (tenantSlug: string, orgSlug: string) => Promise<string | null>) {
    return {
        ...(orgName ? { name: orgName } : {}),
        bindings: vi.fn(async (orgSlugs: readonly string[], tenantSlug?: string) =>
            table
                .filter(
                    (row) =>
                        orgSlugs.includes(row.slug) &&
                        (tenantSlug === undefined || TENANT_OF_ROW[row.tenantId] === tenantSlug),
                )
                // Each row names its tenant's slug, as SSSB's do, where the stand-in knows the tenant.
                .map((row): OrgBinding => {
                    const tenantSlug = TENANT_OF_ROW[row.tenantId]
                    return tenantSlug === undefined ? row : { ...row, tenantSlug }
                }),
        ),
        refused: vi.fn<(refusal: OrgBindingRefusal) => Promise<void>>(async () => {}),
    }
}

/**
 * The accounts the stand-in provider holds by default, each claiming `harbor`: under a multi tenancy a credential has
 * standing only in a tenant its account claims (safeinsights/sssb#987).
 */
const HARBOR_ACCOUNTS: Record<string, string> = Object.fromEntries(
    ['user_a', 'user_b', 'user_admin', 'user_target', 'user_other', 'user_peer', 'user_banned'].map((id) => [
        id,
        'harbor',
    ]),
)

function setup(
    settings: Pick<AuthSettings, 'tenancy' | 'orgSource'> & Partial<Pick<AuthSettings, 'secondFactor'>>,
    identity: ProviderIdentity | null = NOBODY_SPECIAL,
    accounts: Record<string, string | null | undefined> = HARBOR_ACCOUNTS,
    orgName?: (tenantSlug: string, orgSlug: string) => Promise<string | null>,
    table: OrgBinding[] = BOUND_ROWS,
    secondFactorRule?: (person: SecondFactorPerson) => Promise<boolean>,
    people?: Pick<PeopleDirectoryStrategy, 'seen'>,
    signIns?: Pick<SignInAudit, 'seen'>,
) {
    const base = {
        getCurrentUser: vi.fn(async () =>
            identity ? { ...PROVIDER_USER, tenantSlug: identity.tenantClaim ?? '' } : null,
        ),
        getMember: vi.fn(async (orgSlug: string) => ({
            role: 'member',
            restricted: false,
            providerOrgId: `org_${orgSlug}`,
        })),
        listMembers: vi.fn(async () => [
            { id: 'user_admin', name: 'Admin', email: 'a@example.test', role: 'admin', status: 'active' },
        ]),
        createInvite: vi.fn(async () => ({ id: 'inv_1' })),
        listMyOrgs: vi.fn(async () => [
            { slug: 'depot', name: 'Depot', role: 'member', providerOrgId: 'org_depot' },
            { slug: 'annex', name: 'Annex', role: 'admin', providerOrgId: 'org_annex' },
        ]),
        setActiveOrg: vi.fn(async () => {}),
        signInPath: vi.fn(() => '/signin'),
        signOut: vi.fn(async () => {}),
        updateProfile: vi.fn(async () => {
            throw new Error('the wrapper reads the user again itself')
        }),
    } as unknown as AuthPort
    const source = {
        current: vi.fn(async () => identity),
        account: vi.fn(async (userId: string): Promise<ProviderAccount | null> =>
            Object.hasOwn(accounts, userId)
                ? {
                      tenantClaim: accounts[userId],
                      name: `Name ${userId}`,
                      email: `${userId}@example.test`,
                      emailVerified: true,
                  }
                : null,
        ),
        // Every provider organization holds the id of its own name.
        orgId: vi.fn(async (orgSlug: string): Promise<string | null> => `org_${orgSlug}`),
        // The personal-data methods have their own tests (./account-methods.test.ts).
        accounts: {
            byId: vi.fn(async () => null),
            byEmail: vi.fn(async () => []),
            revokeInvites: vi.fn(async () => 0),
            removeFromOrgs: vi.fn(async () => 0),
            orgsOf: vi.fn(async (): Promise<string[]> => []),
            clearAppData: vi.fn(async () => {}),
            deleteAccount: vi.fn(async () => 'absent' as const),
        },
    }
    const rows = orgRowsOver(table, orgName)
    const auth = configuredAuth(
        base,
        { secondFactor: { kind: 'off' }, ...settings, tenantMetadataKey: 'tenantSlug', accountErasure: 'keep' },
        source,
        STAFF_ORG,
        rows,
        secondFactorRule,
        people,
        signIns,
    )
    return { auth, base, source, rows }
}

const INVITE = { email: 'x@example.test', role: 'member', orgSlug: 'depot', acceptPageUrl: 'http://h/a' } as const

describe('the default settings', () => {
    it("are the adapter's user, in the org its claim's tenant has bound to the provider organization", async () => {
        const { auth } = setup({ tenancy: MULTI, orgSource: PROVIDER }, { ...NOBODY_SPECIAL, tenantClaim: 'harbor' })
        expect(await auth.getCurrentUser()).toEqual({ ...PROVIDER_USER, tenantSlug: 'harbor' })
    })
})

describe.each([
    ['a multi tenancy', MULTI],
    ['a single tenancy', SINGLE],
] as const)(
    "the provider's organizations under %s: an org reaches the app only through the one bound to its row",
    (_name, tenancy) => {
        const settings = { tenancy, orgSource: PROVIDER }
        const HARBOR_PERSON = { ...NOBODY_SPECIAL, tenantClaim: 'harbor' }
        const unbound = (slug: string) =>
            BOUND_ROWS.map((row) => (row.slug === slug ? { ...row, providerOrgId: null } : row))
        const lookAlike = (orgSlug: string) => ({ ...PROVIDER_USER, orgSlug, providerOrgId: 'org_lookalike' })

        it('places a person in a bound org with the role the provider gives', async () => {
            const { auth, rows } = setup(settings, HARBOR_PERSON)
            expect(await auth.getCurrentUser()).toMatchObject({
                orgSlug: 'depot',
                role: 'member',
                providerOrgId: 'org_depot',
            })
            expect(rows.refused).not.toHaveBeenCalled()
        })

        it('gives a look-alike provider org with the same slug no standing, and records it once per process', async () => {
            const { auth, base, rows } = setup(settings, HARBOR_PERSON)
            vi.mocked(base.getCurrentUser).mockResolvedValue({
                ...lookAlike('depot'),
                role: 'admin',
                tenantSlug: 'harbor',
            })
            const user = await auth.getCurrentUser()
            expect(user).toMatchObject({ orgSlug: '', role: 'none', restricted: true })
            expect(user).not.toHaveProperty('providerOrgId')
            expect(defineAbilitiesFor(abilityActorFromUser(user!, '')).can('read', { type: 'Job', orgId: '' })).toBe(
                false,
            )
            expect(rows.refused).toHaveBeenCalledWith({
                tenantId: 'tenant-harbor',
                orgId: 'row-depot',
                userId: 'user_shared',
                reason: 'mismatch',
                providerOrgId: 'org_lookalike',
            })
            await auth.getCurrentUser()
            await auth.requireUser()
            expect(rows.refused).toHaveBeenCalledTimes(1)
        })

        it('gives an unbound row no standing, the same answer as a mismatch, recorded as unbound', async () => {
            const { auth, rows } = setup(settings, HARBOR_PERSON, {}, undefined, unbound('depot'))
            expect(await auth.getCurrentUser()).toMatchObject({ orgSlug: '', role: 'none', restricted: true })
            expect(rows.refused).toHaveBeenCalledWith(
                expect.objectContaining({ reason: 'unbound', providerOrgId: 'org_depot' }),
            )
        })

        it("never hands the operator org's manage-all through a provider org it is not bound to", async () => {
            const table = [
                ...BOUND_ROWS,
                { id: 'row-staff', tenantId: 'tenant-harbor', slug: STAFF_ORG, providerOrgId: null },
            ]
            const { auth, base } = setup(settings, HARBOR_PERSON, {}, undefined, table)
            vi.mocked(base.getCurrentUser).mockResolvedValue({
                ...PROVIDER_USER,
                orgSlug: STAFF_ORG,
                providerOrgId: 'org_made_by_anyone',
                role: 'admin',
                tenantSlug: 'harbor',
            })
            const user = await auth.requireUser()
            // In no org and without standing: built even in the operator org's row, they never wield its manage-all.
            expect(abilityActorFromUser(user, 'row-staff').manageAll).toBe(false)
            expect(abilityActorFromUser(user, user.orgSlug).manageAll).toBe(false)
            expect(user.orgSlug).toBe('')
        })

        it('gives no standing in an org no row holds', async () => {
            const { auth, base, rows } = setup(settings, HARBOR_PERSON)
            vi.mocked(base.getCurrentUser).mockResolvedValue({ ...lookAlike('nowhere'), tenantSlug: 'harbor' })
            expect(await auth.getCurrentUser()).toMatchObject({ orgSlug: '', role: 'none' })
            expect(rows.refused).not.toHaveBeenCalled()
        })

        it('reads the row in the tenant the person belongs to, never a bound row of another tenant', async () => {
            const { auth, base } = setup(settings, HARBOR_PERSON)
            vi.mocked(base.getCurrentUser).mockResolvedValue({
                ...PROVIDER_USER,
                orgSlug: 'wharf',
                providerOrgId: 'org_wharf',
                tenantSlug: 'harbor',
            })
            expect(await auth.getCurrentUser()).toMatchObject({ orgSlug: '', role: 'none' })
        })

        it('gives a credential no standing through a look-alike or an unbound row, and records it', async () => {
            const { auth, base, rows } = setup(settings, null, { user_a: undefined })
            vi.mocked(base.getMember).mockResolvedValueOnce({
                role: 'admin',
                restricted: false,
                providerOrgId: 'org_x',
            })
            expect(await auth.getMember('depot', 'user_a')).toBeNull()
            expect(rows.refused).toHaveBeenCalledWith(expect.objectContaining({ reason: 'mismatch', userId: 'user_a' }))
            const silent = setup(settings, null, { user_a: undefined }, undefined, unbound('depot'))
            expect(await silent.auth.getMember('depot', 'user_a')).toBeNull()
            // and a standing that names no provider organization is none
            vi.mocked(base.getMember).mockResolvedValueOnce({ role: 'admin', restricted: false })
            expect(await auth.getMember('annex', 'user_a')).toBeNull()
        })

        it("lists no members and sends no invitation for a provider org that isn't the bound one", async () => {
            const { auth, base, source } = setup(settings, HARBOR_PERSON)
            vi.mocked(source.orgId).mockResolvedValue('org_lookalike')
            expect(await auth.listMembers('depot')).toEqual([])
            await expect(auth.createInvite(INVITE)).rejects.toBeInstanceOf(ForbiddenError)
            expect(base.listMembers).not.toHaveBeenCalled()
            expect(base.createInvite).not.toHaveBeenCalled()
            vi.mocked(source.orgId).mockResolvedValue(null)
            expect(await auth.listMembers('depot')).toEqual([])
        })

        it('reads the row before the provider: a team with no bound row costs the provider nothing', async () => {
            const { auth, source } = setup(settings, HARBOR_PERSON, {}, undefined, unbound('depot'))
            expect(await auth.listMembers('depot')).toEqual([])
            expect(await auth.listMembers('nowhere')).toEqual([])
            await expect(auth.createInvite(INVITE)).rejects.toBeInstanceOf(ForbiddenError)
            expect(source.orgId).not.toHaveBeenCalled()
        })

        it('leaves an unbound org out of the switcher and refuses to switch to it', async () => {
            const { auth, base } = setup(settings, HARBOR_PERSON, {}, undefined, unbound('annex'))
            expect((await auth.listMyOrgs()).map((org) => org.slug)).toEqual(['depot'])
            await expect(auth.setActiveOrg('annex')).rejects.toBeInstanceOf(ForbiddenError)
            expect(base.setActiveOrg).not.toHaveBeenCalled()
            await auth.setActiveOrg('depot')
            expect(base.setActiveOrg).toHaveBeenCalledWith('depot')
        })

        it('keeps a refusal when it cannot be recorded, and records it on a later refusal', async () => {
            const { auth, base, rows } = setup(settings, HARBOR_PERSON)
            vi.mocked(base.getCurrentUser).mockResolvedValue({ ...lookAlike('depot'), tenantSlug: 'harbor' })
            vi.mocked(rows.refused).mockRejectedValueOnce(new Error('database down'))
            const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
            expect(await auth.getCurrentUser()).toMatchObject({ orgSlug: '', role: 'none' })
            expect(logged).toHaveBeenCalled()
            logged.mockRestore()
            await auth.getCurrentUser()
            expect(rows.refused).toHaveBeenCalledTimes(2)
        })
    },
)

describe('a credential under a multi tenancy names its org by slug alone', () => {
    it('gives no standing when two tenants hold the slug, since the provider org cannot be placed in one of them', async () => {
        const table = [
            ...BOUND_ROWS,
            { id: 'row-depot-2', tenantId: 'tenant-lakeside', slug: 'depot', providerOrgId: null },
        ]
        const { auth, base } = setup({ tenancy: MULTI, orgSource: PROVIDER }, null, HARBOR_ACCOUNTS, undefined, table)
        expect(await auth.getMember('depot', 'user_a')).toBeNull()
        expect(await auth.listMembers('depot')).toEqual([])
        expect(base.listMembers).not.toHaveBeenCalled()
        // one row of the slug: the credential stands, as the bound row says
        expect(await setup({ tenancy: MULTI, orgSource: PROVIDER }).auth.getMember('depot', 'user_a')).toMatchObject({
            role: 'member',
        })
    })
})

describe('a credential under a multi tenancy stands only in a tenant its account claims (safeinsights/sssb#987)', () => {
    const multi = (accounts: Record<string, string | null | undefined>, table: OrgBinding[] = BOUND_ROWS) =>
        setup({ tenancy: MULTI, orgSource: PROVIDER }, null, accounts, undefined, table)

    it("stands in a team of the tenant the account claims, and in no other tenant's", async () => {
        expect(await multi({ user_a: 'harbor' }).auth.getMember('depot', 'user_a')).toMatchObject({ role: 'member' })
        expect(await multi({ user_a: 'harbor' }).auth.getMember('wharf', 'user_a')).toBeNull()
        expect(await multi({ user_a: 'lakeside' }).auth.getMember('wharf', 'user_a')).toMatchObject({ role: 'member' })
    })

    it('has no standing once the claim has moved to another tenant, though the provider still lists the membership', async () => {
        const { auth, base } = multi({ user_a: 'lakeside' })
        expect(await auth.getMember('depot', 'user_a', { tenantSlug: 'harbor' })).toBeNull()
        expect(await auth.getMember('depot', 'user_a', { tenantId: 'tenant-harbor' })).toBeNull()
        expect(base.getMember).toHaveBeenCalled()
    })

    it('has none for an account that claims no tenant, that holds no slug there, or that the provider no longer has', async () => {
        for (const claim of [undefined, null]) {
            expect(await multi({ user_a: claim }).auth.getMember('depot', 'user_a')).toBeNull()
        }
        expect(await multi({}).auth.getMember('depot', 'user_a')).toBeNull()
    })

    it("has none where the team's row does not name its tenant (a stand-in written before rows did)", async () => {
        // A tenant the stand-in has no slug for: its rows carry none.
        const nameless = BOUND_ROWS.map((row) => ({ ...row, tenantId: 'tenant-unnamed' }))
        expect(await multi({ user_a: 'harbor' }, nameless).auth.getMember('depot', 'user_a')).toBeNull()
    })
})

describe('whether the deployment requires a second factor of an account, without its session (safeinsights/sssb#985)', () => {
    const covering = (secondFactor: AuthSettings['secondFactor'], orgs: string[], roles: Record<string, Role> = {}) => {
        const made = setup({ tenancy: MULTI, orgSource: PROVIDER, secondFactor }, null)
        vi.mocked(made.source.accounts.orgsOf).mockResolvedValue(orgs)
        vi.mocked(made.base.getMember).mockImplementation(async (orgSlug: string) =>
            orgs.includes(orgSlug)
                ? { role: roles[orgSlug] ?? 'member', restricted: false, providerOrgId: `org_${orgSlug}` }
                : null,
        )
        return made
    }
    const SOME = (scope: { orgs?: string[]; roles?: Role[] }) =>
        ({
            kind: 'some',
            orgs: scope.orgs ?? [],
            roles: scope.roles ?? [],
            people: false,
        }) as AuthSettings['secondFactor']

    it('is false when nothing is required, and true when everyone is, asking the provider nothing', async () => {
        const off = covering({ kind: 'off' }, ['depot'])
        expect(await off.auth.secondFactorCoversAccount!('harbor', 'user_a')).toBe(false)
        const all = covering({ kind: 'all' }, ['depot'])
        expect(await all.auth.secondFactorCoversAccount!('harbor', 'user_a')).toBe(true)
        expect(off.source.accounts.orgsOf).not.toHaveBeenCalled()
        expect(all.source.accounts.orgsOf).not.toHaveBeenCalled()
    })

    it("judges every bound team of theirs in the tenant, with their role in each, as their session's", async () => {
        expect(
            await covering(SOME({ orgs: ['annex'] }), ['depot', 'annex']).auth.secondFactorCoversAccount!(
                'harbor',
                'user_a',
            ),
        ).toBe(true)
        expect(
            await covering(SOME({ roles: ['admin'] }), ['depot', 'annex'], { annex: 'admin' }).auth
                .secondFactorCoversAccount!('harbor', 'user_a'),
        ).toBe(true)
        expect(
            await covering(SOME({ roles: ['admin'] }), ['depot', 'annex']).auth.secondFactorCoversAccount!(
                'harbor',
                'user_a',
            ),
        ).toBe(false)
    })

    it("leaves out a team of another tenant's, and is false for a person with no team in the tenant", async () => {
        expect(
            await covering(SOME({ orgs: ['wharf'] }), ['depot', 'wharf']).auth.secondFactorCoversAccount!(
                'harbor',
                'user_a',
            ),
        ).toBe(false)
        expect(await covering(SOME({ orgs: ['depot'] }), []).auth.secondFactorCoversAccount!('harbor', 'user_a')).toBe(
            false,
        )
    })
})

describe("a personal-data request's provider operations act only on the tenant's bound orgs (safeinsights/sssb#839)", () => {
    // As #802's: `harbor`'s `depot` is bound to the provider organization holding the slug, and `lakeside`'s twin is not.
    const TWIN: OrgBinding[] = [
        ...BOUND_ROWS,
        { id: 'row-depot-2', tenantId: 'tenant-lakeside', slug: 'depot', providerOrgId: null },
    ]

    function withAccountOps(tenancy: typeof MULTI | typeof SINGLE) {
        const made = setup({ tenancy, orgSource: PROVIDER }, null, { user_a: undefined }, undefined, TWIN)
        // Under a multi tenancy the adapter's own methods; under a single one, `accountMethods` over the source's.
        Object.assign(made.base, {
            revokeInvites: vi.fn(async (_email: string, orgSlugs: readonly string[]) => orgSlugs.length),
            removeFromOrgs: vi.fn(async (_t: string, _u: string, orgSlugs: readonly string[]) => orgSlugs.length),
            memberOrgs: vi.fn(async (_t: string, _u: string, orgSlugs: readonly string[]) => [...orgSlugs]),
            deleteAccount: vi.fn(async () => 'kept' as const),
        })
        return made
    }

    it("under a multi tenancy, leaves another tenant's team of the same slug out of every operation", async () => {
        const { auth, base } = withAccountOps(MULTI)
        expect(await auth.memberOrgs('lakeside', 'user_a', ['depot', 'wharf'])).toEqual(['wharf'])
        expect(await auth.removeFromOrgs('lakeside', 'user_a', ['depot', 'wharf'])).toBe(1)
        expect(base.removeFromOrgs).toHaveBeenCalledWith('lakeside', 'user_a', ['wharf'])
        expect(await auth.revokeInvites('x@example.test', ['depot'], 'lakeside')).toBe(0)
        expect(base.revokeInvites).toHaveBeenCalledWith('x@example.test', [], 'lakeside')
        await auth.deleteAccount('lakeside', 'user_a', ['depot', 'wharf'])
        // `depot` left out of the tenant's orgs: a membership there is elsewhere, which keeps the account.
        expect(base.deleteAccount).toHaveBeenCalledWith('lakeside', 'user_a', ['wharf'])
    })

    it("acts on the bound tenant's team as before", async () => {
        const { auth, base } = withAccountOps(MULTI)
        expect(await auth.memberOrgs('harbor', 'user_a', ['depot', 'annex'])).toEqual(['depot', 'annex'])
        expect(await auth.revokeInvites('x@example.test', ['depot'], 'harbor')).toBe(1)
        await auth.deleteAccount('harbor', 'user_a', ['depot', 'annex'])
        expect(base.deleteAccount).toHaveBeenCalledWith('harbor', 'user_a', ['depot', 'annex'])
    })

    it('revokes nothing for a slug two tenants hold when no tenant is named', async () => {
        const { auth, base } = withAccountOps(MULTI)
        expect(await auth.revokeInvites('x@example.test', ['depot', 'wharf'])).toBe(1)
        expect(base.revokeInvites).toHaveBeenCalledWith('x@example.test', ['wharf'], undefined)
    })

    it('leaves out an org held by a look-alike provider organization', async () => {
        const { auth, source } = withAccountOps(MULTI)
        vi.mocked(source.orgId).mockImplementation(async (slug) => (slug === 'annex' ? 'org_lookalike' : `org_${slug}`))
        expect(await auth.memberOrgs('harbor', 'user_a', ['depot', 'annex'])).toEqual(['depot'])
    })

    it("asks the provider about the account's own teams only, and logs a team it leaves", async () => {
        const { auth, base, source } = withAccountOps(MULTI)
        vi.mocked(base.memberOrgs).mockResolvedValue(['depot'])
        const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
        expect(await auth.memberOrgs('lakeside', 'user_a', ['depot', 'wharf'])).toEqual([])
        // `wharf` is bound, but the account is not in it: no provider lookup. `depot` is unbound: none either.
        expect(source.orgId).not.toHaveBeenCalled()
        expect(warned).toHaveBeenCalledWith(expect.stringMatching(/tenant lakeside .* team depot/))
        expect(String(warned.mock.calls[0]?.[0])).not.toContain('user_a')
        warned.mockRestore()
    })

    it('under a single tenancy, revokes only in the configured tenant', async () => {
        const { auth, source } = withAccountOps(SINGLE)
        vi.mocked(source.accounts.revokeInvites).mockImplementation(
            (async (_email: string, orgSlugs: readonly string[]) => orgSlugs.length) as never,
        )
        expect(await auth.revokeInvites('x@example.test', ['depot', 'annex'], 'harbor')).toBe(2)
        expect(await auth.revokeInvites('x@example.test', ['depot'], 'lakeside')).toBe(0)
        expect(source.accounts.revokeInvites).toHaveBeenLastCalledWith('x@example.test', ['depot', 'annex'])
    })
})

describe('an org slug two tenants hold, read in the tenant the caller names (safeinsights/sssb#802)', () => {
    // `depot` of `harbor` is bound to the provider organization holding the slug; `lakeside` holds a `depot` of its own,
    // which no provider organization can stand for (the provider's slugs are one per instance).
    const TWIN: OrgBinding[] = [
        ...BOUND_ROWS,
        { id: 'row-depot-2', tenantId: 'tenant-lakeside', slug: 'depot', providerOrgId: null },
    ]
    const twin = () => setup({ tenancy: MULTI, orgSource: PROVIDER }, null, HARBOR_ACCOUNTS, undefined, TWIN)
    const HARBOR = [{ tenantSlug: 'harbor' }, { tenantId: 'tenant-harbor' }] as const
    const LAKESIDE = [{ tenantSlug: 'lakeside' }, { tenantId: 'tenant-lakeside' }] as const

    it.each(HARBOR)('gives the bound tenant its members and standing, named by %o', async (tenant) => {
        const { auth } = twin()
        expect(await auth.listMembers('depot', tenant)).toHaveLength(1)
        expect(await auth.getMember('depot', 'user_a', tenant)).toMatchObject({ role: 'member' })
    })

    it.each(LAKESIDE)(
        "gives the other tenant's team nothing of the provider organization's, named by %o",
        async (tenant) => {
            const { auth, base } = twin()
            expect(await auth.listMembers('depot', tenant)).toEqual([])
            expect(base.listMembers).not.toHaveBeenCalled()
            expect(await auth.getMember('depot', 'user_a', tenant)).toBeNull()
            await expect(auth.createInvite({ ...INVITE, tenant })).rejects.toThrow(ForbiddenError)
            await expect(auth.updateOrgName('depot', 'Renamed', tenant)).rejects.toThrow(ForbiddenError)
            await expect(
                auth.removeMember({ orgSlug: 'depot', userId: 'user_b', actorUserId: 'user_a', tenant }),
            ).rejects.toThrow(ForbiddenError)
        },
    )

    it("manages the bound tenant's team, its last-admin check reading the same tenant", async () => {
        const { auth, base } = twin()
        vi.mocked(base.listMembers).mockResolvedValue([
            { id: 'user_admin', name: 'Admin', email: 'a@example.test', role: 'admin', status: 'active' },
            { id: 'user_b', name: 'B', email: 'b@example.test', role: 'admin', status: 'active' },
        ])
        vi.mocked(base.getMember).mockResolvedValue({ role: 'admin', restricted: false, providerOrgId: 'org_depot' })
        base.removeMember = vi.fn(async () => true)
        base.updateOrgName = vi.fn(async () => {})
        const tenant = { tenantSlug: 'harbor' }
        expect(await auth.removeMember({ orgSlug: 'depot', userId: 'user_b', actorUserId: 'user_admin', tenant })).toBe(
            true,
        )
        await auth.updateOrgName('depot', 'Renamed', tenant)
        expect(base.updateOrgName).toHaveBeenCalledWith('depot', 'Renamed')
        await auth.createInvite({ ...INVITE, tenant })
        expect(base.createInvite).toHaveBeenCalled()
    })

    it.each(HARBOR)(
        "tells the adapter the invitation's tenant by the slug of the team's row, named by %o (safeinsights/sssb#1064)",
        async (tenant) => {
            const { auth, base } = twin()
            await auth.createInvite({ ...INVITE, tenant })
            expect(base.createInvite).toHaveBeenCalledWith({ ...INVITE, tenant: { tenantSlug: 'harbor' } })
        },
    )

    it('still names no team by the slug alone, and nothing in a tenant that holds no such row', async () => {
        const { auth } = twin()
        expect(await auth.listMembers('depot')).toEqual([])
        expect(await auth.getMember('depot', 'user_a')).toBeNull()
        expect(await auth.listMembers('depot', { tenantSlug: 'elsewhere' })).toEqual([])
        expect(await auth.listMembers('depot', { tenantId: 'tenant-elsewhere' })).toEqual([])
    })

    it('under a single tenancy, reads the configured tenant and nothing in another one named', async () => {
        const { auth } = setup({ tenancy: SINGLE, orgSource: PROVIDER }, null, { user_a: 'harbor' }, undefined, TWIN)
        expect(await auth.listMembers('depot')).toHaveLength(1)
        expect(await auth.listMembers('depot', { tenantSlug: 'harbor' })).toHaveLength(1)
        expect(await auth.listMembers('depot', { tenantId: 'tenant-harbor' })).toHaveLength(1)
        expect(await auth.listMembers('depot', { tenantSlug: 'lakeside' })).toEqual([])
        expect(await auth.listMembers('depot', { tenantId: 'tenant-lakeside' })).toEqual([])
        expect(await auth.getMember('depot', 'user_a', { tenantSlug: 'lakeside' })).toBeNull()
    })

    it("applies both a slug and an id where a caller's value carries both", async () => {
        const { auth } = twin()
        const both = (tenantSlug: string, tenantId: string) => ({ tenantSlug, tenantId }) as unknown as OrgTenant
        expect(await auth.listMembers('depot', both('harbor', 'tenant-harbor'))).toHaveLength(1)
        expect(await auth.listMembers('depot', both('harbor', 'tenant-lakeside'))).toEqual([])
        expect(await auth.listMembers('depot', both('lakeside', 'tenant-harbor'))).toEqual([])
    })

    it('under a fixed org source, gives no standing in a tenant named by id that is not the configured one', async () => {
        const { auth } = setup({ tenancy: SINGLE, orgSource: FIXED }, null, { user_a: 'harbor' }, undefined, TWIN)
        expect(await auth.getMember('depot', 'user_a', { tenantId: 'tenant-harbor' })).toMatchObject({ role: 'none' })
        expect(await auth.getMember('depot', 'user_a', { tenantId: 'tenant-lakeside' })).toBeNull()
        expect(await auth.getMember('depot', 'user_a', { tenantSlug: 'lakeside' })).toBeNull()
        expect(await auth.getMember('depot', 'user_a')).toMatchObject({ role: 'none' })
    })
})

describe('a single tenancy over the provider organizations: only the tenant changes', () => {
    const settings = { tenancy: SINGLE, orgSource: PROVIDER }

    it("places the provider's user, with their own org and role, in the configured tenant", async () => {
        const { auth } = setup(settings)
        expect(await auth.getCurrentUser()).toEqual({ ...PROVIDER_USER, tenantSlug: 'harbor' })
    })

    it("keeps the provider's word on the primary address: the adapter's user, untouched but for the tenant", async () => {
        const { auth, base } = setup(settings)
        vi.mocked(base.getCurrentUser).mockResolvedValueOnce({ ...PROVIDER_USER, emailVerified: false })
        expect(await auth.getCurrentUser()).toMatchObject({ emailVerified: false, tenantSlug: 'harbor' })
    })

    it("keeps the adapter's second-factor state, and adds none of its own", async () => {
        const state = secondFactorState({ authenticator: false, phone: true, backupCodes: false })
        const { auth, base } = setup(settings)
        vi.mocked(base.getCurrentUser).mockResolvedValueOnce({ ...PROVIDER_USER, secondFactor: state })
        expect(await auth.getCurrentUser()).toMatchObject({ secondFactor: state, tenantSlug: 'harbor' })
        // Absent stays absent: the identity source's word is not read for a user the adapter builds.
        const silent = setup(settings, { ...NOBODY_SPECIAL, secondFactor: state })
        expect(await silent.auth.getCurrentUser()).not.toHaveProperty('secondFactor')
    })

    it("lists the provider's members, invites through it, and lists and switches the provider's orgs", async () => {
        const { auth, base } = setup(settings)
        expect(await auth.listMembers('depot')).toEqual(await base.listMembers('depot'))
        await auth.createInvite(INVITE)
        expect(base.createInvite).toHaveBeenCalledWith(INVITE)
        expect(await auth.listMyOrgs()).toEqual(await base.listMyOrgs())
        await auth.setActiveOrg('annex')
        expect(base.setActiveOrg).toHaveBeenCalledWith('annex')
    })

    it("judges a credential by the provider's membership, after the tenant guard", async () => {
        const { auth } = setup(settings, null, { user_a: undefined, user_b: 'lakeside' })
        expect(await auth.getMember('depot', 'user_a')).toEqual({
            role: 'member',
            restricted: false,
            providerOrgId: 'org_depot',
        })
        expect(await auth.getMember('depot', 'user_b')).toBeNull()
        expect(await auth.getMember('depot', 'user_gone')).toBeNull()
    })

    it('asks the provider for the membership first, so a non-member costs what it did on the bare adapter', async () => {
        const { auth, base, source } = setup(settings, null, { user_a: undefined })
        vi.mocked(base.getMember).mockResolvedValueOnce(null)
        expect(await auth.getMember('annex', 'user_a')).toBeNull()
        expect(source.account).not.toHaveBeenCalled()
    })

    it('is no user at all for an account that claims another tenant, and changes no session saying so', async () => {
        const { auth, base } = setup(settings, { ...NOBODY_SPECIAL, tenantClaim: 'lakeside' })
        expect(await auth.getCurrentUser()).toBeNull()
        // Server components call this while they render, where a session cookie cannot be changed.
        expect(base.signOut).not.toHaveBeenCalled()
        await expect(auth.requireUser()).rejects.toBeInstanceOf(AuthRequiredError)
        expect(await auth.listMyOrgs()).toEqual([])
        await expect(auth.createInvite(INVITE)).rejects.toBeInstanceOf(AuthRequiredError)
        await expect(auth.setActiveOrg('depot')).rejects.toBeInstanceOf(AuthRequiredError)
        expect(base.createInvite).not.toHaveBeenCalled()
        expect(base.setActiveOrg).not.toHaveBeenCalled()
    })

    it('says why it refuses, to the sign-in page: another tenant, and nobody refused otherwise', async () => {
        expect(await setup(settings, { ...NOBODY_SPECIAL, tenantClaim: 'lakeside' }).auth.refusal?.()).toEqual({
            reason: 'other-tenant',
        })
        expect(await setup(settings, { ...NOBODY_SPECIAL, tenantClaim: null }).auth.refusal?.()).toEqual({
            reason: 'other-tenant',
        })
        expect(await setup(settings).auth.refusal?.()).toBeNull()
        expect(await setup(settings, { ...NOBODY_SPECIAL, tenantClaim: 'harbor' }).auth.refusal?.()).toBeNull()
        expect(await setup(settings, null).auth.refusal?.()).toBeNull()
    })

    it('refuses an account whose claim is not a slug at all, in session and as a credential', async () => {
        const { auth } = setup(settings, { ...NOBODY_SPECIAL, tenantClaim: null }, { user_odd: null })
        expect(await auth.getCurrentUser()).toBeNull()
        expect(await auth.getMember('depot', 'user_odd')).toBeNull()
    })

    it('admits an account that claims the configured tenant itself', async () => {
        const { auth } = setup(settings, { ...NOBODY_SPECIAL, tenantClaim: 'harbor' })
        expect((await auth.getCurrentUser())?.tenantSlug).toBe('harbor')
    })

    it("is no user when the adapter's signed-in account is not the one the source read", async () => {
        const { auth, base } = setup(settings)
        vi.mocked(base.getCurrentUser).mockResolvedValueOnce({ ...PROVIDER_USER, id: 'user_other' })
        expect(await auth.getCurrentUser()).toBeNull()
    })
})

describe('a fixed org source: everyone in the home org, with the configured role', () => {
    const settings = { tenancy: SINGLE, orgSource: FIXED }

    it('places a signed-in user with no organization in the home org, role none, in the tenant', async () => {
        const { auth, base } = setup(settings)
        const person: AuthUser = { ...PROVIDER_USER }
        delete person.providerOrgId
        expect(await auth.getCurrentUser()).toEqual({
            ...person,
            role: 'none',
            tenantSlug: 'harbor',
            orgSlug: 'depot',
            restricted: true,
        })
        // No membership call: the adapter's own user, with its organizations, is never read.
        expect(base.getCurrentUser).not.toHaveBeenCalled()
    })

    it('gives the configured role, and no other, whatever the provider holds', async () => {
        const { auth } = setup({ tenancy: SINGLE, orgSource: { ...FIXED, role: 'restricted' } })
        const user = await auth.requireUser()
        expect(user).toMatchObject({ role: 'restricted', restricted: true, orgSlug: 'depot' })
        await expect(auth.requireRole('admin', 'staff', 'member', 'guest')).rejects.toBeInstanceOf(ForbiddenError)
    })

    it('with role none, refuses every role-gated action, and authorize() allows nothing org-scoped', async () => {
        const { auth } = setup(settings)
        await expect(auth.requireRole('member', 'guest', 'restricted')).rejects.toBeInstanceOf(ForbiddenError)
        const user = await auth.requireUser()
        const ability = defineAbilitiesFor(abilityActorFromUser(user, user.orgSlug))
        for (const type of ['Job', 'Membership', 'Org', 'WebhookEndpoint'] as const) {
            for (const action of ['create', 'read', 'update', 'delete', 'manage'] as const) {
                expect(ability.can(action, { type, orgId: user.orgSlug }), `${action} ${type}`).toBe(false)
            }
        }
    })

    it('with role restricted, reads what a restricted member reads and writes nothing org-scoped', async () => {
        const { auth } = setup({ tenancy: SINGLE, orgSource: { ...FIXED, role: 'restricted' } })
        const user = await auth.requireUser()
        const ability = defineAbilitiesFor(abilityActorFromUser(user, user.orgSlug))
        expect(ability.can('read', { type: 'Job', orgId: user.orgSlug })).toBe(true)
        expect(ability.can('create', { type: 'Job', orgId: user.orgSlug })).toBe(false)
        expect(ability.can('create', { type: 'Membership', orgId: user.orgSlug })).toBe(false)
    })

    it('judges a credential as a session, and says how to reach the person: nothing elsewhere', async () => {
        const { auth, base } = setup(settings, null, { user_a: undefined })
        expect(await auth.getMember('depot', 'user_a')).toEqual({
            role: 'none',
            restricted: true,
            name: 'Name user_a',
            email: 'user_a@example.test',
            emailVerified: true,
        })
        expect(await auth.getMember('annex', 'user_a')).toBeNull()
        expect(await auth.getMember('depot', 'user_gone')).toBeNull()
        expect(base.getMember).not.toHaveBeenCalled()
    })

    it("carries the provider's word on the primary address, verified or not, to the user and to a credential", async () => {
        const unverified = setup(settings, { ...NOBODY_SPECIAL, emailVerified: false }, { user_a: undefined })
        expect(await unverified.auth.getCurrentUser()).toMatchObject({ emailVerified: false })
        vi.mocked(unverified.source.account).mockResolvedValueOnce({
            tenantClaim: undefined,
            name: 'A',
            email: 'a@example.test',
            emailVerified: false,
        })
        expect(await unverified.auth.getMember('depot', 'user_a')).toMatchObject({ emailVerified: false })
        const verified = setup(settings)
        expect(await verified.auth.getCurrentUser()).toMatchObject({ emailVerified: true })
    })

    it("carries the provider's second-factor state, left out when it says nothing", async () => {
        const state = secondFactorState({ authenticator: true, phone: false, backupCodes: true })
        const enrolled = setup(settings, { ...NOBODY_SPECIAL, secondFactor: state })
        expect(await enrolled.auth.getCurrentUser()).toMatchObject({ secondFactor: state })
        const silent = setup(settings)
        expect(await silent.auth.getCurrentUser()).not.toHaveProperty('secondFactor')
    })

    it('lists no members and invites no one: membership is implicit', async () => {
        const { auth, base } = setup(settings)
        expect(await auth.listMembers('depot')).toEqual([])
        await expect(auth.createInvite(INVITE)).rejects.toBeInstanceOf(ForbiddenError)
        expect(base.listMembers).not.toHaveBeenCalled()
    })

    it('knows one org, the home org, named by its org row, and refuses any other', async () => {
        const orgName = vi.fn(async (tenant: string, org: string) =>
            tenant === 'harbor' && org === 'depot' ? 'Harbor Depot' : null,
        )
        const { auth } = setup(settings, NOBODY_SPECIAL, {}, orgName)
        expect(await auth.listMyOrgs()).toEqual([{ slug: 'depot', name: 'Harbor Depot', role: 'none' }])
        expect(orgName).toHaveBeenCalledWith('harbor', 'depot')
        await expect(auth.setActiveOrg('depot')).resolves.toBeUndefined()
        await expect(auth.setActiveOrg('annex')).rejects.toBeInstanceOf(ForbiddenError)
    })

    it('names the home org by its slug when the lookup fails: a display name never takes the page down', async () => {
        const failing = async () => Promise.reject(new Error('pool exhausted'))
        expect(await setup(settings, NOBODY_SPECIAL, {}, failing).auth.listMyOrgs()).toEqual([
            { slug: 'depot', name: 'depot', role: 'none' },
        ])
    })

    it('names the home org by its slug when its row is missing, or no lookup is given', async () => {
        expect(await setup(settings, NOBODY_SPECIAL, {}, async () => null).auth.listMyOrgs()).toEqual([
            { slug: 'depot', name: 'depot', role: 'none' },
        ])
        expect(await setup(settings).auth.listMyOrgs()).toEqual([{ slug: 'depot', name: 'depot', role: 'none' }])
    })

    it('leaves signing in and out, and the profile write, to the adapter, and reads the user again after it', async () => {
        const { auth, base } = setup(settings)
        vi.mocked(base.updateProfile).mockResolvedValueOnce({} as never)
        expect(auth.signInPath('/x')).toBe('/signin')
        await auth.signOut()
        expect(base.signOut).toHaveBeenCalledTimes(1)
        expect((await auth.updateProfile({ name: 'New' })).role).toBe('none')
    })

    it('signed out is signed out', async () => {
        const { auth } = setup(settings, null)
        expect(await auth.getCurrentUser()).toBeNull()
        expect(await auth.listMyOrgs()).toEqual([])
    })

    it('refuses to be built when it would hand everyone the staff org with standing', () => {
        expect(() =>
            setup({ tenancy: SINGLE, orgSource: { kind: 'fixed', homeOrgSlug: STAFF_ORG, role: 'restricted' } }),
        ).toThrow(/would wield manage-all/)
        const { auth } = setup({ tenancy: SINGLE, orgSource: { kind: 'fixed', homeOrgSlug: STAFF_ORG, role: 'none' } })
        expect(auth).toBeDefined()
    })

    it('with role none in the staff org, never wields manage-all', async () => {
        const { auth } = setup({ tenancy: SINGLE, orgSource: { kind: 'fixed', homeOrgSlug: STAFF_ORG, role: 'none' } })
        const user = await auth.requireUser()
        expect(abilityActorFromUser(user, user.orgSlug).manageAll).toBe(false)
    })
})

describe('a fixed org source keeps the tenant guard', () => {
    const settings = { tenancy: SINGLE, orgSource: FIXED }

    it('refuses to be built with a multi tenancy', () => {
        expect(() => setup({ tenancy: MULTI, orgSource: FIXED })).toThrow(/needs a single tenancy/)
    })

    it('still refuses another tenant, in session and as a credential', async () => {
        const { auth } = setup(settings, { ...NOBODY_SPECIAL, tenantClaim: 'lakeside' }, { user_b: 'lakeside' })
        expect(await auth.getCurrentUser()).toBeNull()
        expect(await auth.getMember('depot', 'user_b')).toBeNull()
    })
})

describe.each([
    ['a multi tenancy', MULTI],
    ['a single tenancy', SINGLE],
] as const)(
    'a required second factor under %s, over the provider organizations (safeinsights/sssb#421)',
    (_, tenancy) => {
        const HARBOR_PERSON = { ...NOBODY_SPECIAL, tenantClaim: 'harbor' }
        const ENROLLED = secondFactorState({ authenticator: true, phone: false, backupCodes: true })
        const ALL = { tenancy, orgSource: PROVIDER, secondFactor: { kind: 'all' } } as const
        const some = (scope: { orgs?: string[]; roles?: AuthUser['role'][]; people?: boolean }) =>
            ({
                tenancy,
                orgSource: PROVIDER,
                secondFactor: {
                    kind: 'some',
                    orgs: scope.orgs ?? [],
                    roles: scope.roles ?? [],
                    people: scope.people ?? false,
                },
            }) as const
        /** The person acting in `orgSlug` with `role`; `passed`, minutes since the session passed a factor they have set up. */
        const actingIn = (orgSlug: string, role: AuthUser['role'], passed?: number): AuthUser => ({
            ...PROVIDER_USER,
            tenantSlug: 'harbor',
            orgSlug,
            providerOrgId: `org_${orgSlug}`,
            role,
            ...(passed === undefined ? {} : { secondFactor: ENROLLED, sessionSecondFactor: { ageMinutes: passed } }),
        })
        /** Their teams, instead of the stand-in's (depot as a member, annex as an admin). */
        const memberships = (base: AuthPort, teams: { slug: string; role: AuthUser['role'] }[]) =>
            vi.mocked(base.listMyOrgs).mockResolvedValue(
                teams.map((team) => ({
                    slug: team.slug,
                    name: team.slug,
                    role: team.role,
                    providerOrgId: `org_${team.slug}`,
                })),
            )

        it('makes a session that has not passed one nobody to the app, and says so only where it must', async () => {
            const { auth, base } = setup(ALL, HARBOR_PERSON)
            expect(await auth.getCurrentUser()).toBeNull()
            await expect(auth.requireUser()).rejects.toBeInstanceOf(SecondFactorRequiredError)
            // A mapper that knows only the signed-out error still answers 401.
            await expect(auth.requireUser()).rejects.toBeInstanceOf(AuthRequiredError)
            expect(await auth.refusal?.()).toEqual({ reason: 'second-factor-required' })
            expect(await auth.listMyOrgs()).toEqual([])
            await expect(auth.requireRole('member')).rejects.toBeInstanceOf(SecondFactorRequiredError)
            await expect(auth.updateProfile({ name: 'X' })).rejects.toBeInstanceOf(SecondFactorRequiredError)
            // Nowhere to switch to: the requirement covers the person in every team of theirs.
            await expect(auth.setActiveOrg('annex')).rejects.toBeInstanceOf(SecondFactorRequiredError)
            expect(await auth.secondFactorCoversPerson?.()).toBe(true)
            expect(base.updateProfile).not.toHaveBeenCalled()
            expect(base.setActiveOrg).not.toHaveBeenCalled()
        })

        it("leaves an invitation's session check to the route that sends it, as a demo preset replays one with none", async () => {
            const { auth, base } = setup(ALL, HARBOR_PERSON)
            if (tenancy.kind === 'single') {
                await expect(auth.createInvite(INVITE)).rejects.toBeInstanceOf(SecondFactorRequiredError)
                expect(base.createInvite).not.toHaveBeenCalled()
            } else {
                await auth.createInvite(INVITE)
                expect(base.getCurrentUser).not.toHaveBeenCalled()
            }
        })

        it('hands the security page the pending person, with nothing that places them', async () => {
            const { auth } = setup(ALL, HARBOR_PERSON)
            const pending = await auth.pendingSecondFactor?.()
            expect(pending).toEqual({
                id: 'user_shared',
                name: 'Someone From Elsewhere',
                email: 'someone@example.test',
                locale: 'en',
            })
            for (const placing of ['role', 'orgSlug', 'tenantSlug', 'restricted', 'providerOrgId']) {
                expect(pending).not.toHaveProperty(placing)
            }
        })

        it('admits a session that passed one, however long ago, and has no pending person or refusal for it', async () => {
            const { auth, base } = setup(ALL, HARBOR_PERSON)
            vi.mocked(base.getCurrentUser).mockResolvedValue(actingIn('depot', 'member', 0))
            expect(await auth.getCurrentUser()).toMatchObject({
                orgSlug: 'depot',
                sessionSecondFactor: { ageMinutes: 0 },
            })
            vi.mocked(base.getCurrentUser).mockResolvedValue(actingIn('depot', 'member', 600))
            expect(await auth.requireUser()).toMatchObject({ orgSlug: 'depot' })
            expect(await auth.pendingSecondFactor?.()).toBeNull()
            expect(await auth.refusal?.()).toBeNull()
            expect(await auth.secondFactorCoversPerson?.()).toBe(true)
        })

        it('never takes what the person has set up for what the session passed, nor the reverse', async () => {
            const { auth, base } = setup(ALL, HARBOR_PERSON)
            vi.mocked(base.getCurrentUser).mockResolvedValue({ ...actingIn('depot', 'member'), secondFactor: ENROLLED })
            expect(await auth.getCurrentUser()).toBeNull()
            expect(await auth.pendingSecondFactor?.()).toMatchObject({ secondFactor: ENROLLED })
            // A session the provider says passed one, for a person with none set up (an emailed new-device code), has not.
            vi.mocked(base.getCurrentUser).mockResolvedValue({
                ...actingIn('depot', 'member'),
                sessionSecondFactor: { ageMinutes: 0 },
            })
            expect(await auth.getCurrentUser()).toBeNull()
        })

        it('leaves credentials, which have no session, to the provider membership and the binding', async () => {
            const { auth } = setup(ALL, null, { user_a: tenancy.kind === 'single' ? undefined : 'harbor' })
            expect(await auth.getMember('depot', 'user_a')).toMatchObject({ role: 'member' })
        })

        it('under some orgs, covers a person in every team once any of their teams is covered', async () => {
            const { auth, base } = setup(some({ orgs: ['depot'] }), HARBOR_PERSON)
            // Acting in annex, a member of depot too: covered, since what they reach is theirs across both.
            vi.mocked(base.getCurrentUser).mockResolvedValue(actingIn('annex', 'admin'))
            expect(await auth.getCurrentUser()).toBeNull()
            await expect(auth.setActiveOrg('annex')).rejects.toBeInstanceOf(SecondFactorRequiredError)
            // A person in no covered team is not.
            memberships(base, [{ slug: 'annex', role: 'admin' }])
            expect(await auth.getCurrentUser()).toMatchObject({ orgSlug: 'annex' })
            expect(await auth.secondFactorCoversPerson?.()).toBe(false)
        })

        it('under some orgs, counts only memberships bound to their rows: a look-alike team covers nobody', async () => {
            const { auth, base } = setup(some({ orgs: ['depot'] }), HARBOR_PERSON)
            vi.mocked(base.listMyOrgs).mockResolvedValue([
                { slug: 'annex', name: 'Annex', role: 'admin', providerOrgId: 'org_annex' },
                // A provider organization holding the covered team's slug, not the one its row is bound to.
                { slug: 'depot', name: 'Depot', role: 'admin', providerOrgId: 'org_impostor' },
            ])
            vi.mocked(base.getCurrentUser).mockResolvedValue(actingIn('annex', 'admin'))
            expect(await auth.getCurrentUser()).toMatchObject({ orgSlug: 'annex' })
        })

        it("reads the person's teams once to switch, however many questions it answers", async () => {
            const { auth, base } = setup(some({ orgs: ['nowhere'] }), HARBOR_PERSON)
            vi.mocked(base.getCurrentUser).mockResolvedValue(actingIn('depot', 'member'))
            await auth.setActiveOrg('annex')
            expect(base.setActiveOrg).toHaveBeenCalledWith('annex')
            expect(base.listMyOrgs).toHaveBeenCalledTimes(1)
        })

        it('under some roles, covers a person who holds the role in any of their teams', async () => {
            const { auth, base } = setup(some({ roles: ['admin'] }), HARBOR_PERSON)
            // Acting in depot as a member, and an admin of annex.
            vi.mocked(base.getCurrentUser).mockResolvedValue(actingIn('depot', 'member'))
            expect(await auth.getCurrentUser()).toBeNull()
            memberships(base, [{ slug: 'depot', role: 'member' }])
            expect(await auth.getCurrentUser()).toMatchObject({ orgSlug: 'depot' })
        })

        it('under some, covers anyone with standing in the operator org, whose manage-all reaches the covered teams', async () => {
            const { auth, base } = setup(some({ orgs: ['annex'] }), HARBOR_PERSON, {}, undefined, [
                ...BOUND_ROWS,
                { id: 'row-staff', tenantId: 'tenant-harbor', slug: STAFF_ORG, providerOrgId: `org_${STAFF_ORG}` },
            ])
            memberships(base, [
                { slug: 'depot', role: 'member' },
                { slug: STAFF_ORG, role: 'member' },
            ])
            vi.mocked(base.getCurrentUser).mockResolvedValue(actingIn('depot', 'member'))
            expect(await auth.getCurrentUser()).toBeNull()
            // With no standing there (none), the operator org grants nothing, and covers nothing.
            memberships(base, [
                { slug: 'depot', role: 'member' },
                { slug: STAFF_ORG, role: 'none' },
            ])
            expect(await auth.getCurrentUser()).toMatchObject({ orgSlug: 'depot' })
        })

        it('under some, requires one when any scope matches', async () => {
            const { auth, base } = setup(some({ orgs: ['nowhere'], roles: ['member'] }), HARBOR_PERSON)
            memberships(base, [{ slug: 'depot', role: 'staff' }])
            vi.mocked(base.getCurrentUser).mockResolvedValue(actingIn('depot', 'staff'))
            expect(await auth.getCurrentUser()).toMatchObject({ role: 'staff' })
            memberships(base, [{ slug: 'depot', role: 'member' }])
            vi.mocked(base.getCurrentUser).mockResolvedValue(actingIn('depot', 'member'))
            expect(await auth.getCurrentUser()).toBeNull()
        })

        it("under some people, asks the app's rule about every placement of the person, and anything but false requires one", async () => {
            const rule = vi.fn(async (person: SecondFactorPerson) => person.orgSlug === 'annex')
            const { auth, base } = setup(some({ people: true }), HARBOR_PERSON, {}, undefined, BOUND_ROWS, rule)
            vi.mocked(base.getCurrentUser).mockResolvedValue(actingIn('depot', 'member'))
            expect(await auth.getCurrentUser()).toBeNull()
            expect(rule).toHaveBeenCalledWith({
                userId: 'user_shared',
                tenantSlug: 'harbor',
                orgSlug: 'depot',
                role: 'member',
            })
            expect(rule).toHaveBeenCalledWith({
                userId: 'user_shared',
                tenantSlug: 'harbor',
                orgSlug: 'annex',
                role: 'admin',
            })
            rule.mockResolvedValue(false)
            expect(await auth.getCurrentUser()).toMatchObject({ orgSlug: 'depot' })
            rule.mockResolvedValue(undefined as unknown as boolean)
            expect(await auth.getCurrentUser()).toBeNull()
            rule.mockRejectedValue(new Error('database down'))
            await expect(auth.getCurrentUser()).rejects.toThrow('database down')
        })

        it("refuses to start with the app's rule named and none exported", () => {
            expect(() => setup(some({ people: true }))).toThrow(/exports no secondFactorRequiredFor/)
        })

        it('reads no session to invite when none is required, as a demo preset replays an invitation with none', async () => {
            const { auth, base, source } = setup({ tenancy, orgSource: PROVIDER })
            await auth.createInvite(INVITE)
            expect(base.createInvite).toHaveBeenCalledWith(
                tenancy.kind === 'multi' ? { ...INVITE, tenant: { tenantSlug: 'harbor' } } : INVITE,
            )
            if (tenancy.kind === 'multi') {
                expect(base.getCurrentUser).not.toHaveBeenCalled()
                expect(source.current).not.toHaveBeenCalled()
            }
        })

        it('asks nothing when none is required: off is the adapter as before', async () => {
            const { auth, base } = setup({ tenancy, orgSource: PROVIDER }, HARBOR_PERSON)
            vi.mocked(base.getCurrentUser).mockResolvedValue(actingIn('depot', 'member'))
            expect(await auth.getCurrentUser()).toMatchObject({ orgSlug: 'depot' })
            expect(await auth.pendingSecondFactor?.()).toBeNull()
            expect(await auth.secondFactorCoversPerson?.()).toBe(false)
            expect(base.listMyOrgs).not.toHaveBeenCalled()
        })
    },
)

describe('a required second factor under a fixed org source', () => {
    const FIXED_ALL = { tenancy: SINGLE, orgSource: FIXED, secondFactor: { kind: 'all' } } as const
    const ENROLLED = secondFactorState({ authenticator: true, phone: false, backupCodes: false })

    it('places nobody whose session has not passed one, and lets them switch nowhere', async () => {
        const { auth } = setup(FIXED_ALL)
        expect(await auth.getCurrentUser()).toBeNull()
        await expect(auth.requireUser()).rejects.toBeInstanceOf(SecondFactorRequiredError)
        await expect(auth.setActiveOrg('depot')).rejects.toBeInstanceOf(SecondFactorRequiredError)
        expect(await auth.pendingSecondFactor?.()).toMatchObject({ id: 'user_shared' })
    })

    it("carries the identity's session second factor into the home org", async () => {
        const { auth } = setup(FIXED_ALL, {
            ...NOBODY_SPECIAL,
            secondFactor: ENROLLED,
            sessionSecondFactor: { ageMinutes: 2 },
        })
        expect(await auth.getCurrentUser()).toMatchObject({ orgSlug: 'depot', sessionSecondFactor: { ageMinutes: 2 } })
    })

    it("asks the app's rule about the home org and its role", async () => {
        const rule = vi.fn(async () => true)
        const settings = {
            tenancy: SINGLE,
            orgSource: FIXED,
            secondFactor: { kind: 'some', orgs: [], roles: [], people: true },
        } as const
        const { auth, base } = setup(settings, NOBODY_SPECIAL, {}, undefined, BOUND_ROWS, rule)
        expect(await auth.getCurrentUser()).toBeNull()
        expect(rule).toHaveBeenCalledWith({
            userId: 'user_shared',
            tenantSlug: 'harbor',
            orgSlug: 'depot',
            role: 'none',
        })
        expect(base.listMyOrgs).not.toHaveBeenCalled()
    })
})

describe('team management (safeinsights/sssb#123)', () => {
    const HARBOR_PERSON = { ...NOBODY_SPECIAL, tenantClaim: 'harbor' }
    const settings = { tenancy: MULTI, orgSource: PROVIDER } as const
    const ROLE_CHANGE = { orgSlug: 'depot', userId: 'user_target', role: 'member', actorUserId: 'user_actor' } as const
    const REMOVAL = { orgSlug: 'depot', userId: 'user_target', actorUserId: 'user_actor' } as const
    const REVOCATION = { orgSlug: 'depot', inviteId: 'inv_1' } as const
    const row = (id: string, role: string, status = 'active') => ({
        id,
        name: id,
        email: `${id}@example.test`,
        role,
        status,
    })
    const notCalled = (base: AuthPort) => {
        expect(base.updateMemberRole).not.toHaveBeenCalled()
        expect(base.removeMember).not.toHaveBeenCalled()
        expect(base.revokeInvite).not.toHaveBeenCalled()
        expect(base.updateOrgName).not.toHaveBeenCalled()
    }

    // The stand-in base port of `setup` has no team methods: add them, and the member list the last-admin guard reads.
    function teamSetup(
        members: ReturnType<typeof row>[],
        config: Parameters<typeof setup> = [settings, HARBOR_PERSON],
    ) {
        const made = setup(...config)
        const base = made.base as unknown as Record<string, unknown>
        base['updateMemberRole'] = vi.fn(async () => ({ id: 'user_target', status: 'active' }))
        base['removeMember'] = vi.fn(async () => true)
        base['revokeInvite'] = vi.fn(async () => ({ id: 'inv_1', status: 'invited' }))
        base['updateOrgName'] = vi.fn(async () => {})
        vi.mocked(made.base.listMembers).mockResolvedValue(members as never)
        // Each active member has standing as the list says, unless a case takes it away (a banned account).
        vi.mocked(made.base.getMember).mockImplementation(async (orgSlug, userId) => {
            const member = members.find((m) => m.status === 'active' && m.id === userId)
            return member ? { role: member.role as Role, restricted: false, providerOrgId: `org_${orgSlug}` } : null
        })
        return made
    }

    describe('under a fixed org source', () => {
        it('refuses a role change, a removal and a revocation, and renames nothing at the provider', async () => {
            const { auth, base } = teamSetup([], [{ tenancy: SINGLE, orgSource: FIXED }])
            await expect(auth.updateMemberRole(ROLE_CHANGE)).rejects.toBeInstanceOf(ForbiddenError)
            await expect(auth.removeMember(REMOVAL)).rejects.toBeInstanceOf(ForbiddenError)
            await expect(auth.revokeInvite(REVOCATION)).rejects.toBeInstanceOf(ForbiddenError)
            await expect(auth.updateOrgName('depot', 'Renamed')).resolves.toBeUndefined()
            notCalled(base)
        })
    })

    describe('for an org not bound to its provider organization', () => {
        const unbound = BOUND_ROWS.filter((r) => r.slug !== 'depot')
        const otherProvider: OrgBinding[] = [{ ...BOUND_ROWS[0]!, providerOrgId: 'org_someone_else' }]

        it.each([
            ['no row', () => teamSetup([], [settings, HARBOR_PERSON, {}, undefined, unbound])],
            [
                'a row bound to another provider org',
                () => teamSetup([], [settings, HARBOR_PERSON, {}, undefined, otherProvider]),
            ],
        ])('refuses all four for %s, and the base is not called', async (_label, make) => {
            const { auth, base } = make()
            await expect(auth.updateMemberRole(ROLE_CHANGE)).rejects.toBeInstanceOf(ForbiddenError)
            await expect(auth.removeMember(REMOVAL)).rejects.toBeInstanceOf(ForbiddenError)
            await expect(auth.revokeInvite(REVOCATION)).rejects.toBeInstanceOf(ForbiddenError)
            await expect(auth.updateOrgName('depot', 'Renamed')).rejects.toBeInstanceOf(ForbiddenError)
            notCalled(base)
        })
    })

    describe('a bound org', () => {
        it('passes a revocation and a rename to the base', async () => {
            const { auth, base } = teamSetup([])
            await auth.revokeInvite(REVOCATION)
            await auth.updateOrgName('depot', 'Renamed')
            expect(base.revokeInvite).toHaveBeenCalledWith(REVOCATION)
            expect(base.updateOrgName).toHaveBeenCalledWith('depot', 'Renamed')
        })

        it('refuses a person changing or removing themselves before the base is called', async () => {
            const { auth, base } = teamSetup([row('user_target', 'member')])
            await expect(auth.updateMemberRole({ ...ROLE_CHANGE, actorUserId: 'user_target' })).rejects.toBeInstanceOf(
                ForbiddenError,
            )
            await expect(auth.removeMember({ ...REMOVAL, actorUserId: 'user_target' })).rejects.toBeInstanceOf(
                ForbiddenError,
            )
            notCalled(base)
            expect(base.listMembers).not.toHaveBeenCalled()
        })

        it.each(['none', 'overlord'])('refuses the role %s', async (role) => {
            const { auth, base } = teamSetup([row('user_target', 'member')])
            const bad = { ...ROLE_CHANGE, role } as unknown as typeof ROLE_CHANGE
            await expect(auth.updateMemberRole(bad)).rejects.toBeInstanceOf(ForbiddenError)
            notCalled(base)
        })

        describe('the last active admin', () => {
            const onlyAdmin = () => [row('user_target', 'admin'), row('user_peer', 'member')]

            it('cannot be demoted or removed', async () => {
                const { auth, base } = teamSetup(onlyAdmin())
                await expect(auth.updateMemberRole(ROLE_CHANGE)).rejects.toBeInstanceOf(LastAdminError)
                await expect(auth.updateMemberRole({ ...ROLE_CHANGE, role: 'staff' })).rejects.toBeInstanceOf(
                    LastAdminError,
                )
                await expect(auth.removeMember(REMOVAL)).rejects.toBeInstanceOf(LastAdminError)
                expect(base.updateMemberRole).not.toHaveBeenCalled()
                expect(base.removeMember).not.toHaveBeenCalled()
            })

            it('may be demoted or removed while another active admin remains', async () => {
                const { auth, base } = teamSetup([row('user_target', 'admin'), row('user_other', 'admin')])
                await auth.updateMemberRole(ROLE_CHANGE)
                expect(await auth.removeMember(REMOVAL)).toBe(true)
                expect(base.updateMemberRole).toHaveBeenCalledWith(ROLE_CHANGE)
                expect(base.removeMember).toHaveBeenCalledWith(REMOVAL)
            })

            it('is not helped by an admin with no standing (a banned account): they could never act', async () => {
                const { auth, base } = teamSetup([row('user_target', 'admin'), row('user_banned', 'admin')])
                vi.mocked(base.getMember).mockResolvedValue(null)
                await expect(auth.updateMemberRole(ROLE_CHANGE)).rejects.toBeInstanceOf(LastAdminError)
                await expect(auth.removeMember(REMOVAL)).rejects.toBeInstanceOf(LastAdminError)
                expect(base.updateMemberRole).not.toHaveBeenCalled()
                expect(base.removeMember).not.toHaveBeenCalled()
            })

            it('is not helped by an invited admin: an invitation is no admin yet', async () => {
                const { auth, base } = teamSetup([row('user_target', 'admin'), row('inv_9', 'admin', 'invited')])
                await expect(auth.updateMemberRole(ROLE_CHANGE)).rejects.toBeInstanceOf(LastAdminError)
                await expect(auth.removeMember(REMOVAL)).rejects.toBeInstanceOf(LastAdminError)
                expect(base.updateMemberRole).not.toHaveBeenCalled()
                expect(base.removeMember).not.toHaveBeenCalled()
            })

            it('is not refused when the change gives them the admin role again', async () => {
                const { auth, base } = teamSetup(onlyAdmin())
                await auth.updateMemberRole({ ...ROLE_CHANGE, role: 'admin' })
                expect(base.updateMemberRole).toHaveBeenCalledOnce()
            })
        })

        it('refuses a change decided against a role the member no longer holds (a promotion meanwhile)', async () => {
            const { auth, base } = teamSetup([row('user_target', 'admin'), row('user_peer', 'admin')])
            await expect(
                auth.updateMemberRole({ ...ROLE_CHANGE, role: 'guest', expectedRole: 'member' }),
            ).rejects.toBeInstanceOf(PreconditionFailedError)
            await expect(auth.removeMember({ ...REMOVAL, expectedRole: 'member' })).rejects.toBeInstanceOf(
                PreconditionFailedError,
            )
            notCalled(base)
            await auth.removeMember({ ...REMOVAL, expectedRole: 'admin' })
            expect(base.removeMember).toHaveBeenCalledOnce()
        })

        it('offers no invitation to the role none', async () => {
            const { auth, base } = teamSetup([])
            await expect(
                auth.createInvite({
                    email: 'x@example.test',
                    role: 'none',
                    orgSlug: 'depot',
                    acceptPageUrl: 'https://a.test/en/accept-invite',
                }),
            ).rejects.toBeInstanceOf(ForbiddenError)
            expect(base.createInvite).not.toHaveBeenCalled()
        })

        it('demotes a non-admin freely, whoever the admins are', async () => {
            const { auth, base } = teamSetup([row('user_target', 'member'), row('user_peer', 'admin')])
            await auth.updateMemberRole({ ...ROLE_CHANGE, role: 'staff' })
            expect(base.updateMemberRole).toHaveBeenCalledOnce()
            // Even a team whose only admin is not the target: the target was never one.
            const lone = teamSetup([row('user_target', 'member')])
            await lone.auth.updateMemberRole({ ...ROLE_CHANGE, role: 'staff' })
            expect(lone.base.updateMemberRole).toHaveBeenCalledOnce()
        })
    })
})

describe('the people directory (safeinsights/sssb#474) and the sign-in rows (#959): only a resolved session, from getCurrentUser and requireUser', () => {
    const HARBOR_PERSON = { ...NOBODY_SPECIAL, tenantClaim: 'harbor' }
    /** The directory's `seen`, and the sign-in recorder's, which must be handed exactly the same sessions. */
    const signedIn = vi.fn<(session: SeenSession) => Promise<void>>(async () => {})
    /** The directory's `seen` of the test that ran, whose calls the recorder's must equal. */
    let directory: { mock: { calls: unknown[] } } | null = null
    beforeEach(() => {
        signedIn.mockClear()
        directory = null
    })
    afterEach(() => expect(signedIn.mock.calls).toEqual(directory?.mock.calls ?? []))
    const sightings = () => {
        const seen = vi.fn<(session: SeenSession) => Promise<void>>(async () => {})
        directory = seen
        return { seen, people: { seen } }
    }
    const run = (
        settings: Parameters<typeof setup>[0],
        identity: ProviderIdentity | null,
        people: Pick<PeopleDirectoryStrategy, 'seen'>,
        table: OrgBinding[] = BOUND_ROWS,
    ) => setup(settings, identity, {}, undefined, table, undefined, people, { seen: signedIn })

    it('hands over the session and the bound row it acts in, under the provider’s organizations', async () => {
        const { seen, people } = sightings()
        const { auth } = run({ tenancy: MULTI, orgSource: PROVIDER }, HARBOR_PERSON, people)
        await auth.getCurrentUser()
        await auth.requireUser()
        await auth.requireRole('member')
        expect(seen).toHaveBeenCalledTimes(3)
        expect(seen.mock.calls[0]![0]).toEqual({
            user: { ...PROVIDER_USER, tenantSlug: 'harbor' },
            org: { tenantId: 'tenant-harbor', orgId: 'row-depot', providerOrgId: 'org_depot' },
        })
    })

    it('hands over the home org with no row under a fixed org source', async () => {
        const { seen, people } = sightings()
        const { auth } = run({ tenancy: SINGLE, orgSource: FIXED }, NOBODY_SPECIAL, people)
        await auth.getCurrentUser()
        expect(seen).toHaveBeenCalledTimes(1)
        expect(seen.mock.calls[0]![0]).toMatchObject({ user: { orgSlug: 'depot', role: 'none' }, org: null })
    })

    it('never from the other methods, and never for a credential', async () => {
        const { seen, people } = sightings()
        const { auth } = run({ tenancy: MULTI, orgSource: PROVIDER }, HARBOR_PERSON, people)
        await auth.listMyOrgs()
        await auth.setActiveOrg('depot')
        await auth.refusal?.()
        await auth.secondFactorCoversPerson?.()
        await auth.pendingSecondFactor?.()
        await auth.getMember('depot', 'user_other')
        await auth.listMembers('depot')
        expect(seen).not.toHaveBeenCalled()
    })

    it('never a session still owing the second factor the deployment requires', async () => {
        const { seen, people } = sightings()
        // With a session id, which the sign-in recorder would write a row for were it handed the session.
        const { auth } = run(
            { tenancy: MULTI, orgSource: PROVIDER, secondFactor: { kind: 'all' } },
            { ...HARBOR_PERSON, session: { id: 'sess_fixture_pending' } },
            people,
        )
        expect(await auth.getCurrentUser()).toBe(null)
        await expect(auth.requireUser()).rejects.toBeInstanceOf(SecondFactorRequiredError)
        expect(await auth.pendingSecondFactor?.()).not.toBe(null)
        expect(seen).not.toHaveBeenCalled()
        expect(signedIn).not.toHaveBeenCalled()
    })

    it('never a refused person, nor one in no org, nor one whose org is not bound', async () => {
        const { seen, people } = sightings()
        // Another tenant's claim under a single tenancy: refused.
        const other = run(
            { tenancy: SINGLE, orgSource: PROVIDER },
            { ...NOBODY_SPECIAL, tenantClaim: 'lakeside', session: { id: 'sess_fixture_refused' } },
            people,
        )
        expect(await other.auth.getCurrentUser()).toBe(null)
        // A look-alike provider organization holding the slug of a row bound to another: placed in no org.
        const unbound = BOUND_ROWS.map((row) => (row.slug === 'depot' ? { ...row, providerOrgId: 'org_other' } : row))
        const lookAlike = run(
            { tenancy: MULTI, orgSource: PROVIDER },
            { ...HARBOR_PERSON, session: { id: 'sess_fixture_unbound' } },
            people,
            unbound,
        )
        expect(await lookAlike.auth.getCurrentUser()).toMatchObject({ orgSlug: '', role: 'none' })
        expect(seen).not.toHaveBeenCalled()
        expect(signedIn).not.toHaveBeenCalled()
    })

    it('answers as ever when the directory fails', async () => {
        const seen = vi.fn(async () => {
            throw new Error('the directory broke')
        })
        directory = seen
        const { auth } = run({ tenancy: MULTI, orgSource: PROVIDER }, HARBOR_PERSON, { seen })
        expect(await auth.getCurrentUser()).toMatchObject({ id: 'user_shared', orgSlug: 'depot' })
        await expect(auth.requireUser()).resolves.toMatchObject({ id: 'user_shared' })
    })

    it('answers as ever when the sign-in recorder fails', async () => {
        const { people } = sightings()
        const broken = vi.fn(async () => {
            throw new Error('the trail broke')
        })
        const { auth } = setup(
            { tenancy: MULTI, orgSource: PROVIDER },
            HARBOR_PERSON,
            {},
            undefined,
            BOUND_ROWS,
            undefined,
            people,
            { seen: broken },
        )
        expect(await auth.getCurrentUser()).toMatchObject({ id: 'user_shared', orgSlug: 'depot' })
        await expect(auth.requireUser()).resolves.toMatchObject({ id: 'user_shared' })
        expect(broken).toHaveBeenCalledTimes(2)
        directory = null
    })

    it('carries the provider identity’s session to the user under a fixed org source', async () => {
        const { seen, people } = sightings()
        const session = { id: 'sess_fixture', startedAt: '2026-12-18T09:00:00.000Z' }
        const { auth } = run({ tenancy: SINGLE, orgSource: FIXED }, { ...NOBODY_SPECIAL, session }, people)
        expect(await auth.getCurrentUser()).toMatchObject({ session })
        expect(seen.mock.calls[0]![0].user.session).toEqual(session)
    })
})

describe("a multi tenancy's invitee with no tenant claim (safeinsights/sssb#1064)", () => {
    /** The stand-in provider, with the teams an invitation put the account in, and a claim writer. */
    function invitee(teams: InvitedTeam[], settings: { tenancy: typeof MULTI | typeof SINGLE } = { tenancy: MULTI }) {
        const run = setup({ ...settings, orgSource: PROVIDER })
        const invitedTenants = vi.fn(async () => teams)
        const writeTenantClaim = vi.fn(async () => {})
        Object.assign(run.source, { invitedTenants, writeTenantClaim })
        return { ...run, invitedTenants, writeTenantClaim }
    }
    const DEPOT: InvitedTeam = { orgSlug: 'depot', providerOrgId: 'org_depot', tenantSlug: 'harbor' }

    it("writes the tenant of a team of this deployment's, bound to the membership's organization, and places them", async () => {
        const { auth, writeTenantClaim } = invitee([DEPOT])
        expect(await auth.getCurrentUser()).toMatchObject({ tenantSlug: 'harbor', orgSlug: 'depot', role: 'member' })
        expect(writeTenantClaim).toHaveBeenCalledExactlyOnceWith('user_shared', 'harbor')
    })

    it.each([
        ['an organization the row is not bound to', { ...DEPOT, providerOrgId: 'org_elsewhere' }],
        ['a tenant with no such team', { ...DEPOT, tenantSlug: 'lakeside' }],
        ['a tenant this deployment does not have', { ...DEPOT, tenantSlug: 'another-product' }],
    ])("writes nothing for %s: another deployment's invitation is not this one's to grant", async (_, team) => {
        const { auth, writeTenantClaim, rows } = invitee([team])
        expect(await auth.getCurrentUser()).toMatchObject({ tenantSlug: '', orgSlug: '', role: 'none' })
        expect(writeTenantClaim).not.toHaveBeenCalled()
        // Not a refused binding of a person's session: nothing for the audit trail.
        expect(rows.refused).not.toHaveBeenCalled()
    })

    it('writes nothing when the teams name several tenants, and logs it once', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        const { auth, writeTenantClaim } = invitee([
            DEPOT,
            { orgSlug: 'wharf', providerOrgId: 'org_wharf', tenantSlug: 'lakeside' },
        ])
        expect(await auth.getCurrentUser()).toMatchObject({ tenantSlug: '', orgSlug: '' })
        await auth.getCurrentUser()
        expect(writeTenantClaim).not.toHaveBeenCalled()
        expect(error).toHaveBeenCalledOnce()
        expect(error.mock.calls[0]![0]).toMatch(/teams of 2 tenants/)
        error.mockRestore()
    })

    it('does not ask again for a minute about an account with no tenant to write, and asks after it', async () => {
        vi.useFakeTimers({ now: Date.UTC(2026, 11, 19), toFake: ['Date'] })
        try {
            const { auth, invitedTenants } = invitee([{ ...DEPOT, providerOrgId: 'org_elsewhere' }])
            await auth.getCurrentUser()
            await auth.getCurrentUser()
            expect(invitedTenants).toHaveBeenCalledOnce()
            vi.setSystemTime(Date.UTC(2026, 11, 19) + 61_000)
            await auth.getCurrentUser()
            expect(invitedTenants).toHaveBeenCalledTimes(2)
        } finally {
            vi.useRealTimers()
        }
    })

    it('leaves them in no team when the write fails, and tries again on the next request', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        const { auth, writeTenantClaim } = invitee([DEPOT])
        writeTenantClaim.mockRejectedValueOnce(new Error('Clerk is down'))
        expect(await auth.getCurrentUser()).toMatchObject({ tenantSlug: '', orgSlug: '' })
        expect(await auth.getCurrentUser()).toMatchObject({ tenantSlug: 'harbor', orgSlug: 'depot' })
        expect(writeTenantClaim).toHaveBeenCalledTimes(2)
        error.mockRestore()
    })

    it('never asks for a person who holds a claim, nor under a single tenancy', async () => {
        const held = setup({ tenancy: MULTI, orgSource: PROVIDER }, { ...NOBODY_SPECIAL, tenantClaim: 'harbor' })
        const invitedTenants = vi.fn(async () => [DEPOT])
        Object.assign(held.source, { invitedTenants, writeTenantClaim: vi.fn() })
        await held.auth.getCurrentUser()
        const single = invitee([DEPOT], { tenancy: SINGLE })
        await single.auth.getCurrentUser()
        expect(invitedTenants).not.toHaveBeenCalled()
        expect(single.invitedTenants).not.toHaveBeenCalled()
    })

    it('tells the adapter no tenant to carry on an invitation under a single tenancy, whose tenant is configured', async () => {
        const { auth, base } = setup(
            { tenancy: SINGLE, orgSource: PROVIDER },
            { ...NOBODY_SPECIAL, tenantClaim: 'harbor' },
        )
        await auth.createInvite({ ...INVITE, tenant: { tenantSlug: 'harbor' } })
        expect(base.createInvite).toHaveBeenCalledWith(INVITE)
    })
})
