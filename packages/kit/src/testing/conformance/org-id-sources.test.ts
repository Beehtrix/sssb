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

    it("names an update's or a delete's second table, Kysely's dynamic table, sql.ref and FROM ONLY", () => {
        const text = [
            "await db.updateTable('items').from('organizations').set({ a: 1 }).execute()",
            "await db.deleteFrom('items').using('tenants').execute()",
            "await db.selectFrom(db.dynamic.table('organizations').as('o')).execute()",
            "const r = sql.ref('organizations.id')",
            'const s = sql`SELECT id FROM ONLY tenants`',
        ].join('\n')
        expect(kinds('src/a.ts', text)).toEqual([
            "1 own-query from('organizations')",
            "2 own-query using('tenants')",
            "3 own-query db.dynamic.table('organizations')",
            "4 own-query sql.ref('organizations.id')",
            '5 own-query SQL that names tenants',
        ])
    })

    it("names sql.id's parts given as arguments of their own", () => {
        expect(kinds('src/a.ts', "const t = sql.id('public', 'organizations')")).toEqual([
            "1 own-query sql.id('public.organizations')",
        ])
    })

    it("reads neither prose that says 'from organizations' nor a from that is no builder's", () => {
        const text = [
            "throw new Error('Remove the person from organizations they left')",
            "const b = Buffer.from('tenants')",
            "const c = Array.from('organizations')",
        ].join('\n')
        expect(kinds('src/a.ts', text)).toEqual([])
    })

    it('reads no comment, no other table, no word that only starts with the name, and no module specifier', () => {
        const text = [
            "// const a = await trx.selectFrom('organizations')",
            '/* sql`SELECT id FROM tenants` */',
            "import { x } from './select id from organizations'",
            "export { y } from './select id from tenants'",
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
        expect(kinds('src/b.ts', 'export const twice = unstable_cache(unstable_cache)')).toEqual([
            '1 cross-request-cache unstable_cache',
        ])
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

    it("names a memoiser's result, Object.create, a holder object, a class's static state and the global object", () => {
        const text = [
            lookup.trim(),
            'export const orgIdOf = memoize(orgIdForSlug)',
            'const bare = Object.create(null)',
            'const store = { ids: new Map<string, string>() }',
            'class Orgs {',
            '    static ids = new Map()',
            '}',
            'export function remember(id: string) {',
            '    ;(globalThis as { orgs?: string }).orgs ??= id',
            '}',
            "const fine = { retries: 2, label: 'org' }",
            'const perRequest = cache(async () => 1)',
        ].join('\n')
        expect(kinds('src/a.ts', text)).toEqual([
            '2 module-state orgIdOf = memoize(…)',
            '3 module-state bare = Object.create(…)',
            '4 module-state store = { ids: new Map }',
            '6 module-state static Orgs.ids = new Map',
            '9 module-state (globalThis as { orgs?: string }).orgs',
        ])
    })

    it('names no value whose name only contains a cache-like word: PluralRules, React memo, memoryUsage', () => {
        const text = [
            lookup.trim(),
            "const plural = new Intl.PluralRules('en')",
            'export const Row = memo(function Row() { return null })',
            'const base = process.memoryUsage()',
            'const limiter = createInMemoryRateLimiter()',
            'const perRequest = cache(async () => 1)',
            'const lru = new LRUCache({ max: 10 })',
            'const slow = pMemoize(orgIdForSlug)',
        ].join('\n')
        expect(kinds('src/a.ts', text)).toEqual([
            '7 module-state lru = new LRUCache',
            '8 module-state slow = pMemoize(…)',
        ])
    })

    it('names no state in a module that neither imports a lookup nor queries those tables, nor state inside a function', () => {
        expect(kinds('src/a.ts', state)).toEqual([])
        expect(kinds('src/a.ts', `${lookup}export function f() {\n    let x = new Map()\n    return x\n}`)).toEqual([])
    })

    it('does not count a type-only import of a lookup module', () => {
        const map = '\nconst ids = new Map()'
        expect(kinds('src/a.ts', `import type { OrgIdentity } from '@sssb/kit/db/org-lookup'${map}`)).toEqual([])
        expect(kinds('src/a.ts', `import { type OrgIdentity } from '@sssb/kit/db/org-lookup'${map}`)).toEqual([])
        expect(kinds('src/a.ts', `export type { OrgIdentity } from '@sssb/kit/db/org-lookup'${map}`)).toEqual([])
        expect(
            kinds('src/a.ts', `import { type OrgIdentity, orgIdForSlug } from '@sssb/kit/db/org-lookup'${map}`),
        ).toEqual(['2 module-state ids = new Map'])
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

    it("counts state beside a lookup that the module reaches through the app's own modules", () => {
        const app = scratchApp({
            'src/app/api/org-context.ts':
                "import { orgIdForSlug } from '@sssb/kit/db/org-lookup'\nexport const resolve = orgIdForSlug\n",
            'src/lib/scope.ts': "export { resolve } from '../app/api/org-context'\n",
            'src/app/api/a/route.ts': "import { resolve } from '@/lib/scope'\nconst ids = new Map()\n",
            'src/app/api/b/route.ts': "import { resolve } from '../../../lib/scope.js'\nlet last = ''\n",
            'src/app/api/c/route.ts': "import type { resolve } from '@/lib/scope'\nconst ids = new Map()\n",
            'src/app/api/d/route.ts': "import { other } from '@/lib/other'\nconst ids = new Map()\n",
            'src/lib/other.ts': 'export const other = 1\n',
            'src/app-config/abilities.ts': "export { resolve } from '../lib/scope'\n",
            'src/app/api/e/route.ts': "import { resolve } from '@sssb/app-config/abilities'\nlet last = ''\n",
            'src/app/api/f/route.cjs': "const { resolve } = require('../../../lib/scope.ts')\nlet last = ''\n",
            'src/app/api/g/route.ts': "import { resolve } from '../../../lib/scope?v=1'\nlet last = ''\n",
            'src/app/api/h/route.ts': "import scope = require('../../../lib/scope')\nlet last = ''\n",
        })
        expect(orgIdSourceFindings(app).map((f) => `${f.file} ${f.detail}`)).toEqual([
            'src/app/api/a/route.ts ids = new Map',
            'src/app/api/b/route.ts top-level let last',
            'src/app/api/e/route.ts top-level let last',
            'src/app/api/f/route.cjs top-level let last',
            'src/app/api/g/route.ts top-level let last',
            'src/app/api/h/route.ts top-level let last',
        ])
    })

    it('excuses only the kinds an entry names, and fails an entry that is malformed, for no such module, or stale', () => {
        const app = scratchApp({
            'src/domain/a.ts': OWN_QUERY,
            'src/domain/b.ts': OWN_QUERY,
            'src/domain/mixed.ts': `${OWN_QUERY}const ids = new Map()\n`,
            'src/domain/clean.ts': 'export const x = 1\n',
            'src/domain/c.test.ts': OWN_QUERY,
        })
        const findings = orgIdSourceFindings(app)
        const allowed = {
            'src/domain/a.ts': { 'own-query': 'joins organizations for the name only' },
            'src/domain/b.ts': { 'own-query': ' ' },
            'src/domain/mixed.ts': { 'own-query': 'joins organizations for the name only' },
            'src/domain/clean.ts': { 'module-state': 'was a cache once' },
            'src/domain/c.test.ts': { 'own-query': 'a test' },
            'src/domain/gone.ts': { 'own-query': 'deleted since' },
            './src/domain/a.ts': { 'own-query': 'a dot path' },
        }
        expect(unexcusedFindings(findings, allowed)).toEqual([
            expect.stringMatching(/^src\/domain\/mixed\.ts:2: ids = new Map: a memo beside a kit lookup/),
        ])
        expect(unexcusedFindings(findings, {})).toEqual([
            expect.stringMatching(/^src\/domain\/a\.ts:1: selectFrom\('organizations'\): take the session's org/),
            expect.stringMatching(/^src\/domain\/b\.ts:1: /),
            expect.stringMatching(/^src\/domain\/mixed\.ts:1: /),
            expect.stringMatching(/^src\/domain\/mixed\.ts:2: /),
        ])
        expect(allowlistProblems(app, findings, allowed)).toEqual([
            'src/domain/b.ts: own-query needs a reason',
            'src/domain/clean.ts: the check names no module-state in it, so the entry excuses nothing: remove it',
            'src/domain/c.test.ts: not a module the check reads (only script modules under src and config are read, less tests, specs, stories, declaration files, src/app-config/db/ and src/demo-static/)',
            'src/domain/gone.ts: no module the check reads at that path (a path relative to the app, with / separators and no leading ./)',
            './src/domain/a.ts: no module the check reads at that path (a path relative to the app, with / separators and no leading ./)',
        ])
        const malformed = {
            'src/domain/a.ts': 'a bare reason',
            'src/domain/b.ts': { 'own-querry': 'a typo' },
        } as unknown as Parameters<typeof allowlistProblems>[2]
        expect(allowlistProblems(app, findings, malformed)).toEqual([
            expect.stringMatching(/^src\/domain\/a\.ts: an entry names the kinds it excuses/),
            'src/domain/b.ts: own-querry is not a kind the check names (own-query, cross-request-cache, module-state)',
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
        const orgIdSources = { 'src/domain/a.ts': { 'own-query': 'joins organizations for the name only' } }
        expect(() => sources!({ appDir: named, orgIdSources })).not.toThrow()
        expect(() => entries!({ appDir: named, orgIdSources })).not.toThrow()
    })

    it('fails an app with nothing under src, a finding nobody names, and a stale entry', () => {
        expect(() => walked!({ appDir: scratchApp({ 'config/params.ts': 'export const p = {}\n' }) })).toThrow(
            /no script module under/,
        )
        const app = scratchApp({ 'src/domain/a.ts': OWN_QUERY, 'src/domain/b.ts': 'export const x = 1\n' })
        expect(() => sources!({ appDir: app })).toThrow(/passes in development and answers 403 on a fresh server/)
        expect(() =>
            entries!({ appDir: app, orgIdSources: { 'src/domain/b.ts': { 'own-query': 'nothing here' } } }),
        ).toThrow(/excuses nothing/)
    })
})
