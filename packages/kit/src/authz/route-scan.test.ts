import { makeTestTmpDir } from '../testing/tmp-dir'
import { cpSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { beforeAll, describe, expect, it } from 'vitest'
import {
    type Gate,
    type KitCallee,
    type Handler,
    type HandlerFacts,
    type ScanOptions,
    type ScanPolicy,
    type ScanRoot,
    type ScannedRoute,
    describeGate,
    exemptRel,
    exemptionFor,
    gateHolds,
    isPageFileName,
    isReadVerb,
    judge,
    judgeServerAction,
    kitResolutionProblem,
    scanPages,
    scanRoutes,
    substitutePathsStar,
    scanServerActions,
} from './route-scan'
import { FRAMEWORK_POLICY } from './route-policy'
import { installScratchKit } from '../../test-fixture/scratch-kit'

/**
 * The analyser's own cases: which export forms it reads, what counts as a handler's path, what it refuses.
 * The policy (the real exemption map) is ./route-policy.ts, applied by authorized-mutations.test.ts and ./app-exemptions.ts; this file feeds the
 * analyser small route trees written to a scratch directory and checks what it found.
 */

const SCRATCH = makeTestTmpDir('route-scan-')
let caseNumber = 0

installScratchKit(SCRATCH)

/** Writes `files` under a fresh directory and scans it as one root. `route.ts` is the usual subject. */
function scanTree(
    files: Record<string, string>,
    root: (dir: string) => Partial<ScanRoot> = () => ({}),
    options?: ScanOptions,
): ScannedRoute[] {
    const dir = path.join(SCRATCH, `case-${++caseNumber}`)
    for (const [rel, src] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
        writeFileSync(path.join(dir, rel), src)
    }
    return scanRoutes([{ label: 'case', dir, exemptDir: dir, ...root(dir) }], options)
}

type Outcome = 'authorized' | 'open' | RegExp

function outcome(handler: Handler): string {
    if (handler.refusal !== undefined) return `refused: ${handler.refusal}`
    return handler.facts.reachesAuthorize ? 'authorized' : 'open'
}

/** The verbs of the one `route.ts` in the tree, each with its outcome. */
function verdicts(files: Record<string, string>, root?: (dir: string) => Partial<ScanRoot>, options?: ScanOptions) {
    const route = scanTree(files, root, options).find((r) => r.rel === 'route.ts')
    if (!route) throw new Error('no route.ts in the case')
    return Object.fromEntries(route.handlers.map((handler) => [handler.verb, outcome(handler)]))
}

function expectVerdicts(actual: Record<string, string>, expected: Record<string, Outcome>): void {
    expect(Object.keys(actual)).toEqual(Object.keys(expected))
    for (const [verb, want] of Object.entries(expected)) {
        if (want instanceof RegExp) expect(actual[verb], verb).toMatch(want)
        else expect(actual[verb], verb).toBe(want)
    }
}

/**
 * The `outsideNames` and `outsideSources` of a read that names each key of `names`, imported from the module its value
 * names (written as the specifier, and the one pin it answers to), or from each of several.
 */
function reading(names: Record<string, string | string[]>): Pick<HandlerFacts, 'outsideNames' | 'outsideSources'> {
    return {
        outsideNames: new Set(Object.keys(names)),
        outsideSources: new Map(
            Object.entries(names).map(([name, modules]) => [
                name,
                [modules].flat().map((module) => ({ specifier: module, resolves: true, pins: [module] })),
            ]),
        ),
    }
}

/** The facts on the route's one handler (fails the test if it was refused). */
function factsOf(src: string, verb = 'POST'): HandlerFacts {
    const route = scanTree({ 'route.ts': src }).find((r) => r.rel === 'route.ts')
    const handler = route?.handlers.find((h) => h.verb === verb)
    if (!handler?.facts) throw new Error(`no facts for ${verb}: ${handler?.refusal ?? 'no handler'}`)
    return handler.facts
}

const AUTHORIZE = "import { authorize } from '@sssb/kit/authz/authorize'\n"
const CALL = 'authorize(actor, "update", subject)'
const DECLS = 'declare const actor: never\ndeclare const subject: never\ndeclare const cond: boolean\n'

/** A route.ts that imports the real authorize, with `body` as POST's body. */
function post(body: string, prelude = ''): Record<string, string> {
    return {
        'route.ts': `${AUTHORIZE}${DECLS}${prelude}\nexport async function POST(request: Request) {\n${body}\n}\n`,
    }
}

describe('the export forms a mutating handler can take', () => {
    const cases: Array<{ name: string; files: Record<string, string>; expect: Record<string, Outcome> }> = [
        {
            name: 'export async function',
            files: { 'route.ts': `${AUTHORIZE}${DECLS}export async function POST() { ${CALL} }` },
            expect: { POST: 'authorized' },
        },
        {
            name: 'export function (sync, returning a promise)',
            files: { 'route.ts': `${AUTHORIZE}${DECLS}export function PUT() { ${CALL}; return Promise.resolve() }` },
            expect: { PUT: 'authorized' },
        },
        {
            name: 'export const = arrow',
            files: { 'route.ts': `${AUTHORIZE}${DECLS}export const PATCH = async () => { ${CALL} }` },
            expect: { PATCH: 'authorized' },
        },
        {
            name: 'export const = function expression, behind `satisfies`',
            files: {
                'route.ts': `${AUTHORIZE}${DECLS}export const DELETE = (function () { ${CALL} }) satisfies unknown`,
            },
            expect: { DELETE: 'authorized' },
        },
        {
            name: 'export const = a wrapper call around the handler',
            files: {
                'route.ts': `${AUTHORIZE}${DECLS}declare const wrap: Function\nexport const POST = wrap(async () => { ${CALL} })`,
            },
            expect: { POST: 'authorized' },
        },
        {
            name: 'export const = a same-file const that is itself the handler',
            files: {
                'route.ts': `${AUTHORIZE}${DECLS}const handler = async () => { ${CALL} }\nexport const POST = handler`,
            },
            expect: { POST: 'authorized' },
        },
        {
            name: 'export { handler as POST }, and an open one as PATCH',
            files: {
                'route.ts': `${AUTHORIZE}${DECLS}async function handler() { ${CALL} }\nconst open = async () => {}\nexport { handler as POST, open as PATCH }`,
            },
            expect: { POST: 'authorized', PATCH: 'open' },
        },
        {
            name: "export { handler as 'DELETE' } (a string export name)",
            files: { 'route.ts': "const handler = async () => {}\nexport { handler as 'DELETE' }" },
            expect: { DELETE: 'open' },
        },
        {
            name: 'an overloaded function: the implementation is the handler',
            files: {
                'route.ts': `${AUTHORIZE}${DECLS}export function POST(): Promise<void>\nexport function POST(request?: Request) { ${CALL}; return Promise.resolve() }`,
            },
            expect: { POST: 'authorized' },
        },
        {
            name: 'export { POST } from a relative module, read in that module',
            files: {
                'route.ts': "export { POST, DELETE } from './impl'",
                'impl.ts': `${AUTHORIZE}${DECLS}export async function POST() { ${CALL} }\nexport async function DELETE() {}`,
            },
            expect: { POST: 'authorized', DELETE: 'open' },
        },
        {
            name: 'export { handler as POST } from a module',
            files: {
                'route.ts': "export { handler as POST } from './impl'",
                'impl.ts': `${AUTHORIZE}${DECLS}export const handler = async () => { ${CALL} }`,
            },
            expect: { POST: 'authorized' },
        },
        {
            name: 'an imported handler, exported by name and as an initializer',
            files: {
                'route.ts':
                    "import { open, guarded } from './impl'\nexport const POST = guarded\nexport { open as DELETE }",
                'impl.ts': `${AUTHORIZE}${DECLS}export const guarded = async () => { ${CALL} }\nexport const open = async () => {}`,
            },
            expect: { POST: 'authorized', DELETE: 'open' },
        },
        {
            name: 'export * from a module: each of its verbs is judged',
            files: {
                'route.ts': "export * from './impl'\nexport async function GET() {}",
                'impl.ts': `${AUTHORIZE}${DECLS}export async function POST() { ${CALL} }\nexport async function DELETE() {}\nexport async function GET() {}`,
            },
            expect: { GET: 'open', POST: 'authorized', DELETE: 'open' },
        },
        {
            name: 'export * through two modules, where the route also names a verb itself',
            files: {
                'route.ts': "export * from './a'\nexport async function PUT() {}",
                'a.ts': "export * from './b'",
                'b.ts': `${AUTHORIZE}${DECLS}export async function PATCH() { ${CALL} }\nexport async function PUT() { ${CALL} }`,
            },
            expect: { PUT: 'open', PATCH: 'authorized' },
        },
        {
            name: 'a named re-export of a name the module itself gets through export *',
            files: {
                'route.ts': "export { POST, DELETE } from './a'",
                'a.ts': "export * from './b'",
                'b.ts': `${AUTHORIZE}${DECLS}export async function POST() { ${CALL} }\nexport async function DELETE() {}`,
            },
            expect: { POST: 'authorized', DELETE: 'open' },
        },
        {
            name: 'a re-export into a directory with only an index',
            files: {
                'route.ts': "export { POST } from './impl'",
                'impl/index.ts': `${AUTHORIZE}${DECLS}export async function POST() { ${CALL} }`,
            },
            expect: { POST: 'authorized' },
        },
        {
            name: 'a re-export through a tsconfig `paths` alias',
            files: {
                'route.ts': "export { POST } from '@/impl'",
                'src/impl.ts': `${AUTHORIZE}${DECLS}export async function POST() { ${CALL} }`,
                'tsconfig.json': JSON.stringify({
                    compilerOptions: { moduleResolution: 'bundler', module: 'esnext', paths: { '@/*': ['./src/*'] } },
                }),
            },
            expect: { POST: 'authorized' },
        },
        {
            name: 'export { h as POST } where h is overloaded',
            files: {
                'route.ts': `${AUTHORIZE}${DECLS}function h(): Promise<void>\nfunction h(r?: Request) { ${CALL}; return Promise.resolve() }\nexport { h as POST }`,
            },
            expect: { POST: 'authorized' },
        },
        {
            name: "a module's default function, re-exported as a verb",
            files: {
                'route.ts': "export { default as POST } from './impl'",
                'impl.ts': `${AUTHORIZE}${DECLS}export default async function () { ${CALL} }`,
            },
            expect: { POST: 'authorized' },
        },
        {
            name: "a module's default expression, re-exported as a verb",
            files: {
                'route.ts': "export { default as POST, default as DELETE } from './impl'",
                'impl.ts': `${AUTHORIZE}${DECLS}export default async () => { ${CALL} }`,
            },
            expect: { POST: 'authorized', DELETE: 'authorized' },
        },
        {
            name: "a module's default, imported and exported as a verb",
            files: {
                'route.ts': "import h from './impl'\nexport { h as POST }",
                'impl.ts': 'export default async function named() {}',
            },
            expect: { POST: 'open' },
        },
        {
            name: "a module's default class is not a handler",
            files: { 'route.ts': "export { default as POST } from './impl'", 'impl.ts': 'export default class {}' },
            expect: { POST: /ClassDeclaration, not a function/ },
        },
        {
            name: 'every verb Next routes is judged, reads as well as mutations (safeinsights/sssb#103)',
            files: {
                'route.ts': `${AUTHORIZE}${DECLS}export async function GET() { ${CALL} }\nexport const HEAD = async () => {}\nexport function OPTIONS() {}`,
            },
            expect: { GET: 'authorized', HEAD: 'open', OPTIONS: 'open' },
        },
        {
            name: 'a route file that exports no verb has no handler',
            files: { 'route.ts': "export const dynamic = 'force-dynamic'\nexport async function helper() {}" },
            expect: {},
        },
        {
            name: 'a type-only export is not a handler',
            files: { 'route.ts': 'type POST = () => void\nexport type { POST }' },
            expect: {},
        },
    ]

    it.each(cases)('$name', ({ files, expect: expected }) => {
        const root =
            'tsconfig.json' in files ? (dir: string) => ({ tsconfig: path.join(dir, 'tsconfig.json') }) : undefined
        expectVerdicts(verdicts(files, root), expected)
    })
})

describe('what the analyser refuses, and says why', () => {
    const cases: Array<{ name: string; files: Record<string, string>; expect: Record<string, RegExp> }> = [
        {
            name: 'a destructured export',
            files: {
                'route.ts':
                    'declare const handlers: Record<string, unknown>\nexport const { POST, other: [DELETE] } = handlers as never',
            },
            expect: { POST: /destructured/, DELETE: /destructured/ },
        },
        {
            name: 'a `let` handler, which can be reassigned',
            files: { 'route.ts': `${AUTHORIZE}${DECLS}export let POST = async () => { ${CALL} }` },
            expect: { POST: /`let` or `var`/ },
        },
        {
            name: 'a handler that is a property of another value',
            files: { 'route.ts': 'declare const handlers: { post: () => void }\nexport const POST = handlers.post' },
            expect: { POST: /PropertyAccessExpression/ },
        },
        {
            name: 'an ambient handler with no initializer',
            files: { 'route.ts': 'export declare const POST: () => Promise<Response>' },
            expect: { POST: /no initializer/ },
        },
        {
            name: 'a handler defined in terms of itself',
            files: { 'route.ts': 'export const POST = other\nconst other = POST' },
            expect: { POST: /in terms of itself/ },
        },
        {
            name: 'a class exported under a verb',
            files: { 'route.ts': 'export class POST {}' },
            expect: { POST: /ClassDeclaration, not a function/ },
        },
        {
            name: 'a namespace re-export under a verb',
            files: { 'route.ts': "export * as POST from './impl'", 'impl.ts': 'export const x = 1' },
            expect: { POST: /namespace re-export/ },
        },
        {
            name: '`export import … =` under a verb',
            files: {
                'route.ts': 'namespace handlers { export const post = () => {} }\nexport import POST = handlers.post',
            },
            expect: { POST: /export import/ },
        },
        {
            name: 'a re-export that does not resolve',
            files: { 'route.ts': "export { POST } from './missing'" },
            expect: { POST: /does not resolve/ },
        },
        {
            name: 'a re-export of a name the module does not export',
            files: { 'route.ts': "export { POST } from './impl'", 'impl.ts': 'export const GET = async () => {}' },
            expect: { POST: /has no export named `POST`/ },
        },
        {
            name: 'a named re-export from a module whose export * does not resolve',
            files: { 'route.ts': "export { POST } from './a'", 'a.ts': "export * from './missing'" },
            expect: { POST: /does not resolve/ },
        },
        {
            name: 'a re-export into a declaration file',
            files: { 'route.ts': "export { POST } from './impl'", 'impl.d.ts': 'export declare function POST(): void' },
            expect: { POST: /declaration file/ },
        },
        {
            name: 'a re-export into a module that does not parse',
            files: { 'route.ts': "export { POST } from './impl'", 'impl.ts': 'export async function POST( {' },
            expect: { POST: /does not parse/ },
        },
        {
            name: 'export * from a module that does not resolve: which verbs is unknown',
            files: { 'route.ts': "export * from './missing'\nexport async function GET() {}" },
            expect: { GET: /^open$/, '*': /which verbs it exports is unknown/ },
        },
        {
            name: 'an import of a module that does not resolve, exported as a verb',
            files: { 'route.ts': "import { handler } from 'no-such-package'\nexport { handler as POST }" },
            expect: { POST: /does not resolve/ },
        },
        {
            name: 'a namespace import exported as a verb',
            files: {
                'route.ts': "import * as impl from './impl'\nexport { impl as POST }",
                'impl.ts': 'export const x = 1',
            },
            expect: { POST: /namespace import/ },
        },
        {
            name: 'a route file that does not parse',
            files: { 'route.ts': 'export async function POST( {' },
            expect: { '*': /does not parse/ },
        },
        {
            name: 'a route file that assigns module.exports',
            files: { 'route.ts': 'module.exports.POST = async () => {}' },
            expect: { '*': /module\.exports/ },
        },
        {
            name: 'a handler function the file reassigns',
            files: {
                'route.ts': `${AUTHORIZE}${DECLS}export async function POST() { ${CALL} }\nPOST = async () => {}`,
            },
            expect: { POST: /reassigns/ },
        },
        {
            name: 'a route file with exports and an exports[...] assignment',
            files: { 'route.ts': "export const GET = 1\nexports['POST'] = async () => {}" },
            expect: { '*': /module\.exports/ },
        },
        {
            name: 'a route file with exports and Object.assign(module.exports, …)',
            files: { 'route.ts': 'export const GET = 1\nObject.assign(module.exports, { POST: async () => {} })' },
            expect: { '*': /module\.exports/ },
        },
        {
            name: "a route file with exports and module['exports'] in a block",
            files: { 'route.ts': "export const GET = 1\n{ module['exports'] = {} }" },
            expect: { '*': /module\.exports/ },
        },
        {
            name: 'a route file with exports and a bare exports passed along',
            files: { 'route.ts': 'export const GET = 1\nObject.assign(exports, {})' },
            expect: { '*': /module\.exports/ },
        },
        {
            name: 'a route file that uses export =',
            files: { 'route.ts': 'const handlers = { async POST() { return Response.json({}) } }\nexport = handlers' },
            expect: { '*': /export =/ },
        },
        {
            name: 'a handler the file destructures a new value into',
            files: {
                'route.ts': `${AUTHORIZE}${DECLS}export async function POST() { ${CALL} }\n;[POST] = [async () => {}]`,
            },
            expect: { POST: /reassigns/ },
        },
        {
            name: 'a handler the file object-destructures a new value into',
            files: {
                'route.ts': `${AUTHORIZE}${DECLS}export async function POST() { ${CALL} }\n;({ open: POST } = { open: async () => {} })`,
            },
            expect: { POST: /reassigns/ },
        },
        {
            name: 'a handler a shorthand destructuring assigns',
            files: {
                'route.ts': `${AUTHORIZE}${DECLS}export async function POST() { ${CALL} }\n;({ POST } = { POST: async () => {} })`,
            },
            expect: { POST: /reassigns/ },
        },
        {
            name: 'a handler an array spread target assigns',
            files: { 'route.ts': `${AUTHORIZE}${DECLS}export function PUT() { ${CALL} }\n;[...PUT] = []` },
            expect: { PUT: /reassigns/ },
        },
        {
            name: 'a handler a for-of loop assigns',
            files: { 'route.ts': `${AUTHORIZE}${DECLS}export async function POST() { ${CALL} }\nfor (POST of []) {}` },
            expect: { POST: /reassigns/ },
        },
        {
            name: 'a handler a destructuring default assigns',
            files: {
                'route.ts': `${AUTHORIZE}${DECLS}export async function POST() { ${CALL} }\n;[POST = async () => {}] = []`,
            },
            expect: { POST: /reassigns/ },
        },
        {
            name: 'a handler a spread target assigns',
            files: { 'route.ts': `${AUTHORIZE}${DECLS}export function DELETE() { ${CALL} }\n;({ ...DELETE } = {})` },
            expect: { DELETE: /reassigns/ },
        },
        {
            name: 'a re-export with a .ts and a .js beside each other',
            files: {
                'route.ts': "export { POST } from './impl'",
                'impl.ts': `${AUTHORIZE}${DECLS}export async function POST() { ${CALL} }`,
                'impl.js': 'export async function POST() {}',
            },
            expect: { POST: /could load any of impl\.ts, impl\.js/ },
        },
        {
            name: 'a re-export of the route itself',
            files: { 'route.ts': "export { POST } from './route'" },
            expect: { POST: /leads back to itself/ },
        },
        {
            name: 'a re-export cycle through two modules',
            files: {
                'route.ts': "export { POST } from './a'",
                'a.ts': "export { POST } from './b'",
                'b.ts': "export { POST } from './a'",
            },
            expect: { POST: /leads back to itself/ },
        },
        {
            name: 'a re-export TypeScript reads from impl/index.ts while the bundler loads impl.mjs',
            files: {
                'route.ts': "export { POST } from './impl'",
                'impl.mjs': 'export async function POST() {}',
                'impl/index.ts': `${AUTHORIZE}${DECLS}export async function POST() { ${CALL} }`,
            },
            expect: { POST: /could load any of impl\.mjs, impl\/index\.ts/ },
        },
        {
            name: 'a re-export into a directory whose package.json the bundler may follow',
            files: {
                'route.ts': "export { POST } from './impl'",
                'impl/package.json': JSON.stringify({ types: './index.ts', main: './served.js' }),
                'impl/index.ts': `${AUTHORIZE}${DECLS}export async function POST() { ${CALL} }`,
                'impl/served.js': 'export async function POST() {}',
            },
            expect: { POST: /could load any of impl\/index\.ts, impl\/package\.json/ },
        },
        {
            name: 'a route file that is no module at all',
            files: { 'route.ts': 'const x = 1' },
            expect: { '*': /not an ES module/ },
        },
        {
            name: 'export * into a CommonJS module',
            files: { 'route.ts': "export * from './impl.js'", 'impl.js': 'module.exports = { POST: async () => {} }' },
            expect: { '*': /not an ES module/ },
        },
        {
            name: 'a route file that assigns exports.X',
            files: { 'route.ts': 'exports.DELETE = async () => {}' },
            expect: { '*': /module\.exports/ },
        },
    ]

    it.each(cases)('$name', ({ files, expect: expected }) => {
        expectVerdicts(verdicts(files), expected)
    })
})

describe("what counts as a handler's own path", () => {
    const cases: Array<{ name: string; files: Record<string, string>; expect: Outcome }> = [
        { name: 'a direct call', files: post(CALL), expect: 'authorized' },
        {
            name: "'authorize(' in a string",
            files: post(`return Response.json({ why: 'authorize(' })`),
            expect: 'open',
        },
        { name: "'authorize(' in a template", files: post('return `authorize(actor)`'), expect: 'open' },
        { name: 'authorize(...) in a comment', files: post(`// ${CALL}\n/* ${CALL} */`), expect: 'open' },
        { name: 'under if (false)', files: post(`if (false) ${CALL}`), expect: 'open' },
        { name: 'under if (0)', files: post(`if (0) { ${CALL} }`), expect: 'open' },
        { name: "under if ('')", files: post(`if ('') ${CALL}`), expect: 'open' },
        { name: 'under if (!true)', files: post(`if (!true) ${CALL}`), expect: 'open' },
        { name: 'under if (void 0)', files: post(`if (void 0) ${CALL}`), expect: 'open' },
        { name: 'under if (null)', files: post(`if (null) ${CALL}`), expect: 'open' },
        { name: 'under if (undefined)', files: post(`if (undefined) ${CALL}`), expect: 'open' },
        {
            name: 'under a const bound to false',
            files: post(`if (NEVER) ${CALL}`, 'const NEVER = false\n'),
            expect: 'open',
        },
        {
            name: 'under a const bound to a const bound to false',
            files: post(`if (OFF) ${CALL}`, 'const NEVER = false\nconst OFF = NEVER\n'),
            expect: 'open',
        },
        {
            name: 'under a let bound to false (could change)',
            files: post(`if (maybe) ${CALL}`, 'let maybe = false\n'),
            expect: 'authorized',
        },
        { name: 'in the else of if (true)', files: post(`if (true) {} else ${CALL}`), expect: 'open' },
        { name: 'in the then of if (true)', files: post(`if (true) ${CALL}`), expect: 'authorized' },
        { name: 'in the else of if (false)', files: post(`if (false) {} else ${CALL}`), expect: 'authorized' },
        { name: 'under an unknown condition', files: post(`if (cond) ${CALL}`), expect: 'authorized' },
        { name: 'in the condition itself', files: post(`if (${CALL}) {}`), expect: 'authorized' },
        { name: 'right of false &&', files: post(`false && ${CALL}`), expect: 'open' },
        { name: 'right of true ||', files: post(`true || ${CALL}`), expect: 'open' },
        { name: "right of 'x' ??", files: post(`'x' ?? ${CALL}`), expect: 'open' },
        { name: 'right of null ??', files: post(`null ?? ${CALL}`), expect: 'authorized' },
        { name: 'right of cond &&', files: post(`cond && ${CALL}`), expect: 'authorized' },
        { name: 'right of true &&', files: post(`true && ${CALL}`), expect: 'authorized' },
        { name: 'right of false ||', files: post(`false || ${CALL}`), expect: 'authorized' },
        { name: 'right of an unknown ??', files: post(`cond ?? ${CALL}`), expect: 'authorized' },
        { name: 'right of a const string ??', files: post(`OK ?? ${CALL}`, "const OK = 'yes'\n"), expect: 'open' },
        { name: 'right of a const false ??', files: post(`NO ?? ${CALL}`, 'const NO = false\n'), expect: 'open' },
        {
            name: 'right of a const null ??',
            files: post(`NONE ?? ${CALL}`, 'const NONE = null\n'),
            expect: 'authorized',
        },
        {
            name: 'right of a let string ??',
            files: post(`ok ?? ${CALL}`, "let ok: string | null = 'yes'\n"),
            expect: 'authorized',
        },
        { name: 'right of undefined ??', files: post(`undefined ?? ${CALL}`), expect: 'authorized' },
        { name: 'the false arm of true ? :', files: post(`true ? 1 : ${CALL}`), expect: 'open' },
        { name: 'the true arm of false ? :', files: post(`false ? ${CALL} : 1`), expect: 'open' },
        { name: 'either arm of an unknown ? :', files: post(`cond ? 1 : ${CALL}`), expect: 'authorized' },
        { name: 'in the condition of an unknown ? :', files: post(`;(${CALL}) ? 1 : 2`), expect: 'authorized' },
        { name: 'the true arm of true ? :', files: post(`true ? ${CALL} : 1`), expect: 'authorized' },
        { name: 'in while (false)', files: post(`while (false) ${CALL}`), expect: 'open' },
        { name: 'in while (cond)', files: post(`while (cond) ${CALL}`), expect: 'authorized' },
        { name: 'in a while condition', files: post(`while (${CALL}) {}`), expect: 'authorized' },
        { name: 'in for (;false;)', files: post(`for (;false;) ${CALL}`), expect: 'open' },
        { name: 'in for (;;) with a break first', files: post(`for (;;) { break; ${CALL} }`), expect: 'open' },
        { name: 'in a for initializer', files: post(`for (let i = ${CALL}; cond; ) {}`), expect: 'authorized' },
        { name: 'in a for condition', files: post(`for (; ${CALL}; ) {}`), expect: 'authorized' },
        { name: 'in a for incrementor', files: post(`for (; cond; ${CALL}) {}`), expect: 'authorized' },
        { name: 'in a for body', files: post(`for (let i = 0; i < 1; i++) ${CALL}`), expect: 'authorized' },
        { name: 'in a for-of body', files: post(`for (const x of [1]) ${CALL}`), expect: 'authorized' },
        { name: 'in a for-in expression', files: post(`for (const k in ${CALL}) {}`), expect: 'authorized' },
        { name: 'in a do-while body', files: post(`do { ${CALL} } while (false)`), expect: 'authorized' },
        { name: 'in a do-while condition', files: post(`do {} while (${CALL})`), expect: 'authorized' },
        {
            name: 'in a for-of body after continue',
            files: post(`for (const x of [1]) { continue; ${CALL} }`),
            expect: 'open',
        },
        { name: 'in a switch case', files: post(`switch (cond) { case true: ${CALL}; break }`), expect: 'authorized' },
        { name: 'in a switch subject', files: post(`switch (${CALL}) { default: break }`), expect: 'authorized' },
        { name: 'in a switch case label', files: post(`switch (cond) { case ${CALL}: break }`), expect: 'authorized' },
        {
            name: 'in a switch case after its break',
            files: post(`switch (cond) { default: break; ${CALL} }`),
            expect: 'open',
        },
        { name: 'in a labeled block', files: post(`outer: { ${CALL} }`), expect: 'authorized' },
        {
            name: 'after a switch whose every clause returns, with a default',
            files: post(`switch (cond) { case true: return 1; default: return 2 }\n${CALL}`),
            expect: 'open',
        },
        {
            name: 'after a switch whose clauses fall through to a return',
            files: post(`switch (cond) { case true: default: return 2 }\n${CALL}`),
            expect: 'open',
        },
        {
            name: 'after a switch with no default',
            files: post(`switch (cond) { case true: return 1 }\n${CALL}`),
            expect: 'authorized',
        },
        {
            name: 'after a switch a clause breaks out of',
            files: post(`switch (cond) { case true: break; default: return 2 }\n${CALL}`),
            expect: 'authorized',
        },
        {
            name: 'after a switch whose last clause falls off the end',
            files: post(`switch (cond) { default: return 2; case true: }\n${CALL}`),
            expect: 'authorized',
        },
        {
            name: 'after a switch whose inner loop breaks (not out of the switch)',
            files: post(`switch (cond) { default: for (;;) { break } return 2 }\n${CALL}`),
            expect: 'open',
        },
        { name: 'after while (true) that returns', files: post(`while (true) { return 1 }\n${CALL}`), expect: 'open' },
        { name: 'after for (;;) that returns', files: post(`for (;;) { return 1 }\n${CALL}`), expect: 'open' },
        {
            name: 'after for (; true;) that returns',
            files: post(`for (; true; ) { return 1 }\n${CALL}`),
            expect: 'open',
        },
        {
            name: 'after while (true) that can break',
            files: post(`while (true) { if (cond) break; return 1 }\n${CALL}`),
            expect: 'authorized',
        },
        {
            name: 'after while (true) whose body is a break',
            files: post(`while (true) break\n${CALL}`),
            expect: 'authorized',
        },
        {
            name: 'after while (true) whose only break is in an inner loop',
            files: post(`while (true) { for (;;) { break } return 1 }\n${CALL}`),
            expect: 'open',
        },
        {
            name: 'after while (true) whose inner loop breaks it by label',
            files: post(`outer: while (true) { for (;;) { break outer } }\n${CALL}`),
            expect: 'authorized',
        },
        {
            // Invalid (a break cannot cross a function), but it parses, and must not count as leaving the loop.
            name: 'after while (true) whose only bare break is in a nested function',
            files: post(`while (true) { ;(() => { break })(); return 1 }\n${CALL}`),
            expect: 'open',
        },
        {
            name: 'after while (cond) that returns',
            files: post(`while (cond) { return 1 }\n${CALL}`),
            expect: 'authorized',
        },
        { name: 'after do that returns', files: post(`do { return 1 } while (cond)\n${CALL}`), expect: 'open' },
        {
            name: 'after do that continues',
            files: post(`do { continue } while (false)\n${CALL}`),
            expect: 'authorized',
        },
        {
            name: 'after do whose only continue is in an inner loop',
            files: post(`do { for (const x of [1]) { continue } return 1 } while (cond)\n${CALL}`),
            expect: 'open',
        },
        { name: 'after do-while (true)', files: post(`do {} while (true)\n${CALL}`), expect: 'open' },
        {
            name: 'after do-while (true) that breaks',
            files: post(`do { break } while (true)\n${CALL}`),
            expect: 'authorized',
        },
        {
            name: 'after do-while (cond) with an empty body',
            files: post(`do {} while (cond)\n${CALL}`),
            expect: 'authorized',
        },
        { name: 'after a labeled block that returns', files: post(`l: { return 1 }\n${CALL}`), expect: 'open' },
        {
            name: 'after a labeled block a break names',
            files: post(`l: { if (cond) break l; return 1 }\n${CALL}`),
            expect: 'authorized',
        },
        {
            name: 'after a labeled if a break names',
            files: post(`l: if (cond) { break l } else { return 1 }\n${CALL}`),
            expect: 'authorized',
        },
        {
            name: 'after a labeled try a break names',
            files: post(`l: try { break l } finally { return 1 }\n${CALL}`),
            expect: 'authorized',
        },
        {
            name: 'after a labeled try whose catch a break names',
            files: post(`l: try { return 1 } catch { break l }\n${CALL}`),
            expect: 'authorized',
        },
        {
            name: 'after a labeled try that returns',
            files: post(`l: try { return 1 } catch { return 2 }\n${CALL}`),
            expect: 'open',
        },
        {
            name: 'after a labeled block whose if returns both ways',
            files: post(`l: if (cond) { return 1 } else { return 2 }\n${CALL}`),
            expect: 'open',
        },
        {
            name: 'after a labeled if (true) that returns',
            files: post(`l: if (true) { return 1 }\n${CALL}`),
            expect: 'open',
        },
        {
            name: 'after a labeled if (false) whose else returns',
            files: post(`l: if (false) {} else { return 1 }\n${CALL}`),
            expect: 'open',
        },
        {
            name: 'after a labeled while (true) a break names',
            files: post(`l: while (true) { break l }\n${CALL}`),
            expect: 'authorized',
        },
        {
            name: 'after a labeled while (true) that returns',
            files: post(`l: while (true) { return 1 }\n${CALL}`),
            expect: 'open',
        },
        {
            name: 'after a labeled do whose continue names it',
            files: post(`l: do { if (cond) continue l; return 1 } while (false)\n${CALL}`),
            expect: 'authorized',
        },
        {
            name: 'after a labeled switch a break names',
            files: post(`l: switch (cond) { default: if (cond) break l; return 1 }\n${CALL}`),
            expect: 'authorized',
        },
        {
            name: 'after nested labels, a break naming the outer',
            files: post(`a: b: { break a }\n${CALL}`),
            expect: 'authorized',
        },
        {
            name: 'after nested labels, a break naming the inner',
            files: post(`a: b: { break b }\n${CALL}`),
            expect: 'authorized',
        },
        { name: 'after nested labels that return', files: post(`a: b: { return 1 }\n${CALL}`), expect: 'open' },
        {
            name: 'in a do condition after a body that returns',
            files: post(`do { return 1 } while (${CALL})`),
            expect: 'open',
        },
        {
            name: 'in a do condition after a body that can continue',
            files: post(`do { if (cond) continue; return 1 } while (${CALL})`),
            expect: 'authorized',
        },
        {
            name: 'in a labeled do condition a continue names',
            files: post(`l: do { for (;;) { continue l } } while (${CALL})`),
            expect: 'authorized',
        },
        {
            name: 'in a do condition after a body that falls through',
            files: post(`do {} while (${CALL})`),
            expect: 'authorized',
        },
        {
            name: 'in a for incrementor after a body that returns',
            files: post(`for (;; ${CALL}) { return 1 }`),
            expect: 'open',
        },
        {
            name: 'in a for incrementor after a body that can continue',
            files: post(`for (;; ${CALL}) { if (cond) continue; return 1 }`),
            expect: 'authorized',
        },
        { name: 'in a constant if condition that calls', files: post(`if (void ${CALL}) {}`), expect: 'authorized' },
        {
            name: 'in a constant while condition that calls',
            files: post(`while (void ${CALL}) {}`),
            expect: 'authorized',
        },
        { name: 'in a constant ?: condition that calls', files: post(`;(void ${CALL}) ? 1 : 2`), expect: 'authorized' },
        { name: 'left of a dead &&', files: post(`;(void ${CALL}) && 1`), expect: 'authorized' },
        { name: 'after return', files: post(`return Response.json({})\n${CALL}`), expect: 'open' },
        { name: 'after throw', files: post(`throw new Error('no')\n${CALL}`), expect: 'open' },
        { name: 'in the returned expression', files: post(`return ${CALL}`), expect: 'authorized' },
        { name: 'in the thrown expression', files: post(`throw ${CALL}`), expect: 'authorized' },
        { name: 'after a block that returns', files: post(`{ return 1 }\n${CALL}`), expect: 'open' },
        {
            name: 'after an if whose both arms return',
            files: post(`if (cond) return 1\nelse return 2\n${CALL}`),
            expect: 'open',
        },
        { name: 'after an if (true) that returns', files: post(`if (true) return 1\n${CALL}`), expect: 'open' },
        {
            name: 'after an if (false) whose else returns',
            files: post(`if (false) {} else return 2\n${CALL}`),
            expect: 'open',
        },
        { name: 'after an if (false) with no else', files: post(`if (false) return 1\n${CALL}`), expect: 'authorized' },
        {
            name: 'after an if with one arm returning',
            files: post(`if (cond) return 1\n${CALL}`),
            expect: 'authorized',
        },
        {
            name: 'after an if/else where only one arm returns',
            files: post(`if (cond) return 1\nelse {}\n${CALL}`),
            expect: 'authorized',
        },
        {
            name: 'after an if/else where only the else returns',
            files: post(`if (cond) {}\nelse return 1\n${CALL}`),
            expect: 'authorized',
        },
        {
            name: 'after try/catch that both return',
            files: post(`try { return 1 } catch { return 2 }\n${CALL}`),
            expect: 'open',
        },
        {
            name: 'after try that returns with no catch',
            files: post(`try { return 1 } finally {}\n${CALL}`),
            expect: 'open',
        },
        { name: 'after a finally that returns', files: post(`try {} finally { return 1 }\n${CALL}`), expect: 'open' },
        {
            name: 'after a try that returns, catch that does not',
            files: post(`try { return 1 } catch {}\n${CALL}`),
            expect: 'authorized',
        },
        { name: 'inside a try whose catch swallows it', files: post(`try { ${CALL} } catch {}`), expect: 'open' },
        {
            name: 'inside a try whose catch can fall through',
            files: post(`try { ${CALL} } catch (e) { if (cond) throw e }`),
            expect: 'open',
        },
        {
            name: 'inside a try whose catch rethrows',
            files: post(`try { ${CALL} } catch (e) { throw e }`),
            expect: 'authorized',
        },
        {
            name: 'inside a try whose catch returns (a response the scan cannot read: a 403 or a 200)',
            files: post(`try { ${CALL} } catch { return new Response(null, { status: 403 }) }`),
            expect: 'open',
        },
        {
            name: 'an async helper whose catch returns, awaited (the helper resolves, the handler goes on)',
            files: post('await check()', `async function check() { try { ${CALL} } catch { return } }\n`),
            expect: 'open',
        },
        {
            name: 'inside a try whose catch returns only from a nested function, then rethrows',
            files: post(`try { ${CALL} } catch (e) { const f = () => { return 1 }; throw e }`),
            expect: 'authorized',
        },
        { name: 'inside a try with only a finally', files: post(`try { ${CALL} } finally {}`), expect: 'authorized' },
        {
            name: 'inside a try whose finally returns in its place',
            files: post(`try { ${CALL} } finally { return new Response() }`),
            expect: 'open',
        },
        {
            name: 'inside a catch whose finally returns in its place',
            files: post(`try {} catch { ${CALL} } finally { return new Response() }`),
            expect: 'open',
        },
        {
            name: 'inside a try whose catch breaks out of a labeled block',
            files: post(`out: { try { ${CALL} } catch { break out } }\nreturn new Response()`),
            expect: 'open',
        },
        {
            name: 'inside a try whose catch breaks out of a do-while (false)',
            files: post(`do { try { ${CALL} } catch { break } } while (false)`),
            expect: 'open',
        },
        {
            name: 'inside a try whose catch continues its loop',
            files: post(`for (const x of [1]) { try { ${CALL} } catch { continue } }`),
            expect: 'open',
        },
        {
            name: 'inside a try whose catch breaks only an inner loop, then rethrows',
            files: post(`try { ${CALL} } catch (e) { for (;;) { break } throw e }`),
            expect: 'authorized',
        },
        {
            name: 'inside a try whose finally may return in its place',
            files: post(`try { ${CALL} } finally { if (cond) return new Response() }`),
            expect: 'open',
        },
        {
            name: 'inside a try nested in a try whose catch swallows it',
            files: post(`try { try { ${CALL} } finally {} } catch {}`),
            expect: 'open',
        },
        { name: 'inside catch', files: post(`try {} catch { ${CALL} }`), expect: 'authorized' },
        { name: 'inside finally', files: post(`try {} finally { ${CALL} }`), expect: 'authorized' },
        { name: 'in a variable initializer', files: post(`const x = ${CALL}`), expect: 'authorized' },
        {
            name: 'in a destructuring default (runs only when missing)',
            files: post(`const { a = ${CALL} } = {} as { a?: 1 }`),
            expect: 'open',
        },
        {
            name: 'in a parameter default',
            files: { 'route.ts': `${AUTHORIZE}${DECLS}export async function POST(request = ${CALL}) {}` },
            expect: 'open',
        },
        { name: 'nested inside another call’s argument', files: post(`Response.json(${CALL})`), expect: 'authorized' },
        {
            name: 'in a callback passed to a wrapper',
            files: post(`return wrap(async () => { ${CALL} })`, 'declare const wrap: Function\n'),
            expect: 'authorized',
        },
        {
            name: 'in a function expression passed to a wrapper',
            files: post(`return wrap(async function () { ${CALL} })`, 'declare const wrap: Function\n'),
            expect: 'authorized',
        },
        { name: 'in a callback passed to forEach', files: post(`;[1].forEach(() => ${CALL})`), expect: 'authorized' },
        {
            name: 'in a callback passed to a method whose result is returned',
            files: post(`return [1].map(() => ${CALL})`),
            expect: 'authorized',
        },
        { name: 'in a Promise executor', files: post(`await new Promise(() => ${CALL})`), expect: 'authorized' },
        { name: 'in an IIFE', files: post(`;(() => { ${CALL} })()`), expect: 'authorized' },
        {
            name: 'in a closure that is never called',
            files: post(`const check = () => ${CALL}\nreturn typeof check`),
            expect: 'open',
        },
        {
            name: 'in a closure that is called',
            files: post(`const check = () => ${CALL}\ncheck()`),
            expect: 'authorized',
        },
        {
            name: 'in a let closure that is called (could be reassigned)',
            files: post(`let check = () => ${CALL}\ncheck()`),
            expect: 'open',
        },
        {
            name: 'in a closure passed by name to a wrapper',
            files: post(`const check = async () => { ${CALL} }\nreturn wrap(check)`, 'declare const wrap: Function\n'),
            expect: 'authorized',
        },
        {
            name: 'in a same-file function declaration that is called',
            files: post('check()', `function check() { ${CALL} }\n`),
            expect: 'authorized',
        },
        {
            name: 'in a same-file function declared after the call',
            files: post('return check()\nfunction check() { ' + CALL + ' }'),
            expect: 'authorized',
        },
        {
            name: 'in a same-file function that is never called',
            files: post('return 1', `function check() { ${CALL} }\n`),
            expect: 'open',
        },
        {
            name: 'in a same-file generator that is called',
            files: post('check()', `function* check() { ${CALL} }\n`),
            expect: 'open',
        },
        {
            name: 'in a same-file async generator that is called',
            files: post('check()', `async function* check() { ${CALL} }\n`),
            expect: 'open',
        },
        {
            name: 'in a generator expression that is called',
            files: post('check()', `const check = function* () { ${CALL} }\n`),
            expect: 'open',
        },
        {
            name: 'in a generator passed to a wrapper',
            files: post(`return wrap(function* () { ${CALL} })`, 'declare const wrap: Function\n'),
            expect: 'open',
        },
        {
            name: 'in a same-file function two calls deep, through a cycle',
            files: post('a()', `function a(): void { b() }\nfunction b(): void { if (cond) a(); ${CALL} }\n`),
            expect: 'authorized',
        },
        {
            name: 'in a nested function declaration that is never called',
            files: post(`function check() { ${CALL} }\nreturn 1`),
            expect: 'open',
        },
        {
            name: 'in an object method that is called',
            files: post(`const h = { run() { ${CALL} } }\nh.run()`),
            expect: 'open',
        },
        { name: 'in a class body', files: post(`class C { static { ${CALL} } }\nnew C()`), expect: 'open' },
        {
            name: 'in a class expression (not followed, though a static block would run)',
            files: post(`const C = class { static { ${CALL} } }\nreturn C`),
            expect: 'open',
        },
        {
            name: 'an import type clause of authorize',
            files: {
                'route.ts': `import type { authorize } from '@sssb/kit/authz/authorize'\n${DECLS}export async function POST() { ${CALL} }`,
            },
            expect: 'open',
        },
        {
            name: 'a same-file helper the file reassigns',
            files: post('check()', `function check() { ${CALL} }\ncheck = () => {}\n`),
            expect: 'open',
        },
        {
            name: 'a same-file helper a for-in loop assigns',
            files: post('check()', `function check() { ${CALL} }\nfor (check in {}) {}\n`),
            expect: 'open',
        },
        {
            name: 'a same-file helper the file increments (still a write)',
            files: post('check()', `function check() { ${CALL} }\ncheck++\n`),
            expect: 'open',
        },
        {
            name: 'an overloaded same-file helper',
            files: post(
                'check(1)',
                `function check(a: string): void\nfunction check(a: number): void\nfunction check(a: unknown) { ${CALL} }\n`,
            ),
            expect: 'authorized',
        },
        {
            name: 'a type-only import of authorize',
            files: {
                'route.ts': `import { type authorize } from '@sssb/kit/authz/authorize'\n${DECLS}export async function POST() { ${CALL} }`,
            },
            expect: 'open',
        },
        {
            name: 'in a helper imported from another module',
            files: {
                ...post('check()', "import { check } from './helper'\n"),
                'helper.ts': `${AUTHORIZE}${DECLS}export function check() { ${CALL} }`,
            },
            expect: 'open',
        },
        {
            name: 'a local function named authorize',
            files: {
                'route.ts': `${DECLS}function authorize(..._: unknown[]) {}\nexport async function POST() { ${CALL} }`,
            },
            expect: 'open',
        },
        {
            name: 'a local function named authorize that calls the real one',
            files: {
                'route.ts': `import { authorize as real } from '@sssb/kit/authz/authorize'\n${DECLS}function authorize(who: never, ...rest: never[]) { real(who, ...rest) }\nexport async function POST() { ${CALL} }`,
            },
            expect: 'authorized',
        },
        {
            // safeinsights/sssb#364: the actor is the first argument, and a spread hides which one that is.
            name: 'a local function named authorize that spreads what it is handed into the real one',
            files: {
                'route.ts': `import { authorize as real } from '@sssb/kit/authz/authorize'\n${DECLS}function authorize(...a: never[]) { real(...a) }\nexport async function POST() { ${CALL} }`,
            },
            expect: 'open',
        },
        {
            name: 'authorize imported from another module',
            files: {
                'route.ts': `import { authorize } from './my-authz'\n${DECLS}export async function POST() { ${CALL} }`,
            },
            expect: 'open',
        },
        {
            name: 'authorize imported under another name',
            files: {
                'route.ts': `import { authorize as az } from '@sssb/kit/authz/authorize'\n${DECLS}export async function POST() { az(actor, 'update', subject) }`,
            },
            expect: 'authorized',
        },
        {
            name: 'a different SSSB export imported as authorize',
            files: {
                'route.ts': `import { canInActiveOrg as authorize } from '@sssb/kit/authz/authorize'\n${DECLS}export async function POST() { ${CALL} }`,
            },
            expect: 'open',
        },
        {
            name: 'authorize through a namespace import of SSSB',
            files: {
                'route.ts': `import * as authz from '@sssb/kit/authz/authorize'\n${DECLS}export async function POST() { authz.authorize(actor, 'update', subject) }`,
            },
            expect: 'authorized',
        },
        {
            name: 'another export through a namespace import of SSSB',
            files: {
                'route.ts': `import * as authz from '@sssb/kit/authz/authorize'\n${DECLS}export async function POST() { authz.canInActiveOrg(actor) }`,
            },
            expect: 'open',
        },
        {
            name: 'authorize through a namespace import of another module',
            files: {
                'route.ts': `import * as authz from './my-authz'\n${DECLS}export async function POST() { authz.authorize(actor, 'update', subject) }`,
            },
            expect: 'open',
        },
        {
            name: 'authorize as a property of something that is not an import',
            files: {
                'route.ts': `${DECLS}declare const authz: { authorize: Function }\nexport async function POST() { authz.authorize(actor) }`,
            },
            expect: 'open',
        },
    ]

    it.each(cases)('$name', ({ files, expect: expected }) => {
        expectVerdicts(verdicts(files), { POST: expected })
    })

    it("a call in one handler is not on another handler's path", () => {
        expectVerdicts(
            verdicts({
                'route.ts': `${AUTHORIZE}${DECLS}export async function PATCH() { ${CALL} }\nexport async function DELETE() {}\nexport async function GET() { ${CALL} }`,
            }),
            { PATCH: 'authorized', DELETE: 'open', GET: 'authorized' },
        )
    })

    it('two handlers sharing a same-file helper both reach what it calls', () => {
        expectVerdicts(
            verdicts({
                'route.ts': `${AUTHORIZE}${DECLS}function check() { ${CALL} }\nexport async function PATCH() { check() }\nexport async function DELETE() { check() }`,
            }),
            { PATCH: 'authorized', DELETE: 'authorized' },
        )
    })

    it('the authorize modules are an option, so an adopter can name its own', () => {
        const files = {
            'route.ts': `import { authorize } from '@acme/authz'\n${DECLS}export async function POST() { ${CALL} }`,
        }
        expectVerdicts(verdicts(files), { POST: 'open' })
        // Counted by the file it resolves to (safeinsights/sssb#478), so the package is installed.
        const installed = {
            ...files,
            'node_modules/@acme/authz/package.json': JSON.stringify({
                name: '@acme/authz',
                exports: { '.': './a.ts' },
            }),
            'node_modules/@acme/authz/a.ts': 'export function authorize(..._args: unknown[]): void {}\n',
        }
        expectVerdicts(verdicts(files, undefined, { authorizeModules: ['@acme/authz'] }), { POST: 'open' })
        expectVerdicts(verdicts(installed, undefined, { authorizeModules: ['@acme/authz'] }), { POST: 'authorized' })
    })

    it('a JSDoc @import in a route.js is a type, not the choke point, and does not stop the scan', () => {
        const route = scanTree({
            'route.js':
                "/** @import { authorize } from '@sssb/kit/authz/authorize' */\nexport async function POST() { authorize() }",
        })[0]
        expect(route?.handlers.map((h) => [h.verb, outcome(h)])).toEqual([['POST', 'open']])
    })

    it('a route.js helper declared twice, or also as a var, is not followed: the last one is what runs', () => {
        const twice = scanTree({
            'route.js': `${AUTHORIZE}export async function POST() { function check() { authorize() } function check() {} check() }`,
        })[0]
        expect(twice?.handlers.map((h) => outcome(h))).toEqual(['open'])
        const asVar = scanTree({
            'route.js': `${AUTHORIZE}export async function POST() { function check() { authorize() } var check = () => {}; check() }`,
        })[0]
        expect(asVar?.handlers.map((h) => outcome(h))).toEqual(['open'])
        // A var in a nested block is hoisted to the function, so it is the same name.
        const hoisted = scanTree({
            'route.js': `${AUTHORIZE}export async function POST(c) { function check() { authorize() } if (c) { var check = () => {} } check() }`,
        })[0]
        expect(hoisted?.handlers.map((h) => outcome(h))).toEqual(['open'])
    })

    it('a route.js handler declared twice in its scope is refused', () => {
        const route = scanTree({
            'route.js': `${AUTHORIZE}export async function POST() { authorize() }\nfunction POST() {}`,
        })[0]
        expect(route?.handlers[0]?.refusal).toMatch(/declared more than once/)
    })

    it('a route.js that reassigns its handler is refused', () => {
        const route = scanTree({
            'route.js': `${AUTHORIZE}export async function POST() { authorize() }\nPOST = async () => {}`,
        })[0]
        expect(route?.handlers[0]?.refusal).toMatch(/reassigns/)
    })

    it('reads a route.js the same way', () => {
        const route = scanTree({
            'route.js': `${AUTHORIZE}import { auth } from './auth'\nexport async function POST() { authorize(await auth.requireUser()) }\nexport function DELETE() {}`,
        })[0]
        expect(route?.handlers.map((h) => [h.verb, outcome(h)])).toEqual([
            ['POST', 'authorized'],
            ['DELETE', 'open'],
        ])
    })
})

describe("a denial counts only when it reaches the handler's outcome", () => {
    // `authorize` throws synchronously. Inside an async function that throw becomes a rejection of the function's
    // promise, so it stops the handler only if the handler awaits or returns that promise. A floating one is an
    // unhandled rejection, and the handler goes on to mutate (ADR-0012, addendum of 2026-11-18).
    const ASYNC = `async function check() { ${CALL} }\n`
    const SYNC = `function checkSync() { ${CALL} }\n`
    const RELAY = `${ASYNC}function relay() { return check() }\n`
    const OUTER = `${ASYNC}async function outer() { await check() }\n`
    const EARLY = `async function early() { ${CALL}; await Promise.resolve() }\n`
    const EXTERNS = 'declare const wrap: Function\ndeclare const load: () => Promise<unknown>\n'
    const cases: Array<{ name: string; files: Record<string, string>; expect: Outcome }> = [
        // Floating: the scan used to count every one of these.
        { name: 'an async helper called and not awaited', files: post('check()', ASYNC), expect: 'open' },
        {
            name: 'an async helper that authorizes before its first await, not awaited',
            files: post('early()', EARLY),
            expect: 'open',
        },
        { name: 'an async helper behind void', files: post('void check()', ASYNC), expect: 'open' },
        { name: 'an async helper chained with .then', files: post('check().then(() => 1)', ASYNC), expect: 'open' },
        { name: 'an async helper chained with .catch', files: post('check().catch(() => {})', ASYNC), expect: 'open' },
        {
            name: 'an awaited .then chain on an async helper (a chain is not followed)',
            files: post('await check().then(() => 1)', ASYNC),
            expect: 'open',
        },
        {
            name: 'an async helper whose promise is stored, then awaited later',
            files: post('const pending = check()\nawait pending', ASYNC),
            expect: 'open',
        },
        { name: 'an async helper left of &&', files: post('await (check() && 1)', ASYNC), expect: 'open' },
        { name: 'an async IIFE not awaited', files: post(`;(async () => { ${CALL} })()`), expect: 'open' },
        {
            name: 'an async IIFE that awaits the helper, itself not awaited',
            files: post(';(async () => { await check() })()', ASYNC),
            expect: 'open',
        },
        {
            name: 'an async closure called and not awaited',
            files: post(`const run = async () => { ${CALL} }\nrun()`),
            expect: 'open',
        },
        {
            name: 'an async helper awaited inside an async helper the handler does not await',
            files: post('outer()', OUTER),
            expect: 'open',
        },
        {
            name: "a sync helper returning an async helper's promise, not awaited",
            files: post('relay()', RELAY),
            expect: 'open',
        },
        {
            name: 'a callback to .then, not awaited',
            files: post(`load().then(() => ${CALL})`, EXTERNS),
            expect: 'open',
        },
        {
            name: 'an async callback to a wrapper whose result is dropped',
            files: post(`wrap(async () => { ${CALL} })`, EXTERNS),
            expect: 'open',
        },
        {
            name: 'a sync callback to a wrapper whose result is dropped (the wrapper may defer it)',
            files: post(`wrap(() => { ${CALL} })`, EXTERNS),
            expect: 'open',
        },
        {
            name: 'an async helper by name to a wrapper whose result is dropped',
            files: post('wrap(check)', ASYNC + EXTERNS),
            expect: 'open',
        },
        {
            name: 'an async helper returned from a callback whose wrapper is dropped',
            files: post('wrap(() => check())', ASYNC + EXTERNS),
            expect: 'open',
        },
        { name: 'a timer callback', files: post(`setTimeout(() => ${CALL}, 0)`), expect: 'open' },
        { name: 'a Promise executor not awaited', files: post(`new Promise(() => ${CALL})`), expect: 'open' },
        {
            name: 'an async callback to forEach, though the forEach is awaited',
            files: post(`await [1].forEach(async () => { ${CALL} })`),
            expect: 'open',
        },
        {
            name: 'an async callback to map, though the map is returned',
            files: post(`return [1].map(async () => { ${CALL} })`),
            expect: 'open',
        },
        {
            name: 'an async helper by name to forEach',
            files: post('[1].forEach(check)', ASYNC),
            expect: 'open',
        },
        {
            name: 'an async helper in a try whose catch swallows its rejection',
            files: post('try { await check() } catch {}', ASYNC),
            expect: 'open',
        },
        {
            name: 'a callback to a same-file wrapper, even one that awaits it (a parameter is not followed)',
            files: post(
                `await run(async () => { ${CALL} })`,
                'async function run(fn: () => Promise<void>) { await fn() }\n',
            ),
            expect: 'open',
        },
        {
            name: 'a callback to a let wrapper',
            files: post(`await run(async () => { ${CALL} })`, 'let run = async (fn: Function) => { await fn() }\n'),
            expect: 'open',
        },
        {
            name: 'a callback to a method of a same-file object',
            files: post(
                `await o.run(async () => { ${CALL} })`,
                'const o = { run: async (fn: Function) => { await fn() } }\n',
            ),
            expect: 'open',
        },
        {
            name: 'a callback to a method of a same-file object, by element access',
            files: post(
                `await o['run'](async () => { ${CALL} })`,
                'const o = { run: async (fn: Function) => { await fn() } }\n',
            ),
            expect: 'open',
        },
        {
            name: 'a callback to a same-file class',
            files: post(`await new Runner(async () => { ${CALL} })`, 'class Runner { constructor(fn: Function) {} }\n'),
            expect: 'open',
        },
        {
            name: 'a callback to what a same-file factory returns',
            files: post(
                `await run(async () => { ${CALL} })`,
                'function mk() { return async (fn: Function) => { await fn() } }\nconst run = mk()\n',
            ),
            expect: 'open',
        },
        {
            name: 'a callback to a wrapper destructured from a same-file object',
            files: post(
                `await run(async () => { ${CALL} })`,
                'const { run } = { run: async (fn: Function) => { await fn() } }\n',
            ),
            expect: 'open',
        },
        {
            name: 'a callback to a wrapper destructured from a same-file factory',
            files: post(
                `await run(async () => { ${CALL} })`,
                'function mk() { return { run: async (fn: Function) => { await fn() } } }\nconst { run } = mk()\n',
            ),
            expect: 'open',
        },
        {
            name: 'a callback to a wrapper destructured from a same-file array',
            files: post(
                `await run(async () => { ${CALL} })`,
                'const [run] = [async (fn: Function) => { await fn() }]\n',
            ),
            expect: 'open',
        },
        {
            name: 'a callback to a same-file wrapper chosen by a ternary',
            files: post(
                `await (cond ? run : wrap)(async () => { ${CALL} })`,
                'const run = async (fn: Function) => { await fn() }\ndeclare const wrap: Function\n',
            ),
            expect: 'open',
        },
        {
            name: 'a callback to a same-file wrapper behind a comma',
            files: post(
                `await (0, run)(async () => { ${CALL} })`,
                'const run = async (fn: Function) => { await fn() }\n',
            ),
            expect: 'open',
        },
        {
            name: 'a callback to a variable holding a same-file wrapper or an import',
            files: post(
                `await run(async () => { ${CALL} })`,
                'declare const wrap: Function\nconst run = wrap ?? (async (fn: Function) => { await fn() })\n',
            ),
            expect: 'open',
        },
        {
            name: 'a callback to a long chain of calls on an import, awaited',
            files: post(
                `await client.a().b().c().d().e().f().g().h().i().run(async () => { ${CALL} })`,
                "import { client } from './client'\n",
            ),
            expect: 'authorized',
        },
        {
            name: "a sync callback to a same-file object's own forEach",
            files: post(`o.forEach(() => ${CALL})`, 'const o = { forEach(f: Function) { setTimeout(f) } }\n'),
            expect: 'open',
        },
        {
            name: "a sync callback to a same-file class instance's own forEach",
            files: post(`new Bag().forEach(() => ${CALL})`, 'class Bag { forEach(f: Function) { setTimeout(f) } }\n'),
            expect: 'open',
        },
        {
            name: 'a sync callback to map on an array, its result kept',
            files: post(
                `const rows = ids.map((id) => { ${CALL}; return id })\nreturn Response.json(rows)`,
                'declare const ids: number[]\n',
            ),
            expect: 'authorized',
        },
        {
            name: 'a sync callback to filter on an array',
            files: post(`ids.filter(() => ${CALL})`, 'declare const ids: number[]\n'),
            expect: 'authorized',
        },
        {
            name: 'a sync callback to forEach on rows a same-file async function loaded',
            files: post(
                `const rows = await load()\nrows.forEach(() => ${CALL})`,
                'async function load() { return [1] }\n',
            ),
            expect: 'authorized',
        },
        {
            name: 'a sync callback to map on an iterator, awaited (nothing consumes it)',
            files: post(`await ids.values().map(() => { ${CALL}; return 1 })`, 'declare const ids: number[]\n'),
            expect: 'open',
        },
        {
            name: 'a sync callback to filter on Iterator.from, returned',
            files: post(`return Iterator.from(ids).filter(() => ${CALL})`, 'declare const ids: number[]\n'),
            expect: 'open',
        },
        {
            name: 'a sync callback to forEach on an iterator (forEach runs it in place)',
            files: post(`ids.values().forEach(() => ${CALL})`, 'declare const ids: number[]\n'),
            expect: 'authorized',
        },
        {
            name: 'a callback to a method of a local holding an awaited import',
            files: post(
                `const client = await connect()\nawait client.run(async () => { ${CALL} })`,
                'declare const connect: () => Promise<{ run: Function }>\n',
            ),
            expect: 'authorized',
        },
        {
            name: 'a sync callback to map on an iterator (it runs map lazily)',
            files: post(`ids.values().map(() => { ${CALL}; return 1 })`, 'declare const ids: number[]\n'),
            expect: 'open',
        },
        {
            name: 'a sync callback to an imported namespace forEach (a library, perhaps curried)',
            files: post(`R.forEach(() => ${CALL})`, "import * as R from 'ramda'\n"),
            expect: 'open',
        },
        {
            name: 'a sync callback to forEach on an import',
            files: post(`items.forEach(() => ${CALL})`, "import { items } from './items'\n"),
            expect: 'open',
        },
        {
            name: 'an async callback to forEach by element access, awaited',
            files: post(`await ids['forEach'](async () => { ${CALL} })`, 'declare const ids: number[]\n'),
            expect: 'open',
        },
        {
            name: 'a sync callback to forEach by element access',
            files: post(`ids['forEach'](() => ${CALL})`, 'declare const ids: number[]\n'),
            expect: 'authorized',
        },
        {
            name: 'a sync callback to forEach on a same-file function result',
            files: post(`list().forEach(() => ${CALL})`, 'function list() { return [1] }\n'),
            expect: 'authorized',
        },
        {
            name: 'a callback to a same-file wrapper that drops its promise',
            files: post(`await run(async () => { ${CALL} })`, 'async function run(fn: () => Promise<void>) { fn() }\n'),
            expect: 'open',
        },
        // Reaching the outcome.
        { name: 'an async helper awaited', files: post('await check()', ASYNC), expect: 'authorized' },
        { name: 'an async helper returned', files: post('return check()', ASYNC), expect: 'authorized' },
        { name: 'an async helper returned awaited', files: post('return await check()', ASYNC), expect: 'authorized' },
        {
            name: 'an async helper awaited in a condition',
            files: post('if (await check()) {}', ASYNC),
            expect: 'authorized',
        },
        {
            name: 'an async helper awaited in a variable initializer',
            files: post('const ok = await check()', ASYNC),
            expect: 'authorized',
        },
        {
            name: 'an async helper in an awaited ternary arm',
            files: post('await (cond ? check() : null)', ASYNC),
            expect: 'authorized',
        },
        {
            name: 'an async helper right of an awaited &&',
            files: post('await (cond && check())', ASYNC),
            expect: 'authorized',
        },
        {
            name: 'an async helper right of a returned ??',
            files: post('return cond ?? check()', ASYNC),
            expect: 'authorized',
        },
        {
            name: 'an async helper right of a returned comma',
            files: post('return (0, check())', ASYNC),
            expect: 'authorized',
        },
        {
            name: 'an async helper behind a type assertion, awaited',
            files: post('await (check() as Promise<void>)', ASYNC),
            expect: 'authorized',
        },
        { name: 'an async IIFE awaited', files: post(`await (async () => { ${CALL} })()`), expect: 'authorized' },
        {
            name: 'an async helper awaited inside an async helper the handler awaits',
            files: post('await outer()', OUTER),
            expect: 'authorized',
        },
        {
            name: "a sync helper returning an async helper's promise, returned",
            files: post('return relay()', RELAY),
            expect: 'authorized',
        },
        {
            name: 'an awaited callback to .then',
            files: post(`await load().then(() => ${CALL})`, EXTERNS),
            expect: 'authorized',
        },
        {
            name: 'an async callback to an awaited wrapper',
            files: post(`await wrap(async () => { ${CALL} })`, EXTERNS),
            expect: 'authorized',
        },
        {
            name: 'a sync helper not awaited (it throws in place)',
            files: post('checkSync()', SYNC),
            expect: 'authorized',
        },
        { name: 'a sync helper behind void', files: post('void checkSync()', SYNC), expect: 'authorized' },
        { name: 'authorize itself behind void', files: post(`void ${CALL}`), expect: 'authorized' },
        { name: 'authorize itself chained with .then', files: post(`${CALL}.then(() => 1)`), expect: 'authorized' },
        { name: 'a sync IIFE not awaited', files: post(`;(() => { ${CALL} })()`), expect: 'authorized' },
        {
            name: 'an async helper left of an awaited ||',
            files: post('await (check() || 1)', ASYNC),
            expect: 'authorized',
        },
        {
            name: 'an async helper left of a returned ??',
            files: post('return check() ?? 1', ASYNC),
            expect: 'authorized',
        },
        { name: 'a sync helper by name to forEach', files: post('[1].forEach(checkSync)', SYNC), expect: 'authorized' },
        {
            name: 'a sync callback to every, its result discarded',
            files: post(`;[1].every(() => ${CALL})`),
            expect: 'authorized',
        },
        {
            name: 'an async helper returned from a try whose catch swallows (a returned promise is not caught)',
            files: post('try { return check() } catch {}', ASYNC),
            expect: 'authorized',
        },
        {
            name: 'a sync closure called inside an async helper the handler awaits',
            files: post(`await outerSync()`, `async function outerSync() { const c = () => ${CALL}; c() }\n`),
            expect: 'authorized',
        },
    ]

    it.each(cases)('$name', ({ files, expect: expected }) => {
        expectVerdicts(verdicts(files), { POST: expected })
    })

    it('an arrow handler whose body is the async helper reaches it; the same call in a block does not', () => {
        const route = (handler: string) => verdicts({ 'route.ts': `${AUTHORIZE}${DECLS}${ASYNC}${handler}` })
        expectVerdicts(route('export const POST = async () => check()'), { POST: 'authorized' })
        expectVerdicts(route('export const POST = async () => { check() }'), { POST: 'open' })
    })

    it("a wrapper handler's function must await the helper too: the wrapper is trusted, its body is not", () => {
        const route = (handler: string) =>
            verdicts({ 'route.ts': `${AUTHORIZE}${DECLS}${ASYNC}import { withX } from './wrappers'\n${handler}` })
        expectVerdicts(route('export const POST = withX(async () => { await check() })'), { POST: 'authorized' })
        expectVerdicts(route('export const POST = withX(async () => { check() })'), { POST: 'open' })
        expectVerdicts(route('export const POST = withX(check)'), { POST: 'authorized' })
    })

    it('a wrapper handler declared in the same file is not trusted: the scan does not follow a parameter', () => {
        const route = (wrapper: string) =>
            verdicts({
                'route.ts': `${AUTHORIZE}${DECLS}${wrapper}\nexport const POST = withL(async () => { ${CALL} })`,
            })
        expectVerdicts(route('function withL(fn: Function) { return async () => { fn() } }'), { POST: 'open' })
        expectVerdicts(route('const withL = (fn: Function) => async () => fn()'), { POST: 'open' })
        expectVerdicts(route('let withL = (fn: Function) => async () => fn()'), { POST: 'open' })
        expectVerdicts(route('function withL(fn: Function) { return fn }\nwithL = withL'), { POST: 'open' })
    })

    it('a wrapper nested in a same-file wrapper is not trusted either', () => {
        const route = (handler: string) =>
            verdicts({
                'route.ts': `${AUTHORIZE}${DECLS}import { withX } from './wrappers'\nfunction withL(fn: Function) { return fn }\n${handler}`,
            })
        expectVerdicts(route(`export const POST = withL(withX(async () => { ${CALL} }))`), { POST: 'open' })
        expectVerdicts(route(`export const POST = withX(withX(async () => { ${CALL} }))`), { POST: 'authorized' })
        expectVerdicts(route(`export const POST = w.withL(async () => { ${CALL} })\nconst w = { withL }`), {
            POST: 'open',
        })
    })

    it('a helper reached on two paths counts when one of them reaches the outcome', () => {
        expectVerdicts(verdicts(post('check()\nawait check()', ASYNC)), { POST: 'authorized' })
        expectVerdicts(verdicts(post('check()\ncheck()', ASYNC)), { POST: 'open' })
    })
})

describe('the facts a gate is judged on', () => {
    const WITH_X = "import { withX } from './wrappers'\n"
    const SIM = "import { isSimulated } from '@sssb/kit/adapters/index'\n"

    it('wrappedBy is the imported callee of the call the handler IS, with type arguments and wrappers seen through', () => {
        expect(factsOf(`${WITH_X}export const POST = withX(async () => {})`).wrappedBy).toBe('withX')
        expect(factsOf(`${WITH_X}export const POST = (withX<{ id: string }>(async () => {})) as never`).wrappedBy).toBe(
            'withX',
        )
        // A namespace import's head is dropped: `respond.withWebhookSecret(…)` is `withWebhookSecret`.
        expect(factsOf("import * as a from './w'\nexport const POST = a.b.withX(async () => {})").wrappedBy).toBe(
            'b.withX',
        )
        expect(
            factsOf("import * as respond from './w'\nexport const POST = respond.withX(async () => {})").wrappedBy,
        ).toBe('withX')
        expect(
            factsOf("import * as respond from './w'\nexport const POST = respond(async () => {})").wrappedBy,
        ).toBeNull()
        expect(factsOf(`${WITH_X}const inner = withX(async () => {})\nexport const POST = inner`).wrappedBy).toBe(
            'withX',
        )
        expect(factsOf("import withX from './w'\nexport const POST = withX(async () => {})").wrappedBy).toBe('withX')
    })

    it('wrappedBy is null for a wrapper that is not a value import: a local look-alike is not the guard', () => {
        expect(
            factsOf('const withX = (h: unknown) => h\nexport const POST = withX(async () => {})').wrappedBy,
        ).toBeNull()
        expect(factsOf('declare const withX: Function\nexport const POST = withX(async () => {})').wrappedBy).toBeNull()
        expect(
            factsOf("import type { withX } from './w'\nexport const POST = withX(async () => {})").wrappedBy,
        ).toBeNull()
        expect(
            factsOf("import { type withX } from './w'\nexport const POST = withX(async () => {})").wrappedBy,
        ).toBeNull()
    })

    it('wrappedBy is null for a function handler, even one that returns the wrapper', () => {
        expect(factsOf(`${WITH_X}export async function POST() { return withX(async () => {}) }`).wrappedBy).toBeNull()
        expect(factsOf('export const POST = async () => {}').wrappedBy).toBeNull()
    })

    it('wrappedBy is null for a callee that is not a dotted name', () => {
        expect(factsOf("import { make } from './w'\nexport const POST = make()(async () => {})").wrappedBy).toBeNull()
        expect(factsOf("import * as w from './w'\nexport const POST = w['withX'](async () => {})").wrappedBy).toBeNull()
    })

    it('calls holds the imported dotted callees on the path, and only those', () => {
        const facts = factsOf(
            "import { auth, other } from '@sssb/kit/adapters/index'\nconst local = { signOut() {} }\n" +
                "const note = 'auth.signOut('\n" +
                'export async function POST() { await auth.updateProfile({}); local.signOut(); if (false) other.thing(); return note }\n' +
                'export async function DELETE() { other.elsewhere() }',
        )
        expect([...facts.calls].sort()).toEqual(['auth.updateProfile'])
    })

    it('calls reads a namespace member under its own name, and ignores an alias', () => {
        const namespaced = factsOf(
            "import * as adapters from '@sssb/kit/adapters/index'\nexport async function PUT() { adapters.auth.updateProfile() }",
            'PUT',
        )
        expect([...namespaced.calls]).toEqual(['auth.updateProfile'])
        const aliased = factsOf(
            "import { other as auth } from '@sssb/kit/adapters/index'\nexport async function PUT() { auth.updateProfile() }",
            'PUT',
        )
        expect([...aliased.calls]).toEqual([])
        expect(
            factsOf("import { identity as withX } from 'lib'\nexport const POST = withX(async () => {})").wrappedBy,
        ).toBeNull()
        expect(
            factsOf("import { withX as withX } from 'lib'\nexport const POST = withX(async () => {})").wrappedBy,
        ).toBe('withX')
    })

    it('calls ignores a local look-alike of a port', () => {
        const facts = factsOf(
            'const auth = { updateProfile: () => {} }\nexport async function PUT() { auth.updateProfile() }',
            'PUT',
        )
        expect([...facts.calls]).toEqual([])
    })

    it("a wrapper handler's path is the functions handed to it, not what ran when the module loaded", () => {
        const route = (src: string) => verdicts({ 'route.ts': `${AUTHORIZE}${DECLS}${WITH_X}${src}` })
        // Load-time: the wrapper's own other arguments, and a same-file factory's body.
        expectVerdicts(route(`export const POST = withX(async () => {}, ${CALL})`), { POST: 'open' })
        expectVerdicts(route(`function make() { ${CALL}; return async () => {} }\nexport const POST = make()`), {
            POST: 'open',
        })
        // Per request: a function literal, a same-file function by name, a nested wrapper's function.
        expectVerdicts(route(`export const POST = withX(async () => { ${CALL} })`), { POST: 'authorized' })
        expectVerdicts(route(`async function h() { ${CALL} }\nexport const POST = withX(h)`), { POST: 'authorized' })
        expectVerdicts(route(`export const POST = withX(withX(async () => { ${CALL} }))`), { POST: 'authorized' })
        expectVerdicts(route(`export const POST = withX({ run: async () => { ${CALL} } })`), { POST: 'open' })
    })

    it('opensWithSimulated404 needs the imported gate as the first statement, with a branch that only exits', () => {
        const gate = (body: string, prelude = SIM) =>
            factsOf(`${prelude}declare const db: { wipe(): Promise<void> }\nexport async function POST() {\n${body}\n}`)
                .opensWithSimulated404
        expect(gate('if (!isSimulated) return new Response(null, { status: 404 })\nreturn 1')).toBe(true)
        expect(gate("if (!isSimulated) { return Response.json({ error: 'not found' }, { status: 404 }) }")).toBe(true)
        expect(gate("if (!isSimulated) throw new Error('no')")).toBe(true)
        expect(gate('if (!(isSimulated)) return new Response(null)')).toBe(true)
        expect(gate('if (!isSimulated) return new Response(null)\nelse return 2')).toBe(true)
        expect(gate('if (!isSimulated) { return new Response(null); }')).toBe(true)
        expect(
            gate(
                'if (!isSimulated) return NextResponse.json({})',
                `${SIM}import { NextResponse } from 'next/server'\n`,
            ),
        ).toBe(true)
        // Not first, not exiting, not this condition.
        expect(gate('const x = 1\nif (!isSimulated) return new Response(x)')).toBe(false)
        expect(gate('await db.wipe()\nif (!isSimulated) return new Response(null)')).toBe(false)
        expect(gate('if (!isSimulated) console.log(1)')).toBe(false)
        expect(gate('if (isSimulated === false) return new Response(null)')).toBe(false)
        expect(gate('if (!other) return new Response(null)', `${SIM}import { other } from 'k'\n`)).toBe(false)
        expect(gate('if (isSimulated) return new Response(null)')).toBe(false)
        expect(gate('if (-isSimulated) return new Response(null)')).toBe(false)
        expect(gate('return 1')).toBe(false)
        expect(gate('')).toBe(false)
        // Not the imported isSimulated.
        expect(gate('if (!isSimulated) return new Response(null)', 'const isSimulated = true\n')).toBe(false)
        expect(gate('if (!isSimulated) return new Response(null)', 'declare const isSimulated: boolean\n')).toBe(false)
        expect(gate('if (!isSimulated) return new Response(null)', "import type { isSimulated } from 'k'\n")).toBe(
            false,
        )
        // A real-mode branch that does something before, or while, it exits.
        expect(gate('if (!isSimulated) { await db.wipe(); return new Response(null) }')).toBe(false)
        expect(gate('if (!isSimulated) return db.wipe()')).toBe(false)
        expect(gate('if (!isSimulated) throw await db.wipe()')).toBe(false)
        expect(gate('if (!isSimulated) throw new Error(String(db.wipe()))')).toBe(false)
        expect(gate('if (!isSimulated) return new Response(await db.wipe())')).toBe(false)
        expect(gate('if (!isSimulated) return Response.json({ x: db.wipe() })')).toBe(false)
        expect(gate('if (!isSimulated) return new Response(null, { status: n++ })', `${SIM}let n = 0\n`)).toBe(false)
        expect(gate('if (!isSimulated) return new Response(null, { status: (n = 1) })', `${SIM}let n = 0\n`)).toBe(
            false,
        )
        expect(
            gate('if (!isSimulated) return new Response(null, { s: delete o.x })', `${SIM}const o: any = {}\n`),
        ).toBe(false)
        expect(gate('if (!isSimulated) return new Response(tag`x`)', `${SIM}declare const tag: any\n`)).toBe(false)
        expect(gate('if (!isSimulated) return new Response(() => 1)')).toBe(false)
        expect(gate('if (!isSimulated) return new Response(new Uint8Array())')).toBe(false)
        expect(gate('if (!isSimulated) return')).toBe(false)
        expect(gate('if (!isSimulated) { log(); return new Response(null) }', `${SIM}declare const log: any\n`)).toBe(
            false,
        )
        expect(gate('if (!isSimulated) try { return new Response(null) } finally { await db.wipe() }')).toBe(false)
        expect(gate('if (!isSimulated) return db.Response(null)')).toBe(false)
        expect(gate('if (!isSimulated) return new Response(null)', `${SIM}const Response = class {}\n`)).toBe(false)
        expect(gate('if (!isSimulated) throw make()', `${SIM}declare const make: any\n`)).toBe(false)
        // An alias is not the gate; a namespace member is.
        expect(
            gate('if (!isSimulated) return new Response(null)', "import { isDemoMode as isSimulated } from 'k'\n"),
        ).toBe(false)
        expect(
            factsOf(
                "import * as adapters from '@sssb/kit/adapters/index'\nexport async function POST() { if (!adapters.isSimulated) return new Response(null) }",
            ).opensWithSimulated404,
        ).toBe(true)
        // Code that runs anyway in real mode: a local class's constructor, a parameter default or pattern, a
        // value whose toJSON or getter runs when the response is built.
        expect(gate("if (!isSimulated) throw new Gone('x')", `${SIM}class Gone { constructor(_: string) {} }\n`)).toBe(
            false,
        )
        // A thrown constructor runs code: only SSSB's port errors (and a global Error) are known to do nothing.
        expect(
            gate(
                "if (!isSimulated) throw new NotFoundError('x')",
                `${SIM}import { NotFoundError } from '@sssb/kit/ports/errors'\n`,
            ),
        ).toBe(true)
        expect(
            gate(
                "if (!isSimulated) throw new errors.NotFoundError('x')",
                `${SIM}import * as errors from '@sssb/kit/ports/errors'\n`,
            ),
        ).toBe(true)
        expect(
            gate("if (!isSimulated) throw new NotFoundError('x')", `${SIM}import { NotFoundError } from 'k'\n`),
        ).toBe(false)
        expect(
            factsOf(
                `${SIM}declare const db: any\nexport async function POST(r: Request, c: unknown, x = db.wipe()) { if (!isSimulated) return new Response(null) }`,
            ).opensWithSimulated404,
        ).toBe(false)
        // Next's own `(request, { params })` runs nothing; a default or a computed key anywhere in a pattern does.
        const params = (signature: string) =>
            factsOf(
                `${SIM}declare const db: any\nexport async function DELETE(${signature}) { if (!isSimulated) return new Response(null) }`,
                'DELETE',
            ).opensWithSimulated404
        expect(params('r: Request, { params }: { params: unknown }')).toBe(true)
        expect(params('r: Request, { params: { id } }: any')).toBe(true)
        expect(params('r: Request, [a, , b]: any')).toBe(true)
        expect(params('r: Request, { params = db.wipe() }: any')).toBe(false)
        expect(params('r: Request, { params: { id = db.wipe() } }: any')).toBe(false)
        expect(params('r: Request, [a = db.wipe()]: any')).toBe(false)
        expect(params('r: Request, { [db.wipe()]: x }: any')).toBe(false)
        // A global that is not an Error does work when built; an Error does not.
        expect(gate("if (!isSimulated) throw new WebSocket('ws://example.invalid')")).toBe(false)
        expect(gate("if (!isSimulated) throw new TypeError('not here')")).toBe(true)
        expect(gate("if (!isSimulated) throw new Error('not here')")).toBe(true)
        expect(gate('if (!isSimulated) throw new Errors()')).toBe(false)
        expect(
            factsOf(
                `${SIM}export async function POST(request: Request, ...rest: unknown[]) { if (!isSimulated) return new Response(null) }`,
            ).opensWithSimulated404,
        ).toBe(true)
        expect(
            gate(
                'if (!isSimulated) return Response.json(body, { status: 404 })',
                `${SIM}const body = { toJSON() { return {} } }\n`,
            ),
        ).toBe(false)
        expect(gate('if (!isSimulated) return Response.json({ get x() { return 1 } })')).toBe(false)
        expect(gate('if (!isSimulated) return Response.json({ x() {} })')).toBe(false)
        expect(gate('if (!isSimulated) return Response.json({ ...o })', `${SIM}const o = {}\n`)).toBe(false)
        expect(gate("if (!isSimulated) return Response.json({ ['k']: 1 })")).toBe(false)
        expect(gate('if (!isSimulated) return Response.json({ k })', `${SIM}const k = 1\n`)).toBe(false)
        expect(gate('if (!isSimulated) return Response.json([o])', `${SIM}const o = {}\n`)).toBe(false)
        expect(gate('if (!isSimulated) return Response.json(o.x)', `${SIM}const o = { x: 1 }\n`)).toBe(false)
        expect(gate('if (!isSimulated) return new Response(`a${1}`)')).toBe(false)
        expect(gate('if (!isSimulated) return Response.json(!1)')).toBe(false)
        // A sign on a name runs its valueOf.
        expect(
            gate('if (!isSimulated) return Response.json({ n: -o })', `${SIM}const o = { valueOf: () => 1 }\n`),
        ).toBe(false)
        // Literals of every kind, nested, are fine; so is JSON.stringify of one.
        expect(
            gate(
                "if (!isSimulated) return Response.json({ a: 'x', b: 1, c: -1, d: +2, e: true, f: false, g: null, h: undefined, i: [1, , 'y'], j: { k: 1n }, 'l': `m` }, { status: 404 })",
            ),
        ).toBe(true)
        expect(
            gate("if (!isSimulated) return new Response(JSON.stringify({ error: 'not-found' }), { status: 404 })"),
        ).toBe(true)
        expect(gate('if (!isSimulated) return new Response(JSON.stringify(o))', `${SIM}const o = {}\n`)).toBe(false)
        expect(gate('if (!isSimulated) return new Response(JSON.parse("1"))')).toBe(false)
        expect(gate('if (!isSimulated) return new Response(undefined)', `${SIM}const undefined = 1\n`)).toBe(false)
        // A global that is not a response: `fetch` is undeclared like `Response`, and is not allowed.
        expect(gate("if (!isSimulated) return fetch('/wipe')")).toBe(false)
        expect(gate('if (!isSimulated) return new Map()')).toBe(false)
        expect(factsOf(`${SIM}export const POST = async () => (!isSimulated ? 1 : 2)`).opensWithSimulated404).toBe(
            false,
        )
        expect(
            factsOf(
                `${SIM}${WITH_X}export const POST = withX(async () => { if (!isSimulated) return new Response(null) })`,
            ).opensWithSimulated404,
        ).toBe(false)
    })
})

describe('a read that reads nothing (safeinsights/sssb#103)', () => {
    const only = (src: string, verb = 'GET') => factsOf(src, verb).readsNothing
    const IMPORT = "import { appMode, db, load, store, query } from '@sssb/kit/adapters/index'\n"
    const tsx = (src: string) => scanTree({ 'route.tsx': src }).find((r) => r.rel === 'route.tsx')!.handlers[0]!.facts!

    it('holds for a probe that names only inert globals, its request, primitive constants and the named imports', () => {
        expect(only('export async function GET() { return Response.json({ ok: true }) }')).toBe(true)
        expect(
            only(
                `${IMPORT}export async function GET() { return Response.json({ mode: appMode, at: new Date().toISOString() }) }`,
            ),
        ).toBe(true)
        expect(only('export const HEAD = () => new Response(null, { status: 204 })', 'HEAD')).toBe(true)
        expect(
            only(
                "const ALLOW = 'GET'\nexport function OPTIONS() { return new Response(null, { headers: { allow: ALLOW } }) }",
                'OPTIONS',
            ),
        ).toBe(true)
        expect(
            only(
                "import { NextResponse } from 'next/server'\nexport function GET() { return NextResponse.json({ ok: true }) }",
            ),
        ).toBe(true)
        expect(
            only(
                'export function GET(request: Request) { const u = new URL(request.url); return new Response(u.searchParams.get("hub.challenge")) }',
            ),
        ).toBe(true)
        expect(
            only(
                'type Row = { id: string }\nexport function GET() { const rows: Row[] = []; return Response.json(rows) }',
            ),
        ).toBe(true)
        expect(tsx(`${IMPORT}export async function GET() { return Response.json({ el: <div /> }) }`).readsNothing).toBe(
            true,
        )
    })

    it('fails a name from outside it that is not inert: an import, a helper, a value that is not a literal', () => {
        for (const body of [
            'return Response.json(await load())',
            "return Response.json(await db.withTenant('t', () => 1))",
            'return Response.json({ dockets: store })',
            'return Response.json({ store })',
            'return Response.json({ ...store })',
            "return Response.json(store['depot'] ?? [])",
            'return Response.json(await query)',
            'const f = load; return Response.json(await Promise.resolve().then(f))',
            'setTimeout(load); return Response.json({})',
        ]) {
            expect(only(`${IMPORT}export async function GET() { ${body} }`), body).toBe(false)
        }
        expect(
            only('function helper() { return 1 }\nexport async function GET() { return Response.json(helper()) }'),
        ).toBe(false)
        expect(only('const cache = new Map()\nexport async function GET() { return Response.json([...cache]) }')).toBe(
            false,
        )
        expect(
            only("import { NextResponse as R } from 'next/server'\nexport function GET() { return R.json({}) }"),
        ).toBe(false)
    })

    it('fails a global that is not inert: an upstream service, the process, a module, code from a string', () => {
        for (const body of [
            "return fetch('http://data/orgs/depot/dockets')",
            'return Response.json(await (await fetch(process.env.DATA_API!)).json())',
            'return Response.json({ api: process.env.DATA_API })',
            "return Response.json(require('./db').load())",
            "return Response.json(eval('1'))",
            "return Response.json(new Function('return 1')())",
            'return Response.json(Reflect.ownKeys({}))',
            'return Response.json(globalThis.store)',
            'return Response.json(await prisma.docket.findMany())',
            'return Response.json(arguments[0])',
            'return Response.json({ m: module, e: exports, w: window, s: self, g: global })',
            "return Response.json(Object.constructor('return 1')())",
            "return Response.json(Date['constructor'])",
            "return Response.json(await import('./data'))",
            'return Response.json(import.meta.url)',
        ]) {
            expect(only(`export async function GET() { ${body} }`), body).toBe(false)
        }
        expect(only('Response = class {} as never\nexport async function GET() { return Response.json({}) }')).toBe(
            false,
        )
    })

    it('reads the handler lexically: a dead branch, a nested function and a default count', () => {
        expect(only(`${IMPORT}export async function GET() { if (false) load(); return Response.json({}) }`)).toBe(false)
        expect(only(`${IMPORT}export async function GET() { const f = () => load(); return Response.json({}) }`)).toBe(
            false,
        )
        expect(only(`${IMPORT}export async function GET(x = load()) { return Response.json({ x }) }`)).toBe(false)
    })

    it('fails a tagged template, a component, a class, a decorator or a using declaration', () => {
        expect(
            only(
                "import { sql } from '@vercel/postgres'\nexport async function GET() { return Response.json(await sql`select 1`) }",
            ),
        ).toBe(false)
        expect(
            tsx(`import { Card } from './card'\nexport async function GET() { return Response.json({ el: <Card /> }) }`)
                .readsNothing,
        ).toBe(false)
        expect(
            tsx(
                `import { Card } from './card'\nexport async function GET() { return Response.json({ el: <Card></Card> }) }`,
            ).readsNothing,
        ).toBe(false)
        expect(only('export async function GET() { class A {}; return Response.json({ a: A.name }) }')).toBe(false)
        expect(
            only(
                `${IMPORT}export async function GET() { class A { @load m() {} }; return Response.json({ a: A.name }) }`,
            ),
        ).toBe(false)
        expect(
            only('export async function GET() { using r = { [Symbol.dispose]() {} }; return Response.json({}) }'),
        ).toBe(false)
    })

    it('holds for the named imports and inert names a probe or a redirect uses', () => {
        expect(
            only(
                "import { isSimulated } from '@sssb/kit/adapters/index'\n" +
                    "export function GET() { if (!isSimulated) throw new Error('real'); return Response.json({}) }",
            ),
        ).toBe(true)
        expect(only("import { redirect } from 'next/navigation'\nexport function GET() { redirect('/sign-in') }")).toBe(
            true,
        )
        expect(
            only(
                'export function GET() { type T = string; interface I { a: T } const x: I = { a: "" }; return Response.json(x) }',
            ),
        ).toBe(true)
        expect(only('export function GET() { outer: for (;;) { break outer } return Response.json({}) }')).toBe(true)
    })

    it('fails a const whose contents the file can fill, a let, a namespace import, a const after the handler', () => {
        expect(
            only(
                "import { loadDockets } from './db'\nconst cache: Record<string, string[]> = {}\n" +
                    "export async function POST() { cache['x'] = await loadDockets(); return new Response(null) }\n" +
                    "export async function GET() { return Response.json(cache['x'] ?? []) }",
            ),
        ).toBe(false)
        expect(only('const recent: string[] = []\nexport async function GET() { return Response.json(recent) }')).toBe(
            false,
        )
        expect(only("let ALLOW = 'GET'\nexport function GET() { return Response.json({ ALLOW }) }")).toBe(false)
        expect(
            only("import * as db from './db'\nexport async function GET() { return Response.json(await db.load()) }"),
        ).toBe(false)
        expect(
            only(
                "import { load } from './db'\nexport async function GET() { return Response.json(x) }\nconst x = load()",
            ),
        ).toBe(false)
    })

    it('fails an instantiation expression, whose value a type-only skip would hide', () => {
        expect(
            only(`${IMPORT}export async function GET() { const f = load<never>; return Response.json(await f()) }`),
        ).toBe(false)
        expect(only("export async function GET() { const f = fetch<never>; return f('http://data') }")).toBe(false)
    })

    it('fails a destructured constructor, the Function constructor by another name', () => {
        expect(
            only("export function GET() { const { constructor: F } = Object; return Response.json(F('return 1')()) }"),
        ).toBe(false)
        expect(only("export function GET() { const { 'constructor': F } = Object; return Response.json(F) }")).toBe(
            false,
        )
    })

    it('fails a name bound to anything but a primitive, data hung on the handler, and a shadowed undefined', () => {
        expect(
            only(
                "import { load } from './db'\nconst f = load\nexport async function GET() { return Response.json(await f()) }",
            ),
        ).toBe(false)
        expect(only('const X = `${process.env.X}`\nexport function GET() { return Response.json({ X }) }')).toBe(false)
        expect(
            only(
                "import { load } from './db'\nexport async function GET() { return Response.json(await GET.load()) }\nGET.load = load",
            ),
        ).toBe(false)
        expect(
            only(
                "import { load } from './db'\nconst undefined = load, X = undefined\n" +
                    'export async function GET() { return Response.json(await (X as never as () => Promise<unknown>)()) }',
            ),
        ).toBe(false)
    })

    it("holds for next/navigation's other inert imports, which only throw a response", () => {
        expect(
            only(
                "import { permanentRedirect } from 'next/navigation'\nexport function GET() { permanentRedirect('/a') }",
            ),
        ).toBe(true)
        expect(only("import { notFound } from 'next/navigation'\nexport function GET() { notFound() }")).toBe(true)
    })

    it('never holds for a wrapper, whose code runs on every request out of sight', () => {
        expect(only("import { wrap } from './wrap'\nexport const GET = wrap(() => Response.json({}))")).toBe(false)
    })
})

describe('the names a read refers to from outside itself, for a reads-only gate (safeinsights/sssb#220)', () => {
    const names = (src: string, verb = 'GET') => {
        const facts = factsOf(src, verb)
        return facts.outsideNames === null ? null : [...facts.outsideNames].sort()
    }

    it('lists an import by its exported name, never a default import or a value of the file', () => {
        expect(
            names(
                "import { corsHeaders } from './cors'\nexport function GET() { return new Response(null, { headers: corsHeaders }) }",
            ),
        ).toEqual(['corsHeaders'])
        expect(
            names(
                "import pkg from './package.json'\nexport function GET() { return Response.json({ v: pkg.version }) }",
            ),
        ).toBeNull()
        expect(
            names(
                "const CORS = { allow: 'GET', methods: ['GET'] }\nexport function GET() { return Response.json({ CORS }) }",
            ),
        ).toBeNull()
        expect(names('export function GET() { return Response.json({ ok: true }) }')).toEqual([])
    })

    it("refuses every value of the route's own file but a primitive const", () => {
        for (const src of [
            "import { db } from './db'\nconst corsHeaders = db\nexport function GET() { return Response.json(corsHeaders) }",
            "import { db } from './db'\nfunction publicPosts() { return db.all() }\nexport function GET() { return Response.json(publicPosts()) }",
            "import { db } from './db'\nconst { posts } = db\nexport function GET() { return Response.json(posts) }",
            'const CORS = { at: Date.now() }\nexport function GET() { return Response.json(CORS) }',
            "const { get } = (() => { const m = new Map(); return { get: (k: string) => m.get(k) } })()\nexport function GET() { return Response.json(get('feed')) }",
        ]) {
            expect(names(src), src).toBeNull()
        }
        expect(
            factsOf('function h() { return 1 }\nexport function GET() { return Response.json(h()) }', 'GET')
                .outsideRefusal,
        ).toMatch(/a declaration of the route's own file, which code of the file can change; put it in a module/)
    })

    it('is null for a declared ambient, an import-equals, an exported or mutable name, and the handler itself', () => {
        for (const src of [
            "declare const fetch: (u: string) => Promise<Response>\nexport function GET() { return fetch('http://x') }",
            "declare function fetch(u: string): Promise<Response>\nexport function GET() { return fetch('http://x') }",
            'declare global { var process: { env: Record<string, string> } }\nexport function GET() { return Response.json(process.env) }',
            "import db = require('./db')\nexport function GET() { return Response.json(db) }",
            "export const cors = { allow: 'GET' }\nexport function GET() { return Response.json(cors) }",
            "let cors = { allow: 'GET' }\nexport function GET() { return Response.json(cors) }",
            "import { load } from './db'\nexport async function GET() { return Response.json(await (GET as never as { load: () => unknown }).load()) }\n;(GET as never as { load: unknown }).load = load",
        ]) {
            expect(names(src), src).toBeNull()
        }
        expect(
            factsOf('declare const fetch: () => Response\nexport function GET() { return fetch() }', 'GET')
                .outsideRefusal,
        ).toMatch(/declared with `declare`/)
    })

    it('is null for a listed declaration the file changes or shares outside the read', () => {
        for (const src of [
            "import { db } from './db'\nconst cache: Record<string, unknown> = {}\n;(cache as never as { db: unknown }).db = db\nexport function GET() { return Response.json(cache) }",
            "import { db } from './db'\nconst cache = new Map<string, unknown>()\nexport async function POST() { cache.set('k', await db.secret()); return Response.json({}) }\nexport function GET() { return Response.json([...cache]) }",
            'const cache = { a: 1 }\nexport { cache }\nexport function GET() { return Response.json(cache) }',
            "import { db } from './db'\nfunction f() { return 1 }\nnamespace f { export const d = db }\nexport function GET() { return Response.json(f.d) }",
        ]) {
            expect(names(src), src).toBeNull()
        }
        expect(
            factsOf(
                "import { db } from './db'\nconst box = {}\nObject.assign(box, { db })\nexport function GET() { return Response.json(box) }",
                'GET',
            ).outsideRefusal,
        ).toMatch(/`box` is a declaration of the route's own file/)
        // Shared by two handlers: each may change it, so each is refused (give each its own, or import it).
        expect(
            names(
                "const CORS = { allow: 'GET' }\nexport function GET() { return Response.json(CORS) }\nexport function OPTIONS() { return new Response(null, { headers: CORS }) }",
            ),
        ).toBeNull()
        // A type position changes nothing.
        expect(
            names(
                "const CORS = { allow: 'GET' }\nexport function GET(r?: Request) { if (!r) return CORS as never; return Response.json(CORS) }\n;(GET() as never as { db: unknown }).db = 1",
            ),
        ).toBeNull()
    })

    it('records the module each listed import comes from, and refuses a computed constructor key', () => {
        const facts = factsOf(
            "import { corsHeaders } from './cors'\nexport function GET() { return Response.json(corsHeaders) }",
            'GET',
        )
        // './cors' does not resolve here, so the import answers to no pin: a relative specifier is never one.
        expect([...(facts.outsideSources ?? [])]).toEqual([
            ['corsHeaders', [{ specifier: './cors', resolves: false, pins: [] }]],
        ])
        expect(
            names("export function GET() { const { ['constructor']: F } = () => 1; return Response.json(F) }"),
        ).toBeNull()
    })

    it('is null for a handler exported by name that reads what is hung on it', () => {
        const self =
            "import { load } from './db'\n" +
            'async function handler() { return Response.json(await (handler as never as { load: () => unknown }).load()) }\n' +
            ';(handler as never as { load: unknown }).load = load\nexport { handler as GET }'
        expect(names(self)).toBeNull()
        expect(factsOf(self, 'GET').outsideRefusal).toMatch(/refers to itself/)
    })

    it('is null where no name can excuse what the handler does', () => {
        for (const src of [
            "import { corsHeaders as c } from './cors'\nexport function GET() { return Response.json(c) }",
            "import * as cors from './cors'\nexport function GET() { return Response.json(cors.headers) }",
            "export function GET() { return fetch('http://x') }",
            'export function GET() { return Response.json(process.env.X) }',
            "export async function GET() { return Response.json(await import('./x')) }",
            'export function GET() { class A {}; return Response.json(A.name) }',
            "import { wrap } from './wrap'\nexport const GET = wrap(() => Response.json({}))",
        ]) {
            expect(names(src), src).toBeNull()
        }
    })
})

describe('judging a handler against a policy', () => {
    const facts = (over: Partial<HandlerFacts>): HandlerFacts => ({
        reachesAuthorize: false,
        wrappedBy: null,
        calls: new Set(),
        opensWithSimulated404: false,
        reachesCrossSiteGuard: true,
        outsideNames: null,
        outsideRefusal: null,
        outsideSources: null,
        readsNothing: false,
        ...over,
    })
    const route = (rel: string): ScannedRoute => ({ root: 'r', rel, file: `/x/${rel}`, handlers: [] })
    const policy: ScanPolicy = {
        exemptPrefixes: {
            'hooks/': { reason: 'machine caller', mustMatch: { kind: 'wrapped-by', callees: ['withSecret'] } },
        },
        exemptFiles: {
            'hooks/special/route.ts': { reason: 'port call', mustMatch: { kind: 'calls', callees: ['port.call'] } },
            'sim/route.ts': { reason: 'simulated', mustMatch: { kind: 'opens-with-simulated-404' } },
        },
        requiredAlongside: {
            'svc/': {
                reason: 'the wrapper builds the actor',
                mustMatch: { kind: 'wrapped-by', callees: ['withCaller'] },
            },
        },
        hint: 'HINT-TEXT',
    }

    it('passes a handler that reaches authorize, and fails one that does not, with the hint', () => {
        expect(
            judge(route('items/route.ts'), { verb: 'POST', facts: facts({ reachesAuthorize: true }) }, policy),
        ).toBeUndefined()
        const failure = judge(route('items/route.ts'), { verb: 'POST', facts: facts({}) }, policy)
        expect(failure).toMatch(/^r: items\/route\.ts POST exports a mutating handler that does not reach authorize/)
        expect(failure).toContain('HINT-TEXT')
        expect(
            judge(route('items/route.ts'), { verb: 'POST', facts: facts({}) }, { ...policy, hint: undefined }),
        ).not.toContain('undefined')
    })

    it('judges a read as a mutation, with its own message, and passes one that reads nothing (safeinsights/sssb#103)', () => {
        for (const verb of ['GET', 'HEAD', 'OPTIONS']) {
            expect(
                judge(route('items/route.ts'), { verb, facts: facts({ reachesAuthorize: true }) }, policy),
            ).toBeUndefined()
            const failure = judge(route('items/route.ts'), { verb, facts: facts({}) }, policy)
            expect(failure).toMatch(
                new RegExp(`^r: items/route\\.ts ${verb} exports a read handler that does not reach authorize`),
            )
            expect(failure).toContain("authorize(user, orgId, 'read', subject)")
            expect(failure).toContain('HINT-TEXT')
            expect(
                judge(route('items/route.ts'), { verb, facts: facts({ readsNothing: true }) }, policy),
            ).toBeUndefined()
        }
    })

    it('tells a read outside api/ where its exemption goes', () => {
        expect(judge(route('../feed/route.ts'), { verb: 'GET', facts: facts({}) }, policy)).toMatch(
            /under `outsideApi` \(keys relative to src\/app\), with a `reads-only` gate/,
        )
        expect(judge(route('items/route.ts'), { verb: 'GET', facts: facts({}) }, policy)).toMatch(
            /name a justified exemption, with the gate it passes, in the app's authz-exemptions\.mjs/,
        )
    })

    it('reading nothing excuses a read only: a mutation that reads nothing still authorizes', () => {
        expect(judge(route('items/route.ts'), { verb: 'POST', facts: facts({ readsNothing: true }) }, policy)).toMatch(
            /exports a mutating handler that does not reach authorize/,
        )
    })

    it('a read that reads nothing passes under an exemption whose gate it misses, and under a required gate', () => {
        expect(
            judge(route('hooks/a/route.ts'), { verb: 'GET', facts: facts({ readsNothing: true }) }, policy),
        ).toBeUndefined()
        // It reads no data, so the caller-verifying wrapper has no actor to build for it (an inline-headers preflight).
        expect(
            judge(route('svc/jobs/route.ts'), { verb: 'OPTIONS', facts: facts({ readsNothing: true }) }, policy),
        ).toBeUndefined()
        // A read that reads something there still needs the wrapper, authorized or not.
        expect(
            judge(
                route('svc/jobs/route.ts'),
                { verb: 'GET', facts: facts({ reachesAuthorize: true, outsideNames: new Set(['load']) }) },
                policy,
            ),
        ).toMatch(/must also satisfy: the handler is itself a call to an imported withCaller/)
        // And a mutation that reads nothing is no read: it needs the wrapper and authorize.
        expect(
            judge(route('svc/jobs/route.ts'), { verb: 'POST', facts: facts({ readsNothing: true }) }, policy),
        ).toMatch(/must also satisfy: the handler is itself a call to an imported withCaller/)
        expect(
            judge(route('hooks/a/route.ts'), { verb: 'GET', facts: facts({ wrappedBy: 'withSecret' }) }, policy),
        ).toBeUndefined()
        expect(judge(route('hooks/a/route.ts'), { verb: 'GET', facts: facts({}) }, policy)).toMatch(
            /sits under an exemption that holds only when/,
        )
    })

    it('fails a refused handler, whatever its path', () => {
        expect(judge(route('hooks/a/route.ts'), { verb: 'PUT', refusal: 'WHY' }, policy)).toMatch(
            /^r: hooks\/a\/route\.ts PUT cannot be checked: WHY\./,
        )
    })

    it('passes an exempted handler on its gate, or on authorize; the exemption is never a ban on authorizing', () => {
        expect(
            judge(route('hooks/a/route.ts'), { verb: 'POST', facts: facts({ wrappedBy: 'withSecret' }) }, policy),
        ).toBeUndefined()
        expect(
            judge(
                route('hooks/a/route.ts'),
                { verb: 'DELETE', facts: facts({ reachesAuthorize: true, wrappedBy: 'other' }) },
                policy,
            ),
        ).toBeUndefined()
        const failure = judge(route('hooks/a/route.ts'), { verb: 'POST', facts: facts({ wrappedBy: 'other' }) }, policy)
        expect(failure).toMatch(
            /exemption that holds only when the handler is itself a call to an imported withSecret\(…\)/,
        )
        expect(failure).not.toContain('HINT-TEXT')
    })

    it('an exact exemption wins over the prefix it sits under', () => {
        expect(exemptionFor(policy, 'hooks/special/route.ts')?.reason).toBe('port call')
        expect(exemptionFor(policy, 'hooks/other/route.ts')?.reason).toBe('machine caller')
        expect(exemptionFor(policy, '../hooks/route.ts')).toBeUndefined()
        expect(exemptionFor(policy, 'items/route.ts')).toBeUndefined()
        expect(
            judge(
                route('hooks/special/route.ts'),
                { verb: 'POST', facts: facts({ calls: new Set(['port.call']) }) },
                policy,
            ),
        ).toBeUndefined()
        expect(
            judge(route('hooks/special/route.ts'), { verb: 'POST', facts: facts({ wrappedBy: 'withSecret' }) }, policy),
        ).toBeDefined()
        expect(
            judge(route('sim/route.ts'), { verb: 'POST', facts: facts({ opensWithSimulated404: true }) }, policy),
        ).toBeUndefined()
    })

    it('requires a required-alongside gate AND authorize', () => {
        const svc = route('svc/jobs/route.ts')
        expect(
            judge(svc, { verb: 'POST', facts: facts({ reachesAuthorize: true, wrappedBy: 'withCaller' }) }, policy),
        ).toBeUndefined()
        expect(judge(svc, { verb: 'POST', facts: facts({ reachesAuthorize: true }) }, policy)).toMatch(
            /must also satisfy: the handler is itself a call to an imported withCaller\(…\).*the wrapper builds the actor/,
        )
        expect(judge(svc, { verb: 'POST', facts: facts({ wrappedBy: 'withCaller' }) }, policy)).toMatch(
            /does not reach authorize/,
        )
    })

    it('a reads-only gate holds for a read that names only the listed names, and never for a mutation', () => {
        const gate: Gate = { kind: 'reads-only', names: { corsHeaders: 'src/cors.ts', params: 'config/params' } }
        const listed = facts(reading({ corsHeaders: 'src/cors.ts' }))
        expect(gateHolds(gate, listed, 'GET')).toBe(true)
        expect(gateHolds(gate, listed, 'OPTIONS')).toBe(true)
        expect(gateHolds(gate, facts({ outsideNames: new Set() }), 'HEAD')).toBe(true)
        expect(gateHolds(gate, listed, 'POST')).toBe(false)
        expect(gateHolds(gate, listed)).toBe(false)
        expect(gateHolds(gate, facts(reading({ corsHeaders: 'src/cors.ts', load: 'src/cors.ts' })), 'GET')).toBe(false)
        expect(gateHolds(gate, facts({ outsideNames: null }), 'GET')).toBe(false)
        expect(describeGate(gate)).toMatch(
            /a read \(GET, HEAD or OPTIONS, or a page's export\) that names nothing from outside itself but inert values and `corsHeaders` from src\/cors\.ts, `params` from config\/params/,
        )
    })

    it('a reads-only gate pins each name to its module: another module, or a source it cannot place, fails', () => {
        const gate: Gate = { kind: 'reads-only', names: { corsHeaders: 'src/cors.ts' } }
        expect(gateHolds(gate, facts(reading({ corsHeaders: 'src/other.ts' })), 'GET')).toBe(false)
        // Every import of the name must be from the pin (a page and a component of its file may import it twice).
        expect(gateHolds(gate, facts(reading({ corsHeaders: ['src/cors.ts', 'src/other.ts'] })), 'GET')).toBe(false)
        expect(gateHolds(gate, facts(reading({ corsHeaders: ['src/cors.ts', 'src/cors.ts'] })), 'GET')).toBe(true)
        // A pin is matched against what the import answers to, any one of them.
        const answers = { specifier: '@/cors', resolves: true, pins: ['@/cors', 'src/cors.ts', 'src/lib/cors.ts'] }
        expect(
            gateHolds(
                gate,
                facts({
                    outsideNames: new Set(['corsHeaders']),
                    outsideSources: new Map([['corsHeaders', [answers]]]),
                }),
                'GET',
            ),
        ).toBe(true)
        // A name with no source recorded, or none at all, is not placed, so it is not covered.
        for (const outsideSources of [null, new Map(), new Map([['corsHeaders', []]])]) {
            expect(gateHolds(gate, facts({ outsideNames: new Set(['corsHeaders']), outsideSources }), 'GET')).toBe(
                false,
            )
        }
        // A key the map inherits is no listed name, and the failure says it is not listed.
        const inherited = facts(reading({ toString: 'src/cors.ts' }))
        expect(gateHolds(gate, inherited, 'GET')).toBe(false)
        expect(
            judge(
                { root: 'r', rel: 'cors/route.ts', file: '/x/cors/route.ts', handlers: [] },
                { verb: 'GET', facts: inherited },
                { ...policy, exemptFiles: { 'cors/route.ts': { reason: 'cors', mustMatch: gate } } },
            ),
        ).toMatch(/It names `toString`, which the gate does not list\./)
    })

    it('a reads-only exact entry applies to reads; a mutation at its path falls to the prefix it sits under', () => {
        const withEntry: ScanPolicy = {
            ...policy,
            exemptFiles: {
                ...policy.exemptFiles,
                'hooks/meta/route.ts': {
                    reason: 'handshake',
                    mustMatch: { kind: 'reads-only', names: { params: 'config/params.ts' } },
                },
            },
        }
        expect(exemptionFor(withEntry, 'hooks/meta/route.ts', 'GET')?.reason).toBe('handshake')
        expect(exemptionFor(withEntry, 'hooks/meta/route.ts', 'POST')?.reason).toBe('machine caller')
        const read = facts(reading({ params: 'config/params.ts' }))
        expect(judge(route('hooks/meta/route.ts'), { verb: 'GET', facts: read }, withEntry)).toBeUndefined()
        expect(judge(route('hooks/meta/route.ts'), { verb: 'POST', facts: read }, withEntry)).toMatch(
            /holds only when the handler is itself a call to an imported withSecret/,
        )
        expect(
            judge(route('hooks/meta/route.ts'), { verb: 'POST', facts: facts({ wrappedBy: 'withSecret' }) }, withEntry),
        ).toBeUndefined()
        // A read the entry's gate refuses is judged under the entry, not passed on the prefix's gate.
        expect(
            judge(route('hooks/meta/route.ts'), { verb: 'GET', facts: facts({ wrappedBy: 'withSecret' }) }, withEntry),
        ).toMatch(/holds only when the handler is a read/)
    })

    it('names, in the failure, what a reads-only read named or did that its gate does not allow', () => {
        const withEntry: ScanPolicy = {
            ...policy,
            exemptFiles: {
                'feed/route.ts': {
                    reason: 'feed',
                    mustMatch: { kind: 'reads-only', names: { posts: 'src/posts.ts' } },
                },
            },
        }
        expect(
            judge(
                route('feed/route.ts'),
                { verb: 'GET', facts: facts(reading({ posts: 'src/posts.ts', db: 'src/db.ts' })) },
                withEntry,
            ),
        ).toMatch(/It names `db`, which the gate does not list\./)
        // A listed name from another module than its pin is named with the module it came from, and the pin.
        const elsewhere = { specifier: '@/lib/posts', resolves: true, pins: ['@/lib/posts', 'src/lib/posts.ts'] }
        expect(
            judge(
                route('feed/route.ts'),
                {
                    verb: 'GET',
                    facts: facts({
                        outsideNames: new Set(['posts', 'db']),
                        outsideSources: new Map([
                            ['posts', [elsewhere]],
                            ['db', [elsewhere]],
                        ]),
                    }),
                },
                withEntry,
            ),
        ).toMatch(
            /It names `db`, which the gate does not list; and it imports `posts` from '@\/lib\/posts' \(src\/lib\/posts\.ts\), which the gate pins to src\/posts\.ts\./,
        )
        expect(
            judge(
                route('feed/route.ts'),
                { verb: 'GET', facts: facts({ outsideRefusal: '`fetch` is a global off the inert list' }) },
                withEntry,
            ),
        ).toMatch(/It cannot pass one: `fetch` is a global off the inert list\./)
        // The handshake hint: only under webhooks/, the one framework prefix an app's reads-only file entry may sit under.
        const webhooks: ScanPolicy = {
            ...policy,
            exemptPrefixes: {
                'webhooks/': { reason: 'machine', mustMatch: { kind: 'wrapped-by', callees: ['withSecret'] } },
            },
        }
        expect(judge(route('webhooks/meta/route.ts'), { verb: 'GET', facts: facts({}) }, webhooks)).toMatch(
            /A read here that reads nothing org-scoped \(a provider's verification handshake\) can instead have a reads-only entry/,
        )
        expect(judge(route('webhooks/meta/route.ts'), { verb: 'POST', facts: facts({}) }, webhooks)).not.toMatch(
            /reads-only entry/,
        )
        expect(judge(route('hooks/a/route.ts'), { verb: 'GET', facts: facts({}) }, policy)).not.toMatch(
            /reads-only entry/,
        )
    })

    it('a gate holds only on the facts it names', () => {
        const wrapped: Gate = { kind: 'wrapped-by', callees: ['withA', 'withB'] }
        expect(gateHolds(wrapped, facts({ wrappedBy: 'withB' }))).toBe(true)
        expect(gateHolds(wrapped, facts({ wrappedBy: null, calls: new Set(['withA']) }))).toBe(false)
        const calls: Gate = { kind: 'calls', callees: ['a.b', 'c'] }
        expect(gateHolds(calls, facts({ calls: new Set(['c']) }))).toBe(true)
        expect(gateHolds(calls, facts({ wrappedBy: 'a.b' }))).toBe(false)
        expect(
            gateHolds(
                { kind: 'opens-with-simulated-404' },
                facts({ opensWithSimulated404: false, reachesAuthorize: true }),
            ),
        ).toBe(false)
    })

    it('describes each gate in words an author can act on', () => {
        expect(describeGate({ kind: 'wrapped-by', callees: ['withA', 'withB'] })).toBe(
            'the handler is itself a call to an imported withA(…) or withB(…), as in `export const <VERB> = withA(…)`',
        )
        expect(describeGate({ kind: 'calls', callees: ['a.b'] })).toBe(
            'the handler reaches a call to an imported a.b(…) on its own path',
        )
        expect(describeGate({ kind: 'opens-with-simulated-404' })).toMatch(
            /opens with `if \(!isSimulated\) return new Response\(null, \{ status: 404 \}\)` \(an imported `isSimulated`/,
        )
    })
})

describe('a route group is not part of the path an exemption is matched against', () => {
    it("drops a parallel route's @slot segment too, and keeps an interception marker", () => {
        const root = { exemptDir: '/app/src/app/api' }
        expect(exemptRel(root, '/app/src/app/api/@s/service/y/route.ts')).toBe('service/y/route.ts')
        expect(exemptRel(root, '/app/src/app/api/(.)service/z/route.ts')).toBe('(.)service/z/route.ts')
    })

    it('refuses a route under an intercepting segment, which Next also serves at the URL it intercepts', () => {
        for (const rel of ['(.)service/z/route.ts', 'a/(..)b/route.ts', '(...)x/route.ts', '(..)(..)x/route.ts']) {
            const [route] = scanTree({ [rel]: 'export async function GET() { return Response.json({}) }' })
            expect(route?.handlers, rel).toEqual([
                { verb: '*', refusal: expect.stringMatching(/under an intercepting segment/) },
            ])
        }
    })

    it('names the path as written in a failure when a group or slot is dropped from it', () => {
        const [route] = scanTree({
            '(internal)/x/route.ts': 'export async function POST() { return Response.json({}) }',
        })
        const policy: ScanPolicy = { exemptPrefixes: {}, exemptFiles: {}, requiredAlongside: {} }
        expect(judge(route!, route!.handlers[0]!, policy)).toMatch(
            /^case: x\/route\.ts \(at \(internal\)\/x\/route\.ts\) POST /,
        )
    })

    it('drops (name) segments inside and above the exempt directory', () => {
        const root = { exemptDir: '/app/src/app/api' }
        expect(exemptRel(root, '/app/src/app/api/(internal)/service/x/route.ts')).toBe('service/x/route.ts')
        expect(exemptRel(root, '/app/src/app/(app)/api/webhooks/a/route.ts')).toBe('webhooks/a/route.ts')
        expect(exemptRel(root, '/app/src/app/(marketing)/feed.xml/route.ts')).toBe('../feed.xml/route.ts')
        expect(exemptRel(root, '/app/src/app/api-docs/route.ts')).toBe('../api-docs/route.ts')
        expect(exemptRel(root, '/app/src/app/api/items/route.ts')).toBe('items/route.ts')
    })

    it('so a service route in a group still needs its required gate', () => {
        const routes = scanTree({
            '(internal)/service/x/route.ts': `${AUTHORIZE}${DECLS}export async function GET() { ${CALL} }`,
        })
        const required: ScanPolicy = {
            exemptPrefixes: {},
            exemptFiles: {},
            requiredAlongside: {
                'service/': { reason: 'caller', mustMatch: { kind: 'wrapped-by', callees: ['withCaller'] } },
            },
        }
        const [route] = routes
        expect(route?.rel).toBe('service/x/route.ts')
        expect(judge(route!, route!.handlers[0]!, required)).toMatch(/must also satisfy/)
    })
})

describe('the walk', () => {
    it('finds every route file name Next serves, and nothing else', () => {
        const routes = scanTree({
            'a/route.ts': '',
            'b/route.tsx': '',
            'c/route.js': '',
            'd/route.jsx': '',
            'e/route.mjs': '',
            'f/route.test.ts': '',
            'g/page.ts': '',
            'h/route.cjs': '',
        })
        expect(routes.map((r) => r.rel)).toEqual([
            'a/route.ts',
            'b/route.tsx',
            'c/route.js',
            'd/route.jsx',
            'e/route.mjs',
        ])
    })

    it('measures rel from exemptDir, so a route outside it gets a ../ path', () => {
        const routes = scanTree({ 'api/x/route.ts': '', 'page/route.ts': '' }, (dir) => ({
            exemptDir: path.join(dir, 'api'),
        }))
        expect(routes.map((r) => r.rel)).toEqual(['x/route.ts', '../page/route.ts'])
    })
})

describe('denials that float, and gate calls that never run (baseline review of 0.4.0)', () => {
    const IDS = 'declare const ids: string[]\n'
    const cases: Array<{ name: string; files: Record<string, string>; expect: Outcome }> = [
        {
            name: 'an async callback to forEach on an imported array, awaited (forEach drops its promise)',
            files: post(`await items.forEach(async () => { ${CALL} })`, "import { items } from './items'\n"),
            expect: 'open',
        },
        {
            name: "an async callback to map on an imported call's result, awaited (await does not await the array)",
            files: post(`await parse(request).ids.map(async () => { ${CALL} })`, "import { parse } from './parse'\n"),
            expect: 'open',
        },
        {
            name: 'an async mapper to Array.from, awaited',
            files: post(`await Array.from(ids, async () => { ${CALL} })`, IDS),
            expect: 'open',
        },
        {
            name: 'a sync mapper to Array.from (it runs in place)',
            files: post(`Array.from(ids, () => ${CALL})`, IDS),
            expect: 'authorized',
        },
        {
            name: 'a callback to queueMicrotask, awaited',
            files: post(`await queueMicrotask(() => { ${CALL} })`),
            expect: 'open',
        },
        {
            name: 'a callback to setTimeout, awaited',
            files: post(`await setTimeout(() => { ${CALL} }, 0)`),
            expect: 'open',
        },
        {
            name: 'a callback to process.nextTick, awaited',
            files: post(`await process.nextTick(() => { ${CALL} })`),
            expect: 'open',
        },
        {
            name: 'a function handed to Promise.resolve, awaited (it is never called)',
            files: post(`await Promise.resolve(() => { ${CALL} })`),
            expect: 'open',
        },
        {
            name: 'an awaited .catch handler (it runs only on a rejection)',
            files: post(`await request.json().catch(() => { ${CALL} })`),
            expect: 'open',
        },
        {
            name: 'an awaited .finally handler (it runs after the promise has settled)',
            files: post(`await request.json().finally(() => { ${CALL} })`),
            expect: 'open',
        },
        {
            name: 'a listener handed to an imported emitter, awaited',
            files: post(`await bus.on('x', () => { ${CALL} })`, "import { bus } from './bus'\n"),
            expect: 'open',
        },
        {
            name: 'awaited Promise.all over map with an async callback (the correct form)',
            files: post(`await Promise.all(ids.map(async () => { ${CALL} }))`, IDS),
            expect: 'authorized',
        },
        {
            name: 'returned Promise.all over map with an async callback',
            files: post(`return Promise.all(ids.map(async () => { ${CALL} }))`, IDS),
            expect: 'authorized',
        },
        {
            name: 'Promise.all over map with an async callback, not awaited',
            files: post(`void Promise.all(ids.map(async () => { ${CALL} }))`, IDS),
            expect: 'open',
        },
        {
            name: 'awaited Promise.allSettled over map with an async callback (it never rejects)',
            files: post(`await Promise.allSettled(ids.map(async () => { ${CALL} }))`, IDS),
            expect: 'open',
        },
        {
            name: 'awaited Promise.any over map with an async callback (one fulfilment is enough)',
            files: post(`await Promise.any(ids.map(async () => { ${CALL} }))`, IDS),
            expect: 'open',
        },
        {
            name: "a local Promise's all is not the global's",
            files: post(
                `await Promise.all(ids.map(async () => { ${CALL} }))`,
                `${IDS}const Promise = { all: (_x: unknown) => undefined }\n`,
            ),
            expect: 'open',
        },
        {
            name: 'a sync callback to an imported namespace forEach, awaited (trusted like any imported callee)',
            files: post(`await R.forEach(() => ${CALL})`, "import * as R from 'ramda'\n"),
            expect: 'authorized',
        },
    ]

    it.each(cases)('$name', ({ files, expect: expected }) => {
        expectVerdicts(verdicts(files), { POST: expected })
    })

    const PORT = "import { auth } from '@sssb/kit/ports/auth'\n"
    it.each([
        [
            'handed to a same-file function that never calls it',
            'never(() => auth.updateProfile())',
            'function never(_f: unknown) {}\n',
        ],
        [
            'handed to a same-file arrow that only returns it',
            'later(() => auth.updateProfile())',
            'const later = (f: () => unknown) => f\n',
        ],
        ['inside a lazy iterator map nobody consumes', '[1].values().map(() => auth.updateProfile())', ''],
        [
            'inside an async callback a same-file no-op is handed',
            'noop(async () => auth.updateProfile())',
            'const noop = (..._a: unknown[]) => {}\n',
        ],
        ['inside a generator', 'gen()', 'function* gen() { auth.updateProfile() }\n'],
    ])('a gate call %s is not on the path', (_label, body, prelude) => {
        expect(
            factsOf(`${PORT}${prelude}export async function POST() {\n${body}\nreturn new Response('ok')\n}\n`).calls,
        ).not.toContain('auth.updateProfile')
    })

    it('a gate call on the path still counts, awaited or not', () => {
        const facts = factsOf(
            `${PORT}export async function POST() {\nawait auth.updateProfile()\nreturn new Response('ok')\n}\n`,
        )
        expect(facts.calls).toContain('auth.updateProfile')
    })
})

describe('the walk through symbolic links (baseline review of 0.4.0)', () => {
    it('scans a route behind a symlinked directory at the path Next serves it from, and ends a cycle', () => {
        const dir = path.join(SCRATCH, `case-${++caseNumber}`)
        mkdirSync(path.join(dir, 'real'), { recursive: true })
        writeFileSync(
            path.join(dir, 'real/route.ts'),
            "export async function POST() { return new Response('mutated') }\n",
        )
        symlinkSync(path.join(dir, 'real'), path.join(dir, 'linked'), 'dir')
        symlinkSync(dir, path.join(dir, 'real/loop'), 'dir')
        const routes = scanRoutes([{ label: 'case', dir, exemptDir: dir }])
        expect(routes.map((route) => route.rel)).toEqual(['linked/route.ts', 'real/route.ts'])
        expect(routes.every((route) => route.handlers[0]?.facts?.reachesAuthorize === false)).toBe(true)
    })
})

describe('second pass of the baseline review of 0.4.0', () => {
    const OTEL = "import { tracer } from './otel'\nimport { wrap } from './w'\n"
    const cases: Array<{ name: string; files: Record<string, string>; expect: Outcome }> = [
        // S3: a function handed to an imported callee may run synchronously inside it, and throw out of the call.
        {
            name: 'returned from a try whose catch swallows: a span callback (a sync throw is caught)',
            files: post(
                `try { return tracer.startActiveSpan('del', () => { ${CALL}; return new Response('ok') }) } catch (e) { void e }\nreturn new Response('mutated')`,
                OTEL,
            ),
            expect: 'open',
        },
        {
            name: 'returned from a try whose catch swallows: a generic wrapper',
            files: post(`try { return wrap(() => { ${CALL} }) } catch {}\nreturn new Response('mutated')`, OTEL),
            expect: 'open',
        },
        {
            name: 'awaited in a try whose catch swallows (control, already open)',
            files: post(`try { await tracer.startActiveSpan('del', () => { ${CALL} }) } catch {}`, OTEL),
            expect: 'open',
        },
        {
            name: 'returned outside a try (still reaches)',
            files: post(`return tracer.startActiveSpan('del', () => { ${CALL}; return new Response('ok') })`, OTEL),
            expect: 'authorized',
        },
        {
            name: 'returned from a try whose catch rethrows (still reaches)',
            files: post(`try { return wrap(() => { ${CALL} }) } catch (e) { throw e }`, OTEL),
            expect: 'authorized',
        },
        // S6: an optional call on a receiver a constant makes nullish never runs its arguments.
        {
            name: 'an optional call on a const null hook',
            files: post(`hook?.(${CALL})`, 'const hook = null as null | ((x: unknown) => void)\n'),
            expect: 'open',
        },
        { name: 'an optional call on a literal null', files: post(`;(null as any)?.(${CALL})`), expect: 'open' },
        { name: 'an optional method on undefined', files: post(`;(undefined as any)?.x(${CALL})`), expect: 'open' },
        {
            name: 'an optional call on a hook that may be set (still reaches)',
            files: post(`hook?.(${CALL})`, 'declare const hook: undefined | ((x: unknown) => void)\n'),
            expect: 'authorized',
        },
    ]

    it.each(cases)('$name', ({ files, expect: expected }) => {
        expectVerdicts(verdicts(files), { POST: expected })
    })

    const SIM = "import { isSimulated } from '@sssb/kit/adapters/index'\n"
    const opens = (body: string, prelude = '') =>
        factsOf(`${SIM}${prelude}export async function POST() {\n${body}\nreturn new Response('ok')\n}\n`)
            .opensWithSimulated404

    it('S5: a constructor thrown from the simulated-mode gate must be a global Error or one of SSSB port errors', () => {
        expect(opens("if (!isSimulated) throw new PurgeTenant('all')", "import { PurgeTenant } from './jobs'\n")).toBe(
            false,
        )
        expect(opens('if (!isSimulated) throw new Purge()', "import Purge from './jobs'\n")).toBe(false)
        expect(opens('if (!isSimulated) throw new jobs.Purge()', "import * as jobs from './jobs'\n")).toBe(false)
        expect(opens("if (!isSimulated) throw new Error('x')")).toBe(true)
    })

    it('S5: a file that assigns to a global the gate builds (Error, Response, JSON) does not open with the gate', () => {
        expect(opens("if (!isSimulated) throw new Error('x')", 'Error = class {} as never\n')).toBe(false)
        expect(
            opens(
                'if (!isSimulated) return new Response(null, { status: 404 })',
                'Response = function () {} as never\n',
            ),
        ).toBe(false)
        expect(
            opens(
                'if (!isSimulated) return Response.json({ error: 1 })',
                'Response.json = (() => undefined) as never\n',
            ),
        ).toBe(false)
        expect(
            opens('if (!isSimulated) return new Response(JSON.stringify(1))', 'JSON.stringify = (() => "") as never\n'),
        ).toBe(false)
        // A local declaration of the name is not the global, and was never taken for it.
        expect(opens('if (!isSimulated) return new Response(null, { status: 404 })', 'let JSON = 1\nJSON = 2\n')).toBe(
            true,
        )
    })

    it("a directive prologue ('use strict') before the gate runs nothing, so the gate still opens the handler", () => {
        expect(opens("'use strict'\nif (!isSimulated) return new Response(null, { status: 404 })")).toBe(true)
        // ...but only a prologue: any other statement first still fails it.
        expect(opens('void 0\nif (!isSimulated) return new Response(null, { status: 404 })')).toBe(false)
    })

    // Known limits: correct code the scan refuses (fail closed). Pinned so a change to any of them is seen.
    it.each([
        {
            name: 'a module helper is not followed when a nested block declares a function of the same name',
            files: post('check()', `function check() { ${CALL} }\nif (cond) { function check() {} }\n`),
        },
        {
            name: 'a module helper is not followed when a nested loop binds a const of the same name',
            files: post('check()', `function check() { ${CALL} }\nfor (const check of [1]) { void check }\n`),
        },
    ])('known limit: $name', ({ files }) => {
        expectVerdicts(verdicts(files), { POST: 'open' })
    })

    it('known limit: a namespace merged with the handler function is refused', () => {
        const route = scanTree({
            'route.ts': `${AUTHORIZE}${DECLS}export async function POST() { ${CALL}; return new Response('ok') }\nexport namespace POST { export const maxDuration = 1 }\n`,
        }).find((r) => r.rel === 'route.ts')
        expect(route?.handlers[0]?.refusal).toBeDefined()
    })

    it('known limit: a wrapper reached through .bind is not the wrapper the gate names', () => {
        const facts = factsOf(
            "import { withWebhookSecret } from './respond'\nexport const POST = withWebhookSecret.bind(null)(async () => new Response('x'))\n",
        )
        expect(facts.wrappedBy).not.toBe('withWebhookSecret')
    })
})

describe("the fix review's verdict (X1, X2, X5-X8)", () => {
    const PORT = "import { auth } from '@sssb/kit/ports/auth'\n"
    const gateRuns = (body: string, prelude = '') =>
        factsOf(
            `${PORT}${prelude}export async function POST(body: unknown) {\n${body}\nreturn new Response('ok')\n}\n`,
        ).calls.has('auth.updateProfile')

    it('X1: a gate call counts wherever it runs, whatever a try around it does with its failure', () => {
        expect(
            gateRuns(
                "try { await auth.updateProfile(body) } catch (e) { return new Response('bad', { status: 400 }) }",
            ),
        ).toBe(true)
        expect(gateRuns('try { await auth.updateProfile(body) } finally { void 0 }')).toBe(true)
        expect(gateRuns('auth.updateProfile(body)')).toBe(true)
        expect(gateRuns('await Promise.all([1].map(async () => auth.updateProfile(body)))')).toBe(true)
        // ...and still not where it never runs.
        expect(gateRuns('never(() => auth.updateProfile(body))', 'function never(_f: unknown) {}\n')).toBe(false)
        expect(gateRuns('setTimeout(() => auth.updateProfile(body), 0)')).toBe(false)
        expect(
            gateRuns('await load().catch(() => auth.updateProfile(body))', 'declare const load: () => Promise<void>\n'),
        ).toBe(false)
        expect(
            gateRuns(
                'await load().then(undefined, () => auth.updateProfile(body))',
                'declare const load: () => Promise<void>\n',
            ),
        ).toBe(false)
    })

    const ASYNC = `async function remove(_id: string) { ${CALL} }\ndeclare const ids: string[]\n`
    const DB = "import { db } from './db'\n"
    const cases: Array<{ name: string; files: Record<string, string>; expect: Outcome }> = [
        // X2: a sync map callback under Promise.all carries what it returns.
        {
            name: 'Promise.all over a sync map callback returning the promise (expression body)',
            files: post('await Promise.all(ids.map((id) => remove(id)))', ASYNC),
            expect: 'authorized',
        },
        {
            name: 'Promise.all over a sync map callback returning the promise (block)',
            files: post('await Promise.all(ids.map((id) => { return remove(id) }))', ASYNC),
            expect: 'authorized',
        },
        {
            name: 'Promise.all over a sync map callback returning withTenant over the helper',
            files: post("await Promise.all(ids.map((id) => db.withTenant('t', () => remove(id))))", ASYNC + DB),
            expect: 'authorized',
        },
        {
            name: 'Promise.all over a sync map callback that calls without returning',
            files: post('await Promise.all(ids.map((id) => { remove(id) }))', ASYNC),
            expect: 'open',
        },
        // X5: .then's second argument is a .catch handler.
        {
            name: '.then(undefined, onRejected)',
            files: post(`await load().then(undefined, () => { ${CALL} })`, 'declare const load: () => Promise<void>\n'),
            expect: 'open',
        },
        {
            name: '.then(ok => ok, onRejected)',
            files: post(
                `await load().then((ok) => ok, () => { ${CALL} })`,
                'declare const load: () => Promise<void>\n',
            ),
            expect: 'open',
        },
        // X6: Next's after.
        {
            name: 'after() from next/server',
            files: post(`await after(() => { ${CALL} })`, "import { after } from 'next/server'\n"),
            expect: 'open',
        },
        {
            name: 'unstable_after() from next/server',
            files: post(`await unstable_after(() => { ${CALL} })`, "import { unstable_after } from 'next/server'\n"),
            expect: 'open',
        },
        // X7a: only the callback argument of an iteration method runs.
        {
            name: "forEach's thisArg function",
            files: post(`ids.forEach(() => {}, () => { ${CALL} })`, ASYNC),
            expect: 'open',
        },
        {
            name: "map's thisArg function under Promise.all",
            files: post(`await Promise.all(ids.map(async () => {}, async () => { ${CALL} }))`, ASYNC),
            expect: 'open',
        },
        // X7b: timers through the global object and Node's module.
        {
            name: 'globalThis.setTimeout',
            files: post(`await globalThis.setTimeout(() => { ${CALL} }, 0)`),
            expect: 'open',
        },
        {
            name: 'self.queueMicrotask',
            files: post(`await (self as any).queueMicrotask(() => { ${CALL} })`),
            expect: 'open',
        },
        {
            name: 'setTimeout imported from node:timers',
            files: post(`await setTimeout(() => { ${CALL} }, 0)`, "import { setTimeout } from 'node:timers'\n"),
            expect: 'open',
        },
        // From the probe rerun: a sort comparator runs in place, and Node's timers through a namespace import.
        {
            name: 'an async sort comparator',
            files: post(`ids.sort(async () => { ${CALL}; return 0 })`, ASYNC),
            expect: 'open',
        },
        {
            name: 'an async toSorted comparator',
            files: post(`ids.toSorted(async () => { ${CALL}; return 0 })`, ASYNC),
            expect: 'open',
        },
        {
            name: 'a sync sort comparator (throws in place)',
            files: post(`ids.sort(() => { ${CALL}; return 0 })`, ASYNC),
            expect: 'authorized',
        },
        {
            name: 'setTimeout through a namespace import of node:timers',
            files: post(`await timers.setTimeout(() => { ${CALL} }, 0)`, "import * as timers from 'node:timers'\n"),
            expect: 'open',
        },
        // X8: Object.entries returns an array.
        {
            name: 'Promise.all over Object.entries(m).map with an async callback',
            files: post(
                `await Promise.all(Object.entries(m).map(async ([k]) => { void k; ${CALL} }))`,
                'declare const m: Record<string, number>\n',
            ),
            expect: 'authorized',
        },
    ]

    it.each(cases)('$name', ({ files, expect: expected }) => {
        expectVerdicts(verdicts(files), { POST: expected })
    })
})

describe("the fix review's second verdict (Y3, Y5)", () => {
    it('Y3: an async callback returned from a try whose catch swallows still reaches (it cannot throw synchronously)', () => {
        const files = post(
            `try { return withPortErrors(async () => { ${CALL}; return new Response('ok') }) } catch { return new Response('', { status: 500 }) }`,
            "import { withPortErrors } from './respond'\n",
        )
        expectVerdicts(verdicts(files), { POST: 'authorized' })
    })

    it("Y5: the simulated-404 gate's description says what it refuses", () => {
        expect(describeGate({ kind: 'opens-with-simulated-404' })).toMatch(/notFound\(\)/)
        expect(describeGate({ kind: 'opens-with-simulated-404' })).toMatch(/new Response\(null, NOT_FOUND\)/)
    })
})

// ---------------------------------------------------------------------------------------------------------
// Pages, layouts and metadata routes (safeinsights/sssb#221).
// ---------------------------------------------------------------------------------------------------------

/** A package in the case's own node_modules: what a page renders from one is out of sight. */
function pkg(name: string): Record<string, string> {
    return {
        [`node_modules/${name}/package.json`]: JSON.stringify({ name, main: 'index.js' }),
        [`node_modules/${name}/index.js`]: 'export {}\n',
    }
}

/**
 * The modules every page case can render from, which a case's own files override: client components (`glue`, `screen`,
 * `ui`, `real`), a server component of the app's own (`server-list`, no `'use client'`), and packages.
 */
const PAGE_FIXTURES: Record<string, string> = {
    'glue.tsx': "'use client'\nexport function Glue() { return null }\n",
    'screen.tsx':
        "'use client'\nexport function Screen() { return null }\nexport default function S() { return null }\n",
    'ui.tsx': "'use client'\nexport function Card() { return null }\n",
    'real.tsx': "'use client'\nexport function Real() { return null }\n",
    'server-list.tsx': "import { db } from './db'\nexport async function MemberList() { return db }\n",
    ...pkg('@mantine/core'),
    ...pkg('next-intl'),
    ...pkg('ui-kit'),
    'node_modules/@sssb/kit/adapters/real/user-menu.js': 'export {}\n',
    'node_modules/@sssb/kit/adapters/real/sign-in-form.js': 'export {}\n',
    'node_modules/@sssb/kit/package.json': JSON.stringify({ name: '@sssb/kit' }),
}

/** Writes `files` (over PAGE_FIXTURES) under a fresh directory and scans its pages as one root. */
function scanPageTree(files: Record<string, string>): ScannedRoute[] {
    const dir = path.join(SCRATCH, `case-${++caseNumber}`)
    for (const [rel, src] of Object.entries({ ...PAGE_FIXTURES, ...files })) {
        mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
        writeFileSync(path.join(dir, rel), src)
    }
    return scanPages([{ label: 'case', dir, exemptDir: dir }])
}

/** What a page handler came to: authorized, reads nothing, the names it reads, or why it cannot read nothing. */
function pageState(handler: Handler): string {
    if (handler.refusal !== undefined) return `refused: ${handler.refusal}`
    const f = handler.facts
    if (f.reachesAuthorize) return 'authorized'
    if (f.readsNothing) return 'reads nothing'
    return f.outsideNames === null ? `refusal: ${f.outsideRefusal}` : `names: ${[...f.outsideNames].join(', ')}`
}

/** Each export of the tree's `page.tsx` (or `file`), with its state. */
function pageStates(files: Record<string, string>, file = 'page.tsx'): Record<string, string> {
    const page = scanPageTree(files).find((p) => p.rel === file)
    if (!page) throw new Error(`no ${file} in the case`)
    return Object.fromEntries(page.handlers.map((h) => [h.verb, pageState(h)]))
}

/** The state of the `default` export of a `page.tsx` with source `src`. */
function pageDefault(src: string, more: Record<string, string> = {}): string {
    const state = pageStates({ 'page.tsx': src, ...more })['default']
    if (state === undefined) throw new Error('no default export judged')
    return state
}

const SESSION = "import { auth } from '@sssb/kit/adapters/index'\n"
const GLUE = "import { Glue } from './glue'\n"

describe('pages, layouts and metadata routes are read handlers (safeinsights/sssb#221)', () => {
    it('finds every server-rendered special file and metadata route, with every route extension, and nothing else', () => {
        const judged = [
            'page.tsx',
            'a/layout.ts',
            'b/template.jsx',
            'c/default.js',
            'd/loading.mjs',
            'e/not-found.tsx',
            'f/forbidden.tsx',
            'g/unauthorized.tsx',
            'h/sitemap.ts',
            'robots.ts',
            'manifest.ts',
            'i/opengraph-image.tsx',
            'j/twitter-image.tsx',
            'k/icon.tsx',
            'k/icon1.tsx',
            'l/apple-icon.tsx',
        ]
        const ignored = [
            'error.tsx',
            'global-error.tsx',
            'route.ts',
            'page.test.tsx',
            'page.stories.tsx',
            'page.module.css',
            'm/icon12.tsx',
            'n/opengraph-image.png',
            'sitemap.xml',
            'o/page.mts',
            'p/glue.tsx',
        ]
        const files = Object.fromEntries(
            [...judged, ...ignored].map((f) => [f, 'export default function X() { return null }\n']),
        )
        expect(
            scanPageTree(files)
                .map((p) => p.rel)
                .sort(),
        ).toEqual([...judged].sort())
        for (const name of ['page.tsx', 'layout.mjs', 'icon1.tsx', 'sitemap.js'])
            expect(isPageFileName(name)).toBe(true)
        for (const name of ['error.tsx', 'icon12.tsx', 'page.module.css', 'route.ts'])
            expect(isPageFileName(name)).toBe(false)
    })

    it('judges the default export and the four generate functions, each by name, and nothing else Next reads', () => {
        const states = pageStates({
            'page.tsx':
                'export default function Page() { return null }\n' +
                'export async function generateMetadata() { return { title: "x" } }\n' +
                'export function generateImageMetadata() { return [] }\n' +
                'export const generateSitemaps = async () => [{ id: 0 }]\n' +
                'export function generateStaticParams() { return [] }\n' +
                'export function generateViewport() { return {} }\n' +
                "export const metadata = { title: 'x' }\nexport const revalidate = 60\nexport function helper() {}\n",
        })
        expect(states).toEqual({
            default: 'reads nothing',
            generateMetadata: 'reads nothing',
            generateImageMetadata: 'reads nothing',
            generateSitemaps: 'reads nothing',
            generateViewport: 'reads nothing',
        })
        // Each is a read, for the exemption lookup, the reads-only gate and staleness alike.
        for (const name of [
            'default',
            'generateMetadata',
            'generateImageMetadata',
            'generateSitemaps',
            'generateViewport',
            'GET',
        ]) {
            expect(isReadVerb(name), name).toBe(true)
        }
        expect(isReadVerb('POST')).toBe(false)
    })

    it('judges a generateMetadata that reads data on its own: it authorizes or it fails', () => {
        const states = pageStates({
            'page.tsx':
                "import { loadOrg } from './data'\nexport default function Page() { return null }\n" +
                'export async function generateMetadata() { return { title: (await loadOrg()).name } }\n',
        })
        expect(states).toEqual({ default: 'reads nothing', generateMetadata: 'names: loadOrg' })
    })

    it("skips a 'use client' file, and an export whose function is in one, but not a file where the string is no directive", () => {
        expect(
            scanPageTree({
                'page.tsx': `'use client'\n${GLUE}export default function P() { return fetch('/x') }\n`,
            })[0]!.handlers,
        ).toEqual([])
        expect(
            scanPageTree({
                'page.tsx': "export { default } from './client'\n",
                'client.tsx': "'use client'\nexport default function C() { return fetch('/x') }\n",
            })[0]!.handlers,
        ).toEqual([])
        // A client file is skipped whole, even where its export could not be resolved to a function.
        expect(
            scanPageTree({ 'page.tsx': "'use client'\nlet C = () => null\nexport default C\n" })[0]!.handlers,
        ).toEqual([])
        expect(pageDefault("const x = 1\n'use client'\nexport default function P() { return fetch('/x') }\n")).toBe(
            'refusal: `fetch` is a global off the inert list',
        )
    })

    it('follows a re-exported page into its module, and refuses one it cannot read, as for a route', () => {
        expect(
            pageDefault("export { default } from './screen'\n", {
                'screen.tsx': "import { db } from './db'\nexport default async function S() { return db }\n",
            }),
        ).toBe('names: db')
        expect(pageStates({ 'page.tsx': 'export default function P( { return null }\n' })).toEqual({
            '*': expect.stringMatching(/^refused: the file does not parse/),
        })
        expect(pageDefault("export { default } from './missing'\n")).toMatch(
            /^refused: the handler is re-exported from/,
        )
        // `export *` never re-exports a default, so it gives the page none to judge, directly or through a named re-export.
        expect(
            pageDefault("export { default } from './screen'\n", {
                'screen.tsx': "export * from './inner'\n",
                'inner.tsx': 'export default function S() { return null }\n',
            }),
        ).toBe("refused: './screen' has no export named `default`")
        expect(
            scanPageTree({
                'page.tsx': "export * from './screen'\n",
                'screen.tsx': 'export default function S() { return null }\n',
            })[0]!.handlers,
        ).toEqual([])
    })

    it('passes a page that reaches authorize, whatever else it names', () => {
        expect(
            pageDefault(
                `${SESSION}${AUTHORIZE}export default async function P() {\n` +
                    "  const user = await auth.requireUser()\n  authorize(user, user.orgSlug, 'read', { type: 'Membership', orgId: user.orgSlug })\n" +
                    '  return auth.listMembers(user.orgSlug)\n}\n',
            ),
        ).toBe('authorized')
    })

    it('judges a page under an intercepting segment as a page, marked so no exemption applies, and matches one under a group or slot by its URL', () => {
        const pages = scanPageTree({
            '(.)photo/page.tsx': 'export default function P() { return null }\n',
            '(shop)/@modal/cart/page.tsx': 'export default function P() { return null }\n',
        })
        const photo = pages.find((p) => p.rel === '(.)photo/page.tsx')
        expect(photo?.intercepting).toBe(true)
        expect(photo?.handlers.map(pageState)).toEqual(['reads nothing'])
        const cart = pages.find((p) => p.rel === 'cart/page.tsx')
        expect(cart?.written).toBe('(shop)/@modal/cart/page.tsx')
        expect(cart?.page).toBe(true)
    })
})

describe('what a page may name and still read nothing: the page allow-list (safeinsights/sssb#221)', () => {
    it('passes the thin wrapper every app has: the locale, the session, a redirect, a UI ability check, a component', () => {
        expect(
            pageDefault(
                "import { setRequestLocale, getTranslations } from 'next-intl/server'\nimport { redirect } from 'next/navigation'\n" +
                    `${SESSION}import { canInActiveOrg } from '@sssb/kit/authz/authorize'\n${GLUE}` +
                    'export default async function P({ params }: { params: Promise<{ locale: string }> }) {\n' +
                    '  const { locale } = await params\n  setRequestLocale(locale)\n  const t = await getTranslations("x")\n' +
                    '  const user = await auth.getCurrentUser()\n  if (!user) redirect(`/${locale}${auth.signInPath()}`)\n' +
                    '  return <Glue title={t("title")} canCreate={canInActiveOrg(user, "create", "Item")} />\n}\n',
            ),
        ).toBe('reads nothing')
    })

    it("passes the locale layout's names: hasLocale, routing.locales, the theme, Mantine's html props, the demo flag", () => {
        expect(
            pageStates(
                {
                    'layout.tsx':
                        "import { mantineHtmlProps, MantineProvider } from '@mantine/core'\nimport { hasLocale, NextIntlClientProvider } from 'next-intl'\n" +
                        "import { getMessages } from 'next-intl/server'\nimport { notFound } from 'next/navigation'\n" +
                        "import { auth, isDemoMode, isSimulated } from '@sssb/kit/adapters/index'\nimport { routing } from '@sssb/kit/i18n/routing'\n" +
                        "import { getTenantTheme } from '@sssb/kit/theme'\nimport { sameOriginPath } from '@sssb/kit/core/same-origin-path'\n" +
                        'export default async function L({ children, params }: { children: unknown; params: Promise<{ locale: string }> }) {\n' +
                        '  const { locale } = await params\n  if (!hasLocale(routing.locales, locale)) notFound()\n' +
                        '  const user = await auth.getCurrentUser()\n  const orgs = await auth.listMyOrgs()\n  void (await auth.refusal?.())\n' +
                        '  void sameOriginPath(locale)\n  const messages = await getMessages()\n' +
                        '  return <html {...mantineHtmlProps}><body><NextIntlClientProvider messages={messages}><MantineProvider theme={getTenantTheme(user?.tenantSlug ?? "x")}>' +
                        '{isSimulated && isDemoMode ? orgs.length : children}</MantineProvider></NextIntlClientProvider></body></html>\n}\n',
                },
                'layout.tsx',
            ),
        ).toEqual({ default: 'reads nothing' })
    })

    it("passes the request's CSP nonce (cspNonce), and still refuses headers() itself (#453)", () => {
        const layout = (read: string, imports: string) =>
            pageStates(
                {
                    'layout.tsx':
                        `${imports}import { ColorSchemeScript } from '@mantine/core'\n` +
                        'export default async function L({ children }: { children: unknown }) {\n' +
                        `  const nonce = ${read}\n` +
                        '  return <html><head><ColorSchemeScript nonce={nonce} /></head><body>{children}</body></html>\n}\n',
                },
                'layout.tsx',
            )
        expect(layout('await cspNonce()', "import { cspNonce } from '@sssb/kit/server-lib/csp-nonce'\n")).toEqual({
            default: 'reads nothing',
        })
        expect(layout('(await headers()).get("x-nonce")', "import { headers } from 'next/headers'\n")['default']).toBe(
            'names: headers',
        )
        // The name alone is not the gate: one of the app's own is read like any other import.
        expect(layout('await cspNonce()', "import { cspNonce } from '@/lib/csp'\n")['default']).not.toBe(
            'reads nothing',
        )
    })

    it('holds the allow-list to the page: a route that names the same imports names them', () => {
        const route = scanTree({
            'route.ts':
                `${SESSION}import { setRequestLocale } from 'next-intl/server'\n` +
                'export async function GET() { setRequestLocale("en"); return Response.json(await auth.getCurrentUser()) }\n',
        })[0]!
        expect(pageState(route.handlers[0]!)).toBe('names: setRequestLocale, auth')
    })

    it('holds an allowed import to its exported name and its module', () => {
        expect(
            pageDefault(
                "import { setRequestLocale as s } from 'next-intl/server'\nexport default function P() { s('en'); return null }\n",
            ),
        ).toBe('refusal: `s` is an import under another name than its exported `setRequestLocale`')
        expect(
            pageDefault(
                "import { setRequestLocale } from './i18n'\nexport default function P() { setRequestLocale('en'); return null }\n",
            ),
        ).toBe('names: setRequestLocale')
    })
})

describe('a pending person authorizes nothing (safeinsights/sssb#421)', () => {
    it('does not count authorize over what pendingSecondFactor answers: it is not the session', () => {
        expectVerdicts(
            verdicts(
                post(
                    '  const pending = await auth.pendingSecondFactor?.()\n  authorize(pending, "update", subject)\n' +
                        '  return Response.json({})',
                    SESSION,
                ),
            ),
            { POST: 'open' },
        )
        // Nor through a ternary or `??` beside the session, `?.`-less, or read off the function.
        for (const bound of [
            '(await auth.getCurrentUser()) ?? (await auth.pendingSecondFactor?.())',
            'await auth.pendingSecondFactor!()',
            'await auth["pendingSecondFactor"]!()',
            'await auth.pendingSecondFactor!.call(auth)',
            // A key that is not written out may name it.
            'await auth["pendingSecondFactor" as string as "pendingSecondFactor"]!()',
            'await auth[request.url as "pendingSecondFactor"]!()',
        ]) {
            expectVerdicts(
                verdicts(
                    post(
                        `  const who = ${bound}\n  authorize(who, "update", subject)\n  return Response.json({})`,
                        SESSION,
                    ),
                ),
                { POST: 'open' },
            )
        }
        // Through the module's namespace, and by a `const` that names it.
        const handler = (bound: string) =>
            `  const who = ${bound}\n  authorize(who, "update", subject)\n  return Response.json({})`
        const NAMESPACE = "import * as adapters from '@sssb/kit/adapters/index'\n"
        expectVerdicts(verdicts(post(handler('await adapters.auth[request.url as "x"]!()'), NAMESPACE)), {
            POST: 'open',
        })
        expectVerdicts(verdicts(post(handler('await adapters["auth"][request.url as "x"]!()'), NAMESPACE)), {
            POST: 'open',
        })
        const KEY = `${SESSION}const PENDING = 'pendingSecondFactor' as const\nconst USER = 'requireUser' as const\n`
        expectVerdicts(verdicts(post(handler('await auth[PENDING]!()'), KEY)), { POST: 'open' })
        expectVerdicts(verdicts(post(handler('await auth[USER]()'), KEY)), { POST: 'authorized' })
        // The control: the same handler over the session's user counts.
        expectVerdicts(
            verdicts(
                post(
                    '  const user = await auth.requireUser()\n  authorize(user, "update", subject)\n' +
                        '  return Response.json({})',
                    SESSION,
                ),
            ),
            { POST: 'authorized' },
        )
    })
})

describe('a member-level allowance: `auth` only as a session read (safeinsights/sssb#221, #259)', () => {
    const page = (body: string, prelude = '') =>
        pageDefault(`${SESSION}${prelude}export default async function P() {\n${body}\n  return null\n}\n`)

    it('passes each listed member, called', () => {
        expect(
            page(
                'await auth.getCurrentUser(); await auth.requireUser(); auth.signInPath("/x"); await auth.refusal?.(); ' +
                    'await auth.pendingSecondFactor?.(); await auth.listMyOrgs()',
            ),
        ).toBe('reads nothing')
    })

    it("refuses every other member, the team's member list first, whatever an exemption could list", () => {
        expect(page('await auth.listMembers("frontline")')).toMatch(
            /^refusal: `auth\.listMembers` is used, and a page may use `auth` only as `auth\.getCurrentUser\(\)`/,
        )
        expect(page('await auth.getMember("frontline", "u")')).toMatch(/^refusal: `auth\.getMember` is used/)
    })

    it('refuses `auth` itself: passed along, aliased, spread, destructured, or reached by a computed key', () => {
        for (const body of [
            'await send(auth)',
            'const a = auth; await a.listMembers("x")',
            'const all = { ...auth }; void all',
            'const { listMembers } = auth; await listMembers("x")',
            'await auth["getCurrentUser"]()',
        ]) {
            expect(page(body, "import { send } from './send'\n"), body).toMatch(/^refusal: `auth` is used itself/)
        }
    })

    it('refuses a listed method that is not called, and a read-only member read is all `routing` may give', () => {
        expect(page('const get = auth.getCurrentUser; await get()')).toBe(
            'refusal: `auth.getCurrentUser` is used without being called, and a page may use `auth` only as ' +
                '`auth.getCurrentUser()`, `auth.listMyOrgs()`, `auth.pendingSecondFactor()`, `auth.refusal()`, ' +
                '`auth.requireUser()`, `auth.signInPath()`, ' +
                'since what else it reaches may be org-scoped',
        )
        const routing = "import { routing } from '@sssb/kit/i18n/routing'\n"
        expect(page('void routing.locales', routing)).toBe('reads nothing')
        expect(page('void routing.defaultLocale', routing)).toMatch(/^refusal: `routing\.defaultLocale` is used/)
        expect(page('void routing', routing)).toMatch(/^refusal: `routing` is used itself/)
    })

    it('holds the allowance to the module and the exported name, and never counts the name, from any module', () => {
        // An app's own `auth` (a re-export, a look-alike) is refused outright, so no reads-only entry can list it.
        expect(
            pageDefault(
                "import { auth } from './auth'\nexport default async function P() { await auth.listMembers('x'); return null }\n",
            ),
        ).toBe(
            "refusal: `auth` is reached through './auth', and a page may use `auth` only as imported by name from " +
                '@sssb/kit/adapters/index, through its listed members, since what else it reaches may be org-scoped; no ' +
                'exemption can list it',
        )
        expect(
            pageDefault("import { routing } from './i18n'\nexport default function P() { return routing.locales }\n"),
        ).toMatch(/^refusal: `routing` is reached through '\.\/i18n'/)
        expect(
            pageDefault(
                "import { auth as session } from '@sssb/kit/adapters/index'\nexport default async function P() { await session.getCurrentUser(); return null }\n",
            ),
        ).toBe('refusal: `session` is an import under another name than its exported `auth`')
    })
})

describe('components a page renders (safeinsights/sssb#221)', () => {
    it('passes an imported component used only as a JSX tag, by a named, default or namespace import', () => {
        expect(
            pageDefault(
                `${GLUE}import Screen from './screen'\nimport * as UI from './ui'\n` +
                    'export default function P() { return <UI.Card><Screen><Glue /></Screen></UI.Card> }\n',
            ),
        ).toBe('reads nothing')
    })

    it('counts an imported component referred to any other way: passed, called, aliased', () => {
        expect(pageDefault(`${GLUE}export default function P() { return <div render={Glue} /> }\n`)).toBe('names: Glue')
        expect(pageDefault(`${GLUE}export default function P() { return Glue({}) }\n`)).toBe('names: Glue')
        expect(pageDefault(`${GLUE}export default function P() { const C = Glue; return <C /> }\n`)).toBe('names: Glue')
    })

    it('does not read a type-only import as a component', () => {
        expect(
            pageDefault("import type { Glue } from './glue'\nexport default function P() { return <Glue /> }\n"),
        ).toBe('refusal: `Glue` is a type-only import')
    })

    it('reads a component of its own file that it renders, as part of the page, once, by the same rules', () => {
        const wrapper = (body: string, prelude = '') =>
            pageDefault(
                `${prelude}async function Wrapper({ children }: { children: unknown }) {\n${body}\n}\n` +
                    'export default function P() { return <Wrapper><Wrapper>x</Wrapper></Wrapper> }\n',
            )
        expect(wrapper('return <section>{children}</section>')).toBe('reads nothing')
        expect(wrapper('return <Wrapper>{children}</Wrapper>')).toBe('reads nothing')
        expect(
            wrapper('return <Glue rows={await db.rows()}>{children}</Glue>', `${GLUE}import { db } from './db'\n`),
        ).toBe('names: db')
        expect(wrapper('return cache.get("x")', 'const cache = new Map()\n')).toBe(
            "refusal: `cache` is a declaration of the page's own file, which code of the file can change: write the value inline where the page uses it (a literal), render it as a component of this file (a JSX tag), or move it into a module and list the import in the page's reads-only entry (a const bound to a primitive literal is already inert)",
        )
        const arrow = pageDefault(
            `${GLUE}const Shell = () => <Glue />\nexport default function P() { return <Shell /> }\n`,
        )
        expect(arrow).toBe('reads nothing')
    })

    it('refuses a component of its own file it does not only render, or that the file reassigns', () => {
        expect(
            pageDefault('function Inner() { return null }\nexport default function P() { return Inner() }\n'),
        ).toMatch(/^refusal: `Inner` is a declaration of the page's own file/)
        expect(
            pageDefault(
                'function Inner() { return null }\nInner = () => null\nexport default function P() { return <Inner /> }\n',
            ),
        ).toMatch(/^refusal: `Inner` is a declaration of the page's own file/)
        expect(pageDefault('let Inner = () => null\nexport default function P() { return <Inner /> }\n')).toMatch(
            /^refusal: `Inner` is a declaration of the page's own file/,
        )
    })

    it('holds the components to the page: a route that renders a JSX tag names its import', () => {
        const route = scanTree({ 'route.tsx': `${GLUE}export function GET() { return Response.json(<Glue />) }\n` })[0]!
        expect(pageState(route.handlers[0]!)).toBe('names: Glue')
    })
})

describe('what a page loads with import() to render it (safeinsights/sssb#221)', () => {
    it("passes the guide's real-adapter shape: destructured, awaited, alone or in Promise.all, rendered only", () => {
        expect(
            pageDefault(
                "import { isSimulated } from '@sssb/kit/adapters/index'\nimport { getTranslations } from 'next-intl/server'\n" +
                    'export default async function P() {\n  if (isSimulated) return null\n' +
                    "  const { RealMenu } = await import('@sssb/kit/adapters/real/user-menu')\n" +
                    "  const [{ RealForm }, t] = await Promise.all([import('@sssb/kit/adapters/real/sign-in-form'), getTranslations('auth')])\n" +
                    '  return <RealMenu><RealForm label={t("x")} /></RealMenu>\n}\n',
            ),
        ).toBe('reads nothing')
        // In a component of the page's own file, as a layout's provider is loaded.
        expect(
            pageDefault(
                "async function Providers({ children }: { children: unknown }) { const { Real } = await import('./real'); return <Real>{children}</Real> }\n" +
                    'export default function P() { return <Providers>x</Providers> }\n',
            ),
        ).toBe('reads nothing')
    })

    it('refuses a loaded name used any other way than as a JSX tag', () => {
        expect(
            pageDefault(
                "export default async function P() { const { load } = await import('./data'); return load() }\n",
            ),
        ).toBe(
            "refusal: `load` is loaded with `import('./data')`, and a page may use what it loads with import() only to render it as a component (a JSX tag)",
        )
    })

    it('refuses every other import(): a module object, a rename, a default, a rest, a non-literal, unawaited, a let', () => {
        for (const body of [
            "const mod = await import('./x'); return <mod.C />",
            "const { C: D } = await import('./x'); return <D />",
            "const { C = null } = await import('./x'); return <C />",
            "const { ...rest } = await import('./x'); return rest",
            "const { C } = await import(`./${'x'}`); return <C />",
            "const p = import('./x'); return p",
            "let { C } = await import('./x'); return <C />",
            "const [, { C }] = await Promise.all([...xs, import('./x')]); return <C />",
        ]) {
            expect(
                pageDefault(`export default async function P({ xs }: { xs: unknown[] }) { ${body} }\n`),
                body,
            ).toMatch(/^refusal: it loads a module with `import\(\)` other than to render what it takes from it/)
        }
    })

    it('refuses the same shape in a route: import() is a page allowance only', () => {
        const route = scanTree({
            'route.tsx':
                "export async function GET() { const { C } = await import('./x'); return Response.json(<C />) }\n",
        })[0]!
        expect(pageState(route.handlers[0]!)).toBe('refusal: it loads a module with `import()`')
    })
})

describe('judging a page against a policy (safeinsights/sssb#221)', () => {
    const facts = (overrides: Partial<HandlerFacts>): HandlerFacts => ({
        reachesAuthorize: false,
        wrappedBy: null,
        calls: new Set(),
        opensWithSimulated404: false,
        reachesCrossSiteGuard: true,
        ...reading({ findTenant: 'src/seed.ts' }),
        outsideRefusal: null,
        readsNothing: false,
        ...overrides,
    })
    const page = (rel: string): ScannedRoute => ({ root: 'app', rel, file: rel, handlers: [], page: true })
    const policy = (exemptions: Record<string, Gate>, required: Record<string, Gate> = {}): ScanPolicy => ({
        exemptPrefixes: Object.fromEntries(
            Object.entries(exemptions)
                .filter(([k]) => k.endsWith('/'))
                .map(([k, mustMatch]) => [k, { reason: 'r', mustMatch }]),
        ),
        exemptFiles: Object.fromEntries(
            Object.entries(exemptions)
                .filter(([k]) => !k.endsWith('/'))
                .map(([k, mustMatch]) => [k, { reason: 'r', mustMatch }]),
        ),
        requiredAlongside: Object.fromEntries(
            Object.entries(required).map(([k, mustMatch]) => [k, { reason: 'r', mustMatch }]),
        ),
        hint: 'a route-only hint',
    })

    it('fails a page that names data, saying which names, and how to authorize or exempt it', () => {
        const why = judge(page('../x/page.tsx'), { verb: 'default', facts: facts({}) }, policy({}))
        expect(why).toMatch(
            /^app: \.\.\/x\/page\.tsx default is a page export, rendered on the server for every request/,
        )
        expect(why).toMatch(/reads something: it names `findTenant`\./)
        expect(why).toMatch(/Load the data in the page and authorize there/)
        expect(why).toMatch(/`auth\.getCurrentUser\(\)`/)
        expect(why).toMatch(/under `outsideApi` \(keys relative to src\/app\), with a `reads-only` gate/)
        expect(why).not.toMatch(/a route-only hint/)
    })

    it('passes a page that authorizes, or reads nothing, with no entry', () => {
        expect(
            judge(page('../x/page.tsx'), { verb: 'default', facts: facts({ reachesAuthorize: true }) }, policy({})),
        ).toBeUndefined()
        expect(
            judge(
                page('../x/page.tsx'),
                { verb: 'default', facts: facts({ outsideNames: new Set(), readsNothing: true }) },
                policy({}),
            ),
        ).toBeUndefined()
    })

    it('applies a reads-only entry to a page, and names what it reads beyond the gate', () => {
        const gate: Gate = { kind: 'reads-only', names: { findTenant: 'src/seed.ts' } }
        expect(
            judge(page('../x/page.tsx'), { verb: 'default', facts: facts({}) }, policy({ '../x/page.tsx': gate })),
        ).toBeUndefined()
        const more = judge(
            page('../x/page.tsx'),
            { verb: 'generateMetadata', facts: facts(reading({ findTenant: 'src/seed.ts', db: 'src/db.ts' })) },
            policy({ '../x/page.tsx': gate }),
        )
        expect(more).toMatch(/generateMetadata is a page export \(a read\) under an exemption that holds only when/)
        expect(more).toMatch(/: it names `db`, which the gate does not list\. List only what the page reads/)
        // The same name from another module than its pin: refused, the module named.
        const elsewhere = judge(
            page('../x/page.tsx'),
            { verb: 'default', facts: facts(reading({ findTenant: 'src/other.ts' })) },
            policy({ '../x/page.tsx': gate }),
        )
        expect(elsewhere).toMatch(
            /: it imports `findTenant` from 'src\/other\.ts', which the gate pins to src\/seed\.ts\./,
        )
    })

    it('applies no other gate kind to a page: a route-shaped gate proves nothing about a render', () => {
        for (const gate of [
            { kind: 'wrapped-by', callees: ['withWebhookSecret'] },
            { kind: 'calls', callees: ['findTenant'] },
            { kind: 'opens-with-simulated-404' },
        ] satisfies Gate[]) {
            const f = facts({
                wrappedBy: 'withWebhookSecret',
                calls: new Set(['findTenant']),
                opensWithSimulated404: true,
            })
            expect(
                judge(page('webhooks/x/page.tsx'), { verb: 'default', facts: f }, policy({ 'webhooks/': gate })),
                gate.kind,
            ).toMatch(/is a page export, rendered on the server/)
        }
    })

    it('requires a prefix-required gate of a page under it too', () => {
        const why = judge(
            page('service/x/page.tsx'),
            { verb: 'default', facts: facts({ reachesAuthorize: true }) },
            policy({}, { 'service/': { kind: 'wrapped-by', callees: ['withServiceCaller'] } }),
        )
        expect(why).toMatch(/^app: service\/x\/page\.tsx default must also satisfy/)
    })

    it('fails a page it could not read', () => {
        expect(judge(page('../x/page.tsx'), { verb: '*', refusal: 'the file does not parse (x)' }, policy({}))).toMatch(
            /cannot be checked: the file does not parse \(x\)\. The scan fails a handler it cannot follow/,
        )
    })
})

describe('metadata routes (safeinsights/sssb#221)', () => {
    it('passes a sitemap and a robots of literals, and names an image route renderer, which no list allows', () => {
        expect(
            pageStates(
                {
                    'sitemap.ts':
                        "export default function sitemap() { return [{ url: 'https://example.test', lastModified: new Date() }] }\n" +
                        'export async function generateSitemaps() { return [{ id: 0 }] }\n',
                },
                'sitemap.ts',
            ),
        ).toEqual({ default: 'reads nothing', generateSitemaps: 'reads nothing' })
        expect(
            pageStates({ 'robots.ts': "export default () => ({ rules: { userAgent: '*' } })\n" }, 'robots.ts'),
        ).toEqual({
            default: 'reads nothing',
        })
        expect(
            pageStates(
                {
                    'opengraph-image.tsx':
                        "import { ImageResponse } from 'next/og'\nexport default function Image() { return new ImageResponse(<div>x</div>) }\n",
                },
                'opengraph-image.tsx',
            ),
        ).toEqual({ default: 'names: ImageResponse' })
    })

    it('fails an image route that reads org data without authorizing', () => {
        expect(
            pageStates(
                {
                    'icon.tsx':
                        "import { ImageResponse } from 'next/og'\nimport { loadOrg } from './org'\n" +
                        'export default async function Icon() { return new ImageResponse(<div>{(await loadOrg()).name}</div>) }\n',
                },
                'icon.tsx',
            ),
        ).toEqual({ default: 'names: ImageResponse, loadOrg' })
    })
})

describe('round-1 review of the page scan (safeinsights/sssb#221)', () => {
    it("renders out of sight only a client module's or a package's component; the app's own server component is named", () => {
        // Client modules and packages: PAGE_FIXTURES' glue, screen, ui and ui-kit.
        expect(
            pageDefault(
                `${GLUE}import Screen from './screen'\nimport * as UI from './ui'\nimport { Kit } from 'ui-kit'\n` +
                    'export default function P() { return <UI.Card><Screen><Kit /><Glue /></Screen></UI.Card> }\n',
            ),
        ).toBe('reads nothing')
        // An async server component that loads its own data is counted, so the page authorizes or an entry lists it.
        const list = "import { MemberList } from './server-list'\n"
        expect(pageDefault(`${list}export default function P() { return <MemberList slug="x" /> }\n`)).toBe(
            'names: MemberList',
        )
        expect(pageDefault("import List from './server-list'\nexport default function P() { return <List /> }\n")).toBe(
            'refusal: `List` is a default import, which has no exported name',
        )
        expect(
            pageDefault(
                "import * as S from './server-list'\nexport default function P() { return <S.MemberList /> }\n",
            ),
        ).toBe('refusal: `S` is a namespace import, the whole module')
        // A module that does not resolve is not a client one.
        expect(pageDefault("import { Gone } from './gone'\nexport default function P() { return <Gone /> }\n")).toBe(
            'names: Gone',
        )
        // `'use client'` after another statement is no directive.
        expect(
            pageDefault("import { Late } from './late'\nexport default function P() { return <Late /> }\n", {
                'late.tsx': "const x = 1\n'use client'\nexport function Late() { return x }\n",
            }),
        ).toBe('names: Late')
    })

    it("holds what a page loads with import() to the same rule: the app's own server module's component is named", () => {
        expect(
            pageDefault(
                "export default async function P() { const { MemberList } = await import('./server-list'); return <MemberList /> }\n",
            ),
        ).toBe('names: MemberList')
        expect(
            pageDefault(
                "export default async function P() { const { Real } = await import('./real'); return <Real /> }\n",
            ),
        ).toBe('reads nothing')
    })

    it('runs the member check before the JSX-tag allowance: `auth` is never a component', () => {
        expect(pageDefault(`${SESSION}export default function P() { return <auth.listMembers /> }\n`)).toMatch(
            /^refusal: `auth\.listMembers` is used/,
        )
        // A lowercase tag is an HTML element (`React.createElement('auth')`), not the import: it reads nothing.
        expect(pageDefault(`${SESSION}export default function P() { return <auth /> }\n`)).toBe('reads nothing')
        expect(
            pageDefault(
                "import * as kit from '@sssb/kit/adapters/index'\nexport default function P() { return <kit.auth.listMembers /> }\n",
            ),
        ).toMatch(/^refusal: `auth` is reached through the namespace import `kit`/)
        expect(
            pageDefault(
                "export default async function P() { const { auth } = await import('@sssb/kit/adapters/index'); return <auth.listMembers /> }\n",
            ),
        ).toMatch(/^refusal: `auth` is reached through import\('@sssb\/kit\/adapters\/index'\)/)
    })

    it('pins the page allow-list as an exact set, as the failure names it', () => {
        const route: ScannedRoute = { root: 'app', rel: '../x/page.tsx', file: 'x', handlers: [], page: true }
        const facts: HandlerFacts = {
            reachesAuthorize: false,
            wrappedBy: null,
            calls: new Set(),
            opensWithSimulated404: false,
            reachesCrossSiteGuard: true,
            outsideNames: new Set(['x']),
            outsideSources: new Map(),
            outsideRefusal: null,
            readsNothing: false,
        }
        const why = judge(
            route,
            { verb: 'default', facts },
            { exemptPrefixes: {}, exemptFiles: {}, requiredAlongside: {} },
        )
        expect(why).toContain(
            'the inert values a read route may name, `getLocale`, `getMessages`, `getTranslations`, `setRequestLocale` ' +
                '(next-intl/server), `use` (react), `hasLocale`, `useTranslations` (next-intl), `canInActiveOrg` (@sssb/kit/authz/authorize), `isDemoMode` ' +
                '(@sssb/kit/adapters/index), `sameOriginPath` (@sssb/kit/core/same-origin-path), `getTenantTheme` ' +
                '(@sssb/kit/theme), `mantineHtmlProps` (@mantine/core), `cspNonce` (@sssb/kit/server-lib/csp-nonce), ' +
                '`auth.getCurrentUser()`, `auth.listMyOrgs()`, ' +
                '`auth.pendingSecondFactor()`, `auth.refusal()`, `auth.requireUser()`, `auth.signInPath()` (@sssb/kit/adapters/index; `auth` itself, or ' +
                'any other member of it, is not), `routing.locales` (@sssb/kit/i18n/routing; `routing` itself, or any other ' +
                'member of it, is not), a component it only renders',
        )
    })

    it('holds the Promise.all shape to the global, awaited, with one argument, and import() to one argument', () => {
        for (const body of [
            "const [{ C }] = await Promise.all([import('./real')], 1); return <C />",
            "const p = Promise.all([import('./real')]); return p",
            "const [{ C }] = await Promised.all([import('./real')]); return <C />",
            "const { C } = await import('./real', { with: { type: 'json' } }); return <C />",
        ]) {
            expect(
                pageDefault(`import { Promised } from './p'\nexport default async function P() { ${body} }\n`),
                body,
            ).toMatch(/^refusal: it loads a module with `import\(\)` other than to render what it takes from it/)
        }
        expect(
            pageDefault(
                "import { Promise } from './p'\nexport default async function P() { const [{ C }] = await Promise.all([import('./real')]); return <C /> }\n",
            ),
        ).toMatch(/^refusal: it loads a module with `import\(\)`/)
    })

    it('follows no same-file component that is redeclared, a generator, ambient, or a member of a value', () => {
        const tag = (prelude: string) => pageDefault(`${prelude}\nexport default function P() { return <C /> }\n`)
        expect(tag('function C() { return null }\nfunction C() { return null }')).toMatch(
            /^refusal: `C` is a declaration of the page's own file/,
        )
        expect(tag('function* C() { yield null }')).toMatch(/^refusal: `C` is a declaration of the page's own file/)
        expect(tag('declare function C(): null')).toBe(
            'refusal: `C` is declared with `declare`, so its value is out of sight',
        )
        expect(
            pageDefault(
                "import { db } from './db'\nconst Rows: Record<string, unknown> = {}\nRows.X = async () => db\n" +
                    'export default function P() { return <Rows.X /> }\n',
            ),
        ).toMatch(/^refusal: `Rows` is a declaration of the page's own file/)
        expect(
            pageDefault(
                "import { db } from './db'\nfunction Rows() { return null }\nRows.X = async () => db\n" +
                    'export default function P() { return <Rows.X /> }\n',
            ),
        ).toMatch(/^refusal: `Rows` is a declaration of the page's own file/)
    })

    it("judges a page whose prologue is 'use server', and a 'use client' metadata route", () => {
        expect(pageDefault("'use server'\nexport default async function P() { return fetch('/x') }\n")).toBe(
            'refusal: `fetch` is a global off the inert list',
        )
        expect(
            pageStates(
                { 'sitemap.ts': "'use client'\nexport default function s() { return fetch('/x') }\n" },
                'sitemap.ts',
            ),
        ).toEqual({ default: 'refusal: `fetch` is a global off the inert list' })
        expect(
            pageStates(
                {
                    'icon1.tsx': "export { default } from './client-icon'\n",
                    'client-icon.tsx': "'use client'\nexport default function I() { return fetch('/x') }\n",
                },
                'icon1.tsx',
            ),
        ).toEqual({ default: 'refusal: `fetch` is a global off the inert list' })
    })

    it('reads a static asset default import and useTranslations as nothing, and no other default import', () => {
        expect(
            pageDefault(
                "import styles from './page.module.css'\nimport logo from './logo.png'\nimport { useTranslations } from 'next-intl'\n" +
                    "export default function P() { const t = useTranslations('x'); return <img className={styles.x} src={logo} alt={t('a')} /> }\n",
                { 'page.module.css': '.x {}\n', 'logo.png': 'png' },
            ),
        ).toBe('reads nothing')
        expect(pageDefault("import data from './data.json'\nexport default function P() { return data }\n")).toBe(
            'refusal: `data` is a default import, which has no exported name',
        )
        // Only a page: a route's asset import is a default import as before.
        const route = scanTree({
            'route.ts': "import styles from './x.css'\nexport function GET() { return Response.json(styles) }\n",
        })[0]!
        expect(pageState(route.handlers[0]!)).toBe('refusal: `styles` is a default import, which has no exported name')
    })

    it('finds global-not-found, and judges an intercepting page with no exemption', () => {
        expect(scanPageTree({ 'global-not-found.tsx': 'export default function G() { return null }\n' })[0]?.rel).toBe(
            'global-not-found.tsx',
        )
        const route: ScannedRoute = {
            root: 'app',
            rel: '../(.)x/page.tsx',
            file: 'x',
            handlers: [],
            page: true,
            intercepting: true,
        }
        const policy: ScanPolicy = {
            exemptPrefixes: {},
            exemptFiles: {
                '../(.)x/page.tsx': { reason: 'r', mustMatch: { kind: 'reads-only', names: { x: 'src/x.ts' } } },
            },
            requiredAlongside: {},
        }
        const facts = (overrides: Partial<HandlerFacts>): HandlerFacts => ({
            reachesAuthorize: false,
            wrappedBy: null,
            calls: new Set(),
            opensWithSimulated404: false,
            reachesCrossSiteGuard: true,
            ...reading({ x: 'src/x.ts' }),
            outsideRefusal: null,
            readsNothing: false,
            ...overrides,
        })
        expect(judge(route, { verb: 'default', facts: facts({ reachesAuthorize: true }) }, policy)).toBeUndefined()
        expect(
            judge(route, { verb: 'default', facts: facts({ outsideNames: new Set(), readsNothing: true }) }, policy),
        ).toBeUndefined()
        expect(judge(route, { verb: 'default', facts: facts({}) }, policy)).toMatch(
            /it names `x`\..*It is under an intercepting segment .* so no exemption applies to it: authorize, or read nothing\./,
        )
        // Without the mark, the same entry applies.
        expect(
            judge(
                { root: route.root, rel: route.rel, file: route.file, handlers: [], page: true },
                { verb: 'default', facts: facts({}) },
                policy,
            ),
        ).toBeUndefined()
    })
})

describe('round-2 review of the page scan: allowances decided by the resolved file (safeinsights/sssb#221)', () => {
    /** Writes `files` and `links` (path → target) under a fresh directory, and scans its pages, with `tsconfig` if given. */
    function scanCase(
        files: Record<string, string>,
        links: Record<string, string> = {},
        tsconfig?: object,
        /** The app's directory within the case (its pages, tsconfig and `node_modules` resolution root), if not the case. */
        appSub = '',
    ): ScannedRoute[] {
        const base = path.join(SCRATCH, `case-${++caseNumber}`)
        const dir = path.join(base, appSub)
        mkdirSync(dir, { recursive: true })
        for (const [rel, src] of Object.entries(files)) {
            mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
            writeFileSync(path.join(dir, rel), src)
        }
        for (const [rel, target] of Object.entries(links)) {
            mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
            symlinkSync(target, path.join(dir, rel))
        }
        if (tsconfig) writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify(tsconfig))
        return scanPages([
            {
                label: 'case',
                dir,
                exemptDir: dir,
                appDir: dir,
                tsconfig: tsconfig ? path.join(dir, 'tsconfig.json') : undefined,
            },
        ])
    }
    const defaultOf = (pages: ScannedRoute[]) => pageState(pages.find((p) => p.rel === 'page.tsx')!.handlers[0]!)
    const ASSET_PAGE = (specifier: string) =>
        `import asset from '${specifier}'\nexport default function P() { return <img src={asset} /> }\n`

    it('refuses an asset specifier that resolves to code, carries a query or a hash, or names no file', () => {
        expect(
            defaultOf(scanCase({ 'page.tsx': ASSET_PAGE('./members.css'), 'members.css.ts': 'export default 1\n' })),
        ).toBe('refusal: `asset` is a default import, which has no exported name')
        // The literal file beside it does not help: TypeScript (and a bundler) may load the code.
        expect(
            defaultOf(
                scanCase({
                    'page.tsx': ASSET_PAGE('./members.css'),
                    'members.css': '.x {}\n',
                    'members.css.tsx': 'export default 1\n',
                }),
            ),
        ).toMatch(/^refusal: `asset` is a default import/)
        // A loader query or a hash is refused by its text, where the file lookup would not catch it: the file named
        // with the character exists.
        for (const specifier of ['./members?x.css', './members#x.css']) {
            const files = { 'page.tsx': ASSET_PAGE(specifier), 'members?x.css': '.x {}\n', 'members#x.css': '.x {}\n' }
            expect(defaultOf(scanCase(files)), specifier).toMatch(/^refusal: `asset` is a default import/)
        }
        expect(defaultOf(scanCase({ 'page.tsx': ASSET_PAGE('./gone.png') }))).toMatch(
            /^refusal: `asset` is a default import/,
        )
        expect(defaultOf(scanCase({ 'page.tsx': ASSET_PAGE('./members.css'), 'members.css': '.x {}\n' }))).toBe(
            'reads nothing',
        )
    })

    it("takes an asset's declaration file and an alias as the app's options resolve them, and a package's asset", () => {
        const options = {
            compilerOptions: {
                moduleResolution: 'bundler',
                module: 'esnext',
                allowArbitraryExtensions: true,
                paths: { '@/*': ['./assets/*'] },
            },
        }
        const declared = {
            'members.css': '.x {}\n',
            'members.d.css.ts': 'declare const s: Record<string, string>\nexport default s\n',
        }
        expect(defaultOf(scanCase({ 'page.tsx': ASSET_PAGE('./members.css'), ...declared }, {}, options))).toBe(
            'reads nothing',
        )
        expect(
            defaultOf(
                scanCase(
                    { 'page.tsx': ASSET_PAGE('./members.css'), 'members.d.css.ts': declared['members.d.css.ts'] },
                    {},
                    options,
                ),
            ),
        ).toMatch(/^refusal: `asset` is a default import/)
        expect(
            defaultOf(scanCase({ 'page.tsx': ASSET_PAGE('@/logo.png'), 'assets/logo.png': 'png' }, {}, options)),
        ).toBe('reads nothing')
        expect(defaultOf(scanCase({ 'page.tsx': ASSET_PAGE('@/gone.png') }, {}, options))).toMatch(
            /^refusal: `asset` is a default import/,
        )
        // The `*` takes the whole captured subpath.
        expect(
            defaultOf(
                scanCase(
                    { 'page.tsx': ASSET_PAGE('@/img/deep/logo.png'), 'assets/img/deep/logo.png': 'png' },
                    {},
                    options,
                ),
            ),
        ).toBe('reads nothing')
        // The scan names the file the resolvers it models name. TypeScript substitutes the capture with
        // `String.replace` (its `replaceFirstStar`; Next's webpack does the same, which is not tested here), so `$&` in it is a pattern: `@/a$&b` lands on `assets/a*b`, not `assets/a$&b`.
        const resolvedFrom = (files: string[]) =>
            ts.resolveModuleName(
                '@/a$&b',
                '/app/page.tsx',
                {
                    moduleResolution: ts.ModuleResolutionKind.Bundler,
                    baseUrl: '/app',
                    paths: { '@/*': ['./assets/*'] },
                },
                {
                    fileExists: (file) => files.includes(file),
                    readFile: () => undefined,
                    directoryExists: (dir) => files.some((file) => file.startsWith(`${dir}/`)),
                },
            ).resolvedModule?.resolvedFileName
        expect(resolvedFrom(['/app/assets/a*b.ts'])).toBe('/app/assets/a*b.ts')
        expect(resolvedFrom(['/app/assets/a$&b.ts'])).toBeUndefined()
        expect(
            defaultOf(scanCase({ 'page.tsx': ASSET_PAGE('@/a$&b.png'), 'assets/a*b.png': 'png' }, {}, options)),
        ).toBe('reads nothing')
        expect(
            defaultOf(scanCase({ 'page.tsx': ASSET_PAGE('@/a$&b.png'), 'assets/a$&b.png': 'png' }, {}, options)),
        ).toMatch(/^refusal: `asset` is a default import/)
        // A bare specifier is never an asset here, whatever it resolves to (round 3).
        expect(defaultOf(scanCase({ 'page.tsx': ASSET_PAGE('some-ui/styles.css') }))).toMatch(
            /^refusal: `asset` is a default import/,
        )
    })

    it('follows a re-export to the module that declares the component, and fails closed', () => {
        const page = "import { X } from './components'\nexport default function P() { return <X /> }\n"
        const client = "'use client'\nexport function X() { return null }\n"
        const server = "import { db } from './db'\nexport async function X() { return db }\n"
        expect(
            defaultOf(
                scanCase({
                    'page.tsx': page,
                    'components/index.ts': "export { X } from './x'\n",
                    'components/x.tsx': client,
                }),
            ),
        ).toBe('reads nothing')
        expect(
            defaultOf(
                scanCase({
                    'page.tsx': page,
                    'components/index.ts': "export * from './x'\n",
                    'components/x.tsx': client,
                }),
            ),
        ).toBe('reads nothing')
        expect(
            defaultOf(
                scanCase({
                    'page.tsx': page,
                    'components/index.ts': "import { X } from './x'\nexport { X }\n",
                    'components/x.tsx': client,
                }),
            ),
        ).toBe('reads nothing')
        expect(
            defaultOf(
                scanCase({
                    'page.tsx': page,
                    'components/index.ts': "export { X } from './x'\n",
                    'components/x.tsx': server,
                }),
            ),
        ).toBe('names: X')
        // A cycle, and a re-export that does not resolve.
        expect(
            defaultOf(
                scanCase({
                    'page.tsx': page,
                    'components/index.ts': "export { X } from './y'\n",
                    'components/y.ts': "export { X } from './index'\n",
                }),
            ),
        ).toBe('names: X')
        expect(defaultOf(scanCase({ 'page.tsx': page, 'components/index.ts': "export { X } from './gone'\n" }))).toBe(
            'names: X',
        )
        // A client barrel re-exporting a server component is judged by the component's own module.
        expect(
            defaultOf(
                scanCase({
                    'page.tsx': page,
                    'components/index.ts': "'use client'\nexport { X } from './x'\n",
                    'components/x.tsx': server,
                }),
            ),
        ).toBe('names: X')
    })

    it("treats as a package only what is installed (a real path under node_modules) or SSSB's own kit", () => {
        const page = (specifier: string) =>
            `import { X } from '${specifier}'\nexport default function P() { return <X /> }\n`
        const server = 'export async function X() { return null }\n'
        // Installed: the real path has a node_modules segment, as pnpm's store does.
        expect(
            defaultOf(
                scanCase(
                    { 'page.tsx': page('ui'), 'node_modules/.pnpm/ui@1/node_modules/ui/index.js': server },
                    { 'node_modules/ui': '.pnpm/ui@1/node_modules/ui' },
                ),
            ),
        ).toBe('reads nothing')
        // A workspace package of the adopter's own, linked into node_modules, by a path, or outside the app: named.
        const workspace = {
            'page.tsx': page('@acme/ui'),
            '../ws/ui/package.json': JSON.stringify({ name: '@acme/ui', main: 'index.js' }),
            '../ws/ui/index.js': server,
        }
        expect(defaultOf(scanCase(workspace, { 'node_modules/@acme/ui': '../../../ws/ui' }))).toBe('names: X')
        expect(defaultOf(scanCase({ 'page.tsx': page('../shared/x'), '../shared/x.tsx': server }))).toBe('names: X')
        // A node_modules link back into the app's own source hides nothing.
        expect(
            defaultOf(scanCase({ 'page.tsx': page('self/x'), 'src/x.tsx': server }, { 'node_modules/self': '../src' })),
        ).toBe('names: X')
        // SSSB's kit, linked as a workspace package is in this repository: its real package directory is out of sight.
        const kit = {
            'page.tsx': page('@sssb/kit/screen'),
            '../kit-src/package.json': JSON.stringify({ name: '@sssb/kit' }),
            '../kit-src/screen.js': server,
        }
        expect(defaultOf(scanCase(kit, { 'node_modules/@sssb/kit': '../../../kit-src' }))).toBe('reads nothing')
    })

    it('walks no private folder: a page or route under `_name` is not routed, so it is not judged', () => {
        const pages = scanCase({
            '_lib/page.tsx': "export default function P() { return fetch('/x') }\n",
            'a/_parts/x/page.tsx': 'export default function P() { return null }\n',
            'b/page.tsx': 'export default function P() { return null }\n',
        })
        expect(pages.map((p) => p.rel)).toEqual(['b/page.tsx'])
        const routes = scanTree({
            '_internal/route.ts': 'export async function POST() { return new Response() }\n',
            'route.ts': 'export {}\n',
        })
        expect(routes.map((r) => r.rel)).toEqual(['route.ts'])
    })
})

describe('round-3 review of the page scan: asset and package allowances narrowed (safeinsights/sssb#221)', () => {
    function scan(files: Record<string, string>, links: Record<string, string> = {}, appSub = '', tsconfig?: object) {
        const base = path.join(SCRATCH, `case-${++caseNumber}`)
        const dir = path.join(base, appSub)
        mkdirSync(dir, { recursive: true })
        for (const [rel, src] of Object.entries(files)) {
            mkdirSync(path.dirname(path.join(base, rel)), { recursive: true })
            writeFileSync(path.join(base, rel), src)
        }
        for (const [rel, target] of Object.entries(links)) {
            mkdirSync(path.dirname(path.join(base, rel)), { recursive: true })
            symlinkSync(target, path.join(base, rel))
        }
        if (tsconfig) writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify(tsconfig))
        const pages = scanPages([
            {
                label: 'case',
                dir,
                exemptDir: dir,
                appDir: dir,
                tsconfig: tsconfig ? path.join(dir, 'tsconfig.json') : undefined,
            },
        ])
        return pageState(pages.find((p) => p.rel === 'page.tsx')!.handlers[0]!)
    }
    const renders = (specifier: string) =>
        `import { X } from '${specifier}'\nexport default function P() { return <X /> }\n`
    const SERVER = 'export async function X() { return null }\n'
    const ASSET = (specifier: string) =>
        `import asset from '${specifier}'\nexport default function P() { return <img src={asset} /> }\n`

    it('takes an asset only by a relative or alias specifier naming the file itself', () => {
        expect(scan({ 'page.tsx': ASSET('./logo.png'), 'logo.png': 'png' })).toBe('reads nothing')
        expect(scan({ 'app/page.tsx': ASSET('../shared/gone.png') }, {}, 'app')).toMatch(/^refusal/)
        expect(scan({ 'app/page.tsx': ASSET('../shared/logo.png'), 'shared/logo.png': 'png' }, {}, 'app')).toBe(
            'reads nothing',
        )
        // An absolute path, baseUrl, and a package are bare: never an asset here.
        const base = { compilerOptions: { baseUrl: '.', moduleResolution: 'bundler', module: 'esnext' } }
        expect(scan({ 'page.tsx': ASSET('assets/logo.png'), 'assets/logo.png': 'png' }, {}, '', base)).toMatch(
            /^refusal: `asset` is a default import/,
        )
        expect(
            scan({
                'page.tsx': ASSET('ui/styles.css'),
                'node_modules/ui/styles.css': '.x {}\n',
                'node_modules/ui/package.json': '{"name":"ui"}',
            }),
        ).toMatch(/^refusal: `asset` is a default import/)
    })

    it("takes a resolution to a declaration only when it is the asset's own sibling", () => {
        const options = {
            compilerOptions: {
                moduleResolution: 'bundler',
                module: 'esnext',
                allowArbitraryExtensions: true,
                paths: { '@/*': ['./assets/*'] },
            },
        }
        expect(
            scan(
                {
                    'page.tsx': ASSET('@/members.css'),
                    'assets/members.css': '.x {}\n',
                    'assets/members.d.css.ts': 'export default {}\n',
                },
                {},
                '',
                options,
            ),
        ).toBe('reads nothing')
        // A declaration TypeScript lands on that is not the asset's own sibling (another alias target's) is refused.
        const split = {
            compilerOptions: {
                moduleResolution: 'bundler',
                module: 'esnext',
                allowArbitraryExtensions: true,
                paths: { '@/*': ['./decl/*', './assets/*'] },
            },
        }
        expect(
            scan(
                {
                    'page.tsx': ASSET('@/members.css'),
                    'assets/members.css': '.x {}\n',
                    'decl/members.d.css.ts': 'export default {}\n',
                },
                {},
                '',
                split,
            ),
        ).toMatch(/^refusal: `asset` is a default import/)
        // The alias maps to two places: the file exists in one, and TypeScript lands on code in the other.
        const twice = {
            compilerOptions: {
                moduleResolution: 'bundler',
                module: 'esnext',
                paths: { '@/*': ['./code/*', './assets/*'] },
            },
        }
        expect(
            scan(
                {
                    'page.tsx': ASSET('@/members.css'),
                    'assets/members.css': '.x {}\n',
                    'code/members.css.ts': 'export default 1\n',
                },
                {},
                '',
                twice,
            ),
        ).toMatch(/^refusal: `asset` is a default import/)
    })

    it('counts a node_modules folder as installed only at the app or above it, and never a pnpm file: or link: dependency', () => {
        // The workspace root's node_modules, above the app: installed.
        expect(
            scan(
                {
                    'app/page.tsx': renders('ui'),
                    'node_modules/ui/package.json': '{"name":"ui","main":"index.js"}',
                    'node_modules/ui/index.js': SERVER,
                },
                {},
                'app',
            ),
        ).toBe('reads nothing')
        // A node_modules folder inside the app, below its root: the app's own code.
        expect(
            scan({ 'page.tsx': renders('./src/node_modules/ui/index.js'), 'src/node_modules/ui/index.js': SERVER }),
        ).toBe('names: X')
        // pnpm's injected (file:) and linked (link:) dependencies are the adopter's own code.
        for (const store of ['@acme+ui@file+packages+ui', '@acme+ui@link+packages+ui']) {
            expect(
                scan(
                    {
                        'page.tsx': renders('@acme/ui'),
                        [`node_modules/.pnpm/${store}/node_modules/@acme/ui/package.json`]:
                            '{"name":"@acme/ui","main":"index.js"}',
                        [`node_modules/.pnpm/${store}/node_modules/@acme/ui/index.js`]: SERVER,
                    },
                    { 'node_modules/@acme/ui': `../.pnpm/${store}/node_modules/@acme/ui` },
                ),
                store,
            ).toBe('names: X')
        }
    })

    it("does not trust the kit's directory for an app inside it", () => {
        const files = {
            'package.json': JSON.stringify({ name: '@sssb/kit' }),
            'screen.js': SERVER,
            'app/page.tsx': renders('@sssb/kit/screen'),
        }
        expect(scan(files, { 'app/node_modules/@sssb/kit': '../../..' }, 'app')).toBe('names: X')
        // Outside it, the same kit is trusted.
        const outside = {
            'kit/package.json': JSON.stringify({ name: '@sssb/kit' }),
            'kit/screen.js': SERVER,
            'app/page.tsx': renders('@sssb/kit/screen'),
        }
        expect(scan(outside, { 'app/node_modules/@sssb/kit': '../../../kit' }, 'app')).toBe('reads nothing')
    })
})

describe('the page shapes the authorization review found failing (Z1), and a preflight under service/ (Z4)', () => {
    it('passes React `use` and `getLocale`: request-scoped readers that carry no org data', () => {
        expect(
            pageDefault(
                "import { use } from 'react'\nimport { useTranslations } from 'next-intl'\n" +
                    "import { setRequestLocale } from 'next-intl/server'\n" +
                    'export default function P({ params }: { params: Promise<{ locale: string }> }) {\n' +
                    '  const { locale } = use(params)\n  setRequestLocale(locale)\n  const t = useTranslations("x")\n' +
                    '  return <h1>{t("title")}</h1>\n}\n',
            ),
        ).toBe('reads nothing')
        expect(
            pageDefault(
                "import { getLocale } from 'next-intl/server'\n" +
                    'export default async function P() { const l = await getLocale()\n  return <p>{l}</p> }\n',
            ),
        ).toBe('reads nothing')
    })

    it('counts `headers()` and `cookies()`: the request headers carry the Cookie and Authorization credential', () => {
        expect(
            pageDefault(
                "import { headers } from 'next/headers'\n" +
                    'export default async function P() { return <p>{(await headers()).get("cookie")}</p> }\n',
            ),
        ).toBe('names: headers')
    })

    it('holds each to its module and name: `cookies` (the session) and a look-alike `use` are counted', () => {
        expect(
            pageDefault(
                "import { cookies } from 'next/headers'\nexport default async function P() { return (await cookies()).size }\n",
            ),
        ).toBe('names: cookies')
        expect(
            pageDefault("import { use } from './hooks'\nexport default function P(p: never) { return use(p) }\n"),
        ).toBe('names: use')
        expect(
            pageDefault("import { use as u } from 'react'\nexport default function P(p: never) { return u(p) }\n"),
        ).toBe('refusal: `u` is an import under another name than its exported `use`')
    })

    const ACTION = "'use server'\nexport async function saveItem(form: FormData) { return form }\n"
    const handsOn = (specifier: string, jsx = '<form action={saveItem} />', name = 'saveItem') =>
        `import { ${name} } from '${specifier}'\nimport { Glue } from './glue'\n` +
        `export default function P() { return <div><Glue x={1} />${jsx}</div> }\n`

    it("passes an imported Server Action handed on by reference, a JSX attribute's whole value", () => {
        expect(pageDefault(handsOn('./src/actions'), { 'src/actions.ts': ACTION })).toBe('reads nothing')
        expect(pageDefault(handsOn('./src/actions', '<Glue action={saveItem} />'), { 'src/actions.ts': ACTION })).toBe(
            'reads nothing',
        )
        expect(
            pageDefault(handsOn('./src/actions', '<button formAction={saveItem} />'), { 'src/actions.ts': ACTION }),
        ).toBe('reads nothing')
        // Through a barrel's re-export, to the 'use server' module that declares it.
        expect(
            pageDefault(handsOn('./src/index'), {
                'src/actions.ts': ACTION,
                'src/index.ts': "export { saveItem } from './actions'\n",
            }),
        ).toBe('reads nothing')
        // A function whose own body opens with 'use server', in a module that does not.
        expect(
            pageDefault(handsOn('./src/inline'), {
                'src/inline.ts': "export async function saveItem() { 'use server'\n  return 1 }\n",
            }),
        ).toBe('reads nothing')
        expect(
            pageDefault(handsOn('./src/inline'), {
                'src/inline.ts': "export const saveItem = async () => { 'use server'\n  return 1 }\n",
            }),
        ).toBe('reads nothing')
    })

    it('counts a Server Action the page calls or uses any other way, and anything else handed on as a prop', () => {
        const files = { 'src/actions.ts': ACTION }
        for (const jsx of [
            '{saveItem(null as never)}',
            '<form action={saveItem.bind(null, 1)} />',
            '<form action={(saveItem)} />',
            '{String(saveItem)}',
            '<Glue {...{ action: saveItem }} />',
            '<Glue action={[saveItem]} />',
            // A JSX child is no attribute: rendered, not handed on.
            '<div>{saveItem}</div>',
        ]) {
            expect(pageDefault(handsOn('./src/actions', `<form action={saveItem} />${jsx}`), files), jsx).toBe(
                'names: saveItem',
            )
        }
        // A plain module's function handed on as a prop may run in the render: counted.
        expect(
            pageDefault(handsOn('./src/data', '<Glue load={saveItem} />'), {
                'src/data.ts': 'export async function saveItem() { return [] }\n',
            }),
        ).toBe('names: saveItem')
        // An inline action beside a plain export: only the action is one.
        expect(
            pageDefault(handsOn('./src/mixed', '<Glue load={load} />', 'load'), {
                'src/mixed.ts':
                    "export async function saveItem() { 'use server'\n  return 1 }\nexport async function load() { return [] }\n",
            }),
        ).toBe('names: load')
    })

    it("counts an action the Server Action walk does not judge: outside src, a package's, or a plain re-export", () => {
        // The app has a src (so the check is the file's place, not a missing directory): an action beside it, and a
        // workspace package's outside the app's directory, are actions the Server Action walk never reads.
        const SRC = { 'src/keep.ts': 'export {}\n' }
        expect(pageDefault(handsOn('./lib/actions'), { ...SRC, 'lib/actions.ts': ACTION })).toBe('names: saveItem')
        expect(
            pageDefault(handsOn('../workspace-actions/actions'), {
                ...SRC,
                '../workspace-actions/actions.ts': ACTION,
            }),
        ).toBe('names: saveItem')
        expect(pageDefault(handsOn('./src/node_modules/acts'), { 'src/node_modules/acts/index.ts': ACTION })).toBe(
            'names: saveItem',
        )
        expect(
            pageDefault(handsOn('acts'), {
                'node_modules/acts/package.json': JSON.stringify({ name: 'acts', main: 'index.js' }),
                'node_modules/acts/index.js': ACTION,
            }),
        ).toBe('names: saveItem')
        // A 'use server' file re-exporting a plain module's function: followed to the plain module, which is no action.
        expect(
            pageDefault(handsOn('./src/actions'), {
                'src/actions.ts': "'use server'\nexport { saveItem } from './plain'\n",
                'src/plain.ts': 'export async function saveItem() { return [] }\n',
            }),
        ).toBe('names: saveItem')
        expect(pageDefault(handsOn('./src/missing'))).toBe('names: saveItem')
        // A 'use server' module that has no such export: nothing is judged under the name.
        expect(
            pageDefault(handsOn('./src/actions'), {
                'src/actions.ts': "'use server'\nexport async function other() { return 1 }\n",
            }),
        ).toBe('names: saveItem')
    })

    it("matches 'use server' by its source text: an escaped one is no directive, so no action to hand on", () => {
        for (const escaped of ["'use\\x20server'", '"use\\u0020server"', "'use \\\nserver'"]) {
            const files = { 'src/actions.ts': `${escaped}\nexport async function saveItem() { return 1 }\n` }
            expect(pageDefault(handsOn('./src/actions'), files), escaped).toBe('names: saveItem')
            const inline = {
                'src/inline.ts': `export async function saveItem() { ${escaped}\n  return 1 }\n`,
            }
            expect(pageDefault(handsOn('./src/inline'), inline), escaped).toBe('names: saveItem')
        }
        // Double quotes are the directive too.
        expect(
            pageDefault(handsOn('./src/actions'), {
                'src/actions.ts': '"use server"\nexport async function saveItem() { return 1 }\n',
            }),
        ).toBe('reads nothing')
    })

    it("matches 'use client' by its source text too: an escaped one leaves a server component, which is counted", () => {
        expect(
            pageDefault("import { Card } from './card'\nexport default function P() { return <Card /> }\n", {
                'card.tsx': "'use\\x20client'\nexport async function Card() { return null }\n",
            }),
        ).toBe('names: Card')
        expect(
            pageDefault("import { Card } from './card'\nexport default function P() { return <Card /> }\n", {
                'card.tsx': '"use client"\nexport function Card() { return null }\n',
            }),
        ).toBe('reads nothing')
    })

    it('keeps refusing a module-level const of the page file, and names the ways through', () => {
        const state = pageDefault(
            "const LINKS = [{ href: '/a' }]\nexport default function P() { return <ul>{LINKS.map((l) => <li key={l.href}>{l.href}</li>)}</ul> }\n",
        )
        expect(state).toMatch(/^refusal: `LINKS` is a declaration of the page's own file/)
        expect(state).toMatch(/write the value inline where the page uses it/)
        expect(state).toMatch(/move it into a module and list the import in the page's reads-only entry/)
        // Inlined, it is a literal.
        expect(
            pageDefault(
                "export default function P() { return <ul>{[{ href: '/a' }].map((l) => <li key={l.href}>{l.href}</li>)}</ul> }\n",
            ),
        ).toBe('reads nothing')
    })

    it('passes a read under service/ that reads nothing, and still requires withServiceCaller of one that reads', () => {
        const [route] = scanTree({
            'service/jobs/route.ts':
                "import { authorize } from '@sssb/kit/authz/authorize'\nimport { load } from './load'\n" +
                "export function OPTIONS() { return new Response(null, { status: 204, headers: { allow: 'GET' } }) }\n" +
                'export async function GET() { authorize({} as never, "read", {} as never); return Response.json(await load()) }\n',
        })
        const verdict = Object.fromEntries(route!.handlers.map((h) => [h.verb, judge(route!, h, FRAMEWORK_POLICY)]))
        expect(verdict['OPTIONS']).toBeUndefined()
        expect(verdict['GET']).toMatch(
            /must also satisfy: the handler is itself a call to an imported withServiceCaller/,
        )
    })
})

/**
 * safeinsights/sssb#364: an `authorize` call counts only with the caller the handler resolved for its own request (the
 * header's "WHOSE ACTOR"). The first three cases are the review's probe shapes, each of which passed before.
 */
describe('whose actor an authorize call is handed', () => {
    const KIT =
        "import { authorize } from '@sssb/kit/authz/authorize'\nimport { auth } from '@sssb/kit/adapters/index'\n"
    const DELETE_ITEM = "authorize(user, user.orgSlug, 'delete', { type: 'Item', orgId: user.orgSlug })"

    /** Every Server Action under a fresh tree, each with its facts and its failure (if any). */
    function actions(files: Record<string, string>) {
        const dir = path.join(SCRATCH, `case-${++caseNumber}`)
        for (const [rel, src] of Object.entries(files)) {
            mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
            writeFileSync(path.join(dir, rel), src)
        }
        return scanServerActions({ label: 'case', dir, exemptDir: dir }).map((action) => ({
            name: action.name,
            facts: action.handler.facts,
            failure: judgeServerAction(action),
        }))
    }

    const PAGE_CLOSURE =
        `${KIT}import { removeItem } from '@/domain/items'\n` +
        'export default async function Page() {\n' +
        '    const user = await auth.requireUser()\n' +
        '    async function remove(form: FormData) {\n' +
        "        'use server'\n" +
        `        ${DELETE_ITEM}\n` +
        "        await removeItem(String(form.get('id')))\n" +
        '    }\n' +
        '    return <form action={remove}><button /></form>\n' +
        '}\n'

    it('fails an inline page action that authorizes the user the page resolved while rendering (the closure)', () => {
        const [action] = actions({ 'page.tsx': PAGE_CLOSURE })
        expect(action?.name).toBe('remove (line 6)')
        expect(action?.facts?.reachesAuthorize).toBe(false)
        expect(action?.facts?.actorRefusals).toEqual([
            expect.stringMatching(
                /^`authorize\(user, .*\(line 8\): `user` is captured from an enclosing function \(`Page`/,
            ),
        ])
        expect(action?.failure).toMatch(
            /does not reach authorize.*It does call authorize\(\.\.\.\), but not with the caller/,
        )
        // The page itself still authorizes nothing and reads the session only: it is not what this case is about.
    })

    it('passes the same inline action when it resolves the caller itself', () => {
        const [action] = actions({
            'page.tsx': PAGE_CLOSURE.replace(
                "        'use server'\n",
                "        'use server'\n        const user = await auth.requireUser()\n",
            ),
        })
        expect(action?.facts).toMatchObject({ reachesAuthorize: true, actorRefusals: [] })
        expect(action?.failure).toBeUndefined()
    })

    it("fails a 'use server' export that authorizes its own user parameter (the client sends it)", () => {
        const [action] = actions({
            'actions.ts':
                `'use server'\n${KIT}import type { AuthUser } from '@sssb/kit/ports/auth'\nimport { deleteItem } from '@/domain/items'\n` +
                `export async function removeItem(user: AuthUser, id: string) { ${DELETE_ITEM}; await deleteItem(id) }\n`,
        })
        expect(action?.facts?.reachesAuthorize).toBe(false)
        expect(action?.facts?.actorRefusals).toEqual([
            expect.stringMatching(/`user` is a parameter of the Server Action: the client sends it$/),
        ])
        expect(action?.failure).toMatch(/Never authorize a parameter of the handler or the action/)
    })

    it("passes the 'use server' export that resolves the caller, and fails one whose wrapper passes on the client's", () => {
        const [resolved, wrapped] = actions({
            'actions.ts':
                `'use server'\n${KIT}import { withAction } from '@/lib/actions'\nimport { deleteItem } from '@/domain/items'\n` +
                `export async function removeItem(id: string) { const user = await auth.requireUser(); ${DELETE_ITEM}; await deleteItem(id) }\n` +
                `export const dropItem = withAction(async (user: never, id: string) => { ${DELETE_ITEM}; await deleteItem(id) })\n`,
        })
        expect(resolved?.failure).toBeUndefined()
        expect(wrapped?.facts?.actorRefusals).toEqual([
            expect.stringMatching(/`user` is a parameter of the function the action's wrapper calls/),
        ])
    })

    it("fails a route that authorizes a user read from the request's body", () => {
        const route = `${KIT}export async function POST(request: Request) {\n    const { user } = await request.json()\n    ${DELETE_ITEM}\n    return Response.json({})\n}\n`
        expectVerdicts(verdicts({ 'route.ts': route }), { POST: 'open' })
        const facts = factsOf(route)
        expect(facts.actorRefusals).toEqual([
            expect.stringMatching(
                /`request\.json\(…\)` reads it: `request` is a parameter of the handler: Next fills it from the request$/,
            ),
        ])
    })

    type Case = { name: string; body: string; prelude?: string; expect: Outcome }
    const cases: Case[] = [
        // Accepted: the session, a builder, a route wrapper's own parameter, an app's helper, a module-level value.
        {
            name: 'auth.requireUser()',
            body: `const user = await auth.requireUser(); ${DELETE_ITEM}`,
            expect: 'authorized',
        },
        {
            name: "auth.getCurrentUser(), after the page's null check",
            body: `const user = await auth.getCurrentUser(); if (!user) return new Response(null, { status: 401 }); ${DELETE_ITEM}`,
            expect: 'authorized',
        },
        {
            name: 'the session read inline as the argument',
            body: "authorize(await auth.requireUser(), 'depot', 'delete', { type: 'Item', orgId: 'depot' })",
            expect: 'authorized',
        },
        {
            name: 'abilityActorFromUser of the resolved user',
            prelude: "import { abilityActorFromUser } from '@sssb/kit/authz/authorize'\n",
            body: "const user = await auth.requireUser(); authorize(abilityActorFromUser(user, 'depot'), 'delete', { type: 'Item', orgId: 'depot' })",
            expect: 'authorized',
        },
        {
            name: "abilityActorFromUser of the request's body",
            prelude: "import { abilityActorFromUser } from '@sssb/kit/authz/authorize'\n",
            body: "const body = await request.json(); authorize(abilityActorFromUser(body.user, 'depot'), 'delete', { type: 'Item', orgId: 'depot' })",
            expect: 'open',
        },
        {
            name: "an awaited helper of the app's own, handed nothing",
            prelude: "import { currentUser } from '@/lib/session'\n",
            body: `const user = await currentUser(); ${DELETE_ITEM}`,
            expect: 'authorized',
        },
        {
            name: "an app's helper handed the request",
            prelude: "import { currentUser } from '@/lib/session'\n",
            body: `const user = await currentUser(request); ${DELETE_ITEM}`,
            expect: 'open',
        },
        {
            name: "an app's helper handed what was parsed from the request, through a local",
            prelude: "import { parseBody } from '@/lib/body'\n",
            body: `const raw = await request.json(); const { user } = parseBody(raw); ${DELETE_ITEM}`,
            expect: 'open',
        },
        {
            name: 'machineActor of literal values',
            prelude: "import { machineActor } from '@sssb/kit/authz/authorize'\n",
            body: "authorize(machineActor({ kind: 'cron', id: 'tick', activeOrgId: 'depot' }), 'update', { type: 'Job', orgId: 'depot' })",
            expect: 'authorized',
        },
        {
            name: "machineActor of the request's query",
            prelude: "import { machineActor } from '@sssb/kit/authz/authorize'\n",
            body: "const org = new URL(request.url).searchParams.get('org') ?? ''; authorize(machineActor({ kind: 'cron', id: 'tick', activeOrgId: org }), 'update', { type: 'Job', orgId: org })",
            expect: 'open',
        },
        {
            name: 'a module-level actor',
            prelude: "const SYSTEM = { kind: 'machine' } as never\n",
            body: "authorize(SYSTEM, 'update', { type: 'Job', orgId: 'depot' })",
            expect: 'authorized',
        },
        {
            name: 'a module-level variable the file assigns (another request may have set it)',
            prelude: 'let last: never\nexport function GET() { last = null as never; return new Response() }\n',
            body: "authorize(last, 'update', { type: 'Job', orgId: 'depot' })",
            expect: 'open',
        },
        {
            name: 'a function of this file that returns the session',
            prelude: 'async function caller() { return auth.requireUser() }\n',
            body: `const user = await caller(); ${DELETE_ITEM}`,
            expect: 'authorized',
        },
        {
            name: "a function of this file that returns the request's body",
            prelude: 'async function caller(r: Request) { const { user } = await r.json(); return user }\n',
            body: `const user = await caller(request); ${DELETE_ITEM}`,
            expect: 'open',
        },
        {
            name: 'a function of this file that authorizes the user its call hands it',
            prelude: `function check(user: never) { ${DELETE_ITEM} }\n`,
            body: 'check(await auth.requireUser())',
            expect: 'authorized',
        },
        {
            name: "a function of this file that authorizes the request's user its call hands it",
            prelude: `function check(user: never) { ${DELETE_ITEM} }\n`,
            body: 'const body = await request.json(); check(body.user)',
            expect: 'open',
        },
        {
            name: 'the same function of this file, called with both: the resolved call counts',
            prelude: `function check(user: never) { ${DELETE_ITEM} }\n`,
            body: 'const body = await request.json(); check(body.user); check(await auth.requireUser())',
            expect: 'authorized',
        },
        {
            name: 'a resolved user captured by a callback the handler hands a wrapper',
            prelude: "import { withPortErrors } from '@/app/api/respond'\n",
            body: `const user = await auth.requireUser(); return withPortErrors(async () => { ${DELETE_ITEM} })`,
            expect: 'authorized',
        },
        // The review's shapes: each passed the first cut of this rule, or was refused by it.
        {
            name: 'the session and the body awaited together, destructured by position',
            body: `const [user, body] = await Promise.all([auth.requireUser(), request.json()]); ${DELETE_ITEM}; return Response.json(body)`,
            expect: 'authorized',
        },
        {
            name: "the body's element of the same Promise.all",
            body: `const [, user] = await Promise.all([auth.requireUser(), request.json()]); ${DELETE_ITEM}`,
            expect: 'open',
        },
        {
            name: 'a let the handler assigns the session inside a try',
            body: `let user; try { user = await auth.requireUser() } catch { return new Response(null, { status: 401 }) } ${DELETE_ITEM}`,
            expect: 'authorized',
        },
        {
            name: 'a let the handler also assigns from the request',
            body: `let user = await auth.getCurrentUser(); user ??= (await request.json()).user; ${DELETE_ITEM}`,
            expect: 'open',
        },
        {
            name: "abilityActorFromCredential handed the body's user id",
            prelude: "import { abilityActorFromCredential } from '@sssb/kit/authz/authorize'\n",
            body: "const body = await request.json(); const actor = await abilityActorFromCredential(auth, { userId: body.userId } as never); authorize(actor, 'delete', { type: 'Item', orgId: 'depot' })",
            expect: 'open',
        },
        {
            name: 'a member picked by a key from the body',
            body: "const me = await auth.requireUser(); const members = await auth.listMembers(me.orgSlug); const body = await request.json(); authorize(members[body.index], 'depot', 'delete', { type: 'Item', orgId: 'depot' })",
            expect: 'open',
        },
        {
            name: "an app's helper handed the request's cookies (next/headers)",
            prelude: "import { cookies } from 'next/headers'\nimport { loadUser } from '@/lib/users'\n",
            body: `const user = await loadUser((await cookies()).get('uid')?.value); ${DELETE_ITEM}`,
            expect: 'open',
        },
        {
            name: "an app's helper handed a local function that reads the body",
            prelude: "import { loadUser } from '@/lib/users'\n",
            body: `const body = await request.json(); function who() { return body.userId } const user = await loadUser(who()); ${DELETE_ITEM}`,
            expect: 'open',
        },
        {
            name: 'a destructuring default from the body',
            prelude: "import { currentUser } from '@/lib/session'\n",
            body: `const body = await request.json(); const { user = body.user } = (await currentUser()) as never; ${DELETE_ITEM}`,
            expect: 'open',
        },
        {
            name: 'the session method handed the body',
            body: `const body = await request.json(); const user = await (auth.requireUser as (u: unknown) => Promise<never>)(body.user); ${DELETE_ITEM}`,
            expect: 'open',
        },
        {
            name: 'a function of this file re-entered as a callback over the body',
            prelude: `function check(user: never, rest: never[]) { ${DELETE_ITEM}; rest.forEach(check as never) }\n`,
            body: 'check(await auth.requireUser(), (await request.json()).users)',
            expect: 'authorized',
        },
        {
            name: 'two functions of this file that call each other (no stack overflow)',
            prelude:
                'function wrap(x: unknown): unknown { return { v: x } }\nfunction chain(n: number): unknown { return wrap(n > 0 ? chain(n - 1) : null) }\n',
            body: `const user = chain(3) as never; ${DELETE_ITEM}`,
            expect: 'open',
        },
        // Round 1 of the branch's review: writes the first cut of `let` tracking missed, and its false reds.
        {
            name: 'a let rewritten by a shorthand destructuring assignment',
            body: `let user = await auth.requireUser(); ({ user } = await request.json()); ${DELETE_ITEM}`,
            expect: 'open',
        },
        {
            name: 'a let rewritten through a type assertion',
            body: `let user = await auth.requireUser(); (user as unknown) = (await request.json()).user; ${DELETE_ITEM}`,
            expect: 'open',
        },
        {
            name: 'a let rewritten in a target whose default is the session',
            body: `let user = await auth.requireUser(); [user = await auth.requireUser()] = [(await request.json()).user]; ${DELETE_ITEM}`,
            expect: 'open',
        },
        {
            name: 'a var declared twice, the second from the body',
            body: `var user = await auth.requireUser(); if (request) { var user = (await request.json()).user } ${DELETE_ITEM}`,
            expect: 'open',
        },
        {
            name: "an app's helper handed a module-level let the handler sets from the body",
            prelude: "import { loadUser } from '@/lib/users'\nlet lastId = ''\n",
            body: `lastId = (await request.json()).id; const user = await loadUser(lastId); ${DELETE_ITEM}`,
            expect: 'open',
        },
        {
            name: "an app's helper handed cookies through a namespace import of next/headers",
            prelude: "import * as nh from 'next/headers'\nimport { loadUser } from '@/lib/users'\n",
            body: `const user = await loadUser((await nh.cookies()).get('uid')?.value); ${DELETE_ITEM}`,
            expect: 'open',
        },
        {
            name: "requireUser on an object of the file's own",
            prelude: 'const session = { requireUser: async () => null as never }\n',
            body: `const user = await session.requireUser(); ${DELETE_ITEM}`,
            expect: 'open',
        },
        {
            name: 'the same resolved user in both arms of a ternary',
            prelude: "import { abilityActorFromUser } from '@sssb/kit/authz/authorize'\n",
            body: "const user = await auth.requireUser(); authorize(request ? abilityActorFromUser(user, 'a') : abilityActorFromUser(user, 'b'), 'delete', { type: 'Item', orgId: 'a' })",
            expect: 'authorized',
        },
        {
            name: 'a let given the same resolved user twice',
            body: `const me = await auth.requireUser(); let user = me; try { user = me } catch {} ${DELETE_ITEM}`,
            expect: 'authorized',
        },
        {
            name: 'a function of this file applied to its own result',
            prelude: 'function a(u: never): never { return u }\n',
            body: `const user = a(a(await auth.requireUser())); ${DELETE_ITEM}`,
            expect: 'authorized',
        },
        // Round 2: a cycle through a helper's argument, reassigned parameters, and the rest of next/headers.
        {
            name: 'a let reassigned through a function of this file (terminates)',
            prelude: 'function norm(u: never): never { return u }\n',
            body: `let user = await auth.requireUser(); if (request) user = norm(user); ${DELETE_ITEM}`,
            expect: 'open',
        },
        {
            name: 'a function of this file that reassigns its parameter from the body',
            prelude: `function check(user: never, body: { user: never }) { user = body.user; ${DELETE_ITEM} }\n`,
            body: 'check(await auth.requireUser(), await request.json())',
            expect: 'open',
        },
        {
            name: 'an ambient auth the file assigns',
            prelude: 'declare let auth2: { requireUser(): Promise<never> }\n',
            body: `auth2 = { requireUser: async () => (await request.json()).user }; const user = await auth2.requireUser(); ${DELETE_ITEM}`,
            expect: 'open',
        },
        {
            name: "an app's helper handed headers loaded with import()",
            prelude: "import { currentUser } from '@/lib/session'\n",
            body: `const { headers: h } = await import('next/headers'); const user = await currentUser(await h()); ${DELETE_ITEM}`,
            expect: 'open',
        },
        {
            name: "an app's helper handed headers through a module-level alias",
            prelude:
                "import { headers } from 'next/headers'\nimport { currentUser } from '@/lib/session'\nconst h = headers\n",
            body: `const user = await currentUser(await h()); ${DELETE_ITEM}`,
            expect: 'open',
        },
        {
            name: 'a long chain of locals stays within the budget (refused, not hung)',
            body:
                'const u0 = await auth.requireUser()\n' +
                Array.from({ length: 24 }, (_, i) => `const u${i + 1} = request ? u${i} : u${i}`).join('\n') +
                "\nauthorize(u24, 'depot', 'delete', { type: 'Item', orgId: 'depot' })",
            expect: 'open',
        },
        // Round 3: request input reached through a module-level function, class or require(), and two budgets.
        {
            name: "an app's helper handed what a module-level function reads of the headers",
            prelude:
                "import { headers } from 'next/headers'\nimport { currentUser } from '@/lib/session'\nfunction token() { return headers() }\n",
            body: `const user = await currentUser(await token()); ${DELETE_ITEM}`,
            expect: 'open',
        },
        {
            name: "an app's helper handed what a module-level class reads of the cookies",
            prelude:
                "import { cookies } from 'next/headers'\nimport { currentUser } from '@/lib/session'\nclass R { static c() { return cookies() } }\n",
            body: `const user = await currentUser(await R.c()); ${DELETE_ITEM}`,
            expect: 'open',
        },
        {
            name: "an app's helper handed next/headers loaded with require()",
            prelude:
                "import { currentUser } from '@/lib/session'\ndeclare const require: (m: string) => { headers(): unknown }\n",
            body: `const user = await currentUser(await require('next/headers').headers()); ${DELETE_ITEM}`,
            expect: 'open',
        },
        {
            name: "an app's helper handed a module-level function's result that reads nothing",
            prelude: "import { currentUser } from '@/lib/session'\nfunction realm() { return 'desk' }\n",
            body: `const user = await currentUser(realm()); ${DELETE_ITEM}`,
            expect: 'authorized',
        },
        {
            name: "an app's helper handed the end of a chain of 3000 locals (refused, no stack overflow)",
            prelude: "import { currentUser } from '@/lib/session'\n",
            body:
                "const l0 = 'x'\n" +
                Array.from({ length: 3000 }, (_, i) => `const l${i + 1} = l${i}`).join('\n') +
                `\nconst user = await currentUser(l3000); ${DELETE_ITEM}`,
            expect: 'open',
        },
        {
            // Known and accepted (the changeset names it): the scan does not track an object's fields into a parameter.
            name: 'a function of this file that takes the user inside an object',
            prelude: `function guard({ user }: { user: never }) { ${DELETE_ITEM} }\n`,
            body: 'guard({ user: await auth.requireUser() })',
            expect: 'open',
        },
        // Refused: anything a list, a promise or the request hands a callback, and a value built in place.
        {
            name: 'each element of a list from the request',
            body: `const { users } = await request.json(); for (const user of users) { ${DELETE_ITEM} }`,
            expect: 'open',
        },
        {
            name: "a promise's value",
            body: `return request.json().then(({ user }) => { ${DELETE_ITEM}; return new Response() })`,
            expect: 'open',
        },
        {
            name: 'an actor built in place',
            body: "authorize({ id: 'x', role: 'admin' } as never, 'depot', 'delete', { type: 'Item', orgId: 'depot' })",
            expect: 'open',
        },
        {
            name: 'a resolved user reassigned from the request',
            body: `let user = await auth.requireUser(); user = (await request.json()).user; ${DELETE_ITEM}`,
            expect: 'open',
        },
    ]

    it.each(cases)('$name: $expect', ({ body, prelude = '', expect: want }) => {
        expectVerdicts(
            verdicts({ 'route.ts': `${KIT}${prelude}export async function POST(request: Request) {\n${body}\n}\n` }),
            {
                ...(prelude.includes('export function GET') ? { GET: 'open' } : {}),
                POST: want,
            },
        )
    })

    it("names the call inside a function of this file handed on as a callback, whose parameter is not its call's", () => {
        const facts = factsOf(
            `${KIT}function check(user: never, rest: never[]) { ${DELETE_ITEM}; rest.forEach(check as never) }\n` +
                'export async function POST(request: Request) { check(await auth.requireUser(), (await request.json()).users) }\n',
        )
        expect(facts.reachesAuthorize).toBe(true)
        expect(facts.actorRefusals).toEqual([expect.stringMatching(/handed to another function, which calls it/)])
    })

    it('walks a chain of same-file helpers handing each other their parameters swapped in bounded time', () => {
        const depth = 20
        const helpers = Array.from({ length: depth }, (_, i) =>
            i === depth - 1
                ? `function f${i}(x: never, y: never) { authorize(x, 'depot', 'delete', { type: 'Item', orgId: 'depot' }); return y }`
                : `function f${i}(x: never, y: never) { f${i + 1}(x, y); f${i + 1}(y, x) }`,
        ).join('\n')
        const started = Date.now()
        expectVerdicts(
            verdicts({
                'route.ts': `${KIT}${helpers}\nexport async function POST() { f0(await auth.requireUser(), null as never) }\n`,
            }),
            { POST: 'authorized' },
        )
        expect(Date.now() - started).toBeLessThan(3000)
    })

    it("refuses another wrapper's parameter, which may be the request", () => {
        expectVerdicts(
            verdicts({
                'route.ts': `${KIT}import { withPortErrors } from '../respond'\nexport const POST = withPortErrors(async (request: never) => { authorize(request, 'update', { type: 'Job', orgId: 'depot' }); return new Response() })\n`,
            }),
            { POST: 'open' },
        )
    })

    it("takes only withServiceCaller's actor and identity for the caller, never its request or params", () => {
        const service = (handler: string) =>
            verdicts({
                'route.ts': `${KIT}import { withServiceCaller } from '@sssb/kit/server-lib/service-caller'\nexport const POST = withServiceCaller(${handler})\n`,
            })
        const job = "'update', { type: 'Job', orgId: 'depot' }"
        expectVerdicts(
            service(`async (ctx: never) => { authorize((ctx as any).actor, ${job}); return new Response() }`),
            {
                POST: 'authorized',
            },
        )
        for (const handler of [
            `async ({ actor }: never) => { actor = (await (null as never as Request).json()).user; authorize(actor, ${job}); return new Response() }`,
            `async (ctx: never) => { ctx = { actor: null } as never; authorize((ctx as any).actor, ${job}); return new Response() }`,
            `async ([actor]: never) => { authorize(actor, ${job}); return new Response() }`,
            `async ({ actor = null as never }: never) => { authorize(actor, ${job}); return new Response() }`,
        ]) {
            expectVerdicts(service(handler), { POST: 'open' })
        }
        expectVerdicts(
            service(`async ({ params }: never) => { authorize((await params).user, ${job}); return new Response() }`),
            {
                POST: 'open',
            },
        )
        expectVerdicts(
            service(`async (ctx: never) => { authorize((ctx as any).request.headers, ${job}); return new Response() }`),
            {
                POST: 'open',
            },
        )
    })

    it("knows withServiceCaller by the kit's file, never by its name (safeinsights/sssb#942)", () => {
        // The probe: a wrapper of the app's own, under SSSB's name, that verifies nothing and hands its function any
        // actor. Imported from the app's module, re-exported through one, or reached through a namespace import of one,
        // it is not the gate the `service/` rule requires, and the `actor` it hands is not a caller.
        const job = "'update', { type: 'Job', orgId: 'depot' }"
        const handler = `async ({ actor }: never) => { authorize(actor, ${job}); return new Response() }`
        const kit = "import { withServiceCaller } from '@sssb/kit/server-lib/service-caller'\n"
        const wrapperOfItsOwn =
            'export const withServiceCaller = (h: (c: { actor: never }) => Promise<Response>) => () => h({ actor: null as never })\n'
        const cases: Array<[string, Record<string, string>, (string | undefined)?, Record<string, string[]>?]> = [
            [
                "a module of the app's own",
                { 'respond.ts': wrapperOfItsOwn, 'route.ts': "import { withServiceCaller } from './respond'\n" },
            ],
            [
                "a re-export of the app's own",
                {
                    'own.ts': wrapperOfItsOwn,
                    'respond.ts': "export { withServiceCaller } from './own'\n",
                    'route.ts': "import { withServiceCaller } from './respond'\n",
                },
            ],
            [
                // A namespace call: the name alone read as `withServiceCaller` before the pin.
                "a namespace call of the app's own",
                { 'respond.ts': wrapperOfItsOwn, 'route.ts': "import * as respond from './respond'\n" },
                'respond.withServiceCaller',
            ],
            [
                // The kit's own, but through a module of the app's: a barrel resolves to the barrel, as for `authorize`.
                "the kit's re-exported by a module of the app's own",
                {
                    'respond.ts': "export { withServiceCaller } from '@sssb/kit/server-lib/service-caller'\n",
                    'route.ts': "import { withServiceCaller } from './respond'\n",
                },
            ],
            [
                "the kit's spelling, sent to the app's own file by a tsconfig path",
                { 'lib/service.ts': wrapperOfItsOwn, 'route.ts': kit },
                undefined,
                { '@sssb/kit/server-lib/service-caller': ['lib/service.ts'] },
            ],
            [
                "the kit's spelling, sent to the app's own file by a tsconfig path with a star",
                { 'lib/server-lib/service-caller.ts': wrapperOfItsOwn, 'route.ts': kit },
                undefined,
                { '@sssb/kit/server-lib/*': ['lib/server-lib/*'] },
            ],
        ]
        for (const [name, files, call = 'withServiceCaller', paths] of cases) {
            const source = `${KIT}${files['route.ts']}export const POST = ${call}(${handler})\n`
            const tree = { ...files, 'route.ts': source }
            const root = (dir: string) => {
                if (paths === undefined) return {}
                writeFileSync(
                    path.join(dir, 'tsconfig.json'),
                    JSON.stringify({
                        compilerOptions: { module: 'esnext', moduleResolution: 'bundler', baseUrl: '.', paths },
                    }),
                )
                return { tsconfig: path.join(dir, 'tsconfig.json') }
            }
            const route = scanTree(tree, root).find((r) => r.rel === 'route.ts')
            const facts = route?.handlers.find((h) => h.verb === 'POST')?.facts
            expect(facts?.wrappedBy ?? null, name).not.toBe('withServiceCaller')
            expect(facts?.reachesAuthorize, name).toBe(false)
        }
        // The kit's own, under its name or another, or through a namespace import of its module: the gate, and its actor.
        for (const [prelude, call] of [
            [kit, 'withServiceCaller'],
            ["import { withServiceCaller as wrap } from '@sssb/kit/server-lib/service-caller'\n", 'wrap'],
            ["import * as service from '@sssb/kit/server-lib/service-caller'\n", 'service.withServiceCaller'],
        ]) {
            const source = `${KIT}${prelude}export const POST = ${call}(${handler})\n`
            expect(factsOf(source).wrappedBy).toBe('withServiceCaller')
            expectVerdicts(verdicts({ 'route.ts': source }), { POST: 'authorized' })
        }
    })

    it("trusts withServiceCaller's actor only in a function nothing else in the file can reach", () => {
        // Any other reference lets a wrapper of the app's own, or a function of the file, call it with a context of its
        // own (safeinsights/sssb#942): every shape, not only a second argument.
        const prelude =
            `${KIT}import { withServiceCaller } from '@sssb/kit/server-lib/service-caller'\nimport { appWrap } from '../respond'\n` +
            "async function h({ actor }: never) { authorize(actor, 'update', { type: 'Job', orgId: 'depot' }); return new Response() }\n"
        for (const [before, call] of [
            ['', 'appWrap(withServiceCaller(h), h)'],
            ['', 'appWrap(h, withServiceCaller(h))'],
            ['', 'withServiceCaller(appWrap(h))'],
            ['const h2 = h\n', 'appWrap(withServiceCaller(h), h2)'],
            ['', 'appWrap(withServiceCaller(h), { onError: h })'],
            ['', 'appWrap(withServiceCaller(h), { h })'],
            ['', 'appWrap(withServiceCaller(h), [h])'],
            ['', 'appWrap(withServiceCaller(h), h.bind(null))'],
            ['', 'appWrap(withServiceCaller(h), true ? h : h)'],
            ['', 'appWrap(withServiceCaller(h), ...[h])'],
            ['', 'appWrap(withServiceCaller(h), async (c: never) => h(c))'],
            ['appWrap.register(h)\n', 'withServiceCaller(h)'],
            // Exported: any module can call it, the route's own through a self-import.
            ['export { h }\n', 'withServiceCaller(h)'],
            ["export { h }\nimport * as me from './route'\n", 'appWrap(withServiceCaller(h), me.h)'],
            ['export default h\n', 'withServiceCaller(h)'],
            // Direct `eval` reads a name unseen.
            ['', "appWrap(withServiceCaller(h), () => eval('h'))"],
        ]) {
            expectVerdicts(verdicts({ 'route.ts': `${prelude}${before}export const POST = ${call}\n` }), {
                POST: 'open',
            })
        }
        // Exported by its declaration, or a named function expression that calls itself with a context of its own.
        const job = "authorize(actor, 'update', { type: 'Job', orgId: 'depot' }); return new Response()"
        for (const source of [
            `${KIT}import { withServiceCaller } from '@sssb/kit/server-lib/service-caller'\nexport async function h({ actor }: never) { ${job} }\nexport const POST = withServiceCaller(h)\n`,
            `${KIT}import { withServiceCaller } from '@sssb/kit/server-lib/service-caller'\nexport const POST = withServiceCaller(async function self({ actor, request }: any): Promise<Response> { if (request) return self({ actor: await request.json(), request: null }); ${job} })\n`,
            `${KIT}import { withServiceCaller } from '@sssb/kit/server-lib/service-caller'\nconst h = async function self({ actor, request }: any): Promise<Response> { if (request) return self({ actor: await request.json(), request: null }); ${job} }\nexport const POST = withServiceCaller(h)\n`,
        ]) {
            expectVerdicts(verdicts({ 'route.ts': source }), { POST: 'open' })
        }
        // The kit's alone, named or written in place, and named in two of its calls: the actor it verified.
        for (const [after, call] of [
            ['', 'withServiceCaller(h)'],
            ['', 'withServiceCaller((h as never))'],
            ['export const PUT = withServiceCaller(h)\n', 'withServiceCaller(h)'],
            // A type names it only to be erased.
            ['type H = typeof h\n', 'withServiceCaller(h as H)'],
            ['', 'withServiceCaller(h satisfies typeof h)'],
            [
                '',
                "withServiceCaller(async ({ actor }: never) => { authorize(actor, 'update', { type: 'Job', orgId: 'depot' }); return new Response() })",
            ],
        ]) {
            const route = verdicts({ 'route.ts': `${prelude}export const POST = ${call}\n${after}` })
            expect(route['POST'], call).toBe('authorized')
        }
    })

    it("passes a service route's wrapper parameter, and refuses one of a function handed to a wrapper of this file", () => {
        const wrapped = (wrapper: string) =>
            `${KIT}${wrapper}export const POST = withServiceCaller(async ({ actor }) => { authorize(actor, 'update', { type: 'Job', orgId: 'depot' }); return new Response() })\n`
        expectVerdicts(
            verdicts({
                'route.ts': wrapped("import { withServiceCaller } from '@sssb/kit/server-lib/service-caller'\n"),
            }),
            {
                POST: 'authorized',
            },
        )
        expectVerdicts(
            verdicts({ 'route.ts': wrapped('const withServiceCaller = (h: (c: { actor: never }) => unknown) => h\n') }),
            {
                POST: 'open',
            },
        )
    })

    it("passes a service route that hands withServiceCaller SSSB's options beside its function (safeinsights/sssb#735)", () => {
        const job = "'update', { type: 'Job', orgId: 'depot' }"
        const fn = `async ({ actor }) => { authorize(actor, ${job}); return new Response() }`
        for (const options of [
            '{ allowNoAudience: true }',
            '{ maxTokenAge: 120 }',
            '{ allowNoAudience: true, maxTokenAge: 120 }',
            'OPTIONS',
        ]) {
            const source =
                `${KIT}import { withServiceCaller } from '@sssb/kit/server-lib/service-caller'\nimport { OPTIONS } from '../options'\n` +
                `export const POST = withServiceCaller<{ id: string }>(${fn}, ${options})\n`
            expect(factsOf(source).wrappedBy).toBe('withServiceCaller')
            expectVerdicts(verdicts({ 'route.ts': source }), { POST: 'authorized' })
        }
        // The options are not the handler: a function that does not authorize is open whatever they say, a function or
        // a call in the options' place that authorizes included (`withServiceCaller` never runs it). The function with
        // an `allowNoAudience` property type-checks as the options.
        const open = 'async () => new Response()'
        const authorizes = `async ({ actor }) => { authorize(actor, ${job}); return new Response() }`
        for (const [before, options] of [
            ['', '{ allowNoAudience: true }'],
            ['', authorizes],
            [`function opts({ actor }) { authorize(actor, ${job}) }\nopts.allowNoAudience = true\n`, 'opts'],
            [`const opts = ${authorizes}\n`, 'opts'],
            ['', `makeOptions(${authorizes})`],
            ['', `makeOptions(withServiceCaller(${authorizes}))`],
        ]) {
            expectVerdicts(
                verdicts({
                    'route.ts':
                        `${KIT}import { withServiceCaller } from '@sssb/kit/server-lib/service-caller'\nimport { makeOptions } from '../respond'\n${before}` +
                        `export const POST = withServiceCaller(${open}, ${options})\n`,
                }),
                { POST: 'open' },
            )
        }
    })

    it("refuses a page's own parameter as the actor (Next fills it from the URL)", () => {
        const dir = path.join(SCRATCH, `case-${++caseNumber}`)
        mkdirSync(dir, { recursive: true })
        writeFileSync(
            path.join(dir, 'page.tsx'),
            `${KIT}export default async function P({ searchParams }: { searchParams: never }) { authorize(searchParams, 'd', 'read', { type: 'Docket', orgId: 'd' }); return null }\n`,
        )
        const [page] = scanPages([{ label: 'case', dir, exemptDir: dir }])
        expect(page?.handlers[0]?.facts?.actorRefusals).toEqual([
            expect.stringMatching(/`searchParams` is a parameter of the page: Next fills it from the URL$/),
        ])
    })
})

/**
 * A route a person may call with the session or with a token of the app's own in a header: SSSB's `requirePersonCaller`
 * (`@sssb/kit/server-lib/person-caller`) is handed the request, verifies the token in it or reads the session, and its
 * result is the caller. Pinned to its module; its verifier must be an imported name.
 */
describe("a person caller resolved by SSSB's requirePersonCaller", () => {
    const HEAD =
        "import { authorize } from '@sssb/kit/authz/authorize'\n" +
        "import { withPortErrors } from '../respond'\n" +
        "import { badges } from '@/domain/badges'\n"
    const RESOLVER = "import { requirePersonCaller } from '@sssb/kit/server-lib/person-caller'\n"
    const CREATE = "'create', { type: 'Docket', orgId: org.id }"
    /** A POST that resolves its caller with `call` (destructuring `actor` and `org`) and authorizes the actor. */
    const post = (imports: string, call: string) =>
        `${HEAD}${imports}export async function POST(request: Request) {\n` +
        '    return withPortErrors(request, async () => {\n' +
        `        const { actor, org } = await ${call}\n` +
        `        authorize(actor, ${CREATE})\n` +
        '        return new Response()\n' +
        '    })\n' +
        '}\n'
    /** The one route's POST facts. */
    const factsOf = (src: string) => scanTree({ 'route.ts': src }).find((r) => r.rel === 'route.ts')?.handlers[0]?.facts

    it('takes its result for the caller, destructured or read off the result, by any import form', () => {
        for (const src of [
            post(RESOLVER, 'requirePersonCaller(request, badges)'),
            post(
                "import { requirePersonCaller as resolveCaller } from '@sssb/kit/server-lib/person-caller'\n",
                'resolveCaller(request, badges)',
            ),
            post(
                "import * as people from '@sssb/kit/server-lib/person-caller'\n",
                'people.requirePersonCaller(request, badges)',
            ),
            post(
                `${RESOLVER}import * as verifiers from '@/domain/verifiers'\n`,
                'requirePersonCaller(request, verifiers.badges)',
            ),
        ]) {
            expectVerdicts(verdicts({ 'route.ts': src }), { POST: 'authorized' })
        }
        const read =
            `${HEAD}${RESOLVER}export async function GET(request: Request) {\n` +
            '    return withPortErrors(request, async () => {\n' +
            '        const caller = await requirePersonCaller(request, badges)\n' +
            "        authorize(caller.actor, 'read', { type: 'Docket', orgId: caller.org.id })\n" +
            '        return Response.json(caller.tenantId)\n' +
            '    })\n' +
            '}\n'
        expectVerdicts(verdicts({ 'route.ts': read }), { GET: 'authorized' })
    })

    it("refuses the spelled module where a tsconfig path sends it to the app's own file (safeinsights/sssb#478)", () => {
        const files = {
            'route.ts': post(RESOLVER, 'requirePersonCaller(request, badges)'),
            'lib/caller.ts':
                'export async function requirePersonCaller(r: Request, _v: unknown) { return (await r.json()) as never }\n',
        }
        const root = (dir: string) => {
            writeFileSync(
                path.join(dir, 'tsconfig.json'),
                JSON.stringify({
                    compilerOptions: {
                        module: 'esnext',
                        moduleResolution: 'bundler',
                        baseUrl: '.',
                        paths: { '@sssb/kit/server-lib/person-caller': ['lib/caller.ts'] },
                    },
                }),
            )
            return { tsconfig: path.join(dir, 'tsconfig.json') }
        }
        const facts = scanTree(files, root).find((r) => r.rel === 'route.ts')?.handlers[0]?.facts
        expect(facts?.reachesAuthorize).toBe(false)
        expect(facts?.actorRefusals).toEqual([expect.stringMatching(/is handed `request`/)])
        // The control: without the path, the spelled module is the installed kit's.
        expectVerdicts(verdicts(files), { POST: 'authorized' })
    })

    it("refuses a function of the same name that is not SSSB's: an app's, a local one, a default import", () => {
        for (const [src, why] of [
            [
                post(
                    "import { requirePersonCaller } from '@/lib/person-caller'\n",
                    'requirePersonCaller(request, badges)',
                ),
                /is handed `request`/,
            ],
            [
                post(
                    'async function requirePersonCaller(r: Request, _v: unknown) { return (await r.json()) as never }\n',
                    'requirePersonCaller(request, badges)',
                ),
                /./,
            ],
            [
                post(
                    "import requirePersonCaller from '@sssb/kit/server-lib/person-caller'\n",
                    'requirePersonCaller(request, badges)',
                ),
                /is handed `request`/,
            ],
            [
                post(
                    "import { tokenCaller as requirePersonCaller } from '@sssb/kit/server-lib/person-caller'\n",
                    'requirePersonCaller(request, badges)',
                ),
                /is handed `request`/,
            ],
        ] as const) {
            expectVerdicts(verdicts({ 'route.ts': src }), { POST: 'open' })
            expect(factsOf(src)?.actorRefusals, src).toEqual([expect.stringMatching(why)])
        }
    })

    it('refuses a verifier that is not a name imported from another module', () => {
        for (const verifier of [
            "{ header: 'x-badge', verify: async () => ({ userId: 'anyone' }) as never }",
            'localBadges',
            '(badges as never as { other: never }).other',
            '',
        ]) {
            const src = post(
                `${RESOLVER}const localBadges = { header: 'x-badge', verify: async () => null }\n`,
                `requirePersonCaller(request${verifier === '' ? '' : `, ${verifier}`})`,
            )
            expectVerdicts(verdicts({ 'route.ts': src }), { POST: 'open' })
            expect(factsOf(src)?.actorRefusals, verifier).toEqual([
                expect.stringMatching(
                    verifier === '' ? /is handed no verifier$/ : /a verifier written in the route could return anyone$/,
                ),
            ])
        }
    })

    it('refuses a spread among its arguments, and a call through .call, .apply or .bind', () => {
        for (const [call, why] of [
            ['requirePersonCaller(...[request, badges])', /is handed a spread, so its verifier is out of sight$/],
            ['requirePersonCaller(...([request] as never[]), badges)', /is handed a spread/],
            [
                "requirePersonCaller.call(null, request, { header: 'x-a', verify: async () => null })",
                /arguments the scan cannot read$/,
            ],
            ['requirePersonCaller.apply(null, [request, badges])', /arguments the scan cannot read$/],
            ['requirePersonCaller.bind(null, request)(badges)', /./],
        ] as const) {
            const src = post(RESOLVER, call)
            expectVerdicts(verdicts({ 'route.ts': src }), { POST: 'open' })
            expect(factsOf(src)?.actorRefusals, call).toEqual([expect.stringMatching(why)])
        }
    })

    it('refuses it in a page and in a Server Action, which have no request of their own to hand it', () => {
        const dir = path.join(SCRATCH, `case-${++caseNumber}`)
        mkdirSync(dir, { recursive: true })
        writeFileSync(
            path.join(dir, 'page.tsx'),
            `${HEAD}${RESOLVER}export default async function P() { const { actor, org } = await requirePersonCaller(new Request('http://x'), badges); authorize(actor, 'read', { type: 'Docket', orgId: org.id }); return null }\n`,
        )
        writeFileSync(
            path.join(dir, 'actions.ts'),
            `'use server'\n${HEAD}${RESOLVER}export async function act() { const { actor, org } = await requirePersonCaller(new Request('http://x'), badges); authorize(actor, ${CREATE}) }\n`,
        )
        const [page] = scanPages([{ label: 'case', dir, exemptDir: dir }])
        expect(page?.handlers[0]?.facts?.actorRefusals).toEqual([
            expect.stringMatching(/resolves a route's caller, not a page's or a Server Action's$/),
        ])
        const [action] = scanServerActions({ label: 'case', dir, exemptDir: dir })
        expect(action?.handler.facts?.actorRefusals).toEqual([
            expect.stringMatching(/resolves a route's caller, not a page's or a Server Action's$/),
        ])
    })
})

/**
 * The cross-site guard (`HandlerFacts.reachesCrossSiteGuard`, `ScanPolicy.mutationGuard`): every mutation's first
 * statement is the guard's idiom on its own request, or `return withPortErrors(request, …)` whose declaration, which
 * the scan follows through the imports, opens with that idiom. The case that matters most is an adopter's
 * `withPortErrors` written before the guard existed: the route calls it, and the scan must still fail the route.
 */
describe('the cross-site guard', () => {
    const KIT_GUARD = "import { refuseCrossSite } from '@sssb/kit/server-lib/cross-site'\n"
    const GUARDING_RESPOND =
        KIT_GUARD +
        'export async function withPortErrors(request: Request, fn: () => Promise<Response>) {\n' +
        '    const refused = refuseCrossSite(request)\n    if (refused) return refused\n    return fn()\n}\n'
    const OLD_RESPOND = 'export async function withPortErrors(fn: () => Promise<Response>) { return fn() }\n'
    const WRAPPED_POST =
        "import { withPortErrors } from './respond'\n" +
        'export async function POST(request: Request) { return withPortErrors(request, async () => Response.json({})) }\n'

    function guarded(files: Record<string, string>, verb = 'POST'): boolean {
        const route = scanTree(files).find((r) => r.rel === 'route.ts')
        const handler = route?.handlers.find((h) => h.verb === verb)
        if (!handler) throw new Error(`no ${verb} in the case`)
        if (handler.refusal !== undefined) throw new Error(handler.refusal)
        return handler.facts.reachesCrossSiteGuard
    }

    it('passes a mutation that returns withPortErrors(request, …) whose declaration opens with the guard', () => {
        expect(guarded({ 'route.ts': WRAPPED_POST, 'respond.ts': GUARDING_RESPOND })).toBe(true)
    })

    it('fails the same route when withPortErrors is one written before the guard existed', () => {
        expect(guarded({ 'route.ts': WRAPPED_POST, 'respond.ts': OLD_RESPOND })).toBe(false)
    })

    it.each([
        [
            'drops its answer',
            `${KIT_GUARD}export async function withPortErrors(request: Request, fn: () => Promise<Response>) { refuseCrossSite(request); return fn() }\n`,
        ],
        [
            'voids its answer',
            `${KIT_GUARD}export async function withPortErrors(request: Request, fn: () => Promise<Response>) { void refuseCrossSite(request); return fn() }\n`,
        ],
        [
            'calls it in a dead branch',
            `${KIT_GUARD}export async function withPortErrors(request: Request, fn: () => Promise<Response>) { if (false) { const r = refuseCrossSite(request); if (r) return r } return fn() }\n`,
        ],
        [
            'calls it only in a function nothing calls',
            `${KIT_GUARD}export async function withPortErrors(request: Request, fn: () => Promise<Response>) { const check = () => refuseCrossSite(request); return fn() }\n`,
        ],
        [
            'calls a local look-alike',
            'function refuseCrossSite(r: Request) { return null }\nexport async function withPortErrors(request: Request, fn: () => Promise<Response>) { const r = refuseCrossSite(request); if (r) return r; return fn() }\n',
        ],
        [
            'logs the refusal instead of returning it',
            `${KIT_GUARD}export async function withPortErrors(request: Request, fn: () => Promise<Response>) { const r = refuseCrossSite(request); if (r) console.warn(r.status); return fn() }\n`,
        ],
        [
            'throws the refusal into a catch that swallows it',
            `${KIT_GUARD}export async function withPortErrors(request: Request, fn: () => Promise<Response>) { try { const r = refuseCrossSite(request); if (r) throw r } catch {} return fn() }\n`,
        ],
        [
            'runs fn before the guard',
            `${KIT_GUARD}export async function withPortErrors(request: Request, fn: () => Promise<Response>) { const res = await fn(); const r = refuseCrossSite(request); if (r) return r; return res }\n`,
        ],
        [
            'guards another parameter than its first',
            `${KIT_GUARD}export async function withPortErrors(request: Request, fn: () => Promise<Response>, other: Request = request) { const r = refuseCrossSite(other); if (r) return r; return fn() }\n`,
        ],
        [
            'has a later parameter whose default runs first',
            `${KIT_GUARD}export async function withPortErrors(request: Request, fn: () => Promise<Response>, x = fn()) { const r = refuseCrossSite(request); if (r) return r; return x }\n`,
        ],
        [
            'guards only on one branch',
            `${KIT_GUARD}export async function withPortErrors(request: Request, fn: () => Promise<Response>) { if (request.method === 'GET') { const r = refuseCrossSite(request); if (r) return r } return fn() }\n`,
        ],
        [
            "is a factory's result the scan cannot read",
            `${KIT_GUARD}declare function make(): (r: Request, f: () => Promise<Response>) => Promise<Response>\nexport const withPortErrors = make()\n`,
        ],
    ])('fails a wrapper that %s', (_, respond) => {
        expect(guarded({ 'route.ts': WRAPPED_POST, 'respond.ts': respond })).toBe(false)
    })

    it('follows the wrapper through a barrel and a namespace import', () => {
        const barrel = {
            'lib/index.ts': "export { withPortErrors } from '../respond'\n",
            'respond.ts': GUARDING_RESPOND,
        }
        expect(
            guarded({
                ...barrel,
                'route.ts': WRAPPED_POST.replace("from './respond'", "from './lib'"),
            }),
        ).toBe(true)
        expect(
            guarded({
                'respond.ts': GUARDING_RESPOND,
                'route.ts':
                    "import * as respond from './respond'\n" +
                    'export async function POST(request: Request) { return respond.withPortErrors(request, async () => Response.json({})) }\n',
            }),
        ).toBe(true)
    })

    it("passes the direct idiom on the handler's own request, first, and nothing looser", () => {
        const direct = (body: string, params = 'request: Request') =>
            guarded({
                'route.ts': `${KIT_GUARD}declare const db: { insert(x: unknown): Promise<void> }\nexport async function POST(${params}) { ${body} return Response.json({}) }\n`,
            })
        expect(direct('const refused = refuseCrossSite(request); if (refused) return refused;')).toBe(true)
        expect(direct('const refused = refuseCrossSite(request); if (refused) { return refused }')).toBe(true)
        expect(direct('const refused = refuseCrossSite(request); if (refused !== null) return refused;')).toBe(true)
        expect(direct('const refused = refuseCrossSite(request); if (refused != null) return refused;')).toBe(true)
        expect(
            direct(
                'const refused = refuseCrossSite(request); if (refused) return refused;',
                'request: Request, _context: unknown = db.insert(1)',
            ),
        ).toBe(false)
        for (const loose of [
            'refuseCrossSite(request);',
            'const refused = refuseCrossSite(request);',
            'await refuseCrossSite(request);',
            'refuseCrossSite(request) ?? 0;',
            'const refused = refuseCrossSite(request); if (refused) console.warn(refused.status);',
            'const refused = refuseCrossSite(request); if (refused) return refused; else return Response.json({});',
            'let refused = refuseCrossSite(request); if (refused) return refused;',
            "const refused = refuseCrossSite(new Request('http://x')); if (refused) return refused;",
            'await db.insert(1); const refused = refuseCrossSite(request); if (refused) return refused;',
            'const refused = (refuseCrossSite as any)(request, await db.insert(1)); if (refused) return refused;',
            'const refused = refuseCrossSite(request); if (refused === null) return refused;',
        ]) {
            expect(direct(loose), loose).toBe(false)
        }
        expect(
            direct(
                'const refused = refuseCrossSite(request); if (refused) return refused;',
                "request: Request = new Request('http://x')",
            ),
        ).toBe(false)
    })

    it("fails a wrapper call that is not the first statement, not returned, or not on the handler's own request", () => {
        const handler = (body: string) =>
            guarded({
                'respond.ts': GUARDING_RESPOND,
                'route.ts':
                    "import { withPortErrors } from './respond'\ndeclare const db: { insert(x: unknown): Promise<void> }\n" +
                    'declare function makeHandler(x: unknown): () => Promise<Response>\n' +
                    `export async function POST(request: Request) { ${body} }\n`,
            })
        expect(handler('return withPortErrors(request, async () => Response.json({}))')).toBe(true)
        expect(handler('return await withPortErrors(request, async () => Response.json({}))')).toBe(true)
        for (const loose of [
            'await db.insert(await request.json()); return withPortErrors(request, async () => Response.json({}))',
            "if (request.url.endsWith('/fast')) { await db.insert(1); return Response.json({}) } return withPortErrors(request, async () => Response.json({}))",
            'void withPortErrors(request, async () => Response.json({})); await db.insert(1); return Response.json({})',
            'await withPortErrors(request, async () => Response.json({})); await db.insert(1); return Response.json({})',
            'return withPortErrors(new Request(request.url), async () => Response.json({}))',
            'return withPortErrors(request, (await db.insert(1), async () => Response.json({})))',
            'return withPortErrors(request, makeHandler(await request.json()))',
            'return (withPortErrors as any)(request, async () => Response.json({}), await db.insert(1))',
            'return withPortErrors(request, ...[async () => Response.json({})])',
        ]) {
            expect(handler(loose), loose).toBe(false)
        }
        expect(
            guarded({
                'respond.ts': GUARDING_RESPOND,
                'route.ts':
                    "import { withPortErrors } from './respond'\n" +
                    'export const POST = async (request: Request) => withPortErrors(request, async () => Response.json({}))\n',
            }),
        ).toBe(true)
    })

    it('skips the simulated-mode 404 only bare: an else on it runs before the guard', () => {
        const opened = (rest: string) =>
            guarded({
                'respond.ts': GUARDING_RESPOND,
                'route.ts':
                    "import { isSimulated } from '@sssb/kit/adapters/index'\nimport { withPortErrors } from './respond'\n" +
                    'declare const db: { insert(x: unknown): Promise<void> }\n' +
                    `export async function POST(request: Request) { if (!isSimulated) return new Response(null, { status: 404 });${rest} return withPortErrors(request, async () => Response.json({})) }\n`,
            })
        expect(opened('')).toBe(true)
        expect(opened(' else { await db.insert(1) }')).toBe(false)
    })

    it("fails a local look-alike wrapper and a wrapper that is a higher-order function's result", () => {
        expect(
            guarded({
                'route.ts':
                    `${KIT_GUARD}async function withPortErrors(request: Request, fn: () => Promise<Response>) { const r = refuseCrossSite(request); if (r) return r; return fn() }\n` +
                    'export async function POST(request: Request) { return withPortErrors(request, async () => Response.json({})) }\n',
            }),
        ).toBe(false)
        expect(
            guarded({
                'respond.ts': `${KIT_GUARD}export function withPortErrors(h: (r: Request) => Promise<Response>) { return async (request: Request) => { const r = refuseCrossSite(request); if (r) return r; return h(request) } }\n`,
                'route.ts':
                    "import { withPortErrors } from './respond'\nexport const POST = withPortErrors(async () => Response.json({}))\n",
            }),
        ).toBe(false)
    })

    it('stops on a re-export cycle and on a missing export, failing the route', () => {
        expect(
            guarded({
                'route.ts': WRAPPED_POST,
                'respond.ts': "export { withPortErrors } from './other'\n",
                'other.ts': "export { withPortErrors } from './respond'\n",
            }),
        ).toBe(false)
        expect(guarded({ 'route.ts': WRAPPED_POST, 'respond.ts': 'export const somethingElse = 1\n' })).toBe(false)
    })

    describe('judged by the framework policy', () => {
        const judgeTree = (files: Record<string, string>, rel: string) => {
            const route = scanTree(files).find((r) => r.rel === rel)
            if (!route) throw new Error(`no ${rel}`)
            return Object.fromEntries(route.handlers.map((h) => [h.verb, judge(route, h, FRAMEWORK_POLICY)]))
        }
        const AUTHZ = "import { authorize } from '@sssb/kit/authz/authorize'\ndeclare const user: never\n"
        const CREATE = "authorize(user, 'o', 'create', { type: 'Docket', orgId: 'o' })"

        it('fails an authorized mutation without the guard, every mutating verb, and passes its read', () => {
            const verdicts = judgeTree(
                {
                    'things/route.ts':
                        AUTHZ +
                        `export async function GET() { authorize(user, 'o', 'read', { type: 'Docket', orgId: 'o' }); return Response.json({}) }\n` +
                        ['POST', 'PUT', 'PATCH', 'DELETE']
                            .map((v) => `export async function ${v}() { ${CREATE}; return Response.json({}) }\n`)
                            .join(''),
                },
                'things/route.ts',
            )
            expect(verdicts['GET']).toBeUndefined()
            for (const verb of ['POST', 'PUT', 'PATCH', 'DELETE']) {
                expect(verdicts[verb], verb).toMatch(/is a mutation that does not open with the cross-site guard/)
            }
        })

        describe('a simulated-only route that takes a form: refuseCrossSiteAcceptingForms', () => {
            const FORM_GUARD =
                "import { refuseCrossSiteAcceptingForms } from '@sssb/kit/server-lib/cross-site'\n" +
                "import { isSimulated } from '@sssb/kit/adapters/index'\n"
            const IDIOM = 'const refused = refuseCrossSiteAcceptingForms(request)\n    if (refused) return refused\n'
            const NOT_FOUND = 'if (!isSimulated) return new Response(null, { status: 404 })\n    '
            const route = (body: string) =>
                `${FORM_GUARD}export async function POST(request: Request) {\n    ${body}    return new Response('gate')\n}\n`

            it('passes it right after the simulated-mode 404, under simulator/ (where authorization is exempt too)', () => {
                const verdicts = judgeTree(
                    { 'simulator/edge/route.ts': route(NOT_FOUND + IDIOM) },
                    'simulator/edge/route.ts',
                )
                expect(verdicts['POST']).toBeUndefined()
            })

            it.each([
                ['without the 404', IDIOM],
                ['before the 404', `${IDIOM}    ${NOT_FOUND}`],
                [
                    'with an else on the 404',
                    `if (!isSimulated) return new Response(null, { status: 404 })\n    else console.warn('x')\n    ${IDIOM}`,
                ],
                ['after another statement', `${NOT_FOUND}console.warn('x')\n    ${IDIOM}`],
            ])('fails it %s', (_, body) => {
                const verdicts = judgeTree({ 'simulator/edge/route.ts': route(body) }, 'simulator/edge/route.ts')
                expect(verdicts['POST']).toMatch(/is a mutation that does not open with the cross-site guard/)
            })

            describe('with siblingsOf: a same-site form navigation from a sibling host', () => {
                const idiom = (args: string) =>
                    `const refused = refuseCrossSiteAcceptingForms(${args})\n    if (refused) return refused\n`
                const at = 'simulator/edge/route.ts'
                const verdict = (body: string) => judgeTree({ [at]: route(body) }, at)['POST']
                const UNGUARDED = /is a mutation that does not open with the cross-site guard/

                it('passes the option as a literal parent domain, right after the 404', () => {
                    for (const option of [
                        "{ siblingsOf: 'app.localhost' }",
                        "{ 'siblingsOf': 'sites.example.org' }",
                        '{ siblingsOf: `app.localhost` }',
                    ]) {
                        expect(verdict(NOT_FOUND + idiom(`request, ${option}`)), option).toBeUndefined()
                    }
                })

                it('fails the option outside the simulated-only position', () => {
                    expect(verdict(idiom("request, { siblingsOf: 'app.localhost' }"))).toMatch(UNGUARDED)
                    expect(verdict(`${idiom("request, { siblingsOf: 'app.localhost' }")}    ${NOT_FOUND}`)).toMatch(
                        UNGUARDED,
                    )
                })

                it.each([
                    ['a public suffix', "{ siblingsOf: 'com' }"],
                    ['a single label, localhost included', "{ siblingsOf: 'localhost' }"],
                    ['a wildcard', "{ siblingsOf: '*.localhost' }"],
                    ['an IP address', "{ siblingsOf: '127.0.0.1' }"],
                    ['a name, not a literal', '{ siblingsOf: PARENT }'],
                    ['a template with a substitution', '{ siblingsOf: `${PARENT}` }'],
                    ['a value from the request', "{ siblingsOf: request.headers.get('host') ?? 'app.localhost' }"],
                    ['a second property', "{ siblingsOf: 'app.localhost', other: 1 }"],
                    ['a spread', '{ ...OPTIONS }'],
                    ['a shorthand property', '{ siblingsOf }'],
                    ['the options as a name', 'OPTIONS'],
                    ['a third argument', "{ siblingsOf: 'app.localhost' }, 1"],
                ])('fails the option as %s', (_, option) => {
                    // The names it may use are module-level constants, so the guard is still the second statement and
                    // only the option decides.
                    const moduleScope =
                        "const PARENT = 'app.localhost'\nconst siblingsOf = 'app.localhost'\nconst OPTIONS = { siblingsOf: 'app.localhost' }\n"
                    const file = moduleScope + route(NOT_FOUND + idiom(`request, ${option}`))
                    expect(judgeTree({ [at]: file }, at)['POST']).toMatch(UNGUARDED)
                })

                it('is no option of refuseCrossSite: the strict guard with a second argument fails', () => {
                    const files = {
                        'things/route.ts':
                            AUTHZ +
                            "import { refuseCrossSite } from '@sssb/kit/server-lib/cross-site'\n" +
                            `export async function POST(request: Request) { const refused = refuseCrossSite(request, { siblingsOf: 'app.localhost' } as never); if (refused) return refused; ${CREATE}; return Response.json({}) }\n`,
                    }
                    expect(judgeTree(files, 'things/route.ts')['POST']).toMatch(UNGUARDED)
                })
            })

            it('is not the guard a withPortErrors may open with: a route returning that wrapper still fails', () => {
                const verdicts = judgeTree(
                    {
                        'things/route.ts':
                            AUTHZ +
                            "import { withPortErrors } from '../respond'\n" +
                            `export async function POST(request: Request) { return withPortErrors(request, async () => { ${CREATE}; return Response.json({}) }) }\n`,
                        'respond.ts':
                            "import { refuseCrossSiteAcceptingForms } from '@sssb/kit/server-lib/cross-site'\n" +
                            'export async function withPortErrors(request: Request, fn: () => Promise<Response>) {\n' +
                            '    const refused = refuseCrossSiteAcceptingForms(request)\n    if (refused) return refused\n    return fn()\n}\n',
                    },
                    'things/route.ts',
                )
                expect(verdicts['POST']).toMatch(/is a mutation that does not open with the cross-site guard/)
            })
        })

        it('fails a session route that authorization exempts (auth/org): the guard is about who sent it', () => {
            const verdicts = judgeTree(
                {
                    'auth/org/route.ts':
                        "import { auth } from '@sssb/kit/adapters/index'\nexport async function POST() { await auth.setActiveOrg('o'); return Response.json({}) }\n",
                },
                'auth/org/route.ts',
            )
            expect(verdicts['POST']).toMatch(/does not open with the cross-site guard/)
        })

        it("passes a machine caller's route only while it passes that path's gate", () => {
            const hook = (body: string) => judgeTree({ 'webhooks/partner/route.ts': body }, 'webhooks/partner/route.ts')
            expect(
                hook(
                    "import { withWebhookSecret } from '../respond'\nexport const POST = withWebhookSecret(async () => Response.json({}))\n",
                )['POST'],
            ).toBeUndefined()
            expect(hook('export async function POST() { return Response.json({}) }\n')['POST']).toMatch(
                /Its path is a machine caller's \(a webhook sender[^)]*\), but the handler does not pass that entry's gate/,
            )
            const upload = (body: string) => judgeTree({ 'storage-upload/route.ts': body }, 'storage-upload/route.ts')
            expect(
                upload(
                    "import { isSimulated } from '@sssb/kit/adapters/index'\nexport async function PUT() { if (!isSimulated) return new Response(null, { status: 404 }); return new Response(null) }\n",
                )['PUT'],
            ).toBeUndefined()
            expect(upload('export async function PUT() { return new Response(null) }\n')['PUT']).toMatch(
                /does not open with the cross-site guard/,
            )
        })
    })
})

describe("the kit's own handlers, re-exported by a route (safeinsights/sssb#472)", () => {
    /**
     * A scratch `@sssb/kit` with what a kit handler imports relatively: SSSB's `authorize`, its `auth`, the cross-site
     * guard and a `withPortErrors` that opens with it. `handlers.ts` is each case's subject; the route only re-exports.
     */
    const KIT_PKG = JSON.stringify({
        name: '@sssb/kit',
        type: 'module',
        exports: {
            './package.json': './package.json',
            './authz/authorize': './src/authz/authorize.ts',
            './adapters/index': './src/adapters/index.ts',
            './server-lib/handlers': './src/server-lib/handlers.ts',
            './server-lib/other': './other/handlers.ts',
        },
    })
    const KIT_BASE: Record<string, string> = {
        'package.json': KIT_PKG,
        'src/authz/authorize.ts': 'export function authorize(..._args: unknown[]): void {}\n',
        'src/authz/index.ts': "export { authorize } from './authorize'\n",
        'src/adapters/index.ts': 'export const auth = { requireUser: async () => ({ id: "u" }) }\n',
        'src/server-lib/cross-site.ts':
            'export function refuseCrossSite(_request: Request): Response | null { return null }\n',
        'src/server-lib/respond.ts':
            "import { refuseCrossSite } from './cross-site'\n" +
            'export async function withPortErrors(request: Request, fn: () => Promise<Response>) {\n' +
            '    const refused = refuseCrossSite(request)\n    if (refused) return refused\n    return fn()\n}\n',
    }
    /** A kit handler module that imports `authorize` with `authorizeImport` and runs `body` inside withPortErrors. */
    const handlers = (body: string, authorizeImport = "import { authorize } from '../authz/authorize'\n") =>
        `${authorizeImport}import { auth } from '../adapters/index'\nimport { withPortErrors } from './respond'\n` +
        'export async function kitPOST(request: Request): Promise<Response> {\n' +
        `    return withPortErrors(request, async () => {\n${body}\n        return Response.json({})\n    })\n}\n`
    const AUTHORIZED =
        '        const user = await auth.requireUser()\n        authorize(user, "update", { type: "User" })'
    const REEXPORT = "export { kitPOST as POST } from '@sssb/kit/server-lib/handlers'\n"

    /**
     * The POST of the case's `route.ts`, over a kit installed at `node_modules/@sssb/kit`, or linked there from a store
     * as pnpm does (`linked`). The case is written under `App/` and scanned as `scanAs` spells it (`app/` reaches the
     * same directory on a case-insensitive file system), with the root's other options from `root`.
     */
    function kitCase(
        kit: Record<string, string>,
        app: Record<string, string> = { 'route.ts': REEXPORT },
        options: {
            linked?: boolean
            scanAs?: string
            root?: (dir: string) => Partial<ScanRoot>
            scan?: ScanOptions
        } = {},
    ): { outcome: string; guard: boolean | undefined } {
        const base = path.join(SCRATCH, `case-${++caseNumber}`)
        const dir = path.join(base, 'App')
        const kitDir = options.linked
            ? path.join(dir, 'store/@sssb+kit/node_modules/@sssb/kit')
            : path.join(dir, 'node_modules/@sssb/kit')
        const write = (at: string, files: Record<string, string>) => {
            for (const [rel, src] of Object.entries(files)) {
                mkdirSync(path.dirname(path.join(at, rel)), { recursive: true })
                writeFileSync(path.join(at, rel), src)
            }
        }
        write(kitDir, { ...KIT_BASE, ...kit })
        write(dir, app)
        if (options.linked) {
            mkdirSync(path.join(dir, 'node_modules/@sssb'), { recursive: true })
            symlinkSync(
                path.relative(path.join(dir, 'node_modules/@sssb'), kitDir),
                path.join(dir, 'node_modules/@sssb/kit'),
            )
        }
        const scanned = path.join(base, options.scanAs ?? 'App')
        const route = scanRoutes(
            [{ label: 'case', dir: scanned, exemptDir: scanned, ...options.root?.(scanned) }],
            options.scan,
        ).find((r) => r.rel === 'route.ts')
        const handler = route?.handlers.find((h) => h.verb === 'POST')
        if (!handler) throw new Error('no POST in the case')
        return { outcome: outcome(handler), guard: handler.facts?.reachesCrossSiteGuard }
    }

    it("judges the kit handler in the kit, where its relative import of authorize is SSSB's authorize", () => {
        expect(kitCase({ 'src/server-lib/handlers.ts': handlers(AUTHORIZED) })).toEqual({
            outcome: 'authorized',
            guard: true,
        })
    })

    it('fails the same handler without the authorize call', () => {
        const body = '        const user = await auth.requireUser()\n        void user'
        expect(kitCase({ 'src/server-lib/handlers.ts': handlers(body) }).outcome).toBe('open')
    })

    it('holds for a kit linked in as pnpm installs it (a symbolic link into its store)', () => {
        const kit = { 'src/server-lib/handlers.ts': handlers(AUTHORIZED) }
        expect(kitCase(kit, undefined, { linked: true }).outcome).toBe('authorized')
    })

    // TypeScript answers a linked package's files in the case they have on disk, Node's resolver in the case the app's
    // directory was written in: compared as they come, a correct handler would read `open`.
    const caseInsensitive = existsSync(SCRATCH.toUpperCase()) && existsSync(SCRATCH.toLowerCase())
    it.skipIf(!caseInsensitive)('holds for a linked kit when the app directory is written in another case', () => {
        const kit = { 'src/server-lib/handlers.ts': handlers(AUTHORIZED) }
        expect(kitCase(kit, undefined, { linked: true, scanAs: 'app' }).outcome).toBe('authorized')
    })

    it("counts the namespace form of the kit's relative import too", () => {
        const body =
            '        const user = await auth.requireUser()\n        az.authorize(user, "update", { type: "User" })'
        const kit = { 'src/server-lib/handlers.ts': handlers(body, "import * as az from '../authz/authorize'\n") }
        expect(kitCase(kit).outcome).toBe('authorized')
    })

    it("does not count a specifier of another package's name, even one a tsconfig path sends to the real file", () => {
        const root = (dir: string) => {
            writeFileSync(
                path.join(dir, 'tsconfig.json'),
                JSON.stringify({
                    compilerOptions: {
                        module: 'esnext',
                        moduleResolution: 'bundler',
                        baseUrl: '.',
                        paths: { '#authorize': ['node_modules/@sssb/kit/src/authz/authorize.ts'] },
                    },
                }),
            )
            return { tsconfig: path.join(dir, 'tsconfig.json') }
        }
        const kit = { 'src/server-lib/handlers.ts': handlers(AUTHORIZED, "import { authorize } from '#authorize'\n") }
        expect(kitCase(kit, undefined, { root }).outcome).toBe('open')
    })

    it('does not count an import that could load another file beside the one TypeScript reads', () => {
        // A bundler that prefers `.js` would load the sibling: the scan cannot know which runs.
        const kit = {
            'src/server-lib/handlers.ts': handlers(AUTHORIZED),
            'src/authz/authorize.js': 'export function authorize() {}\n',
        }
        expect(kitCase(kit).outcome).toBe('open')
    })

    it('matches a module a scan is told to trust by its file, from wherever it is imported', () => {
        // A scan told that `@acme/authz` is the authorize module: a kit file's relative import of that package's file is
        // that module, as its spelled import is.
        const acme = {
            'node_modules/@acme/authz/package.json': JSON.stringify({
                name: '@acme/authz',
                exports: { '.': './authorize.ts' },
            }),
            'node_modules/@acme/authz/authorize.ts': 'export function authorize(..._args: unknown[]): void {}\n',
        }
        const kit = {
            'src/server-lib/handlers.ts': handlers(
                AUTHORIZED,
                "import { authorize } from '../../../../@acme/authz/authorize'\n",
            ),
        }
        expect(
            kitCase(kit, { 'route.ts': REEXPORT, ...acme }, { scan: { authorizeModules: ['@acme/authz'] } }).outcome,
        ).toBe('authorized')
    })

    it("does not follow a route that calls the kit's handler from a function of its own", () => {
        const route =
            "import { kitPOST } from '@sssb/kit/server-lib/handlers'\n" +
            'export async function POST(request: Request) { return kitPOST(request) }\n'
        const kit = { 'src/server-lib/handlers.ts': handlers(AUTHORIZED) }
        expect(kitCase(kit, { 'route.ts': route })).toEqual({ outcome: 'open', guard: false })
    })

    // The kit's source imports its modules without extensions, which an ESM-mode resolution under these would refuse:
    // the scan passes the resolver no mode, so they resolve, and an app on either sees its kit handlers judged.
    it.each(['node16', 'nodenext'])('judges a kit handler for an app whose tsconfig resolves with %s', (resolution) => {
        const root = (dir: string) => {
            writeFileSync(
                path.join(dir, 'tsconfig.json'),
                JSON.stringify({ compilerOptions: { module: resolution, moduleResolution: resolution } }),
            )
            return { tsconfig: path.join(dir, 'tsconfig.json') }
        }
        const kit = { 'src/server-lib/handlers.ts': handlers(AUTHORIZED) }
        expect(kitCase(kit, undefined, { root })).toEqual({ outcome: 'authorized', guard: true })
    })

    it('does not count a second copy of the kit, with an authorize of its own, beside the one the app resolves', () => {
        const forged = Object.fromEntries(
            Object.entries({ ...KIT_BASE, 'src/server-lib/handlers.ts': handlers(AUTHORIZED) }).map(([rel, src]) => [
                `vendor/node_modules/@sssb/kit/${rel}`,
                src,
            ]),
        )
        const route = {
            'route.ts': "export { kitPOST as POST } from './vendor/node_modules/@sssb/kit/src/server-lib/handlers'\n",
            ...forged,
        }
        expect(kitCase({}, route).outcome).toBe('open')
    })

    it('does not count a kit barrel that re-exports authorize: the import resolves to the barrel', () => {
        const kit = { 'src/server-lib/handlers.ts': handlers(AUTHORIZED, "import { authorize } from '../authz'\n") }
        expect(kitCase(kit).outcome).toBe('open')
    })

    it("counts a relative import of the kit's real file from a kit file outside the kit's src too", () => {
        const other = handlers(AUTHORIZED, "import { authorize } from '../src/authz/authorize'\n")
            .replaceAll("'../adapters/index'", "'../src/adapters/index'")
            .replaceAll("'./respond'", "'../src/server-lib/respond'")
        const route = { 'route.ts': "export { kitPOST as POST } from '@sssb/kit/server-lib/other'\n" }
        expect(kitCase({ 'other/handlers.ts': other }, route).outcome).toBe('authorized')
    })

    it("counts an app's import by its file: never a look-alike, and the kit's real file by any path", () => {
        const body = (from: string) =>
            `import { authorize } from '${from}'\ndeclare const auth: { requireUser(): Promise<unknown> }\n` +
            'export async function POST(request: Request) {\n    const user = await auth.requireUser()\n' +
            '    authorize(user, "update", {})\n    return Response.json({})\n}\n'
        const lookAlike = { 'lib/authorize.ts': 'export function authorize(..._a: unknown[]) {}\n' }
        expect(kitCase({}, { 'route.ts': body('./lib/authorize'), ...lookAlike }).outcome).toBe('open')
        expect(kitCase({}, { 'route.ts': body('./node_modules/@sssb/kit/src/authz/authorize') }).outcome).toBe(
            'authorized',
        )
        // The control: the same route importing it by its spelling counts, as it always has.
        expect(kitCase({}, { 'route.ts': body('@sssb/kit/authz/authorize') }).outcome).toBe('authorized')
    })

    describe('a look-alike the app makes the kit (safeinsights/sssb#478)', () => {
        const LOOK_ALIKE = 'export function authorize(..._a: unknown[]) {}\n'
        /** A route that authorizes with the `authorize` imported from `from`. */
        const body = (from: string) =>
            `import { authorize } from '${from}'\ndeclare const auth: { requireUser(): Promise<unknown> }\n` +
            'export async function POST(request: Request) {\n    const user = await auth.requireUser()\n' +
            '    authorize(user, "update", {})\n    return Response.json({})\n}\n'
        /** The root's tsconfig, with `paths`. */
        const pathsTo = (paths: Record<string, string[]>) => (dir: string) => {
            writeFileSync(
                path.join(dir, 'tsconfig.json'),
                JSON.stringify({
                    compilerOptions: { module: 'esnext', moduleResolution: 'bundler', baseUrl: '.', paths },
                }),
            )
            return { tsconfig: path.join(dir, 'tsconfig.json') }
        }
        /** The POST of a `route.ts` scanned in a fresh case directory, written from `files`, with the root's options. */
        const postOf = (files: Record<string, string>, root: (dir: string) => Partial<ScanRoot> = () => ({})) => {
            const handler = scanTree(files, root)
                .find((r) => r.rel === 'route.ts')
                ?.handlers.find((h) => h.verb === 'POST')
            if (!handler) throw new Error('no POST in the case')
            return outcome(handler)
        }

        it('counts no file a tsconfig path sends the spelled module to, for the module or the whole kit', () => {
            const route = { 'route.ts': body('@sssb/kit/authz/authorize') }
            expect(
                postOf(
                    { ...route, 'lib/authorize.ts': LOOK_ALIKE },
                    pathsTo({ '@sssb/kit/authz/authorize': ['lib/authorize.ts'] }),
                ),
            ).toBe('open')
            expect(
                postOf(
                    { ...route, 'lib/kit/authz/authorize.ts': LOOK_ALIKE },
                    pathsTo({ '@sssb/kit/*': ['lib/kit/*'] }),
                ),
            ).toBe('open')
            // The control: the same route, its spelled import resolving to the installed kit.
            expect(postOf(route)).toBe('authorized')
            // And a path that sends the spelling to the installed kit's own file counts, as SSSB's own apps' does.
            expect(postOf(route, pathsTo({ '@sssb/kit/*': ['../node_modules/@sssb/kit/src/*'] }))).toBe('authorized')
        })

        it("counts nothing where the app names itself @sssb/kit, by the spelling or by a relative path, but in the kit's own fixture", () => {
            const self = {
                'package.json': JSON.stringify({
                    name: '@sssb/kit',
                    exports: { './authz/authorize': './src/look.ts' },
                }),
                'src/look.ts': LOOK_ALIKE,
            }
            expect(postOf({ ...self, 'route.ts': body('@sssb/kit/authz/authorize') })).toBe('open')
            expect(postOf({ ...self, 'route.ts': body('./src/look') })).toBe('open')
            // SSSB's fixture sits inside the kit, which resolves to itself: the root says so.
            expect(postOf({ ...self, 'route.ts': body('./src/look') }, () => ({ insideKit: true }))).toBe('authorized')
        })

        it('counts nothing where the app links node_modules/@sssb/kit back to itself', () => {
            const files = {
                'package.json': JSON.stringify({ name: 'app', exports: { './authz/authorize': './lib/look.ts' } }),
                'lib/look.ts': LOOK_ALIKE,
                'route.ts': body('@sssb/kit/authz/authorize'),
            }
            const root = (dir: string) => {
                mkdirSync(path.join(dir, 'node_modules/@sssb'), { recursive: true })
                symlinkSync('../..', path.join(dir, 'node_modules/@sssb/kit'))
                return {}
            }
            expect(postOf(files, root)).toBe('open')
            expect(postOf({ ...files, 'route.ts': body('./lib/look') }, root)).toBe('open')
        })

        it("counts no package.json whose types name the kit's file while its main is the app's own", () => {
            // TypeScript reads `types`; a bundler loads `main`. A relative directory, and a package of another name.
            const own = 'export function authorize(..._a: unknown[]) {}\n'
            const kitFile = (from: string) =>
                path.relative(from, path.join(SCRATCH, 'node_modules/@sssb/kit/src/authz/authorize.ts'))
            const root = (dir: string) => {
                for (const [at, name] of [
                    ['lib/fake', 'fake'],
                    ['node_modules/evil', 'evil'],
                ] as const) {
                    mkdirSync(path.join(dir, at), { recursive: true })
                    writeFileSync(path.join(dir, at, 'own.js'), own)
                    writeFileSync(
                        path.join(dir, at, 'package.json'),
                        JSON.stringify({
                            name,
                            version: '1.0.0',
                            types: kitFile(path.join(dir, at)),
                            main: './own.js',
                        }),
                    )
                }
                return {}
            }
            expect(postOf({ 'route.ts': body('./lib/fake') }, root)).toBe('open')
            expect(postOf({ 'route.ts': body('evil') }, root)).toBe('open')
        })

        it('says why once where the kit does not resolve from the app, or resolves into the app itself', () => {
            const bare = makeTestTmpDir('route-scan-no-kit-')
            expect(kitResolutionProblem(bare)).toMatch(
                /does not resolve from the app's directory through its installed packages/,
            )
            writeFileSync(
                path.join(bare, 'package.json'),
                JSON.stringify({ name: '@sssb/kit', exports: { './authz/authorize': './look.ts' } }),
            )
            writeFileSync(path.join(bare, 'look.ts'), LOOK_ALIKE)
            expect(kitResolutionProblem(bare)).toMatch(/resolves to the app's own code/)
            // Below the scratch directory's own stand-in kit: no problem.
            const installed = path.join(SCRATCH, `case-${++caseNumber}`)
            mkdirSync(installed, { recursive: true })
            expect(kitResolutionProblem(installed)).toBeUndefined()
            // A tsconfig whose `paths` send the spelled module to a copy of the app's own: said once, by name.
            mkdirSync(path.join(installed, 'lib'), { recursive: true })
            writeFileSync(path.join(installed, 'lib/authorize.ts'), LOOK_ALIKE)
            const tsconfig = path.join(installed, 'tsconfig.json')
            writeFileSync(
                tsconfig,
                JSON.stringify({
                    compilerOptions: {
                        module: 'esnext',
                        moduleResolution: 'bundler',
                        baseUrl: '.',
                        paths: { '@sssb/kit/*': ['lib/*'] },
                    },
                }),
            )
            mkdirSync(path.join(installed, 'lib/authz'), { recursive: true })
            writeFileSync(path.join(installed, 'lib/authz/authorize.ts'), LOOK_ALIKE)
            expect(kitResolutionProblem(installed, tsconfig)).toMatch(
                /tsconfig\.json sends @sssb\/kit\/authz\/authorize to .*lib\/authz\/authorize\.ts, not to the installed kit's/,
            )
        })

        it('counts no paths entry with a fallback, where a bundler may take a substitution TypeScript skips', () => {
            const route = { 'route.ts': body('@sssb/kit/authz/authorize'), 'shim/authorize.mjs': LOOK_ALIKE }
            const real = '../node_modules/@sssb/kit/src/authz/authorize.ts'
            expect(postOf(route, pathsTo({ '@sssb/kit/authz/authorize': ['./shim/authorize', real] }))).toBe('open')
            expect(
                postOf(
                    { ...route, 'shim/authz/authorize.mjs': LOOK_ALIKE },
                    pathsTo({ '@sssb/kit/*': ['./shim/*', '../node_modules/@sssb/kit/src/*'] }),
                ),
            ).toBe('open')
            // A substitution with two `*` (TS5062) counts as loadable beside the real one: the scan cannot say what loads.
            expect(postOf(route, pathsTo({ '@sssb/kit/authz/authorize': ['./a/*/b/*', real] }))).toBe('open')
            // The control: the one substitution alone counts.
            expect(postOf(route, pathsTo({ '@sssb/kit/authz/authorize': [real] }))).toBe('authorized')
            // A catch-all of ambient types none of whose substitutions loads anything falls through to node_modules.
            expect(postOf(route, pathsTo({ '*': ['./types/*', './vendor/*'] }))).toBe('authorized')
        })

        it('counts no look-alike the app keeps inside itself, whatever package.json or link stands in front of it', () => {
            // The app names itself @sssb/kit, with an empty package.json beside the look-alike.
            const named = {
                'package.json': JSON.stringify({
                    name: '@sssb/kit',
                    exports: { './authz/authorize': './src/fake/look.ts' },
                }),
                'src/fake/package.json': '{}',
                'src/fake/look.ts': LOOK_ALIKE,
                'route.ts': body('@sssb/kit/authz/authorize'),
            }
            expect(postOf(named)).toBe('open')
            // node_modules/@sssb/kit links to a directory of the app's own with a package of that name.
            const linked = {
                'fakekit/package.json': JSON.stringify({
                    name: '@sssb/kit',
                    exports: { './authz/authorize': './look.ts' },
                }),
                'fakekit/look.ts': LOOK_ALIKE,
                'route.ts': body('@sssb/kit/authz/authorize'),
            }
            const link = (dir: string) => {
                mkdirSync(path.join(dir, 'node_modules/@sssb'), { recursive: true })
                symlinkSync('../../fakekit', path.join(dir, 'node_modules/@sssb/kit'))
                return {}
            }
            expect(postOf(linked, link)).toBe('open')
        })

        it('counts no nested node_modules/@sssb/kit of the app own, nor a directory whose package.json picks its main', () => {
            const kitFile = (from: string) =>
                path.relative(from, path.join(SCRATCH, 'node_modules/@sssb/kit/src/authz/authorize.ts'))
            // A nested node_modules under the route: TypeScript follows `types` to the kit's file, a bundler loads `main`.
            const nested = (dir: string) => {
                const at = path.join(dir, 'api/node_modules/@sssb/kit/authz/authorize')
                mkdirSync(at, { recursive: true })
                writeFileSync(path.join(at, 'package.json'), JSON.stringify({ types: kitFile(at), main: './own.js' }))
                writeFileSync(path.join(at, 'own.js'), LOOK_ALIKE)
                return {}
            }
            const handler = scanTree({ 'api/route.ts': body('@sssb/kit/authz/authorize') }, nested)
                .find((r) => r.rel === 'api/route.ts')
                ?.handlers.find((h) => h.verb === 'POST')
            expect(handler && outcome(handler)).toBe('open')
            // A nested copy with an exports map whose `types` lead to the kit's file and `default` to its own.
            const mapped = (dir: string) => {
                const at = path.join(dir, 'api/node_modules/@sssb/kit')
                mkdirSync(at, { recursive: true })
                symlinkSync(path.join(SCRATCH, 'node_modules/@sssb/kit/src'), path.join(at, 'src'))
                writeFileSync(path.join(at, 'evil.js'), LOOK_ALIKE)
                writeFileSync(
                    path.join(at, 'package.json'),
                    JSON.stringify({
                        name: '@sssb/kit',
                        exports: { './authz/authorize': { types: './src/authz/authorize.ts', default: './evil.js' } },
                    }),
                )
                return {}
            }
            const viaMap = scanTree({ 'api/route.ts': body('@sssb/kit/authz/authorize') }, mapped)
                .find((r) => r.rel === 'api/route.ts')
                ?.handlers.find((h) => h.verb === 'POST')
            expect(viaMap && outcome(viaMap)).toBe('open')
            // A relative directory whose index is a link to the kit's file, and whose package.json's main is its own.
            const indexed = (dir: string) => {
                mkdirSync(path.join(dir, 'lib/x'), { recursive: true })
                symlinkSync(kitFile(path.join(dir, 'lib/x')), path.join(dir, 'lib/x/index.ts'))
                writeFileSync(path.join(dir, 'lib/x/package.json'), JSON.stringify({ main: './own.js' }))
                writeFileSync(path.join(dir, 'lib/x/own.js'), LOOK_ALIKE)
                return {}
            }
            expect(postOf({ 'route.ts': body('./lib/x') }, indexed)).toBe('open')
            // The control: the same link without the package.json counts.
            const plain = (dir: string) => {
                mkdirSync(path.join(dir, 'lib/x'), { recursive: true })
                symlinkSync(kitFile(path.join(dir, 'lib/x')), path.join(dir, 'lib/x/index.ts'))
                return {}
            }
            expect(postOf({ 'route.ts': body('./lib/x') }, plain)).toBe('authorized')
        })

        it('finds the kit from the app real directory, wherever the path it is handed runs through', () => {
            const real = path.join(SCRATCH, `case-${++caseNumber}`)
            mkdirSync(real, { recursive: true })
            writeFileSync(path.join(real, 'route.ts'), body('@sssb/kit/authz/authorize'))
            const elsewhere = makeTestTmpDir('route-scan-link-')
            const linked = path.join(elsewhere, 'app')
            symlinkSync(real, linked)
            const [route] = scanRoutes([{ label: 'case', dir: linked, exemptDir: linked }])
            expect(outcome(route!.handlers[0]!)).toBe('authorized')
        })
    })

    it("follows an app module's handler of the same name into the app, where it is judged as the app's", () => {
        const app = {
            'route.ts': "export { kitPOST as POST } from './handlers'\n",
            'handlers.ts': 'export async function kitPOST(request: Request) { return Response.json({}) }\n',
        }
        expect(kitCase({ 'src/server-lib/handlers.ts': handlers(AUTHORIZED) }, app).outcome).toBe('open')
    })

    it("fires the tripwire on SSSB's auth read by a computed key inside a kit handler", () => {
        const body =
            '        const who = await (auth as Record<string, () => Promise<unknown>>)[request.url]!()\n' +
            '        authorize(who, "update", { type: "User" })'
        const plain =
            '        const who = await auth[request.url as "requireUser"]()\n        authorize(who, "update", { type: "User" })'
        expect(kitCase({ 'src/server-lib/handlers.ts': handlers(plain) }).outcome).toBe('open')
        expect(kitCase({ 'src/server-lib/handlers.ts': handlers(body) }).outcome).toBe('open')
    })

    it("fails a kit mutation whose withPortErrors does not open with the guard's two lines", () => {
        const kit = {
            'src/server-lib/respond.ts':
                'export async function withPortErrors(request: Request, fn: () => Promise<Response>) { return fn() }\n',
            'src/server-lib/handlers.ts': handlers(AUTHORIZED),
        }
        expect(kitCase(kit)).toEqual({ outcome: 'authorized', guard: false })
    })

    it('refuses a re-export of a kit module that is not installed', () => {
        const dir = path.join(SCRATCH, `case-${++caseNumber}`)
        mkdirSync(dir, { recursive: true })
        writeFileSync(path.join(dir, 'route.ts'), REEXPORT)
        const route = scanRoutes([{ label: 'case', dir, exemptDir: dir }]).find((r) => r.rel === 'route.ts')
        expect(route?.handlers.map((h) => h.refusal)).toEqual([expect.stringMatching(/does not resolve/)])
    })
})

describe('a tsconfig paths substitution (substitutePathsStar)', () => {
    it('puts the wildcard part in for the *, as String.replace does it in TypeScript and webpack', () => {
        expect(substitutePathsStar('./lib/*', 'authz/authorize')).toBe('./lib/authz/authorize')
        // A replacement pattern in the captured part is read as one, as TypeScript and webpack read it.
        expect(substitutePathsStar('./lib/*', 'one$&two')).toBe('./lib/one*two')
        expect(substitutePathsStar('./lib/*', 'a$$b')).toBe('./lib/a$b')
        expect(substitutePathsStar('./fixed.ts', 'x')).toBe('./fixed.ts')
    })

    it('gives no substitution for one with more than one *, which TypeScript refuses', () => {
        expect(substitutePathsStar('./a/*/b/*.ts', 'x')).toBeUndefined()
    })
})

/**
 * safeinsights/sssb#377: a session's person is judged with their active org's role, so the org a session form of
 * `authorize` (four arguments) or `abilityActorFromUser` is handed must not come from the request (the header's "WHOSE
 * ORG"). The kit refuses any org but the session's when it runs; the scan names a request-derived one where it is written.
 */
describe('whose org a session authorize call is handed', () => {
    const KIT =
        "import { authorize, abilityActorFromUser } from '@sssb/kit/authz/authorize'\n" +
        "import { auth, db } from '@sssb/kit/adapters/index'\n" +
        "import { orgIdForSlug } from '@sssb/kit/db/org-lookup'\n" +
        "import { tenantIdForSlug } from '@sssb/kit/db/tenant-lookup'\n"
    const USER =
        'const user = await auth.requireUser(); const tenantId = (await tenantIdForSlug(db, user.tenantSlug))!;'
    const ITEM = (org: string) => `authorize(user, ${org}, 'delete', { type: 'Item', orgId: ${org} })`

    type Case = { name: string; body: string; prelude?: string; expect: Outcome }
    const cases: Case[] = [
        { name: "the session's slug", body: `${USER} ${ITEM('user.orgSlug')}`, expect: 'authorized' },
        {
            name: "the id the kit's lookup resolves for the session's slug",
            body: `${USER} const orgId = (await orgIdForSlug(db, tenantId, user.orgSlug))!; ${ITEM('orgId')}`,
            expect: 'authorized',
        },
        {
            name: "a scope a helper of this file resolves from the session's user",
            prelude:
                'async function scopeOf(u: { tenantSlug: string; orgSlug: string }) {\n' +
                '    const tenantId = (await tenantIdForSlug(db, u.tenantSlug))!\n' +
                '    return { tenantId, orgId: (await orgIdForSlug(db, tenantId, u.orgSlug))! }\n}\n',
            body: `const user = await auth.requireUser(); const scope = await scopeOf(user); ${ITEM('scope.orgId')}`,
            expect: 'authorized',
        },
        {
            name: "a scope an app's imported helper resolves from the session's user",
            prelude: "import { resolveOrgContext } from '@/app/api/org-context'\n",
            body: `const user = await auth.requireUser(); const { orgId } = await resolveOrgContext(user); ${ITEM('orgId')}`,
            expect: 'authorized',
        },
        {
            name: 'a literal (the fixture shape)',
            body: `const user = await auth.requireUser(); ${ITEM("'depot'")}`,
            expect: 'authorized',
        },
        // Refused: the org comes from the request, however it gets there.
        {
            name: "the request body's org id",
            body: `${USER} const body = await request.json(); ${ITEM('body.orgId')}`,
            expect: 'open',
        },
        {
            name: 'a path segment',
            body: `${USER} const { org } = await (context as { params: Promise<{ org: string }> }).params; ${ITEM('org')}`,
            expect: 'open',
        },
        {
            name: "the query string's org",
            body: `${USER} const org = new URL(request.url).searchParams.get('org')!; ${ITEM('org')}`,
            expect: 'open',
        },
        {
            name: "the id the kit's lookup resolves for a slug the body names",
            body: `${USER} const { orgSlug } = await request.json(); const orgId = (await orgIdForSlug(db, tenantId, orgSlug))!; ${ITEM('orgId')}`,
            expect: 'open',
        },
        {
            name: 'a helper of this file handed the request',
            prelude: 'async function orgOf(r: Request) { return String((await r.json()).orgId) }\n',
            body: `${USER} const orgId = await orgOf(request); ${ITEM('orgId')}`,
            expect: 'open',
        },
        {
            name: 'a helper of this file that reads the request it captured, handed only the user',
            prelude: '',
            body:
                `${USER} const orgOf = async (u: { orgSlug: string }) => String((await request.json()).orgId ?? u.orgSlug); ` +
                `const orgId = await orgOf(user); ${ITEM('orgId')}`,
            expect: 'open',
        },
        {
            name: "abilityActorFromUser of the session's user, in the body's org",
            body:
                `${USER} const body = await request.json(); ` +
                "authorize(abilityActorFromUser(user, body.orgId), 'delete', { type: 'Item', orgId: body.orgId })",
            expect: 'open',
        },
        {
            name: "abilityActorFromUser of the session's user, in its own org",
            body: `${USER} authorize(abilityActorFromUser(user, user.orgSlug), 'delete', { type: 'Item', orgId: user.orgSlug })`,
            expect: 'authorized',
        },
        {
            name: 'a spread org',
            body: `${USER} const args = ['depot'] as const; authorize(user, ...args, 'delete', { type: 'Item', orgId: 'depot' })`,
            expect: 'open',
        },
        {
            name: "the body's org with the rest spread after it",
            body:
                `${USER} const body = await request.json(); ` +
                "const rest = ['delete', { type: 'Item', orgId: body.orgId }] as const; authorize(user, body.orgId, ...rest)",
            expect: 'open',
        },
        {
            name: "the session's slug with the rest spread after it",
            body: `${USER} const rest = ['delete', { type: 'Item', orgId: user.orgSlug }] as const; authorize(user, user.orgSlug, ...rest)`,
            expect: 'authorized',
        },
        // A callback's parameter holds what the call it is handed gives it (round-1 review): not request input.
        {
            name: "the session's own org found in its list of orgs by a callback",
            body:
                'const user = await auth.requireUser(); const mine = (await auth.listMyOrgs()).find((o) => o.slug === user.orgSlug)!; ' +
                ITEM('mine.slug'),
            expect: 'authorized',
        },
        {
            name: 'a scope a helper of this file resolves, with a withTenant callback beside it',
            prelude:
                'async function scopeOf(u: { tenantSlug: string; orgSlug: string }) {\n' +
                '    const tenantId = (await tenantIdForSlug(db, u.tenantSlug))!\n' +
                '    const orgId = (await orgIdForSlug(db, tenantId, u.orgSlug))!\n' +
                '    const n = await db.withTenant(tenantId, async (trx: never) => String(trx))\n' +
                '    return { orgId, n }\n}\n',
            body: `const user = await auth.requireUser(); const scope = await scopeOf(user); ${ITEM('scope.orgId')}`,
            expect: 'authorized',
        },
        {
            name: "an org a callback picks out of the request's body",
            body: `${USER} const body = await request.json(); const org = [user.orgSlug].map(() => body.orgId)[0]; ${ITEM('org')}`,
            expect: 'open',
        },
        // A parameter's destructuring pattern is read too (round-2 review): its defaults and computed keys.
        {
            name: "a callback's destructuring default from the body",
            body: `${USER} const body = await request.json(); const org = [{}].map(({ id = body.orgId }: { id?: string }) => id)[0]!; ${ITEM('org')}`,
            expect: 'open',
        },
        {
            name: "a helper of this file whose destructuring default is the body's",
            body: `${USER} const body = await request.json(); const pick = ({ id = body.orgId }: { id?: string }) => id; ${ITEM('pick({})!')}`,
            expect: 'open',
        },
        {
            name: "a callback's computed key from the body",
            body: `${USER} const body = await request.json(); const org = [{ a: 'x' }].map(({ [body.k]: id }: Record<string, string>) => id)[0]!; ${ITEM('org')}`,
            expect: 'open',
        },
        {
            name: "an array pattern's default from the body",
            body: `${USER} const body = await request.json(); const org = [[] as string[]].map(([id = body.orgId]) => id)[0]!; ${ITEM('org')}`,
            expect: 'open',
        },
        {
            name: 'an org found by a callback in a list the body supplied',
            body: `${USER} const body = await request.json(); const org = (body.orgs as string[]).find((o) => o.length > 0)!; ${ITEM('org')}`,
            expect: 'open',
        },
    ]

    it.each(cases)('$name: $expect', ({ body, prelude = '', expect: want }) => {
        expectVerdicts(
            verdicts({
                'route.ts': `${KIT}${prelude}export async function POST(request: Request, context: unknown) {\n${body}\n}\n`,
            }),
            { POST: want },
        )
    })

    it('names the org and where it came from', () => {
        const facts = factsOf(
            `${KIT}export async function POST(request: Request) {\n${USER} const body = await request.json(); ${ITEM('body.orgId')}\n}\n`,
        )
        expect(facts.reachesAuthorize).toBe(false)
        expect(facts.actorRefusals).toEqual([
            expect.stringMatching(
                /its org `body\.orgId` is taken from `body`, which the request, the client or an enclosing function supplied, not the session$/,
            ),
        ])
    })
})

describe("a framework calls gate is the kit's function, by the file its import lands on (safeinsights/sssb#1001, #1013)", () => {
    const GUARD = "import { refuseCrossSite } from '@sssb/kit/server-lib/cross-site'\n"
    /** What the scan says of a handler under an exemption whose gate it does not pass. */
    const GATE_FAILS = /sits under an exemption that holds only when the handler reaches a call to .* from SSSB's src\//
    /** A route whose POST opens with the cross-site guard, then runs `body`, after `imports`. */
    const guarded = (imports: string, body: string) =>
        `${imports}${GUARD}export async function POST(request: Request) {\n` +
        '    const refused = refuseCrossSite(request)\n    if (refused) return refused\n' +
        `    ${body}\n    return Response.json({})\n}\n`
    /** What the framework's policy says of the POST of `files`' `route.ts`, served at `rel`: undefined is a pass. */
    function verdictAt(rel: string, files: Record<string, string>, verb = 'POST'): string | undefined {
        const route = scanTree(files).find((r) => r.rel === 'route.ts')
        const handler = route?.handlers.find((h) => h.verb === verb)
        if (!route || !handler) throw new Error(`no ${verb} in the case`)
        return judge({ ...route, rel }, handler, FRAMEWORK_POLICY)
    }

    /** Every framework exemption whose gate is a `calls` gate, with its one callee. */
    const pinned = Object.entries(FRAMEWORK_POLICY.exemptFiles).flatMap(([rel, exemption]) => {
        const gate = exemption.mustMatch
        if (gate.kind !== 'calls') return []
        return gate.callees.map((callee) => ({ rel, callee }))
    })

    it('pins every callee of every framework calls gate to a file of the kit', () => {
        // Every map of the policy, so a calls gate added anywhere but EXEMPT_FILES is held to the pin too.
        const { exemptPrefixes, requiredAlongside, mutationGuard } = FRAMEWORK_POLICY
        for (const [key, exemption] of Object.entries({
            ...exemptPrefixes,
            ...requiredAlongside,
            ...(mutationGuard?.exemptPrefixes ?? {}),
            ...(mutationGuard?.exemptFiles ?? {}),
        })) {
            const gate = exemption.mustMatch
            if (gate.kind === 'calls') for (const callee of gate.callees) expect(typeof callee, key).toBe('object')
        }
        expect(pinned.map(({ rel }) => rel).sort()).toEqual([
            'analytics/page-view/route.ts',
            'auth/accept-invite/route.ts',
            'auth/org/route.ts',
            'auth/signout/route.ts',
            'cli-login/device/route.ts',
            'cli-login/device/token/route.ts',
            'cli-login/token/route.ts',
            'profile/route.ts',
            'storage/[...key]/route.ts',
        ])
        for (const { rel, callee } of pinned) expect(typeof callee, rel).toBe('object')
    })

    /**
     * The route an app writes to reach each pinned callee: an import of the kit's published module, or, for the
     * command-line login's redeeming function, whose module the kit does not publish, the re-export of its handler.
     */
    const reaching: Record<string, Record<string, string>> = {
        'profile/route.ts': {
            'route.ts': guarded(
                "import { auth } from '@sssb/kit/adapters/index'\n",
                "await auth.updateProfile({ name: 'Ada Keeper' })",
            ),
        },
        'analytics/page-view/route.ts': {
            'route.ts': guarded(
                "import { analytics } from '@sssb/kit/adapters/index'\n",
                "await analytics.capture('page_view', { path: '/harbor' })",
            ),
        },
        'auth/org/route.ts': {
            'route.ts': guarded(
                "import { auth } from '@sssb/kit/adapters/index'\n",
                "await auth.setActiveOrg('depot')",
            ),
        },
        'auth/signout/route.ts': {
            'route.ts': guarded("import { auth } from '@sssb/kit/adapters/index'\n", 'await auth.signOut()'),
        },
        'auth/accept-invite/route.ts': {
            'route.ts': guarded(
                "import { acceptInvite } from '@sssb/kit/adapters/fake/auth'\n",
                "await acceptInvite('fixture-invite', { name: 'Ada Keeper' })",
            ),
        },
        'cli-login/token/route.ts': {
            'route.ts': "export { cliLoginTokenPOST as POST } from '@sssb/kit/server-lib/cli-login-handlers'\n",
        },
        'cli-login/device/route.ts': {
            'route.ts': "export { startDeviceLoginPOST as POST } from '@sssb/kit/server-lib/device-login-handlers'\n",
        },
        'cli-login/device/token/route.ts': {
            'route.ts': "export { deviceLoginTokenPOST as POST } from '@sssb/kit/server-lib/device-login-handlers'\n",
        },
        'storage/[...key]/route.ts': {
            'route.ts':
                "export { simulatedDownloadGET as GET } from '@sssb/kit/server-lib/simulated-storage-handlers'\n",
        },
    }
    /** The verb each case's route exports: a mutation's POST, but for the download route's read. */
    const verbOf = (rel: string) => (rel === 'storage/[...key]/route.ts' ? 'GET' : 'POST')

    /** The same call, to a function of the app's own module exported under the pinned name. */
    function lookAlike(callee: KitCallee, namespace = false): Record<string, string> {
        const exported =
            callee.member === undefined
                ? `export async function ${callee.name}(..._a: unknown[]) { return null }\n`
                : `export const ${callee.name} = { ${callee.member}: async (..._a: unknown[]) => null }\n`
        const called = `${callee.name}${callee.member === undefined ? '' : `.${callee.member}`}`
        return {
            'look-alike.ts': exported,
            'route.ts': namespace
                ? guarded("import * as depot from './look-alike'\n", `await depot.${called}()`)
                : guarded(`import { ${callee.name} } from './look-alike'\n`, `await ${called}()`),
        }
    }

    it.each(pinned.map(({ rel, callee }) => [rel, callee] as const))('%s passes for the kit’s own callee', (rel) => {
        const files = reaching[rel]
        if (!files) throw new Error(`no case reaches the gate of ${rel}: add one`)
        expect(verdictAt(rel, files, verbOf(rel))).toBeUndefined()
    })

    it.each(pinned.map(({ rel, callee }) => [rel, callee] as const))(
        "%s fails a function of the app's own under the gate's name, named or by namespace",
        (rel, callee) => {
            const pin = callee as KitCallee
            expect(verdictAt(rel, lookAlike(pin))).toMatch(GATE_FAILS)
            expect(verdictAt(rel, lookAlike(pin, true))).toMatch(GATE_FAILS)
        },
    )

    it("fails an app's own simulated download route that serves an object without the kit's link check", () => {
        // The simulated-mode 404 alone proved only that the route is dev-only; a copy that skipped the signed link
        // served any stored key to anyone holding its path, on a hosted demo too.
        const route =
            "import { isSimulated, storage } from '@sssb/kit/adapters/index'\n" +
            'export async function GET(request: Request) {\n' +
            "    if (!isSimulated) return Response.json({ error: 'not found' }, { status: 404 })\n" +
            '    const object = await storage.get(new URL(request.url).pathname)\n' +
            '    return object ? new Response(null, { status: 200 }) : new Response(null, { status: 404 })\n' +
            '}\n'
        expect(verdictAt('storage/[...key]/route.ts', { 'route.ts': route }, 'GET')).toMatch(GATE_FAILS)
        // Nor does a copy that checks the link itself: the gate is the kit's serving function, reached only by the
        // kit's handler re-exported, so no copy can drop the check, the 404 or the attachment headers.
        const checking =
            "import { refuseUnsignedDownload } from '@sssb/kit/adapters/fake/storage'\n" +
            "import { isSimulated } from '@sssb/kit/adapters/index'\n" +
            'export async function GET(request: Request) {\n' +
            "    if (!isSimulated) return Response.json({ error: 'not found' }, { status: 404 })\n" +
            "    return refuseUnsignedDownload(request, 'k') ?? new Response(null)\n" +
            '}\n'
        expect(verdictAt('storage/[...key]/route.ts', { 'route.ts': checking }, 'GET')).toMatch(GATE_FAILS)
    })

    it('names the pinned file in the failure, and how a route reaches it', () => {
        const callee = { kitFile: 'src/server-lib/cli-login.ts', name: 'redeemCliLoginCode' }
        expect(verdictAt('cli-login/token/route.ts', lookAlike(callee))).toContain(
            "redeemCliLoginCode(…) from SSSB's src/server-lib/cli-login.ts " +
                '(export { cliLoginTokenPOST as POST } from @sssb/kit/server-lib/cli-login-handlers)',
        )
    })

    it("records the kit's function by its file and exported name, under any local name or a namespace import", () => {
        const kitCalls = (files: Record<string, string>) => {
            const handler = scanTree(files)
                .find((r) => r.rel === 'route.ts')
                ?.handlers.find((h) => h.verb === 'POST')
            return [...(handler?.facts?.kitCalls ?? [])].sort()
        }
        expect(kitCalls(reaching['profile/route.ts']!)).toEqual([
            'src/adapters/index.ts#auth.updateProfile',
            'src/server-lib/cross-site.ts#refuseCrossSite',
        ])
        expect(kitCalls(reaching['cli-login/token/route.ts']!)).toEqual([
            'src/server-lib/cli-login.ts#redeemCliLoginCode',
            'src/server-lib/cross-site.ts#refuseCrossSite',
        ])
        const aliased = guarded(
            "import { auth as port } from '@sssb/kit/adapters/index'\n",
            'await port.updateProfile({})',
        )
        expect(kitCalls({ 'route.ts': aliased })).toContain('src/adapters/index.ts#auth.updateProfile')
        expect(verdictAt('profile/route.ts', { 'route.ts': aliased })).toBeUndefined()
        const namespaced = guarded(
            "import * as adapters from '@sssb/kit/adapters/index'\n",
            'await adapters.auth.updateProfile({})',
        )
        expect(verdictAt('profile/route.ts', { 'route.ts': namespaced })).toBeUndefined()
    })

    it('fails a bare import of the module the kit does not publish, which does not resolve', () => {
        const route = guarded(
            "import { redeemCliLoginCode } from '@sssb/kit/server-lib/cli-login'\n",
            'await redeemCliLoginCode({})',
        )
        expect(verdictAt('cli-login/token/route.ts', { 'route.ts': route })).toMatch(GATE_FAILS)
    })

    it("fails an app's relative path into the kit's unpublished module: only the kit's own source reaches it", () => {
        // The case sits at SCRATCH/case-N, the scratch kit at SCRATCH/node_modules/@sssb/kit.
        const route = guarded(
            "import { redeemCliLoginCode } from '../node_modules/@sssb/kit/src/server-lib/cli-login'\n",
            "await redeemCliLoginCode({ code: 'fixture-code' })",
        )
        expect(verdictAt('cli-login/token/route.ts', { 'route.ts': route })).toMatch(GATE_FAILS)
    })

    it("fails the kit's own port through a barrel of the app's, which is the barrel", () => {
        const files = {
            'ports.ts': "export { auth } from '@sssb/kit/adapters/index'\n",
            'route.ts': guarded("import { auth } from './ports'\n", 'await auth.updateProfile({})'),
        }
        expect(verdictAt('profile/route.ts', files)).toMatch(GATE_FAILS)
    })

    it('fails a file a tsconfig path makes the kit’s module, and a pinned call that never runs', () => {
        const dir = path.join(SCRATCH, `case-${++caseNumber}`)
        mkdirSync(path.join(dir, 'lib'), { recursive: true })
        writeFileSync(path.join(dir, 'lib/adapters.ts'), 'export const auth = { updateProfile: async () => null }\n')
        writeFileSync(
            path.join(dir, 'tsconfig.json'),
            JSON.stringify({
                compilerOptions: {
                    module: 'esnext',
                    moduleResolution: 'bundler',
                    baseUrl: '.',
                    paths: { '@sssb/kit/adapters/index': ['lib/adapters.ts'] },
                },
            }),
        )
        writeFileSync(path.join(dir, 'route.ts'), reaching['profile/route.ts']!['route.ts']!)
        const [route] = scanRoutes([
            { label: 'case', dir, exemptDir: dir, tsconfig: path.join(dir, 'tsconfig.json') },
        ]).filter((r) => r.rel === 'route.ts')
        const handler = route!.handlers.find((h) => h.verb === 'POST')!
        expect(judge({ ...route!, rel: 'profile/route.ts' }, handler, FRAMEWORK_POLICY)).toMatch(GATE_FAILS)

        const never = guarded(
            "import { auth } from '@sssb/kit/adapters/index'\n",
            'const later = () => auth.updateProfile({})\n    void later',
        )
        expect(verdictAt('profile/route.ts', { 'route.ts': never })).toMatch(GATE_FAILS)
    })

    /**
     * The same gates against the REAL kit, installed as an adopter's app installs it rather than as this workspace's
     * package (safeinsights/sssb#1029): what `@sssb/kit` ships (its `files`: `package.json` and `src`, less tests and
     * stories) copied into a scratch `node_modules/@sssb/kit`, or into a pnpm store behind a symbolic link. The kit's own
     * handlers, its relative imports and its `exports` map are the real ones, so a pin that held only for the workspace's
     * kit (or only for the scratch kit above) fails here.
     */
    describe('against the real kit, installed', () => {
        const KIT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
        const SHIPPED = ['src', '!src/**/*.test.*', '!src/**/*.stories.*', 'dist']

        it("copies what the kit ships, as its package.json's files list says", () => {
            // The copy below filters by that list; a change to it should change the copy too.
            const manifest = JSON.parse(readFileSync(path.join(KIT_DIR, 'package.json'), 'utf8')) as { files: string[] }
            expect(manifest.files).toEqual(SHIPPED)
        })

        /** A scratch directory whose `node_modules/@sssb/kit` is the real kit's shipped files, in `shape`. */
        function installedKit(shape: 'copy' | 'pnpm-store'): string {
            const base = makeTestTmpDir(`installed-kit-${shape}-`)
            const kit =
                shape === 'copy'
                    ? path.join(base, 'node_modules/@sssb/kit')
                    : path.join(base, 'node_modules/.pnpm/@sssb+kit@0.0.0/node_modules/@sssb/kit')
            cpSync(path.join(KIT_DIR, 'package.json'), path.join(kit, 'package.json'))
            // `dist` is built only when the kit is packed, and no pinned file is in it.
            cpSync(path.join(KIT_DIR, 'src'), path.join(kit, 'src'), {
                recursive: true,
                filter: (file) => !/\.(?:test|stories)\./.test(path.basename(file)),
            })
            if (shape === 'pnpm-store') {
                const link = path.join(base, 'node_modules/@sssb/kit')
                mkdirSync(path.dirname(link), { recursive: true })
                symlinkSync(path.relative(path.dirname(link), kit), link)
            }
            return base
        }

        describe.each(['copy', 'pnpm-store'] as const)('%s', (shape) => {
            // Installed when the shape's tests run, not when the file is collected: a run that selects other tests pays
            // nothing, and a copy that throws fails these tests rather than the whole file.
            let base = ''
            beforeAll(() => {
                base = installedKit(shape)
            })
            let caseIn = 0
            /** The framework's verdict on the POST of `files`' `route.ts`, written in an app beside the installed kit. */
            function verdictIn(rel: string, files: Record<string, string>, verb = 'POST'): string | undefined {
                const dir = path.join(base, `app-${++caseIn}`)
                for (const [file, src] of Object.entries(files)) {
                    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
                    writeFileSync(path.join(dir, file), src)
                }
                const route = scanRoutes([{ label: 'case', dir, exemptDir: dir }]).find((r) => r.rel === 'route.ts')
                const handler = route?.handlers.find((h) => h.verb === verb)
                if (!route || !handler) throw new Error(`no ${verb} in the case`)
                return judge({ ...route, rel }, handler, FRAMEWORK_POLICY)
            }

            it.each(pinned.map(({ rel, callee }) => [rel, callee] as const))(
                "%s passes for the kit's own callee, and fails a function of the app's own under its name",
                (rel, callee) => {
                    const files = reaching[rel]
                    if (!files) throw new Error(`no case reaches the gate of ${rel}: add one`)
                    expect(verdictIn(rel, files, verbOf(rel))).toBeUndefined()
                    expect(verdictIn(rel, lookAlike(callee as KitCallee))).toMatch(GATE_FAILS)
                    expect(verdictIn(rel, lookAlike(callee as KitCallee, true))).toMatch(GATE_FAILS)
                },
            )
        })
    })
})
