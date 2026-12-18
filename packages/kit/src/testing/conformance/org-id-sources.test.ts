import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeTestTmpDir } from '../tmp-dir'
import {
    allowlistProblems,
    moduleFindings,
    orgIdSourceFindings,
    orgIdSources,
    unexcusedFindings,
} from './org-id-sources'

// Each app's own conformance suite runs the check over its own source; these cover its judgement, module by module,
// then on scratch apps through the check's own tests.

const kinds = (file: string, text: string) => moduleFindings(file, text).map((f) => `${f.line} ${f.kind} ${f.detail}`)

describe('the org-id-sources scan: a query of its own on organizations or tenants', () => {
    it('names a Kysely table argument, with an alias, the public schema or in an array, on the line of the call', () => {
        const text = [
            "const a = await trx.selectFrom('organizations').select('id').execute()",
            'const b = await trx',
            "    .selectFrom('items')",
            "    .innerJoin('tenants as t', 't.id', 'items.tenant_id')",
            "const c = await db.selectFrom(['public.organizations as o', 'items']).execute()",
            "await db.updateTable('tenants').set({ name: 'x' }).execute()",
        ].join('\n')
        expect(kinds('src/a.ts', text)).toEqual([
            "1 own-query selectFrom('organizations')",
            "4 own-query innerJoin('tenants as t')",
            "5 own-query selectFrom('public.organizations as o')",
            "6 own-query updateTable('tenants')",
        ])
    })

    it('names SQL text that reads or writes either table: a sql template, sql.raw, a driver query, sql.table', () => {
        const text = [
            'const a = await sql`SELECT id FROM organizations WHERE slug = ${slug}`.execute(db)',
            'const b = sql.raw(\'select id from "public"."tenants"\')',
            "const c = await client.query('SELECT o.id FROM items i JOIN organizations o ON o.id = i.org_id')",
            "const d = sql`select * from ${sql.table('tenants')}`",
        ].join('\n')
        expect(kinds('src/a.ts', text)).toEqual([
            '1 own-query SQL that names organizations',
            '2 own-query SQL that names tenants',
            '3 own-query SQL that names organizations',
            "4 own-query sql.table('tenants')",
        ])
    })

    it('reads no comment, no other table, no word that only starts with the name, and no module specifier', () => {
        const text = [
            "// const a = await trx.selectFrom('organizations')",
            '/* sql`SELECT id FROM tenants` */',
            "import { x } from './from organizations'",
            "const a = await trx.selectFrom('organizations_archive').execute()",
            'const b = sql`SELECT id FROM tenants_history`',
            "const c = 'organizations'",
            "const d = t('error.tenants')",
        ].join('\n')
        expect(kinds('src/a.ts', text)).toEqual([])
    })
})

describe('the org-id-sources scan: caches that outlive the request', () => {
    it("names unstable_cache and a 'use cache' directive in any module, once per line", () => {
        const text = [
            "import { unstable_cache } from 'next/cache'",
            'export const cached = unstable_cache(async () => fetchMenu())',
            'export async function Menu() {',
            "    'use cache'",
            '    return fetchMenu()',
            '}',
        ].join('\n')
        expect(kinds('src/a.tsx', text)).toEqual([
            '1 cross-request-cache unstable_cache',
            '2 cross-request-cache unstable_cache',
            "4 cross-request-cache 'use cache'",
        ])
    })
})

describe('the org-id-sources scan: module state beside a kit lookup', () => {
    const lookup = "import { orgIdForSlug } from '@sssb/kit/db/org-lookup'\n"
    const state = [
        'let lastOrg: string | null = null',
        'const ids = new Map<string, string>()',
        'const seen = new Set<string>() as Set<string>',
        'const cache = new LRUCache({ max: 100 })',
        'const memo: Record<string, string> = {}',
        'const list: string[] = []',
        "const LABEL = 'org'",
        "const pattern = new RegExp('x')",
        'const config = { retries: 2 }',
    ].join('\n')

    it('names a top-level let or var, a collection or cache, and an empty object or array, in a module that imports a lookup', () => {
        expect(kinds('src/a.ts', lookup + state)).toEqual([
            '2 module-state top-level let lastOrg',
            '3 module-state ids = new Map',
            '4 module-state seen = new Set',
            '5 module-state cache = new LRUCache',
            '6 module-state memo = {}',
            '7 module-state list = []',
        ])
    })

    it('reads a tenant lookup, a re-export and import() as a lookup too, and a module that queries itself', () => {
        const map = 'const ids = new Map()'
        expect(kinds('src/a.ts', `import { tenantIdForSlug } from '@sssb/kit/db/tenant-lookup'\n${map}`)).toHaveLength(
            1,
        )
        expect(kinds('src/a.ts', `export { orgIdForSlug } from '@sssb/kit/db/org-lookup'\n${map}`)).toHaveLength(1)
        expect(kinds('src/a.ts', `const m = await import('@sssb/kit/db/org-lookup')\n${map}`)).toHaveLength(1)
        expect(kinds('src/a.ts', `${map}\nawait db.selectFrom('tenants').execute()`)).toEqual([
            '1 module-state ids = new Map',
            "2 own-query selectFrom('tenants')",
        ])
    })

    it('names no state in a module that neither imports a lookup nor queries those tables, nor state inside a function', () => {
        expect(kinds('src/a.ts', state)).toEqual([])
        expect(kinds('src/a.ts', `${lookup}export function f() {\n    let x = new Map()\n    return x\n}`)).toEqual([])
    })
})

/** A scratch app with these files (paths relative to it). */
function scratchApp(files: Record<string, string>): string {
    const dir = makeTestTmpDir('app-org-id-sources-')
    for (const [file, text] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
        writeFileSync(path.join(dir, file), text)
    }
    return dir
}

const OWN_QUERY = "export const id = () => db.selectFrom('organizations').select('id').executeTakeFirst()\n"

describe('the org-id-sources scan over an app', () => {
    it('reads src and config, and leaves out tests, stories, declarations, src/app-config/db and src/demo-static', () => {
        const app = scratchApp({
            'src/app/api/x/route.ts': OWN_QUERY,
            'config/params.ts': OWN_QUERY,
            'src/app/api/x/route.test.ts': OWN_QUERY,
            'src/components/x.stories.tsx': OWN_QUERY,
            'src/types.d.ts': OWN_QUERY,
            'src/app-config/db/rls-proofs.ts': OWN_QUERY,
            'src/app-config/db/migrations/1001_x.ts': OWN_QUERY,
            'src/demo-static/world.ts': OWN_QUERY,
            'tests/e2e/x.spec.ts': OWN_QUERY,
            'scripts/x.ts': OWN_QUERY,
        })
        expect(orgIdSourceFindings(app).map((f) => f.file)).toEqual(['src/app/api/x/route.ts', 'config/params.ts'])
    })

    it('excuses what orgIdSources names, and fails an entry with no reason, no such module, or nothing to excuse', () => {
        const app = scratchApp({
            'src/domain/a.ts': OWN_QUERY,
            'src/domain/b.ts': OWN_QUERY,
            'src/domain/clean.ts': 'export const x = 1\n',
            'src/domain/c.test.ts': OWN_QUERY,
        })
        const findings = orgIdSourceFindings(app)
        const allowed = {
            'src/domain/a.ts': 'joins organizations for the name only',
            'src/domain/b.ts': ' ',
            'src/domain/clean.ts': 'was a cache once',
            'src/domain/c.test.ts': 'a test',
            'src/domain/gone.ts': 'deleted since',
        }
        expect(unexcusedFindings(findings, allowed)).toEqual([])
        expect(unexcusedFindings(findings, {})).toEqual([
            expect.stringMatching(/^src\/domain\/a\.ts:1: selectFrom\('organizations'\): take the session's org/),
            expect.stringMatching(/^src\/domain\/b\.ts:1: /),
        ])
        expect(allowlistProblems(app, findings, allowed)).toEqual([
            'src/domain/b.ts: needs a reason',
            'src/domain/clean.ts: the check names nothing in it, so the entry excuses nothing: remove it',
            'src/domain/c.test.ts: not a module the check reads (a test, a story, src/app-config/db/ or src/demo-static/)',
            'src/domain/gone.ts: no such module (a path relative to the app, with / separators)',
        ])
    })
})

describe("the org-id-sources check's tests, on scratch apps", () => {
    const [walked, sources, entries] = Object.values(orgIdSources.tests)

    it('passes a clean app, and an app whose one finding orgIdSources names', () => {
        const clean = scratchApp({ 'src/app/page.tsx': 'export default function Page() { return null }\n' })
        expect(() => walked!({ appDir: clean })).not.toThrow()
        expect(() => sources!({ appDir: clean })).not.toThrow()
        expect(() => entries!({ appDir: clean })).not.toThrow()
        const named = scratchApp({ 'src/domain/a.ts': OWN_QUERY })
        const orgIdSources = { 'src/domain/a.ts': 'joins organizations for the name only' }
        expect(() => sources!({ appDir: named, orgIdSources })).not.toThrow()
        expect(() => entries!({ appDir: named, orgIdSources })).not.toThrow()
    })

    it('fails an app with nothing under src, a finding nobody names, and a stale entry', () => {
        expect(() => walked!({ appDir: scratchApp({ 'config/params.ts': 'export const p = {}\n' }) })).toThrow(
            /no script module under/,
        )
        const app = scratchApp({ 'src/domain/a.ts': OWN_QUERY, 'src/domain/b.ts': 'export const x = 1\n' })
        expect(() => sources!({ appDir: app })).toThrow(/passes in development and answers 403 on a fresh server/)
        expect(() => entries!({ appDir: app, orgIdSources: { 'src/domain/b.ts': 'nothing here' } })).toThrow(
            /excuses nothing/,
        )
    })
})
