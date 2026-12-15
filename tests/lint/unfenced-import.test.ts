import { describe, expect, it } from 'vitest'
import { lint } from './lint-text'

/**
 * `sssb/no-unfenced-import` (safeinsights/sssb#336): the app's fences on the raw db handle, process.env and the
 * request's own origin hold in src/ and config/, and the vendor and real-adapter bans spare infra/ and tests/contract/.
 * A module in src/ or config/ that imported code of the app from outside them (a `lib/`, infra/, tests/, a root tool
 * config) would hand a route whatever that code did, with every fence green. So it imports none, however it loads it.
 */
const RULE = 'sssb/no-unfenced-import'
// The rule finds the app by its package.json and src/ on disk, so its files are linted where an app is: the starter's.
const APP = 'apps/starter'
const fired = async (file: string, code: string) => (await lint(file, code)).filter((f) => f.rule === RULE)
const forms = (to: string): [string, string][] => [
    ['an import declaration', `import { x } from '${to}'\nexport { x }\n`],
    ['a re-export', `export { x } from '${to}'\n`],
    ['export *', `export * from '${to}'\n`],
    ['import()', `export const load = () => import('${to}')\n`],
    ['require()', `export const t = require('${to}')\n`],
    ['import = require()', `import t = require('${to}')\nexport { t }\n`],
    ['a side-effect import', `import '${to}'\n`],
]
const ROUTE = `${APP}/src/app/api/zz/route.ts`

describe(RULE, () => {
    it.each(forms('../../../../lib/raw'))('refuses a module beside src/ by %s', async (_, code) => {
        const findings = await fired(ROUTE, code)
        expect(findings).toHaveLength(1)
        expect(findings[0]!.message).toContain("loads lib/raw, code outside the app's src/ and config/")
    })

    it.each([
        ['a vendor carve-out, infra/', '../../../../infra/stack'],
        ['a vendor carve-out, tests/contract/', '../../../../tests/contract/db.ts'],
        ['an e2e helper', '../../../../tests/e2e/support/world'],
        ['a root tool config', '../../../../playwright.config'],
        ['a script', '../../../../scripts/seed.mjs'],
        ['the app root itself', '../../../..'],
        ['a path through the @/ alias', '@/../lib/raw'],
        ['a query on the path', '../../../../lib/raw?raw'],
    ])('refuses %s', async (_, to) => {
        expect(await fired(ROUTE, `import { x } from '${to}'\nexport { x }\n`)).toHaveLength(1)
    })

    it('holds in config/ too, which src/ imports', async () => {
        expect(await fired(`${APP}/config/params.ts`, "export { x } from '../lib/raw'\n")).toHaveLength(1)
        expect(await fired(`${APP}/config/params.ts`, "export { x } from '../infra/stack'\n")).toHaveLength(1)
    })

    it('leaves src/, config/, a type-only import, data files and packages alone', async () => {
        for (const code of [
            "import { x } from '../../../domain/x'\nexport { x }\n",
            "import { x } from '@/domain/x'\nexport { x }\n",
            "import { APP_SLUG } from '../../../../config/app'\nexport { APP_SLUG }\n",
            "import type { T } from '../../../../lib/raw'\nexport type U = T\n",
            "import { type T } from '../../../../lib/raw'\nexport type U = T\n",
            "import clip from '../../../../public/intro.mp4'\nexport { clip }\n",
            "export type { T } from '../../../../infra/stack'\n",
            "export type T = import('../../../../lib/raw').T\n",
            "import { type T } from '@/domain/x'\nexport type U = T\n",
            "import en from '../../../../messages/en.json'\nexport { en }\n",
            "import '../../../../styles/global.css'\n",
            "import logo from '../../../../public/logo.svg'\nexport { logo }\n",
            "import { z } from 'zod'\nexport { z }\n",
            "import { auth } from '@sssb/kit/adapters/index'\nexport { auth }\n",
        ]) {
            expect(await fired(ROUTE, code), code).toEqual([])
        }
    })

    it('refuses a path out of the app too, and leaves a package or alias that resolves out of it alone', async () => {
        const findings = await fired(ROUTE, "export { x } from '../../../../../lib/raw'\n")
        expect(findings).toHaveLength(1)
        expect(findings[0]!.message).toContain('(beside the app)')
        // A package (a workspace package of the adopter's own included) and SSSB's own `paths` to the kit.
        expect(await fired(ROUTE, "export { auth } from '@sssb/kit/adapters/index'\n")).toEqual([])
    })

    it('refuses a test, a story or an instrumentation hook under src/, which the fences exempt, and leaves one test to another', async () => {
        for (const to of [
            '@/domain/zz.test',
            '../../../domain/zz.stories',
            '../../../components/zz.stories.tsx',
            '@/instrumentation',
            '../../../instrumentation-client',
        ]) {
            const findings = await fired(ROUTE, `export { x } from '${to}'\n`)
            expect(findings, to).toHaveLength(1)
            expect(findings[0]!.message).toContain('which the fences exempt')
        }
        expect(await fired(`${APP}/src/domain/zz.test.ts`, "export { x } from './yy.test'\n")).toEqual([])
    })

    it('reads a specifier folded as a bundler folds it, and refuses a load chosen when it runs', async () => {
        const kinds = async (code: string) =>
            (await fired(ROUTE, code)).map((f) => f.message.split(' ')[1]?.slice(0, 5))
        // Written out, through a fold: judged where it lands.
        for (const code of [
            "const where = '../../../../lib/raw'\nexport const load = () => import(where)\n",
            "import { createRequire } from 'node:module'\nexport const raw = createRequire(import.meta.url)('../../../../lib/raw')\n",
            "export const load = () => import('../../../../lib/' + 'raw')\n",
            "export const raw = require('../../../../lib/' + 'raw')\n",
            "const where = '../../../../lib/' + 'raw'\nexport const load = () => import(where)\n",
            "export const load = () => import(`${'../../../../lib/raw'}`)\n",
            "export const load = () => import(`..${'/../../../lib/raw'}`)\n",
            "const P = '../../../../lib/raw' as const\nexport const load = () => import(P)\n",
            "export const load = () => import('../../../../lib/raw' as string)\n",
        ]) {
            const findings = await fired(ROUTE, code)
            expect(findings, code).toHaveLength(1)
            expect(findings[0]!.message, code).toContain('loads lib/raw')
        }
        // Chosen when it runs, whatever directory it names: refused, inside src/ as outside.
        for (const code of [
            'export const load = (n: string) => import(`../../../../lib/${n}`)\n',
            'export const load = (n: string) => import(`../../../domain/${n}`)\n',
            "export const load = (n: string) => import('../../../../lib/' + n)\n",
            'export const load = (n: string) => import(n)\n',
            "export const load = (c: boolean) => import(c ? './x' : '../../../../lib/raw')\n",
            "export const load = () => import('../../../../lib/'.concat('raw'))\n",
            "let where = '../../../../lib/'\nwhere += 'raw'\nexport const load = () => import(where)\n",
            "export const all = require.context('../../../domain')\n",
            "export const all = import.meta.webpackContext('../../../domain')\n",
            "export const all = import.meta.glob('../../../domain/*.ts', { eager: true })\n",
            'export const load = (m: string) => import(`../../../../lib/${m}.ts?.json`)\n',
            'export const load = (m: string) => import(`~/lib/${m}`)\n',
            'const a = b\nconst b = a\nexport const x = () => import(a)\n',
        ]) {
            const findings = await fired(ROUTE, code)
            expect(findings.length, code).toBeGreaterThan(0)
            expect(findings[0]!.message, code).toContain('loads a module chosen when it runs')
        }
        expect(
            await kinds("export const all = import.meta.glob(['../../../domain/*.ts', '../../../../infra/**/*.ts'])\n"),
        ).toHaveLength(2)
        // A template or a glob of a catalog's `.json` names, over a directory of data alone, passes.
        expect(
            await fired(ROUTE, 'export const load = (l: string) => import(`../../../../messages/${l}.json`)\n'),
        ).toEqual([])
        expect(await fired(ROUTE, "export const all = import.meta.glob('../../../../messages/*.json')\n")).toEqual([])
    })

    // safeinsights/sssb#589: a require held under another name is the same load.
    it.each([
        [
            'a const bound to createRequire(…)',
            "import { createRequire } from 'node:module'\nconst load = createRequire(import.meta.url)\nexport const raw = load('../../../../lib/raw')\n",
        ],
        [
            'createRequire imported under another name',
            "import { createRequire as makeRequire } from 'module'\nexport const raw = makeRequire(import.meta.url)('../../../../lib/raw')\n",
        ],
        [
            'a chain of consts',
            "import { createRequire } from 'node:module'\nconst load = createRequire(import.meta.url)\nconst again = load\nexport const raw = again('../../../../lib/raw')\n",
        ],
        ['a const bound to require', "const r = require\nexport const raw = r('../../../../lib/raw')\n"],
        ['module.require()', "export const raw = module.require('../../../../lib/raw')\n"],
        [
            'createRequire held by a const',
            "import { createRequire } from 'node:module'\nconst mk = createRequire\nconst load = mk(import.meta.url)\nexport const raw = load('../../../../lib/raw')\n",
        ],
        [
            'createRequire destructured from require()',
            "const { createRequire: mk } = require('node:module')\nexport const raw = mk(__filename)('../../../../lib/raw')\n",
        ],
        [
            'a const bound to module.createRequire(…), through as',
            "import module from 'node:module'\nconst load = module.createRequire(import.meta.url) as NodeJS.Require\nexport const raw = load!('../../../../lib/raw')\n",
        ],
    ])('refuses a require under another name: %s', async (_, code) => {
        const findings = await fired(ROUTE, code)
        expect(findings, code).toHaveLength(1)
        expect(findings[0]!.message).toContain('loads lib/raw')
    })

    it('refuses a module chosen when it runs through a require under another name', async () => {
        const code =
            "import { createRequire } from 'node:module'\nconst load = createRequire(import.meta.url)\nexport const any = (n: string) => load(n)\n"
        const findings = await fired(ROUTE, code)
        expect(findings).toHaveLength(1)
        expect(findings[0]!.message).toContain('loads a module chosen when it runs')
    })

    it('leaves a const bound to anything else, and a let, alone', async () => {
        for (const code of [
            "const load = (p: string) => fetch(p)\nexport const raw = load('../../../../lib/raw')\n",
            "const load = makeLoader(import.meta.url)\nexport const raw = load('../../../../lib/raw')\n",
            "const load = other.require\nexport const raw = load('../../../../lib/raw')\n",
            // Not followed: a let, which could be written again.
            "let r = require\nexport const raw = r('../../../../lib/raw')\n",
            // A cycle between a require and the createRequire it is made by (dead code: a TDZ error) ends.
            "const r = mk(import.meta.url)\nconst { createRequire: mk } = r('node:module')\nexport const raw = r('../../../../lib/raw')\n",
        ]) {
            expect(await fired(ROUTE, code), code).toEqual([])
        }
    })

    it('leaves tests and stories, and modules outside src/ and config/, free to import their helpers', async () => {
        for (const file of [
            `${APP}/src/domain/zz.test.ts`,
            `${APP}/src/components/zz.stories.tsx`,
            `${APP}/src/types/zz.d.ts`,
            `${APP}/tests/e2e/zz.spec.ts`,
            `${APP}/infra/zz.ts`,
            `${APP}/scripts/zz.ts`,
        ]) {
            expect(await fired(file, "export { x } from '../../lib/raw'\n"), file).toEqual([])
        }
    })
})
