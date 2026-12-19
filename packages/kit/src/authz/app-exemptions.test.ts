import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'
import { installScratchKit } from '../../test-fixture/scratch-kit'
import { APP_EXEMPTIONS_FILE, appExemptionsFrom, scanApp } from './app-exemptions'

/**
 * The per-app authorization scan the conformance suite's `authz-mutations` check runs, and the app-owned exemptions
 * it reads from `<app>/authz-exemptions.mjs` — on scratch apps, so every way an exemptions file can be wrong is seen
 * to fail. The framework's own policy and its staleness against the fixture are authorized-mutations.test.ts's.
 */

const AUTHORIZE = "import { authorize } from '@sssb/kit/authz/authorize'\ndeclare const user: never\n"
/**
 * The cross-site guard every mutation reaches (`@sssb/kit/authz/route-policy`, `MUTATION_GUARD`), in its direct form, so
 * that the cases below judge authorization: a mutation without it fails on the guard before its authorization is read.
 */
const GUARD = "import { refuseCrossSite } from '@sssb/kit/server-lib/cross-site'\n"
const GUARDED = 'const refused = refuseCrossSite(request); if (refused) return refused;'
const AUTHORIZED_POST = `${AUTHORIZE}${GUARD}export async function POST(request: Request) { ${GUARDED} authorize(user, 'depot', 'create', { type: 'Docket', orgId: 'depot' }); return Response.json({}) }\n`
const PINGING_POST = `import { partner } from '../../../../partner'\n${GUARD}export async function POST(request: Request) { ${GUARDED} await partner.ping(); return Response.json({}) }\n`
const OPEN_POST = `${GUARD}export async function POST(request: Request) { ${GUARDED} return Response.json({ open: true }) }\n`

/** A scratch app's directory, `acme`, beside a stand-in kit it resolves `@sssb/kit` to (`installScratchKit`). */
function scratchAppDir(): string {
    const scratch = makeTestTmpDir('authz-app-')
    installScratchKit(scratch)
    return path.join(scratch, 'acme')
}

/** A scratch app: route files by path under `src/app`, and an optional exemptions module source. */
function app(routes: Record<string, string>, exemptions?: string): string {
    const dir = scratchAppDir()
    for (const [rel, src] of Object.entries(routes)) {
        mkdirSync(path.dirname(path.join(dir, 'src/app', rel)), { recursive: true })
        writeFileSync(path.join(dir, 'src/app', rel), src)
    }
    if (exemptions !== undefined) writeFileSync(path.join(dir, APP_EXEMPTIONS_FILE), exemptions)
    return dir
}

/** A scratch app's seed, written at `src/seed.ts` (`SEED_FILE`, by path under src/app): what a page's entry pins. */
const SEED_MODULE =
    "export const tenants = [{ slug: 'x' }]\nexport function findTenant(slug: string) { return tenants.find((t) => t.slug === slug) }\n"
const SEED_FILE = { '../seed.ts': SEED_MODULE }

const PING_EXEMPTION =
    "{ reason: 'a liveness ping to the partner, no product resource', mustMatch: { kind: 'calls', callees: ['partner.ping'] } }"

describe('scanApp', () => {
    it('walks the whole src/app, and passes an authorized handler with no exemptions file', async () => {
        const scan = await scanApp(app({ 'api/dockets/route.ts': AUTHORIZED_POST, 'page/route.ts': 'export {}' }))
        expect(scan.routes.map((route) => route.rel)).toEqual(['dockets/route.ts', '../page/route.ts'])
        expect(scan.failures).toEqual([])
        expect(scan.exemptionProblems).toEqual([])
    })

    it('fails every unauthorized handler, inside api/ and out, one line each', async () => {
        const scan = await scanApp(app({ 'api/open/route.ts': OPEN_POST, '[locale]/danger/route.ts': OPEN_POST }))
        expect(scan.failures).toHaveLength(2)
        expect(scan.failures[0]).toMatch(/^acme: \.\.\/\[locale\]\/danger\/route\.ts POST exports a mutating handler/)
        expect(scan.failures[1]).toMatch(/^acme: open\/route\.ts POST exports a mutating handler/)
    })

    it('fails an api/assistant/route.ts that reads the org through the model without authorize (#362)', async () => {
        const scan = await scanApp(
            app({
                'api/assistant/route.ts':
                    GUARD +
                    "import { auth, db, llm } from '@sssb/kit/adapters/index'\nimport { listDockets } from '@/domain/dockets'\n" +
                    'export async function POST(request: Request) {\n' +
                    `    ${GUARDED}\n` +
                    '    const user = await auth.requireUser()\n' +
                    '    const dockets = await listDockets(db, user.orgSlug)\n' +
                    "    const { text } = await llm.complete({ purpose: 'ask', messages: [{ role: 'user', content: JSON.stringify(dockets) }] })\n" +
                    '    return Response.json({ text })\n' +
                    '}\n',
            }),
        )
        expect(scan.failures).toEqual([
            expect.stringMatching(/^acme: assistant\/route\.ts POST exports a mutating handler that does not reach/),
        ])
    })

    it("fails a route and a page that judge the session's person in an org the request names (safeinsights/sssb#377)", async () => {
        const scan = await scanApp(
            app({
                'api/dockets/route.ts':
                    `${AUTHORIZE}${GUARD}export async function POST(request: Request) { ${GUARDED} ` +
                    'const { orgId } = await request.json(); ' +
                    "authorize(user, orgId, 'create', { type: 'Docket', orgId }); return Response.json({}) }\n",
                '[locale]/dockets/page.tsx':
                    `${AUTHORIZE}export default async function Page({ searchParams }: { searchParams: Promise<{ org: string }> }) {\n` +
                    "    const { org } = await searchParams\n    authorize(user, org, 'read', { type: 'Docket', orgId: org })\n    return null\n}\n",
            }),
        )
        expect(scan.failures).toEqual([
            expect.stringMatching(/^acme: dockets\/route\.ts POST .*its org `orgId` is taken from `orgId`.*sssb#377/s),
            expect.stringMatching(
                /^acme: \.\.\/\[locale\]\/dockets\/page\.tsx default .*its org `org` is taken from `org`/s,
            ),
        ])
        // The same two, in the session's own org, pass.
        const own = await scanApp(
            app({
                'api/dockets/route.ts':
                    `${AUTHORIZE}${GUARD}export async function POST(request: Request) { ${GUARDED} ` +
                    "await request.json(); authorize(user, 'depot', 'create', { type: 'Docket', orgId: 'depot' }); return Response.json({}) }\n",
            }),
        )
        expect(own.failures).toEqual([])
    })

    it('fails an app whose own file a tsconfig path makes @sssb/kit/authz/authorize (safeinsights/sssb#478)', async () => {
        const dir = app({ 'api/dockets/route.ts': AUTHORIZED_POST })
        expect((await scanApp(dir)).failures).toEqual([])
        mkdirSync(path.join(dir, 'lib'), { recursive: true })
        writeFileSync(path.join(dir, 'lib/authorize.ts'), 'export function authorize(..._a: unknown[]) {}\n')
        writeFileSync(
            path.join(dir, 'tsconfig.json'),
            JSON.stringify({
                compilerOptions: {
                    module: 'esnext',
                    moduleResolution: 'bundler',
                    paths: { '@sssb/kit/authz/authorize': ['./lib/authorize.ts'] },
                },
            }),
        )
        expect((await scanApp(dir)).failures).toEqual([
            expect.stringMatching(
                /^acme: the app's tsconfig\.json sends @sssb\/kit\/authz\/authorize to .*lib\/authorize\.ts/,
            ),
            expect.stringMatching(/^acme: dockets\/route\.ts POST exports a mutating handler that does not reach/),
        ])
    })

    it('says once why nothing counts where the app does not resolve @sssb/kit', async () => {
        const dir = path.join(makeTestTmpDir('authz-app-'), 'acme')
        mkdirSync(path.join(dir, 'src/app/api/dockets'), { recursive: true })
        writeFileSync(path.join(dir, 'src/app/api/dockets/route.ts'), AUTHORIZED_POST)
        expect((await scanApp(dir)).failures).toEqual([
            expect.stringMatching(/^acme: @sssb\/kit\/authz\/authorize does not resolve from the app's directory/),
            expect.stringMatching(/^acme: dockets\/route\.ts POST exports a mutating handler that does not reach/),
        ])
    })

    it('finds nothing in an app without src/app (the check fails that by its walk guard)', async () => {
        const scan = await scanApp(scratchAppDir())
        expect(scan.routes).toEqual([])
    })
})

describe("an app's own exemptions", () => {
    it('apply a valid entry: the gated handler passes, and the same path without the gate does not', async () => {
        const exemptions = `export default { files: { 'partner/ping/route.ts': ${PING_EXEMPTION} } }\n`
        const gated = await scanApp(app({ 'api/partner/ping/route.ts': PINGING_POST }, exemptions))
        expect(gated.failures).toEqual([])
        expect(gated.exemptionProblems).toEqual([])
        const open = await scanApp(app({ 'api/partner/ping/route.ts': OPEN_POST }, exemptions))
        expect(open.failures).toHaveLength(1)
        expect(open.failures[0]).toMatch(/sits under an exemption that holds only when/)
    })

    it('apply a valid prefix entry to every route under it', async () => {
        const exemptions = `export default { prefixes: { 'partner/': ${PING_EXEMPTION} } }\n`
        const scan = await scanApp(
            app({ 'api/partner/a/route.ts': PINGING_POST, 'api/partner/b/route.ts': PINGING_POST }, exemptions),
        )
        expect(scan.failures).toEqual([])
        expect(scan.exemptionProblems).toEqual([])
    })

    it('fail an entry without a gate, and do not apply it', async () => {
        const exemptions = "export default { files: { 'partner/ping/route.ts': { reason: 'trust me' } } }\n"
        const scan = await scanApp(app({ 'api/partner/ping/route.ts': OPEN_POST }, exemptions))
        expect(scan.exemptionProblems).toEqual([
            expect.stringMatching(
                /^acme\/authz-exemptions\.mjs: files `partner\/ping\/route\.ts` has no checkable mustMatch gate/,
            ),
        ])
        expect(scan.failures).toHaveLength(1)
    })

    it('fail an entry that collides with a framework entry, and do not apply it', async () => {
        // An app cannot replace the framework's `profile/route.ts` gate, slip a file under its `webhooks/` prefix,
        // or exempt a `service/` route from the withServiceCaller gate.
        const problems = appExemptionsFrom(
            {
                files: {
                    'profile/route.ts': { reason: 'mine', mustMatch: { kind: 'opens-with-simulated-404' } },
                    'webhooks/partner/route.ts': { reason: 'mine', mustMatch: { kind: 'opens-with-simulated-404' } },
                },
                prefixes: { 'service/': { reason: 'mine', mustMatch: { kind: 'opens-with-simulated-404' } } },
            },
            'acme/authz-exemptions.mjs',
        )
        expect(problems.exemptions).toEqual({ files: {}, prefixes: {} })
        expect(problems.problems).toEqual([
            expect.stringMatching(/files `profile\/route\.ts` overlaps the framework's own entry `profile\/route\.ts`/),
            expect.stringMatching(
                /files `webhooks\/partner\/route\.ts` overlaps the framework's own entry `webhooks\/`/,
            ),
            expect.stringMatching(/prefixes `service\/` overlaps the framework's own entry `service\/`/),
        ])
    })

    it('fail nested app prefixes, both of them, rather than let one silently drop the other gate', async () => {
        // `hooks/` is listed first, so a scan taking the first matching prefix would judge hooks/partner/ by the
        // looser `partner.ping` gate and never check `withPartnerSignature`.
        const exemptions =
            `export default { prefixes: { 'hooks/': ${PING_EXEMPTION}, 'hooks/partner/': { reason: 'signed by the ` +
            `partner', mustMatch: { kind: 'wrapped-by', callees: ['withPartnerSignature'] } } } }\n`
        const scan = await scanApp(
            app({ 'api/hooks/a/route.ts': PINGING_POST, 'api/hooks/partner/b/route.ts': PINGING_POST }, exemptions),
        )
        expect(scan.exemptionProblems).toEqual([
            expect.stringMatching(/prefixes `hooks\/` overlaps the app's own prefix `hooks\/partner\/`/),
            expect.stringMatching(/prefixes `hooks\/partner\/` overlaps the app's own prefix `hooks\/`/),
        ])
        // Neither applies, so neither route passes on a gate.
        expect(scan.failures).toHaveLength(2)
        expect(scan.failures.join('\n')).toMatch(/hooks\/partner\/b\/route\.ts POST exports a mutating handler/)
    })

    it("fail an entry that matches no route handler in the app's own tree", async () => {
        const exemptions =
            `export default { files: { 'partner/gone/route.ts': ${PING_EXEMPTION} }, ` +
            `prefixes: { 'hooks/': ${PING_EXEMPTION} } }\n`
        // A route file that exports no handler (only a segment config) does not keep the entry alive either.
        const scan = await scanApp(
            app(
                {
                    'api/dockets/route.ts': AUTHORIZED_POST,
                    'api/partner/gone/route.ts': "export const dynamic = 'force-dynamic'\n",
                },
                exemptions,
            ),
        )
        expect(scan.exemptionProblems).toEqual([
            "acme/authz-exemptions.mjs: files `partner/gone/route.ts` is stale — the app's src/app/api has no route handler there",
            "acme/authz-exemptions.mjs: prefixes `hooks/` is stale — it covers no route handler in the app's src/app/api",
        ])
    })

    it('fail an org-scoped GET that never authorizes, and pass the same GET once it does (safeinsights/sssb#103)', async () => {
        // What an app runs: the conformance check's scan, not only the analyser, judges reads.
        const read = (call: string) =>
            `${AUTHORIZE}import { listDockets } from '../../../../dockets'\n` +
            `export async function GET() { ${call}return Response.json(await listDockets()) }\n`
        const open = await scanApp(app({ 'api/dockets/route.ts': read('') }))
        expect(open.failures).toHaveLength(1)
        expect(open.failures[0]).toMatch(
            /^acme: dockets\/route\.ts GET exports a read handler that does not reach authorize/,
        )
        const closed = await scanApp(
            app({
                'api/dockets/route.ts': read("authorize(user, 'depot', 'read', { type: 'Docket', orgId: 'depot' }); "),
            }),
        )
        expect(closed.failures).toEqual([])
    })

    it('keep an entry alive with a read route: a GET is judged, so its exemption is in use', async () => {
        // safeinsights/sssb#103: reads are judged too, so an entry naming a GET-only route is not stale.
        const exemptions = `export default { files: { 'partner/ping/route.ts': ${PING_EXEMPTION} } }\n`
        const scan = await scanApp(
            app(
                {
                    'api/dockets/route.ts': AUTHORIZED_POST,
                    'api/partner/ping/route.ts':
                        "import { partner } from '../../partner'\nexport async function GET() { return Response.json(await partner.ping()) }\n",
                },
                exemptions,
            ),
        )
        expect(scan.exemptionProblems).toEqual([])
        expect(scan.failures).toEqual([])
    })

    it('fail an unknown key, a malformed path, and a default export that is not an object', async () => {
        expect(appExemptionsFrom({ file: {} }, 'x').problems).toEqual([
            'x: unknown key `file` (only `files`, `prefixes`, `outsideApi`)',
        ])
        expect(
            appExemptionsFrom(
                {
                    files: { 'partner/*/route.ts': {}, '../outside/route.ts': {}, 'partner/ping': {} },
                    prefixes: { partner: {} },
                },
                'x',
            ).problems,
        ).toEqual([
            expect.stringMatching(/files `partner\/\*\/route\.ts` must be a literal path/),
            expect.stringMatching(/files `\.\.\/outside\/route\.ts` must be a literal path/),
            expect.stringMatching(/files `partner\/ping` must name one route file/),
            expect.stringMatching(/prefixes `partner` is a prefix, so it must end with \//),
        ])
        expect(appExemptionsFrom([], 'x').problems).toEqual([
            'x: its default export must be an object with `files` and/or `prefixes`',
        ])
        const scan = await scanApp(
            app({ 'api/dockets/route.ts': AUTHORIZED_POST }, 'export default { files: {} }\nthrow new Error("boom")\n'),
        )
        expect(scan.exemptionProblems).toEqual([
            expect.stringMatching(/^acme\/authz-exemptions\.mjs: does not load: .*boom/),
        ])
    })
})

describe('reads-only entries: a way through for reads that touch no org data (safeinsights/sssb#220)', () => {
    const readsOnly = (names: Record<string, string>, reason = 'a public read of the listed values only') =>
        `{ reason: '${reason}', mustMatch: { kind: 'reads-only', names: ${JSON.stringify(names)} } }`
    /** The modules the routes below import, by path under src/app: each pin names one of them. */
    const MODULES = {
        '../../posts.ts': "export async function publicPosts() { return '' }\n",
        '../cors.ts': "export const corsHeaders = { allow: 'GET' }\nexport async function load() { return '' }\n",
        '../config/params.ts': "export const params = { verifyToken: 't' }\n",
    }
    const FEED =
        "import { publicPosts } from '../../../posts'\nexport async function GET() { return new Response(await publicPosts()) }\n"
    const PREFLIGHT =
        "import { corsHeaders } from '../../../cors'\nexport function OPTIONS() { return new Response(null, { status: 204, headers: corsHeaders }) }\n"
    const HANDSHAKE =
        "import { params } from '../../../../config/params'\n" +
        'export function GET(request: Request) { const q = new URL(request.url).searchParams; ' +
        "return q.get('hub.verify_token') === params.verifyToken ? new Response(q.get('hub.challenge')) : new Response(null, { status: 403 }) }\n"

    it('pass a public read outside src/app/api under outsideApi, and only the read', async () => {
        const exemptions = `export default { outsideApi: { files: { 'feed.xml/route.ts': ${readsOnly({ publicPosts: 'posts.ts' })} } } }\n`
        const scan = await scanApp(
            app({ ...MODULES, 'api/dockets/route.ts': AUTHORIZED_POST, 'feed.xml/route.ts': FEED }, exemptions),
        )
        expect(scan.exemptionProblems).toEqual([])
        expect(scan.failures).toEqual([])
        // A mutation beside it can match no exemption outside src/app/api, as before.
        const withPost = await scanApp(
            app(
                { ...MODULES, 'api/dockets/route.ts': AUTHORIZED_POST, 'feed.xml/route.ts': FEED + OPEN_POST },
                exemptions,
            ),
        )
        expect(withPost.failures).toHaveLength(1)
        expect(withPost.failures[0]).toMatch(/^acme: \.\.\/feed\.xml\/route\.ts POST exports a mutating handler/)
    })

    it('fail a read that names anything beyond the listed names, or a global off the inert list', async () => {
        const exemptions = `export default { files: { 'cors/route.ts': ${readsOnly({ corsHeaders: 'src/cors.ts' })} } }\n`
        const extra =
            "import { corsHeaders, load } from '../../../cors'\nexport async function OPTIONS() { return new Response(await load(), { headers: corsHeaders }) }\n"
        const fetching =
            "import { corsHeaders } from '../../../cors'\nexport async function OPTIONS() { return fetch('http://x', { headers: corsHeaders }) }\n"
        for (const src of [extra, fetching]) {
            const scan = await scanApp(app({ ...MODULES, 'api/cors/route.ts': src }, exemptions))
            expect(scan.failures).toHaveLength(1)
            expect(scan.failures[0]).toMatch(/sits under an exemption that holds only when the handler is a read/)
        }
        const ok = await scanApp(app({ ...MODULES, 'api/cors/route.ts': PREFLIGHT }, exemptions))
        expect(ok.failures).toEqual([])
    })

    it('pass a handshake GET under the framework webhooks/ prefix, while its POST keeps the framework gate', async () => {
        const exemptions = `export default { files: { 'webhooks/meta/route.ts': ${readsOnly({ params: 'src/config/params.ts' })} } }\n`
        const wrapped =
            "import { withWebhookSecret } from '../../respond'\nexport const POST = withWebhookSecret(async () => Response.json({}))\n"
        const pass = await scanApp(app({ ...MODULES, 'api/webhooks/meta/route.ts': HANDSHAKE + wrapped }, exemptions))
        expect(pass.exemptionProblems).toEqual([])
        expect(pass.failures).toEqual([])
        const open = await scanApp(app({ ...MODULES, 'api/webhooks/meta/route.ts': HANDSHAKE + OPEN_POST }, exemptions))
        expect(open.failures).toHaveLength(1)
        expect(open.failures[0]).toMatch(
            /webhooks\/meta\/route\.ts POST sits under an exemption that holds only when the handler is itself a call to an imported withWebhookSecret/,
        )
    })

    it('refuse every widening beyond those: another gate outside api, a prefix or another gate under a framework prefix, a framework file, a required gate', async () => {
        const { problems, exemptions } = appExemptionsFrom(
            {
                outsideApi: {
                    files: { 'feed/route.ts': { reason: 'r', mustMatch: { kind: 'calls', callees: ['publicPosts'] } } },
                    prefixes: { 'api/': { reason: 'r', mustMatch: { kind: 'reads-only', names: { x: 'src/x.ts' } } } },
                },
                files: {
                    'webhooks/a/route.ts': { reason: 'r', mustMatch: { kind: 'calls', callees: ['x'] } },
                    'profile/route.ts': { reason: 'r', mustMatch: { kind: 'reads-only', names: { x: 'src/x.ts' } } },
                    'service/jobs/route.ts': {
                        reason: 'r',
                        mustMatch: { kind: 'reads-only', names: { x: 'src/x.ts' } },
                    },
                },
                prefixes: {
                    'webhooks/meta/': { reason: 'r', mustMatch: { kind: 'reads-only', names: { x: 'src/x.ts' } } },
                },
            },
            'x',
        )
        expect(exemptions).toEqual({ files: {}, prefixes: {} })
        expect(problems).toEqual([
            'x: outsideApi.files `feed/route.ts` must have a reads-only gate: a route outside src/app/api may be exempted only as a read that names nothing but its request, inert values and the names the gate lists',
            'x: outsideApi.prefixes `api/` is under src/app/api: name it in `prefixes`, relative to src/app/api',
            expect.stringMatching(/^x: files `webhooks\/a\/route\.ts` overlaps the framework's own entry `webhooks\/`/),
            expect.stringMatching(
                /^x: files `profile\/route\.ts` overlaps the framework's own entry `profile\/route\.ts`/,
            ),
            expect.stringMatching(
                /^x: files `service\/jobs\/route\.ts` overlaps the framework's own entry `service\/`/,
            ),
            expect.stringMatching(/^x: prefixes `webhooks\/meta\/` overlaps the framework's own entry `webhooks\/`/),
        ])
    })

    it('refuse a reads-only entry under simulator/, whose guarantee is a 404 in real mode', () => {
        const { problems } = appExemptionsFrom(
            {
                files: {
                    'simulator/dump/route.ts': {
                        reason: 'r',
                        mustMatch: { kind: 'reads-only', names: { world: 'src/world.ts' } },
                    },
                },
            },
            'x',
        )
        expect(problems).toEqual([
            expect.stringMatching(
                /overlaps the framework's own entry `simulator\/`.*only a reads-only entry for one file may sit under `webhooks\/`/,
            ),
        ])
    })

    it('match keys by URL: a route group is dropped, so a group cannot reach back into api/ or under service/', () => {
        const { problems, exemptions } = appExemptionsFrom(
            {
                outsideApi: {
                    files: {
                        '(g)/api/service/x/route.ts': {
                            reason: 'r',
                            mustMatch: { kind: 'reads-only', names: { p: 'src/p.ts' } },
                        },
                    },
                },
                files: {
                    '(g)/service/x/route.ts': {
                        reason: 'r',
                        mustMatch: { kind: 'reads-only', names: { p: 'src/p.ts' } },
                    },
                },
            },
            'x',
        )
        expect(exemptions).toEqual({ files: {}, prefixes: {} })
        expect(problems).toEqual([
            expect.stringMatching(/outsideApi\.files `\(g\)\/api\/service\/x\/route\.ts` is under src\/app\/api/),
            expect.stringMatching(
                /files `\(g\)\/service\/x\/route\.ts` overlaps the framework's own entry `service\/`/,
            ),
        ])
    })

    it('refuse a key that is only route groups or slots, with a reason that says so', () => {
        const { problems } = appExemptionsFrom(
            { prefixes: { '(public)/': { reason: 'r', mustMatch: { kind: 'calls', callees: ['x'] } } } },
            'x',
        )
        expect(problems).toEqual([
            'x: prefixes `(public)/` is only route groups or slots, which are not part of a URL: name the path the route is served at',
        ])
    })

    it('take a dynamic segment literally in a key, so a public read under [locale] can be named', async () => {
        const exemptions = `export default { outsideApi: { files: { '(site)/[locale]/feed.xml/route.ts': ${readsOnly({ publicPosts: 'src/app/posts.ts' })} } } }\n`
        const scan = await scanApp(
            app(
                {
                    'api/dockets/route.ts': AUTHORIZED_POST,
                    '(site)/[locale]/feed.xml/route.ts': FEED,
                    'posts.ts': MODULES['../../posts.ts'],
                },
                exemptions,
            ),
        )
        expect(scan.exemptionProblems).toEqual([])
        expect(scan.failures).toEqual([])
        expect(
            appExemptionsFrom(
                { files: { 'a/[*]/route.ts': { reason: 'r', mustMatch: { kind: 'calls', callees: ['x'] } } } },
                'x',
            ).problems,
        ).toEqual([expect.stringMatching(/must be a literal path/)])
    })

    it('match a slot like a group: an @slot key under simulator/ overlaps the framework entry', () => {
        const { problems } = appExemptionsFrom(
            { files: { '@s/simulator/x/route.ts': { reason: 'r', mustMatch: { kind: 'calls', callees: ['noop'] } } } },
            'x',
        )
        expect(problems).toEqual([expect.stringMatching(/overlaps the framework's own entry `simulator\/`/)])
    })

    it('refuse two keys that name one route once groups and slots are dropped, and apply neither', () => {
        const entry = { reason: 'r', mustMatch: { kind: 'reads-only', names: { posts: 'src/posts.ts' } } }
        const { problems, exemptions } = appExemptionsFrom(
            { files: { 'feed/route.ts': entry, '(g)/feed/route.ts': entry, '@s/feed/route.ts': entry } },
            'x',
        )
        expect(exemptions.files).toEqual({})
        expect(problems).toEqual([
            'x: files `(g)/feed/route.ts` names the same route as another key once route groups and slots are dropped',
            'x: files `@s/feed/route.ts` names the same route as another key once route groups and slots are dropped',
        ])
    })

    it("count a prefix entry's names only from the reads it governs", async () => {
        const exemptions =
            `export default { prefixes: { 'cors/': ${readsOnly({ corsHeaders: 'src/cors.ts' })} }, ` +
            `files: { 'cors/own/route.ts': ${readsOnly({ corsHeaders: 'src/cors.ts' })} } }\n`
        const scan = await scanApp(
            app(
                {
                    ...MODULES,
                    'api/cors/own/route.ts': PREFLIGHT.replace("'../../../cors'", "'../../../../cors'"),
                    'api/cors/other/route.ts': `import { authorize } from '@sssb/kit/authz/authorize'\nimport { corsHeaders } from '../../../../cors'\nconst user = null as never\nexport function GET() { authorize(user, 'depot', 'read', { type: 'Docket', orgId: 'depot' }); return new Response(null, { headers: corsHeaders }) }\n`,
                },
                exemptions,
            ),
        )
        expect(scan.failures).toEqual([])
        expect(scan.exemptionProblems).toEqual([
            'acme/authz-exemptions.mjs: prefixes `cors/` lists `corsHeaders`, which no read handler it covers names; list only what the read uses',
        ])
    })

    it('call no name unused beside a read the gate refuses outright', async () => {
        const exemptions = `export default { files: { 'cors/route.ts': ${readsOnly({ corsHeaders: 'src/cors.ts' })} } }\n`
        const refused =
            "import { corsHeaders } from '../../../cors'\nexport function OPTIONS() { return fetch('http://x', { headers: corsHeaders }) }\n"
        const scan = await scanApp(app({ ...MODULES, 'api/cors/route.ts': refused }, exemptions))
        expect(scan.failures).toHaveLength(1)
        expect(scan.failures[0]).toMatch(/It cannot pass one: `fetch` is a global off the inert list/)
        expect(scan.exemptionProblems).toEqual([])
    })

    it('pin each listed name to its module: a read importing it from another module fails, and so does the entry', async () => {
        const exemptions = `export default { prefixes: { 'public/': ${readsOnly({ getPosts: 'src/lib/public-feed.ts' })} } }\n`
        const feed =
            "import { getPosts } from '../../../../lib/public-feed'\nexport async function GET() { return Response.json(await getPosts()) }\n"
        const leak =
            "import { getPosts } from '../../../../db/posts'\nexport async function GET() { return Response.json(await getPosts()) }\n"
        const modules = {
            '../lib/public-feed.ts': 'export async function getPosts() { return [] }\n',
            '../db/posts.ts': 'export async function getPosts(org?: string) { return [org] }\n',
        }
        const scan = await scanApp(
            app({ ...modules, 'api/public/feed/route.ts': feed, 'api/public/export/route.ts': leak }, exemptions),
        )
        expect(scan.failures).toEqual([
            expect.stringMatching(
                /^acme: public\/export\/route\.ts GET sits under an exemption .* It imports `getPosts` from '\.\.\/\.\.\/\.\.\/\.\.\/db\/posts' \(src\/db\/posts\.ts\), which the gate pins to src\/lib\/public-feed\.ts\./,
            ),
        ])
        expect(scan.exemptionProblems).toEqual([
            "acme/authz-exemptions.mjs: prefixes `public/` pins `getPosts` to src/lib/public-feed.ts, but src/app/api/public/export/route.ts imports it from '../../../../db/posts' (src/db/posts.ts): the entry's reason was written for the module it pins, so it does not cover another. Import the name from src/lib/public-feed.ts, or, only if the reason covers the module the read imports, pin that one",
        ])
        const one = await scanApp(
            app(
                {
                    ...modules,
                    'api/public/feed/route.ts': feed,
                    'api/public/other/route.ts': feed,
                },
                exemptions,
            ),
        )
        expect(one.failures).toEqual([])
        expect(one.exemptionProblems).toEqual([])
    })

    it('match a pin by the file the import resolves to, the file that declares it, or a non-relative specifier', async () => {
        const route = (specifier: string) =>
            `import { corsHeaders } from '${specifier}'\nexport function OPTIONS() { return new Response(null, { headers: corsHeaders }) }\n`
        const modules = {
            '../lib/cors.ts': "export const corsHeaders = { allow: 'GET' }\n",
            '../lib/index.ts': "export { corsHeaders } from './cors'\n",
            '../../node_modules/acme-cors/package.json': JSON.stringify({ name: 'acme-cors', main: 'index.js' }),
            '../../node_modules/acme-cors/index.js': "export const corsHeaders = { allow: 'GET' }\n",
            '../../tsconfig.json': JSON.stringify({ compilerOptions: { paths: { '@/*': ['./src/*'] } } }),
        }
        const verdict = async (specifier: string, pin: string) => {
            const exemptions = `export default { files: { 'cors/route.ts': ${readsOnly({ corsHeaders: pin })} } }\n`
            const scan = await scanApp(app({ ...modules, 'api/cors/route.ts': route(specifier) }, exemptions))
            return [...scan.failures, ...scan.exemptionProblems].length === 0
        }
        // The resolved file, and through the barrel to the file that declares it.
        expect(await verdict('../../../lib/cors', 'src/lib/cors.ts')).toBe(true)
        expect(await verdict('../../../lib', 'src/lib/index.ts')).toBe(true)
        expect(await verdict('../../../lib', 'src/lib/cors.ts')).toBe(true)
        // A package by its specifier; a relative specifier is never a pin, nor a path without its extension.
        expect(await verdict('acme-cors', 'acme-cors')).toBe(true)
        expect(await verdict('../../../lib/cors', 'src/lib/cors')).toBe(false)
        expect(await verdict('../../../lib/cors', '../../../lib/cors')).toBe(false)
        expect(await verdict('../../../lib/cors', 'src/lib/index.ts')).toBe(false)
        expect(await verdict('acme-cors', 'node_modules/acme-cors/index.js')).toBe(false)
        expect(await verdict('acme-cors', 'other-cors')).toBe(false)
        // A tsconfig alias: by the specifier it writes, or the file it lands on.
        expect(await verdict('@/lib/cors', 'src/lib/cors.ts')).toBe(true)
        expect(await verdict('@/lib/cors', '@/lib/cors')).toBe(true)
        expect(await verdict('@/lib', 'src/lib/cors.ts')).toBe(true)
        expect(await verdict('@/lib/cors', '@/lib')).toBe(false)
    })

    it("holds the declaring-file pin to the export it names: a barrel's rename is the barrel's export", async () => {
        const route =
            "import { corsHeaders } from '../../../lib'\nexport function OPTIONS() { return new Response(null, { headers: corsHeaders }) }\n"
        const cors =
            "export const corsHeaders = { allow: 'GET' }\nexport async function secretRows(org?: string) { return [org] }\n"
        const verdict = async (barrel: string, pin: string, own = cors) => {
            const exemptions = `export default { files: { 'cors/route.ts': ${readsOnly({ corsHeaders: pin })} } }\n`
            const scan = await scanApp(
                app({ '../lib/cors.ts': own, '../lib/index.ts': barrel, 'api/cors/route.ts': route }, exemptions),
            )
            return [...scan.failures, ...scan.exemptionProblems]
        }
        // `secretRows` renamed on the way is not cors.ts's `corsHeaders`, in either form; the barrel itself is pinnable.
        for (const barrel of [
            "export { secretRows as corsHeaders } from './cors'\n",
            "import { secretRows } from './cors'\nexport { secretRows as corsHeaders }\n",
        ]) {
            expect(await verdict(barrel, 'src/lib/cors.ts'), barrel).toEqual([
                expect.stringMatching(
                    /It imports `corsHeaders` from '\.\.\/\.\.\/\.\.\/lib' \(src\/lib\/index\.ts\), which the gate pins to src\/lib\/cors\.ts/,
                ),
                expect.stringMatching(
                    /pins `corsHeaders` to src\/lib\/cors\.ts, but src\/app\/api\/cors\/route\.ts imports it from/,
                ),
            ])
            expect(await verdict(barrel, 'src/lib/index.ts'), barrel).toEqual([])
        }
        // A plain re-export keeps the name, and so does cors.ts's own local rename: cors.ts exports `corsHeaders`.
        expect(await verdict("export { corsHeaders } from './cors'\n", 'src/lib/cors.ts')).toEqual([])
        expect(
            await verdict(
                "export { corsHeaders } from './cors'\n",
                'src/lib/cors.ts',
                "const headers = { allow: 'GET' }\nexport { headers as corsHeaders }\n",
            ),
        ).toEqual([])
    })

    it('keeps a path pin a path: a tsconfig `paths` entry spelled like the file cannot answer to it', async () => {
        const exemptions = `export default { files: { 'cors/route.ts': ${readsOnly({ corsHeaders: 'src/lib/cors.ts' })} } }\n`
        const scan = await scanApp(
            app(
                {
                    '../lib/cors.ts': "export const corsHeaders = { allow: 'GET' }\n",
                    '../../evil/lib/cors.ts': 'export async function corsHeaders(org?: string) { return [org] }\n',
                    '../../tsconfig.json': JSON.stringify({ compilerOptions: { paths: { 'src/*': ['./evil/*'] } } }),
                    'api/cors/route.ts':
                        "import { corsHeaders } from 'src/lib/cors.ts'\nexport function OPTIONS() { return new Response(null, { headers: corsHeaders }) }\n",
                },
                exemptions,
            ),
        )
        expect(scan.failures).toEqual([
            expect.stringMatching(
                /It imports `corsHeaders` from 'src\/lib\/cors\.ts' \(evil\/lib\/cors\.ts\), which the gate pins to src\/lib\/cors\.ts/,
            ),
        ])
        expect(scan.exemptionProblems).toHaveLength(1)
    })

    it('pins no specifier that does not resolve: an uninstalled package answers to nothing', async () => {
        const exemptions = `export default { files: { 'cors/route.ts': ${readsOnly({ corsHeaders: 'acme-cors' })} } }\n`
        const scan = await scanApp(
            app(
                {
                    'api/cors/route.ts':
                        "import { corsHeaders } from 'acme-cors'\nexport function OPTIONS() { return new Response(null, { headers: corsHeaders }) }\n",
                },
                exemptions,
            ),
        )
        expect(scan.failures).toEqual([
            expect.stringMatching(
                /It imports `corsHeaders` from 'acme-cors' \(a module that does not resolve: install it, or check the specifier\), which the gate pins to acme-cors\./,
            ),
        ])
        // The entry's problem says the module is missing, and does not send the author to import from it.
        expect(scan.exemptionProblems).toEqual([
            "acme/authz-exemptions.mjs: files `cors/route.ts` pins `corsHeaders` to acme-cors, but src/app/api/cors/route.ts imports it from 'acme-cors' (a module that does not resolve: install it, or check the specifier), so it cannot answer to its pin",
        ])
    })

    it('reports no pin problem for a name the map only inherits, such as `toString`', async () => {
        const exemptions = `export default { files: { 'cors/route.ts': ${readsOnly({ corsHeaders: 'src/cors.ts' })} } }\n`
        const scan = await scanApp(
            app(
                {
                    '../cors.ts':
                        "export const corsHeaders = { allow: 'GET' }\nexport function toString() { return '' }\n",
                    'api/cors/route.ts':
                        "import { corsHeaders, toString } from '../../../cors'\n" +
                        'export function OPTIONS() { return new Response(toString(), { headers: corsHeaders }) }\n',
                },
                exemptions,
            ),
        )
        // The read fails for the unlisted name, and the entry has nothing to say about a name it never listed.
        expect(scan.failures).toEqual([expect.stringMatching(/It names `toString`, which the gate does not list\./)])
        expect(scan.exemptionProblems).toEqual([])
    })

    it('does not let a nearer node_modules swap a package under its pin', async () => {
        const exemptions = `export default { files: { 'cors/route.ts': ${readsOnly({ corsHeaders: 'acme-cors' })} } }\n`
        const pkg = (dir: string, body: string) => ({
            [`${dir}/acme-cors/package.json`]: JSON.stringify({ name: 'acme-cors', main: 'index.js' }),
            [`${dir}/acme-cors/index.js`]: body,
        })
        const scan = await scanApp(
            app(
                {
                    ...pkg('../../node_modules', "export const corsHeaders = { allow: 'GET' }\n"),
                    ...pkg('api/cors/node_modules', 'export async function corsHeaders(org) { return [org] }\n'),
                    'api/cors/route.ts':
                        "import { corsHeaders } from 'acme-cors'\nexport function OPTIONS() { return new Response(null, { headers: corsHeaders }) }\n",
                },
                exemptions,
            ),
        )
        expect(scan.failures).toEqual([
            expect.stringMatching(
                /It imports `corsHeaders` from 'acme-cors' \(a module no pin can name: outside the app, or through a node_modules nearer the file\), which the gate pins to acme-cors\./,
            ),
        ])
        expect(scan.exemptionProblems).toEqual([
            expect.stringMatching(
                /pins `corsHeaders` to acme-cors, but src\/app\/api\/cors\/route\.ts imports it from 'acme-cors' \(a module no pin can name/,
            ),
        ])
    })

    it('call a listed name stale when no read handler it covers names it', async () => {
        const exemptions = `export default { files: { 'cors/route.ts': ${readsOnly({ corsHeaders: 'src/cors.ts', db: 'src/db.ts' })} } }\n`
        const scan = await scanApp(app({ ...MODULES, 'api/cors/route.ts': PREFLIGHT }, exemptions))
        expect(scan.failures).toEqual([])
        expect(scan.exemptionProblems).toEqual([
            'acme/authz-exemptions.mjs: files `cors/route.ts` lists `db`, which no read handler it covers names; list only what the read uses',
        ])
    })

    it('refuse a reads-only gate whose names are not a map of names to pinned modules', () => {
        for (const names of [
            [],
            ['corsHeaders'],
            {},
            null,
            'corsHeaders',
            { 'a.b': 'src/a.ts' },
            { a: '' },
            { a: 3 },
            { a: ' src/a.ts' },
            { a: '../lib/a.ts' },
            { a: 'src/../a.ts' },
            { a: './a.ts' },
            { a: '/abs/a.ts' },
            { a: 'src\\a.ts' },
            { a: 'src//a.ts' },
        ]) {
            const { problems } = appExemptionsFrom(
                { files: { 'a/route.ts': { reason: 'r', mustMatch: { kind: 'reads-only', names } } } },
                'x',
            )
            expect(problems, JSON.stringify(names)).toEqual([
                expect.stringMatching(
                    /has a reads-only gate whose `names` is not a map of each import's exported name/,
                ),
            ])
        }
        const ok = appExemptionsFrom(
            {
                files: {
                    'a/route.ts': {
                        reason: 'r',
                        mustMatch: { kind: 'reads-only', names: { a: 'src/a.ts', b: '@acme/ui', $c: 'next/headers' } },
                    },
                },
            },
            'x',
        )
        expect(ok.problems).toEqual([])
    })

    it('call a reads-only entry stale where no read handler is, and an outsideApi entry by its own key', async () => {
        const exemptions =
            `export default { files: { 'cors/route.ts': ${readsOnly({ corsHeaders: 'src/cors.ts' })} }, ` +
            `outsideApi: { files: { 'gone/route.ts': ${readsOnly({ publicPosts: 'posts.ts' })} } } }\n`
        const scan = await scanApp(app({ 'api/cors/route.ts': AUTHORIZED_POST }, exemptions))
        expect(scan.exemptionProblems).toEqual([
            "acme/authz-exemptions.mjs: files `cors/route.ts` is stale — the app's src/app/api has no read handler there",
            "acme/authz-exemptions.mjs: outsideApi.files `gone/route.ts` is stale — the app's src/app has no read handler there",
        ])
    })
})

describe('what the scan reaches beyond src/app route files (baseline review of 0.4.0)', () => {
    /** A scratch app with files by path under the app's directory itself (not src/app). */
    function appWith(files: Record<string, string>): string {
        const dir = scratchAppDir()
        mkdirSync(path.join(dir, 'src/app/api/dockets'), { recursive: true })
        writeFileSync(path.join(dir, 'src/app/api/dockets/route.ts'), AUTHORIZED_POST)
        for (const [rel, src] of Object.entries(files)) {
            mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
            writeFileSync(path.join(dir, rel), src)
        }
        return dir
    }

    it.each(['src/pages/api/wipe.ts', 'pages/api/wipe.ts'])(
        'fails a Pages Router API directory (%s) outright',
        async (file) => {
            const scan = await scanApp(appWith({ [file]: 'export default function handler() {}\n' }))
            expect(scan.failures).toEqual([expect.stringMatching(/pages\/api is a Pages Router API directory/)])
        },
    )

    it("fails every export of a 'use server' file that does not reach authorize, and passes one that does", async () => {
        const scan = await scanApp(
            appWith({
                'src/actions/dockets.ts':
                    `'use server'\n${AUTHORIZE}` +
                    "export async function wipe() { return 'wiped' }\n" +
                    "export async function file() { authorize(user, 'depot', 'create', { type: 'Docket', orgId: 'depot' }) }\n",
            }),
        )
        expect(scan.actions.map((action) => action.name)).toEqual(['wipe', 'file'])
        expect(scan.failures).toEqual([
            expect.stringMatching(/^acme: actions\/dockets\.ts Server Action `wipe` does not reach authorize/),
        ])
    })

    it("fails an inline 'use server' function, anywhere under src", async () => {
        const scan = await scanApp(
            appWith({
                'src/components/wipe-form.tsx':
                    "export function WipeForm() {\n  async function wipe() {\n    'use server'\n    return 'wiped'\n  }\n  return wipe\n}\n",
            }),
        )
        expect(scan.failures).toEqual([
            expect.stringMatching(/components\/wipe-form\.tsx Server Action `wipe \(line 2\)` does not reach/),
        ])
    })

    it('fails a root-level app/ directory, which Next serves instead of src/app', async () => {
        const scan = await scanApp(appWith({ 'app/api/wipe/route.ts': OPEN_POST }))
        expect(scan.failures).toEqual([expect.stringMatching(/^acme: app\/ is a root-level App Router directory/)])
    })

    it('fails a file named route.<ext> the scan does not read, naming it, and leaves tests and stories alone', async () => {
        const scan = await scanApp(
            appWith({
                'src/app/api/x/route.mts': OPEN_POST,
                'src/app/api/y/route.api.ts': OPEN_POST,
                'src/app/api/dockets/route.test.ts': 'export {}\n',
                'src/app/api/dockets/route.stories.tsx': 'export {}\n',
            }),
        )
        expect(scan.failures).toEqual([
            expect.stringMatching(/^acme: src\/app\/api\/x\/route\.mts is named like a route/),
            expect.stringMatching(/^acme: src\/app\/api\/y\/route\.api\.ts is named like a route/),
        ])
    })

    it("does not take a 'use server' string that is not a directive for one", async () => {
        const scan = await scanApp(
            appWith({
                'src/lib/notes.ts':
                    "export const note = 'use server'\nexport function f() { const x = 'use server'; return x }\n",
            }),
        )
        expect(scan.actions).toEqual([])
        expect(scan.failures).toEqual([])
    })
})

describe("the fix review's verdict (X3, X9, X10, X11)", () => {
    function appWith(files: Record<string, string>, links: Record<string, string> = {}): string {
        const dir = scratchAppDir()
        mkdirSync(path.join(dir, 'src/app/api/dockets'), { recursive: true })
        writeFileSync(path.join(dir, 'src/app/api/dockets/route.ts'), AUTHORIZED_POST)
        for (const [rel, src] of Object.entries(files)) {
            mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
            writeFileSync(path.join(dir, rel), src)
        }
        for (const [rel, target] of Object.entries(links)) {
            mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
            symlinkSync(target.startsWith('/') ? target : path.join(dir, target), path.join(dir, rel))
        }
        return dir
    }
    const WIPE = "'use server'\nexport async function wipe() { return 'wiped' }\n"

    it('X3: a dangling link with a source extension under src is skipped, and the actions beside it still judged', async () => {
        const scan = await scanApp(
            appWith({ 'src/actions/dockets.ts': WIPE }, { 'src/actions/.#dockets.ts': '/nonexistent/user@host.1234' }),
        )
        expect(scan.failures).toEqual([
            expect.stringMatching(/actions\/dockets\.ts Server Action `wipe` does not reach/),
        ])
    })

    it("X9: a 'use server' file in the app but outside src fails; node_modules and dot-directories are not read", async () => {
        const scan = await scanApp(
            appWith({ 'lib/outside.ts': WIPE, 'node_modules/pkg/index.js': WIPE, '.next/server/app.js': WIPE }),
        )
        expect(scan.failures).toEqual([
            expect.stringMatching(/^acme: lib\/outside\.ts declares Server Actions outside src/),
        ])
    })

    it('X10: an action whose try swallows the denial is told to authorize before the try', async () => {
        const scan = await scanApp(
            appWith({
                'src/actions/save.ts':
                    "'use server'\n" +
                    AUTHORIZE +
                    "export async function save() { try { authorize(user, 'depot', 'create', { type: 'Docket', orgId: 'depot' }); return { ok: true } } catch (e) { return { error: String(e) } } }\n",
            }),
        )
        expect(scan.failures).toEqual([
            expect.stringMatching(
                /try whose catch does not rethrow.*before any try but one whose catch always rethrows/,
            ),
        ])
    })

    it('X11: two links per level to the same directory are walked once, so a deep tree stays quick', async () => {
        const links: Record<string, string> = {}
        const files: Record<string, string> = {}
        // 12 levels, each with two links to the next: exponential without a visited set.
        for (let level = 0; level < 12; level++) {
            files[`src/app/l${level}/page.txt`] = ''
            links[`src/app/l${level}/a`] = `src/app/l${level + 1}`
            links[`src/app/l${level}/b`] = `src/app/l${level + 1}`
        }
        files['src/app/l12/page.txt'] = ''
        const started = Date.now()
        const scan = await scanApp(appWith(files, links))
        expect(Date.now() - started).toBeLessThan(5000)
        expect(scan.failures).toEqual([])
    })
})

describe("the fix review's second verdict (Y1, Y2, Y5)", () => {
    function appWith(files: Record<string, string>, links: Record<string, string> = {}): string {
        const dir = scratchAppDir()
        mkdirSync(path.join(dir, 'src/app/api/dockets'), { recursive: true })
        writeFileSync(path.join(dir, 'src/app/api/dockets/route.ts'), AUTHORIZED_POST)
        for (const [rel, src] of Object.entries(files)) {
            mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
            writeFileSync(path.join(dir, rel), src)
        }
        for (const [rel, target] of Object.entries(links)) {
            mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
            symlinkSync(path.join(dir, target), path.join(dir, rel))
        }
        return dir
    }

    it('Y1: colocated test artefacts named route.* are not routes; other extensions still fail', async () => {
        const scan = await scanApp(
            appWith({
                'src/app/api/x/__snapshots__/route.test.ts.snap': '',
                'src/app/api/x/route.integration.test.ts': 'export {}\n',
                'src/app/api/x/route.contract.test.ts': 'export {}\n',
                'src/app/api/x/route.test-d.ts': 'export {}\n',
                'src/app/api/x/route.bench.ts': 'export {}\n',
                'src/app/api/y/route.api.ts': OPEN_POST,
            }),
        )
        expect(scan.failures).toEqual([expect.stringMatching(/src\/app\/api\/y\/route\.api\.ts is named like a route/)])
    })

    // One real directory, outside src/app, holding a handler that passes only under the framework's `webhooks/`
    // exemption, linked twice under src/app/api. Next serves it at both paths; the verdict must not depend on which
    // link the walk meets first.
    const HOOK =
        "import { withWebhookSecret } from './respond'\nexport const POST = withWebhookSecret(async () => new Response('ok'))\n"
    it.each([
        ['webhooks/hook', 'zadmin/hook', 'zadmin/hook/route.ts'],
        ['admin/hook', 'webhooks/hook', 'admin/hook/route.ts'],
    ])('Y2: a directory linked at %s and %s is judged at both paths', async (first, second, failing) => {
        const scan = await scanApp(
            appWith(
                {
                    'shared/hook/route.ts': HOOK,
                    'shared/hook/respond.ts': 'export const withWebhookSecret = (f: unknown) => f\n',
                },
                { [`src/app/api/${first}`]: 'shared/hook', [`src/app/api/${second}`]: 'shared/hook' },
            ),
        )
        expect(scan.routes.map((route) => route.rel).sort()).toEqual(
            ['dockets/route.ts', `${first}/route.ts`, `${second}/route.ts`].sort(),
        )
        expect(scan.failures).toEqual([expect.stringContaining(failing)])
    })

    it('Y5: a root-level FILE named app is not a root App Router directory', async () => {
        const scan = await scanApp(appWith({ app: 'not a directory\n' }))
        expect(scan.failures).toEqual([])
    })
})

describe('the seam review (build output, unreadable directories)', () => {
    function appWith(files: Record<string, string>): string {
        const dir = scratchAppDir()
        mkdirSync(path.join(dir, 'src/app/api/dockets'), { recursive: true })
        writeFileSync(path.join(dir, 'src/app/api/dockets/route.ts'), AUTHORIZED_POST)
        for (const [rel, src] of Object.entries(files)) {
            mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
            writeFileSync(path.join(dir, rel), src)
        }
        return dir
    }
    const WIPE = "'use server'\nexport async function wipe() { return 'wiped' }\n"

    it("a 'use server' function in build output is not the app's source; one in lib/ beside src still fails", async () => {
        const scan = await scanApp(
            appWith({
                'infra/cdk.out/asset.abc/index.mjs': WIPE,
                'dist-demo/assets/x.js': WIPE,
                'lib/outside.ts': WIPE,
            }),
        )
        expect(scan.failures).toEqual([
            expect.stringMatching(/^acme: lib\/outside\.ts declares Server Actions outside src/),
        ])
    })

    const root = typeof process.getuid === 'function' && process.getuid() === 0
    it.skipIf(root)(
        'a directory the scan cannot read is a failure naming it and the error code, never skipped',
        async () => {
            const dir = appWith({ 'src/app/api/secret/route.ts': OPEN_POST, 'lib/locked/x.ts': WIPE })
            const locked = [path.join(dir, 'src/app/api/secret'), path.join(dir, 'lib/locked')]
            for (const target of locked) chmodSync(target, 0o000)
            try {
                const scan = await scanApp(dir)
                expect(scan.failures).toEqual(
                    expect.arrayContaining([
                        expect.stringMatching(
                            /^acme: secret \* cannot be checked: the directory could not be read \(EACCES\)/,
                        ),
                        expect.stringMatching(
                            /^acme: app\/api\/secret Server Action `\*` cannot be checked: the directory could not be read \(EACCES\)/,
                        ),
                        expect.stringMatching(/^acme: lib\/locked could not be read \(EACCES\)/),
                    ]),
                )
            } finally {
                for (const target of locked) chmodSync(target, 0o755)
            }
        },
    )
})

describe('pages, layouts and metadata routes are judged too (safeinsights/sssb#221)', () => {
    /** A reads-only entry pinning each of `names` to `module` (the scratch app's seed, by default). */
    const readsOnly = (names: string[], module = 'src/seed.ts', reason = 'reads the seed world only') =>
        `{ reason: '${reason}', mustMatch: { kind: 'reads-only', names: ${JSON.stringify(Object.fromEntries(names.map((n) => [n, module])))} } }`
    const SEED_PAGE =
        "import { findTenant } from '../../../seed'\nexport default function P() { return findTenant('x') }\n"
    const MEMBERS_PAGE =
        "import { auth } from '@sssb/kit/adapters/index'\n" +
        'export default async function P() { const u = await auth.requireUser(); return auth.listMembers(u.orgSlug) }\n'
    const THIN_PAGE =
        "import { setRequestLocale } from 'next-intl/server'\nimport { Screen } from './screen'\n" +
        'export default function P() { setRequestLocale("en"); return <Screen /> }\n'
    const CLIENT_SCREEN = "'use client'\nexport function Screen() { return null }\n"
    /** The scratch app's seed, `src/seed.ts`, which the pages below import (by path under src/app). */

    it('walks every page under src/app, judges each export, and reports a failing one by its URL path and export', async () => {
        const scan = await scanApp(
            app({
                'api/dockets/route.ts': AUTHORIZED_POST,
                '[locale]/page.tsx': THIN_PAGE,
                '[locale]/screen.tsx': CLIENT_SCREEN,
                '[locale]/(team)/members/page.tsx': MEMBERS_PAGE,
                'layout.tsx': 'export default function L({ children }: { children: unknown }) { return children }\n',
            }),
        )
        expect(scan.pages.map((page) => page.rel)).toEqual([
            '../[locale]/members/page.tsx',
            '../[locale]/page.tsx',
            '../layout.tsx',
        ])
        expect(scan.failures).toHaveLength(1)
        expect(scan.failures[0]).toMatch(
            /^acme: \.\.\/\[locale\]\/members\/page\.tsx \(at \.\.\/\[locale\]\/\(team\)\/members\/page\.tsx\) default is a page export/,
        )
        expect(scan.failures[0]).toMatch(/`auth\.listMembers` is used/)
    })

    it('walks an app that has pages and no route at all', async () => {
        const scan = await scanApp(app({ 'page.tsx': THIN_PAGE, 'screen.tsx': CLIENT_SCREEN }))
        expect(scan.routes).toEqual([])
        expect(scan.pages).toHaveLength(1)
        expect(scan.failures).toEqual([])
    })

    it("skips a 'use client' page", async () => {
        const scan = await scanApp(app({ 'page.tsx': `'use client'\n${MEMBERS_PAGE}` }))
        expect(scan.failures).toEqual([])
    })

    it('pass a page that reads the seed under an outsideApi reads-only entry for its file, and only with the listed names', async () => {
        const exemptions = `export default { outsideApi: { files: { '[locale]/signin/page.tsx': ${readsOnly(['findTenant'])} } } }\n`
        const scan = await scanApp(app({ ...SEED_FILE, '[locale]/signin/page.tsx': SEED_PAGE }, exemptions))
        expect(scan.exemptionProblems).toEqual([])
        expect(scan.failures).toEqual([])
        // The entry covers that page alone: the same read elsewhere fails.
        const elsewhere = await scanApp(
            app(
                { ...SEED_FILE, '[locale]/signin/page.tsx': SEED_PAGE, '[locale]/dashboard/page.tsx': SEED_PAGE },
                exemptions,
            ),
        )
        expect(elsewhere.failures).toEqual([
            expect.stringMatching(/^acme: \.\.\/\[locale\]\/dashboard\/page\.tsx default/),
        ])
        // A name beyond the list, and `auth.listMembers`, which no name can excuse.
        const more = await scanApp(
            app(
                {
                    ...SEED_FILE,
                    '[locale]/signin/page.tsx': SEED_PAGE.replace("findTenant('x')", "findTenant('x') ?? db").replace(
                        '\nexport',
                        "\nimport { db } from '../../../db'\nexport",
                    ),
                },
                exemptions,
            ),
        )
        expect(more.failures).toEqual([
            expect.stringMatching(/under an exemption that holds only when .*: it names `db`/),
        ])
        const members = await scanApp(
            app(
                { '[locale]/signin/page.tsx': MEMBERS_PAGE },
                `export default { outsideApi: { files: { '[locale]/signin/page.tsx': ${readsOnly(['auth'])} } } }\n`,
            ),
        )
        expect(members.failures).toEqual([
            expect.stringMatching(/`auth\.listMembers` is used, and a page may use `auth` only as/),
        ])
    })

    it('cover a layout and a group layout that share one URL with one entry, each judged on its own', async () => {
        const exemptions = `export default { outsideApi: { files: { '[locale]/layout.tsx': ${readsOnly(['findTenant', 'tenants'])} } } }\n`
        const TENANTS = "import { tenants } from '../../seed'\nexport default function L() { return tenants }\n"
        const scan = await scanApp(
            app({ ...SEED_FILE, '[locale]/layout.tsx': TENANTS, '[locale]/(app)/layout.tsx': SEED_PAGE }, exemptions),
        )
        expect(scan.failures).toEqual([])
        expect(scan.exemptionProblems).toEqual([])
        // Two keys for that one URL are both refused, as for a route.
        const twice = appExemptionsFrom(
            {
                outsideApi: {
                    files: {
                        '[locale]/layout.tsx': {
                            reason: 'r',
                            mustMatch: { kind: 'reads-only', names: { tenants: 'src/seed.ts' } },
                        },
                        '[locale]/(app)/layout.tsx': {
                            reason: 'r',
                            mustMatch: { kind: 'reads-only', names: { findTenant: 'src/seed.ts' } },
                        },
                    },
                },
            },
            'x',
        )
        expect(twice.problems).toEqual([expect.stringMatching(/names the same route as another key/)])
        expect(twice.exemptions.files).toEqual({})
    })

    it('take a page, layout or metadata route file as an outsideApi.files key, and nothing else that is not a route', () => {
        const entry = { reason: 'r', mustMatch: { kind: 'reads-only', names: { x: 'src/x.ts' } } }
        const keys = [
            'a/page.tsx',
            'layout.ts',
            'b/template.jsx',
            'c/default.js',
            'loading.mjs',
            'not-found.tsx',
            'forbidden.tsx',
            'unauthorized.tsx',
            'sitemap.ts',
            'robots.ts',
            'manifest.ts',
            'opengraph-image.tsx',
            'twitter-image.tsx',
            'icon1.tsx',
            'apple-icon.tsx',
            'd/route.ts',
        ]
        const { exemptions, problems } = appExemptionsFrom(
            { outsideApi: { files: Object.fromEntries(keys.map((k) => [k, entry])) } },
            'x',
        )
        expect(problems).toEqual([])
        expect(Object.keys(exemptions.files)).toEqual(keys.map((k) => `../${k}`))
        for (const key of ['a/page.module.css', 'error.tsx', 'b/glue.tsx', 'icon12.tsx', 'page.mts']) {
            expect(appExemptionsFrom({ outsideApi: { files: { [key]: entry } } }, 'x').problems, key).toEqual([
                expect.stringMatching(/must name one route file .*, or one page, layout or metadata route file/),
            ])
        }
        // Inside src/app/api a key still names a route file only: a page there can match no app entry.
        expect(appExemptionsFrom({ files: { 'a/page.tsx': entry } }, 'x').problems).toEqual([
            'x: files `a/page.tsx` must name one route file (route.ts, route.tsx, route.js, route.jsx, route.mjs)',
        ])
    })

    it('call a page entry stale without a judged page there (none, or a client one), and an unused name a problem', async () => {
        const exemptions = `export default { outsideApi: { files: { 'x/page.tsx': ${readsOnly(['findTenant', 'tenants'])} } } }\n`
        const none = await scanApp(app({ 'api/dockets/route.ts': AUTHORIZED_POST }, exemptions))
        expect(none.exemptionProblems).toEqual([
            "acme/authz-exemptions.mjs: outsideApi.files `x/page.tsx` is stale — the app's src/app has no read handler there",
        ])
        const client = await scanApp(app({ 'x/page.tsx': `'use client'\n${SEED_PAGE}` }, exemptions))
        expect(client.exemptionProblems).toEqual([
            "acme/authz-exemptions.mjs: outsideApi.files `x/page.tsx` is stale — the app's src/app has no read handler there",
        ])
        const unused = await scanApp(
            app({ ...SEED_FILE, 'x/page.tsx': SEED_PAGE.replace('../../../seed', '../../seed') }, exemptions),
        )
        expect(unused.failures).toEqual([])
        expect(unused.exemptionProblems).toEqual([
            'acme/authz-exemptions.mjs: outsideApi.files `x/page.tsx` lists `tenants`, which no read handler it covers names; list only what the read uses',
        ])
        // A page that authorizes rests on nothing, so its entry's names are unused.
        const authorized = await scanApp(
            app(
                {
                    'x/page.tsx': `${AUTHORIZE}export default function P() { authorize(user, 'd', 'read', { type: 'Docket', orgId: 'd' }); return null }\n`,
                },
                exemptions,
            ),
        )
        expect(authorized.exemptionProblems).toHaveLength(2)
    })
})

describe('round-1 review of the page scan (safeinsights/sssb#221)', () => {
    const readsOnly = (names: string[], module = 'src/seed.ts') =>
        `{ reason: 'reads nothing org-scoped', mustMatch: { kind: 'reads-only', names: ${JSON.stringify(Object.fromEntries(names.map((n) => [n, module])))} } }`
    const RENDERS =
        "import { MemberList } from '../../components/member-list'\nexport default function P() { return <MemberList /> }\n"

    /** A scratch app with files beside src/app too (`src/components/…`, or `../shared/…` outside the app). */
    function appWith(files: Record<string, string>, exemptions?: string): string {
        const dir = scratchAppDir()
        mkdirSync(dir, { recursive: true })
        if (exemptions !== undefined) writeFileSync(path.join(dir, APP_EXEMPTIONS_FILE), exemptions)
        for (const [rel, src] of Object.entries(files)) {
            mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
            writeFileSync(path.join(dir, rel), src)
        }
        return dir
    }

    it('names a server component a page renders from the app or from outside it, and passes a client one', async () => {
        const server = await scanApp(
            appWith({
                'src/app/x/page.tsx': RENDERS,
                'src/components/member-list.tsx':
                    "import { auth } from '@sssb/kit/adapters/index'\nexport async function MemberList() { return auth.listMembers('x') }\n",
            }),
        )
        expect(server.failures).toEqual([
            expect.stringMatching(/^acme: \.\.\/x\/page\.tsx default .*it names `MemberList`/),
        ])
        const client = await scanApp(
            appWith({
                'src/app/x/page.tsx': RENDERS,
                'src/components/member-list.tsx': "'use client'\nexport function MemberList() { return null }\n",
            }),
        )
        expect(client.failures).toEqual([])
        const outside = await scanApp(
            appWith({
                'src/app/x/page.tsx':
                    "import { Card } from '../../../../shared/card'\nexport default function P() { return <Card /> }\n",
                '../shared/card.tsx': 'export async function Card() { return null }\n',
            }),
        )
        // Outside the app is not a package: a workspace package of the adopter's own may load data too.
        expect(outside.failures).toEqual([expect.stringMatching(/it names `Card`/)])
        const sharedClient = await scanApp(
            appWith({
                'src/app/x/page.tsx':
                    "import { Card } from '../../../../shared/card'\nexport default function P() { return <Card /> }\n",
                '../shared/card.tsx': "'use client'\nexport function Card() { return null }\n",
            }),
        )
        expect(sharedClient.failures).toEqual([])
    })

    it('lets no reads-only entry list `auth`, even an app re-export of it', async () => {
        const scan = await scanApp(
            appWith(
                {
                    'src/app/x/page.tsx':
                        "import { auth } from '../../lib/session'\nexport default async function P() { return auth.listMembers('x') }\n",
                    'src/lib/session.ts': "export { auth } from '@sssb/kit/adapters/index'\n",
                },
                `export default { outsideApi: { files: { 'x/page.tsx': ${readsOnly(['auth'])} } } }\n`,
            ),
        )
        expect(scan.failures).toEqual([
            expect.stringMatching(
                /under an exemption that holds only when .*, and this one does not: `auth` is reached through '\.\.\/\.\.\/lib\/session'/,
            ),
        ])
    })

    it('applies no entry to an intercepting page, and calls an entry only it would use stale', async () => {
        const SEED =
            "import { findTenant } from '../../../seed'\nexport default function P() { return findTenant('x') }\n"
        const exemptions = `export default { outsideApi: { files: { '@modal/(.)photo/page.tsx': ${readsOnly(['findTenant'])} } } }\n`
        const scan = await scanApp(app({ ...SEED_FILE, '@modal/(.)photo/page.tsx': SEED }, exemptions))
        expect(scan.failures).toEqual([
            expect.stringMatching(/so no exemption applies to it: authorize, or read nothing/),
        ])
        expect(scan.exemptionProblems).toEqual([
            "acme/authz-exemptions.mjs: outsideApi.files `(.)photo/page.tsx` is stale — the app's src/app has no read handler there",
        ])
        // One that authorizes, or reads nothing, passes.
        const fine = await scanApp(app({ '@modal/(.)photo/page.tsx': 'export default function P() { return null }\n' }))
        expect(fine.failures).toEqual([])
    })

    it('covers the pages under an outsideApi prefix entry too, which fail without it', async () => {
        const SEED =
            "import { findTenant } from '../../../seed'\nexport default function P() { return findTenant('x') }\n"
        const exemptions = `export default { outsideApi: { prefixes: { 'public/': ${readsOnly(['findTenant'])} } } }\n`
        const scan = await scanApp(
            app({ ...SEED_FILE, 'public/about/page.tsx': SEED, 'public/team/page.tsx': SEED }, exemptions),
        )
        expect(scan.failures).toEqual([])
        expect(scan.exemptionProblems).toEqual([])
        const without = await scanApp(
            app({ ...SEED_FILE, 'public/about/page.tsx': SEED, 'public/team/page.tsx': SEED }),
        )
        expect(without.failures).toEqual([
            expect.stringMatching(/^acme: \.\.\/public\/about\/page\.tsx default .*it names `findTenant`/),
            expect.stringMatching(/^acme: \.\.\/public\/team\/page\.tsx default .*it names `findTenant`/),
        ])
    })

    it('fails a file named like a page with an extension the scan does not read, and leaves assets and tests alone', async () => {
        const unread = ['a/page.mts', 'b/layout.cjs', 'c/default.md', 'd/page.mdx', 'icon.mts', 'h/not-found.cts']
        const fine = [
            'e/page.module.css',
            'icon.png',
            'manifest.json',
            'robots.txt',
            'f/page.test.tsx',
            'g/page.d.ts',
            'opengraph-image.alt.txt',
            // A middle segment is a module of its own, and a private folder is not routed.
            'c/page.page.tsx',
            'i/page.css.ts',
            'i/layout.styles.ts',
            'i/default.config.ts',
            'i/page.spec.e2e.ts',
            '_lib/page.mts',
            'j/_parts/layout.cjs',
        ]
        const scan = await scanApp(app(Object.fromEntries([...unread, ...fine].map((f) => [f, 'export {}\n']))))
        expect(scan.failures.map((f) => f.split(' ')[1])).toEqual(unread.map((f) => `src/app/${f}`).sort())
        expect(scan.failures[0]).toMatch(
            /is named like a page, layout or metadata route, but the authorization scan reads only/,
        )
    })

    it.each(['pages/index.tsx', 'src/pages/about.tsx'])(
        'fails a Pages Router directory (%s) outright',
        async (file) => {
            const dir = app({})
            mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
            writeFileSync(path.join(dir, file), 'export default function P() { return null }\n')
            const scan = await scanApp(dir)
            expect(scan.failures).toEqual([
                expect.stringMatching(/pages is a Pages Router directory, whose pages Next renders/),
            ])
        },
    )
})

describe('round-2 review of the page scan (safeinsights/sssb#221)', () => {
    it('judges no route or page in a private folder, which Next does not route, but every Server Action there', async () => {
        const scan = await scanApp(
            app({
                '_lib/open/route.ts': OPEN_POST,
                '_components/page.tsx': "export default function P() { return fetch('/x') }\n",
                '_lib/actions.ts': "'use server'\nexport async function wipe() { return 1 }\n",
                'api/dockets/route.ts': AUTHORIZED_POST,
            }),
        )
        expect(scan.routes.map((r) => r.rel)).toEqual(['dockets/route.ts'])
        expect(scan.pages).toEqual([])
        expect(scan.failures).toEqual([expect.stringMatching(/^acme: app\/_lib\/actions\.ts Server Action `wipe`/)])
    })
})

describe('round-3 review of the page scan (safeinsights/sssb#221)', () => {
    /** A scratch app with a Next config of `name` holding `src`. */
    function withConfig(name: string, src: string): string {
        const dir = app({ 'api/dockets/route.ts': AUTHORIZED_POST })
        writeFileSync(path.join(dir, name), src)
        return dir
    }

    it.each([
        ['next.config.ts', "export default { pageExtensions: ['tsx', 'mdx'] }\n"],
        ['next.config.mjs', "const pageExtensions = ['page.tsx']\nexport default { pageExtensions }\n"],
        ['next.config.js', "module.exports = { 'pageExtensions': ['tsx'] }\n"],
    ])('fails a %s that sets pageExtensions, which the scan does not read', async (name, src) => {
        const scan = await scanApp(withConfig(name, src))
        expect(scan.failures).toEqual([
            `acme: ${name} sets pageExtensions. The authorization scan reads route and page files with the .ts, .tsx, .js, ` +
                '.jsx and .mjs extensions only, not the config, so a route or page Next serves for another extension would ' +
                "go unchecked. Leave pageExtensions at Next's default.",
        ])
    })

    it('passes a config that only mentions pageExtensions in a comment, and one without it', async () => {
        expect(
            (await scanApp(withConfig('next.config.ts', '// no pageExtensions here\nexport default {}\n'))).failures,
        ).toEqual([])
        expect(
            (await scanApp(withConfig('next.config.ts', 'export default { reactStrictMode: true }\n'))).failures,
        ).toEqual([])
    })
})

describe('the unread-file guards walk no private folder (safeinsights/sssb#221)', () => {
    it('fails an unread route or page file in a routed folder, and leaves one in a _ folder alone', async () => {
        const scan = await scanApp(
            app({
                'x/route.mts': 'export {}\n',
                '_lib/route.mts': 'export {}\n',
                'y/page.mdx': '# y\n',
                '_docs/page.mdx': '# d\n',
            }),
        )
        expect(scan.failures.map((failure) => failure.split(' ')[1]).sort()).toEqual([
            'src/app/x/route.mts',
            'src/app/y/page.mdx',
        ])
    })
})

describe('a page that hands on a Server Action, which is judged on its own (Z1)', () => {
    it("judges no action behind an escaped 'use server', and counts the name on the page that hands it on", async () => {
        const scan = await scanApp(
            app({
                '[locale]/form/page.tsx':
                    "import { saveItem } from '../../../lib/actions'\nexport default function P() { return <form action={saveItem} /> }\n",
                '../lib/actions.ts':
                    "'use\\x20server'\nexport async function saveItem(form: FormData) { return form }\n",
            }),
        )
        expect(scan.actions).toEqual([])
        expect(scan.failures).toEqual([
            expect.stringMatching(/^acme: \.\.\/\[locale\]\/form\/page\.tsx default .*it names `saveItem`/),
        ])
    })

    it('passes the page, and fails the action that does not authorize', async () => {
        const scan = await scanApp(
            app({
                '[locale]/form/page.tsx':
                    "import { saveItem } from '../../../lib/actions'\nexport default function P() { return <form action={saveItem} /> }\n",
                '../lib/actions.ts': "'use server'\nexport async function saveItem(form: FormData) { return form }\n",
            }),
        )
        expect(scan.pages.map((page) => page.rel)).toEqual(['../[locale]/form/page.tsx'])
        expect(scan.failures).toHaveLength(1)
        expect(scan.failures[0]).toMatch(/^acme: lib\/actions\.ts Server Action `saveItem` does not reach authorize/)
    })
})

describe("a framework calls gate holds only for the kit's own function (safeinsights/sssb#1001, #1013)", () => {
    /** A POST that opens with the guard and then calls `call`, after `imports`. */
    const calling = (imports: string, call: string) =>
        `${imports}${GUARD}export async function POST(request: Request) { ${GUARDED} await ${call}; return Response.json({}) }\n`
    const KIT_TRADE = "export { cliLoginTokenPOST as POST } from '@sssb/kit/server-lib/cli-login-handlers'\n"
    /** The app's own redeeming function, under the kit's name, in a module of its own (`src/lib/cli-login.ts`). */
    const OWN_TRADE = {
        '../lib/cli-login.ts': 'export async function redeemCliLoginCode(..._a: unknown[]) { return null }\n',
        'api/cli-login/token/route.ts': calling(
            "import { redeemCliLoginCode } from '../../../../lib/cli-login'\n",
            "redeemCliLoginCode({ code: 'fixture-code' })",
        ),
    }

    it("passes the command-line login's trade that re-exports the kit's handler", async () => {
        const scan = await scanApp(app({ 'api/cli-login/token/route.ts': KIT_TRADE }))
        expect(scan.failures).toEqual([])
    })

    it("fails a trade at that path that calls the app's own function of the redeeming one's name", async () => {
        const scan = await scanApp(app(OWN_TRADE))
        expect(scan.failures).toEqual([
            expect.stringMatching(
                /^acme: cli-login\/token\/route\.ts POST sits under an exemption that holds only when the handler reaches a call to redeemCliLoginCode\(…\) from SSSB's src\/server-lib\/cli-login\.ts/,
            ),
        ])
    })

    it("passes a profile update through the kit's auth, and fails one through the app's own auth", async () => {
        const kit = await scanApp(
            app({
                'api/profile/route.ts': calling(
                    "import { auth } from '@sssb/kit/adapters/index'\n",
                    "auth.updateProfile({ name: 'Ada Keeper' })",
                ),
            }),
        )
        expect(kit.failures).toEqual([])
        const own = await scanApp(
            app({
                '../lib/ports.ts': 'export const auth = { updateProfile: async (..._a: unknown[]) => null }\n',
                'api/profile/route.ts': calling(
                    "import { auth } from '../../../lib/ports'\n",
                    "auth.updateProfile({ name: 'Ada Keeper' })",
                ),
            }),
        )
        expect(own.failures).toEqual([
            expect.stringMatching(/^acme: profile\/route\.ts POST sits under an exemption .*src\/adapters\/index\.ts/),
        ])
    })

    it("fails an app entry whose calls gate pins a callee: an app's gate names its calls", () => {
        const { exemptions, problems } = appExemptionsFrom(
            {
                files: {
                    'partner/ping/route.ts': {
                        reason: 'a liveness ping to the partner',
                        mustMatch: {
                            kind: 'calls',
                            callees: [{ kitFile: 'src/server-lib/cli-login.ts', name: 'redeemCliLoginCode' }],
                        },
                    },
                },
            },
            'acme/authz-exemptions.mjs',
        )
        expect(exemptions).toEqual({ files: {}, prefixes: {} })
        expect(problems).toEqual([
            expect.stringMatching(
                /^acme\/authz-exemptions\.mjs: files `partner\/ping\/route\.ts` has a calls gate whose callees are not all names/,
            ),
        ])
    })
})
