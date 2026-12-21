import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, test } from 'vitest'
import { findOrg, findTenant, people, tenants } from '@/seed'
import { staffOrgSlug } from '@/app-config/abilities'
import { roleSpecs, seedPeople } from '../../tests/people'

/**
 * Holds the tests to the seed at unit speed, so replacing the seed (`src/seed/index.ts`) fails here, naming the file,
 * and not after a long e2e run: every role `tests/people.ts` lists is a person of the seed with what its tests need,
 * and no other test file names a person or a tenant of the seed, or of the generated app's seed, but through it.
 * (`tests/people.ts` reads the seed when it is loaded, so a role whose person, tenant, team or address the seed lacks
 * fails as this file loads, with a message naming the role.)
 */
const appDir = path.resolve(__dirname, '../..')

describe('tests/people.ts', () => {
    test.each(Object.entries(roleSpecs))(
        '%s names a person the seed has, with the role its tests need, in a team of their own tenant',
        (role, spec) => {
            const person = people.find((p) => p.id === spec.id)!
            const first = person.memberships[0]!
            expect(first.role, `tests/people.ts: ${spec.id} (${role}) needs the role ${spec.role}`).toBe(spec.role)
            expect(
                findOrg(first.orgSlug)?.tenantSlug,
                `tests/people.ts: ${spec.id} (${role})'s first team is not in their own tenant`,
            ).toBe(person.tenantSlug)
            // A restricted person sees a reduced set of features: an admin who cannot invite fails the team spec.
            expect(person.restricted, `tests/people.ts: ${spec.id} (${role}) must not be restricted`).toBe(false)
        },
    )

    test("the roles are three different people, the other tenant's admin in a tenant of their own", () => {
        const { teamAdmin, member, otherTenantAdmin } = seedPeople
        expect(new Set([teamAdmin.id, member.id, otherTenantAdmin.id]).size).toBe(3)
        expect(member.tenantSlug).toBe(teamAdmin.tenantSlug)
        expect(member.orgSlug).toBe(teamAdmin.orgSlug)
        expect(otherTenantAdmin.tenantSlug).not.toBe(teamAdmin.tenantSlug)
    })

    test("no role the tests act as is in the operator team, where a rule's denial could not be seen", () => {
        for (const [role, person] of Object.entries(seedPeople)) {
            expect(
                person.orgSlug,
                `tests/people.ts: ${person.id} (${role}) acts in the operator team (staffOrgSlug), where everyone ` +
                    'with standing may manage everything: give the operators a team of their own',
            ).not.toBe(staffOrgSlug)
        }
    })

    test('the two tenants paint different themes, which tests/demo-static/tenant-theme.spec.ts tells apart', () => {
        const theme = (slug: string) => {
            const tenant = findTenant(slug)!
            return `${tenant.themePrimaryColor ?? ''}/${tenant.themeRadius ?? ''}`
        }
        expect(
            theme(seedPeople.otherTenantAdmin.tenantSlug),
            "tests/people.ts: the two roles' tenants set the same theme (themePrimaryColor, themeRadius), so " +
                'tests/demo-static/tenant-theme.spec.ts cannot tell them apart: give one its own, or drop that spec',
        ).not.toBe(theme(seedPeople.teamAdmin.tenantSlug))
    })
})

/**
 * The generated app's seed world as the generator wrote it: still looked for after you replace the seed, so a spec
 * that kept naming one of its people or tenants is found here and not in an e2e run against your seed.
 */
const GENERATED_SEED = [
    'person-owner',
    'person-teammate',
    'person-other-tenant',
    'person-operator',
    'Nadia Owner',
    'Tomás Compañero',
    'Wes Westgate',
    'Priya Operator',
    'northwind',
    'Northwind',
    'westgate',
    'Westgate',
]

/** Every TypeScript file under `dir` (by its path from the app), or only its specs and tests. */
function filesUnder(dir: string, testsOnly: boolean): string[] {
    return readdirSync(path.join(appDir, dir), { withFileTypes: true }).flatMap((entry) => {
        const relative = path.join(dir, entry.name)
        if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : filesUnder(relative, testsOnly)
        return (testsOnly ? /\.(spec|test)\.tsx?$/ : /\.tsx?$/).test(entry.name) ? [relative] : []
    })
}

describe('the other tests', () => {
    test('name no person or tenant of the seed but through tests/people.ts', () => {
        const needles = new Set([
            ...GENERATED_SEED,
            ...people.flatMap((p) => [p.id, p.name, ...(p.email ? [p.email] : [])]),
            ...tenants.flatMap((t) => [t.slug, t.name]),
        ])
        const own = new Set(['tests/people.ts', path.join('src', 'seed', 'people.test.ts')])
        const files = [...filesUnder('tests', false), ...filesUnder('src', true)].filter(
            (file) => !own.has(file) && !file.startsWith(path.join('src', 'seed') + path.sep),
        )
        expect(files.length).toBeGreaterThan(0)
        const naming = files.flatMap((file) => {
            const source = readFileSync(path.join(appDir, file), 'utf8')
            return [...needles].filter((needle) => source.includes(needle)).map((needle) => `${file} names ${needle}`)
        })
        expect(
            naming,
            'name the person or tenant through seedPeople in tests/people.ts, never by a literal (a test id that ' +
                'carries one, `person-${seedPeople.teamAdmin.id}`, included)',
        ).toEqual([])
    })
})
