import { findTenant, people, type PersonRole, type SeedPerson } from '../src/seed'

/**
 * The one place the tests name the seed world's people and tenants, by the role a test needs of them. When you replace
 * the seed (`src/seed/index.ts`), edit the three ids below to name your people: each one's other fields are read from
 * the seed, and `src/seed/people.test.ts` fails, naming the entry, when an id, tenant, team or role does not match.
 * A spec names a person only through `seedPeople`, never by a literal id, name or address. Specs load the seed through
 * this file, so the seed may import `@sssb/kit` only as types (`import type`): a value import would put the kit in every
 * spec, which `sssb check-e2e` refuses.
 */

export interface SeedPersonRole {
    readonly id: string
    readonly name: string
    readonly email: string
    readonly tenantSlug: string
    readonly tenantName: string
    /** The team the person acts in first: the one their first membership names. */
    readonly orgSlug: string
}

/** What a test needs of a role: the seed's person with this id must hold `role` in a team of its own tenant. */
interface RoleSpec {
    readonly id: string
    readonly role: PersonRole
}

/**
 * Edit these ids, and the roles beside them, when you replace the seed. Each role's description is what the tests need
 * of the person, so choose a person of yours that fits it.
 */
export const roleSpecs = {
    /**
     * An admin of a team who can invite and manage it, with no second factor set up, and who owns no data another test
     * erases. In the generated seed: the admin of a customer team, not of the operator team.
     */
    teamAdmin: { id: 'person-owner', role: 'admin' },
    /** A plain member of the same team as `teamAdmin`, with no second factor set up and no admin powers. */
    member: { id: 'person-teammate', role: 'member' },
    /**
     * An admin in a different tenant from `teamAdmin`, who must not see that tenant's data, whose tenant has its own
     * theme, and who may ask for a copy of their data and be erased (the erasure is cancelled, so nobody is).
     */
    otherTenantAdmin: { id: 'person-other-tenant', role: 'admin' },
} as const satisfies Record<string, RoleSpec>

function describe(role: string, person: SeedPerson): SeedPersonRole {
    const orgSlug = person.memberships[0]?.orgSlug
    const tenant = findTenant(person.tenantSlug)
    if (!orgSlug || !tenant || !person.email) {
        throw new Error(
            `tests/people.ts: the seed's person ${person.id} (${role}) lacks a team, a tenant or an address`,
        )
    }
    return {
        id: person.id,
        name: person.name,
        email: person.email,
        tenantSlug: person.tenantSlug,
        tenantName: tenant.name,
        orgSlug,
    }
}

function read(role: keyof typeof roleSpecs): SeedPersonRole {
    const person = people.find((p) => p.id === roleSpecs[role].id)
    if (!person) {
        throw new Error(`tests/people.ts: the seed has no person ${roleSpecs[role].id}, the ${role} the tests need`)
    }
    return describe(role, person)
}

export const seedPeople: { readonly [role in keyof typeof roleSpecs]: SeedPersonRole } = {
    teamAdmin: read('teamAdmin'),
    member: read('member'),
    otherTenantAdmin: read('otherTenantAdmin'),
}
