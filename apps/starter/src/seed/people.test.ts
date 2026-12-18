import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, test } from 'vitest'
import { findOrg, findTenant, people } from '@/seed'
import { roleSpecs, seedPeople } from '../../tests/people'

/**
 * Holds the tests to the seed at unit speed, so replacing the seed (`src/seed/index.ts`) fails here, naming the file,
 * and not after a long e2e run: every role `tests/people.ts` lists is a person of the seed with a team, a tenant and the
 * role its tests need, and no other test file names a seed person's id.
 */
const appDir = path.resolve(__dirname, '../..')

describe('tests/people.ts', () => {
    test.each(Object.entries(roleSpecs))(
        '%s names a person the seed has, with the role its tests need',
        (role, spec) => {
            const person = people.find((p) => p.id === spec.id)
            expect(person, `tests/people.ts: the seed has no person ${spec.id} (${role})`).toBeDefined()
            expect(
                findTenant(person!.tenantSlug),
                `tests/people.ts: ${spec.id}'s tenant is not in the seed`,
            ).toBeDefined()
            const first = person!.memberships[0]
            expect(first, `tests/people.ts: ${spec.id} (${role}) is in no team`).toBeDefined()
            expect(findOrg(first!.orgSlug), `tests/people.ts: ${spec.id}'s team is not in the seed`).toBeDefined()
            expect(first!.role, `tests/people.ts: ${spec.id} (${role}) needs the role ${spec.role}`).toBe(spec.role)
            expect(person!.email, `tests/people.ts: ${spec.id} (${role}) needs an address`).toBeTruthy()
        },
    )

    test("the roles are three different people, the other tenant's admin in a tenant of their own", () => {
        const { teamAdmin, member, otherTenantAdmin } = seedPeople
        expect(new Set([teamAdmin.id, member.id, otherTenantAdmin.id]).size).toBe(3)
        expect(member.tenantSlug).toBe(teamAdmin.tenantSlug)
        expect(member.orgSlug).toBe(teamAdmin.orgSlug)
        expect(otherTenantAdmin.tenantSlug).not.toBe(teamAdmin.tenantSlug)
    })
})

/** Every file under `dir` that is a spec or a test, by its path from the app. */
function testFiles(dir: string): string[] {
    return readdirSync(path.join(appDir, dir), { withFileTypes: true }).flatMap((entry) => {
        const relative = path.join(dir, entry.name)
        if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : testFiles(relative)
        return /\.(spec|test)\.tsx?$/.test(entry.name) ? [relative] : []
    })
}

describe('the other tests', () => {
    test("name no seed person's id: they go through tests/people.ts", () => {
        const ids = people.map((p) => p.id)
        const files = [...testFiles('tests'), ...testFiles('src')].filter((file) => !file.endsWith('people.test.ts'))
        expect(files.length).toBeGreaterThan(0)
        const naming = files.flatMap((file) => {
            const source = readFileSync(path.join(appDir, file), 'utf8')
            return ids.filter((id) => new RegExp(`['"\`]${id}['"\`]`).test(source)).map((id) => `${file} names ${id}`)
        })
        expect(naming, 'name the person through seedPeople in tests/people.ts, never by a literal id').toEqual([])
    })
})
