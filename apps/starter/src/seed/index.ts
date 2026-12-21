import type { SeedAgreement, SeedJobSchedule, SeedOrg, SeedPerson, SeedTenant } from '@sssb/kit/seed/contracts'

/**
 * This app's seed world — two tenants, three teams, four people.
 *
 * WHY IT LIVES INSIDE THE APP (and not in a `packages/*-seed` workspace like SSSB's reference
 * app's `@app/seed`): the seed IS app content. The framework never imports it directly — it reads
 * `@sssb/app-config/seed`, which re-exports this file — so its location is entirely the app's choice, and
 * an app-local module is one fewer workspace package to keep. It also
 * proves `@sssb/kit/seed/contracts` is a real published surface rather than a private arrangement with one
 * package: this world fills the same contracts with no `@app/seed` anywhere in sight.
 *
 * Deliberately smaller than SSSB's reference app's: two tenants (the minimum that makes tenant isolation
 * observable), a customer team in each, an operator team in the first, and the roles the framework's own screens need to
 * stay interesting — an admin who can invite and a plain member in one tenant's team, an admin in the other, and an
 * operator. `preAcceptedByAllInTenant` is unused because this app seeds no agreements.
 *
 * This content came with the generated app, and every sign-in picker lists all of it. Replace it with
 * your own world rather than adding yours beside it (SSSB's adoption guide says what else the generated
 * app still shows). The tests name these people only through `tests/people.ts`, which `src/seed/people.test.ts` holds to
 * this file. The page frame names a tenant by its entry in `tenants` below (`findTenant`) and shows the slug of any
 * other.
 */

export type {
    PersonRole,
    SeedAgreement,
    SeedAgreementGating,
    SeedAgreementKind,
    SeedJobSchedule,
    SeedMembership,
    SeedOrg,
    SeedPerson,
    SeedScheduleSpec,
    SeedTenant,
} from '@sssb/kit/seed/contracts'

export const tenants: SeedTenant[] = [
    { slug: 'northwind', name: 'Northwind', themePrimaryColor: 'teal', themeRadius: 'sm' },
    { slug: 'westgate', name: 'Westgate', themePrimaryColor: 'grape', themeRadius: 'xl' },
]

/**
 * A customer team in each tenant, and one operator team, `platform`, apart from them (`staffOrgSlug` in
 * ../app-config/abilities.ts names it: the two slugs must agree, and this is the whole of that agreement). A member of
 * the operator team with standing may manage everything in its tenant, past every per-subject rule, so it is never a
 * customer's team; a customer placed in it would be an operator, and no rule's denial could be seen from there. Its
 * powers stop at its tenant: here `platform` is Northwind's, and nobody in it acts in Westgate.
 */
export const organizations: SeedOrg[] = [
    { slug: 'ops', name: 'Operations', tenantSlug: 'northwind' },
    { slug: 'platform', name: 'Platform', tenantSlug: 'northwind' },
    { slug: 'field', name: 'Field Team', tenantSlug: 'westgate' },
]

export const people: SeedPerson[] = [
    {
        id: 'person-owner',
        name: 'Nadia Owner',
        email: 'nadia.owner@example.test',
        locale: 'en',
        tenantSlug: 'northwind',
        memberships: [{ orgSlug: 'ops', role: 'admin' }],
        restricted: false,
    },
    {
        id: 'person-teammate',
        name: 'Tomás Compañero',
        email: 'tomas.companero@example.test',
        locale: 'es',
        tenantSlug: 'northwind',
        memberships: [{ orgSlug: 'ops', role: 'member' }],
        restricted: false,
    },
    {
        // The one operator: a member of `platform` alone, so acting there they may manage all of Northwind's data.
        id: 'person-operator',
        name: 'Priya Operator',
        email: 'priya.operator@example.test',
        locale: 'en',
        tenantSlug: 'northwind',
        memberships: [{ orgSlug: 'platform', role: 'admin' }],
        restricted: false,
    },
    {
        // The other tenant, and the star of the tenancy e2e: whatever Nadia writes, Wes cannot see.
        id: 'person-other-tenant',
        name: 'Wes Westgate',
        email: 'wes.westgate@example.test',
        locale: 'en',
        tenantSlug: 'westgate',
        memberships: [{ orgSlug: 'field', role: 'admin' }],
        restricted: false,
    },
]

/** No agreements: the access-gate capability is registered-but-empty, like most of this app's seam. */
export const agreements: SeedAgreement[] = []

/** No recurring work: this app registers no job kinds, so nothing is scheduled. */
export const jobSchedules: SeedJobSchedule[] = []

export function findTenant(slug: string): SeedTenant | undefined {
    return tenants.find((t) => t.slug === slug)
}

export function findOrg(slug: string): SeedOrg | undefined {
    return organizations.find((o) => o.slug === slug)
}
