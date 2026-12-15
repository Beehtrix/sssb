import { RuleTester } from 'eslint'
import tseslint from 'typescript-eslint'
import { describe, expect, it } from 'vitest'
import sssb from '@sssb/eslint-plugin'
import { APP, lint } from './lint-text'

/**
 * Pins what `sssb/no-raw-request-origin` (@sssb/eslint-plugin) does and does not match, and where the repo's config
 * runs it. The visitor's origin and address come from @sssb/kit/adapters/edge-headers (safeinsights/sssb#131, #132):
 * behind SssbApp, `request.url`'s origin names the server's bind address and the first X-Forwarded-For entry is the
 * visitor's to write. Redirects, clones and strings of the request's own URL, and the URL through an alias, are
 * followed to where they go (safeinsights/sssb#242).
 */
RuleTester.describe = describe
RuleTester.it = it

const ruleTester = new RuleTester({ languageOptions: { ecmaVersion: 'latest', sourceType: 'module' } })

ruleTester.run('sssb/no-raw-request-origin', sssb.rules['no-raw-request-origin'], {
    valid: [
        // The path and the search parameters of the request's own URL are right.
        { code: "const p = new URL(request.url).searchParams.get('status')" },
        { code: 'const path = request.nextUrl.pathname' },
        { code: 'const path = new URL(request.url).pathname' },
        // In the app's proxy, a redirect or rewrite built against the request's URL: Next relativizes a same-origin
        // Location the proxy answers with.
        { code: "NextResponse.redirect(new URL('/en', request.url))", filename: 'apps/any-app/src/proxy.ts' },
        { code: "NextResponse.rewrite(new URL('/en/x', request.nextUrl))", filename: 'src/middleware.js' },
        // Not a request's headers: search parameters, the environment, a map, a parsed DSN.
        { code: "u.searchParams.get('host')" },
        { code: "process.env['HOST']" },
        { code: "config.get('host')" },
        { code: "dsn['host']" },
        { code: 'const { pathname, searchParams } = new URL(request.url)' },
        { code: 'const { pathname } = request.nextUrl' },
        { code: "const link = new URL('/x', publicOrigin(request))" },
        { code: 'sendOrgInvite({ baseUrl: publicOrigin(request) })' },
        // Headers that name nothing about the visitor's host or address.
        { code: "request.headers.get('content-type')" },
        { code: "request.headers.get('x-forwarded-hostname')" },
        { code: "const h = { 'x-forwarded-for': '1.2.3.4' }" },
        // A name held elsewhere gets past, as any alias does.
        { code: 'request.headers.get(name)' },
        { code: 'request.headers.get(`x-forwarded-${part}`)' },
        // An origin that is not the request's.
        { code: 'const o = new URL(link).origin' },
        { code: 'const o = window.location.origin' },
        // A `.url` or `.nextUrl` on something not named like the request is someone else's URL: reading its origin,
        // building on it, or passing it as a base is correct code (an allowlist check, a pagination link, a webhook).
        { code: "if (new URL(body.url).hostname !== 'ok.example') throw new Error('refused')" },
        { code: 'const loc = new URL(response.url).origin' },
        { code: 'const o = new URL(webhook.url).host' },
        { code: 'const { origin } = new URL(row.url)' },
        { code: 'const o = data.nextUrl.origin' },
        { code: "const next = new URL('?page=2', upstream.url)" },
        { code: "const next = new URL('?page=2', page.nextUrl)" },
        { code: 'sendOrgInvite({ baseUrl: config.url })' },
        { code: 'const o = new URL(pullRequest.url).origin' },
        { code: 'const o = new URL(accessRequest.url).host' },
    ],
    invalid: [
        ...[
            'x-forwarded-for',
            'X-Forwarded-For',
            'x-forwarded-host',
            'x-forwarded-proto',
            'x-forwarded-port',
            'x-real-ip',
            'x-client-ip',
            'cf-connecting-ip',
            'true-client-ip',
            'forwarded',
            'host',
            'CloudFront-Viewer-Address',
            'x-sssb-viewer-address',
        ].map((name) => ({ code: `request.headers.get('${name}')`, errors: [{ messageId: 'header' }] })),
        { code: "(await headers()).get('x-forwarded-for')", errors: [{ messageId: 'header' }] },
        { code: "headers().get('x-forwarded-for')", errors: [{ messageId: 'header' }] },
        { code: "headersList.get('x-forwarded-host')", errors: [{ messageId: 'header' }] },
        { code: "requestHeaders.get('X-Real-IP')", errors: [{ messageId: 'header' }] },
        { code: "request.headers.has('x-real-ip')", errors: [{ messageId: 'header' }] },
        { code: 'request.headers.get(`x-forwarded-for`)', errors: [{ messageId: 'header' }] },
        { code: "req.headers['x-forwarded-for']", errors: [{ messageId: 'header' }] },
        { code: 'const o = new URL(request.url).origin', errors: [{ messageId: 'origin' }] },
        { code: 'const o = new URL(req.url).host', errors: [{ messageId: 'origin' }] },
        { code: 'const o = new URL(request.url).hostname', errors: [{ messageId: 'origin' }] },
        { code: 'const o = request.nextUrl.origin', errors: [{ messageId: 'origin' }] },
        { code: 'const o = request.nextUrl.host', errors: [{ messageId: 'origin' }] },
        { code: 'const o = request.nextUrl.href', errors: [{ messageId: 'origin' }] },
        { code: 'const o = new URL(request.url).href', errors: [{ messageId: 'origin' }] },
        { code: 'const { origin } = new URL(request.url)', errors: [{ messageId: 'origin' }] },
        { code: 'const { host: h } = request.nextUrl', errors: [{ messageId: 'origin' }] },
        {
            code: "const link = new URL('/en/accept-invite', request.url).toString()",
            errors: [{ messageId: 'origin' }],
        },
        { code: "const link = new URL('/en', request.nextUrl)", errors: [{ messageId: 'origin' }] },
        { code: 'sendOrgInvite({ baseUrl: request.url })', errors: [{ messageId: 'origin' }] },
        // The request under the other names it goes by.
        { code: 'const o = new URL(ctx.request.url).origin', errors: [{ messageId: 'origin' }] },
        { code: 'const o = nextRequest.nextUrl.host', errors: [{ messageId: 'origin' }] },
        { code: 'const o = new URL(_req.url).origin', errors: [{ messageId: 'origin' }] },
        { code: "const link = new URL('/en', ctx.req.url)", errors: [{ messageId: 'origin' }] },
        { code: 'sendOrgInvite({ baseUrl: req.url })', errors: [{ messageId: 'origin' }] },
        // Outside the proxy, Next does not relativize a redirect: a route handler's would send the visitor to the
        // server's bind address.
        ...[
            "NextResponse.redirect(new URL('/en/dashboard', request.url))",
            "Response.redirect(new URL('/en', request.url), 307)",
            "NextResponse.rewrite(new URL('/en/x', request.nextUrl))",
        ].map((code) => ({
            code,
            filename: 'apps/any-app/src/app/api/callback/route.ts',
            errors: [{ messageId: 'origin' }],
        })),
        // A file named like the proxy that is not Next's proxy: a route handler's wrapper, the framework's own.
        ...[
            'apps/any-app/src/lib/auth/middleware.ts',
            'apps/any-app/src/app/proxy.ts',
            'packages/kit/src/adapters/proxy.ts',
        ].map((filename) => ({
            code: "NextResponse.redirect(new URL('/sign-in', request.url))",
            filename,
            errors: [{ messageId: 'origin' }],
        })),
        // The proxy keeps the origin and the baseUrl forms.
        {
            code: "const host = new URL('/en', request.url).host",
            filename: 'apps/any-app/src/proxy.ts',
            errors: [{ messageId: 'origin' }],
        },
        {
            code: "request.headers.get('x-forwarded-for')",
            filename: 'apps/any-app/src/proxy.ts',
            errors: [{ messageId: 'header' }],
        },
    ],
})

describe("where the repo's config runs sssb/no-raw-request-origin", () => {
    const READS = "export const from = (request: Request) => request.headers.get('x-forwarded-for')\n"
    const rule = 'sssb/no-raw-request-origin'
    const fired = async (path: string) => (await lint(path, READS)).some((f) => f.rule === rule)

    it.each([
        `${APP}/src/app/api/things/route.ts`,
        `${APP}/src/domain/rate-limit.ts`,
        `${APP}/src/components/Banner.ts`,
        'packages/kit/src/server-lib/anything.ts',
        'packages/kit/test-fixture/api/anything.ts',
    ])('fires in %s', async (path) => {
        expect(await fired(path)).toBe(true)
    })

    it.each([
        // A test builds the requests it sends.
        `${APP}/src/app/api/things/route.test.ts`,
        // The one module that reads them.
        'packages/kit/src/adapters/edge-headers.ts',
    ])('does not fire in %s', async (path) => {
        expect(await fired(path)).toBe(false)
    })

    // Through the repo's TypeScript parser and its scope analysis, as an app's route handler is linted.
    const CLONED =
        "import type { NextRequest } from 'next/server'\n" +
        'export function GET(request: NextRequest): Response {\n' +
        '    const url = request.nextUrl.clone()\n' +
        "    url.pathname = '/en/dashboard'\n" +
        '    return Response.redirect(url)\n' +
        '}\n'
    const REBUILT = CLONED.replace('request.nextUrl.clone()', 'new URL(request.url)')
    it.each([
        ['a clone', `${APP}/src/app/api/things/route.ts`, CLONED, 1],
        ['a new URL', `${APP}/src/app/api/things/route.ts`, REBUILT, 1],
        ['a clone', `${APP}/src/proxy.ts`, CLONED, 0],
        ['a new URL', `${APP}/src/proxy.ts`, REBUILT, 0],
    ])('counts a redirect to %s of the request URL in %s', async (_, path, code, times) => {
        expect((await lint(path, code)).filter((f) => f.rule === rule)).toHaveLength(times)
    })
})

// The review of the first cut of the redirect forms (each snippet one it reported or missed), and TypeScript's
// wrappers, which need typescript-eslint's parser.
const tsRuleTester = new RuleTester({
    languageOptions: { parser: tseslint.parser, ecmaVersion: 'latest', sourceType: 'module' },
})
const ROUTE = 'apps/any-app/src/app/api/callback/route.ts'
const PROXY = 'apps/any-app/src/proxy.ts'
const inFunction = (code: string) => `async function f(request, req, ctx) { ${code} }`

tsRuleTester.run('sssb/no-raw-request-origin, followed', sssb.rules['no-raw-request-origin'], {
    valid: [
        // A URL that is not the request's, whatever its object is called: `new URL(<x>.url)` is the request's only
        // when <x> is named like a request.
        ...[
            "const url = new URL(row.url); url.searchParams.set('utm', 'x'); return url.toString()",
            "const u = new URL(webhook.url); await fetch(u.toString(), { method: 'POST' })",
            "const url = new URL(body.url); if (url.hostname !== 'ok.example') throw 1",
            'const loc = new URL(response.url); if (loc.origin !== expected) throw 1',
            'const h = new URL(body.url).hostname',
            "const loc = new URL(res.headers.get('location'), upstream.url)",
            'NextResponse.redirect(new URL(session.url))',
            'const u = new URL(session.url); return NextResponse.redirect(u)',
            'String(new URL(cfg.url))',
            'new URL(link.url).toString()',
            'sendOrgInvite({ baseUrl: config.url })',
            // A domain object whose name ends in "request" is not one.
            'redirect(accessRequest.url)',
            'redirect(pullRequest.url)',
            'const dataRequest = await load(id); return NextResponse.redirect(dataRequest.url)',
            // A nextUrl that is not a request's, handed to a redirect.
            'router.redirect(state.nextUrl)',
            // A clone used for its query alone.
            "const u = request.nextUrl.clone(); u.searchParams.delete('x'); const qs = u.searchParams.toString()",
            // The visitor's origin, the path and the query.
            "NextResponse.redirect(new URL('/en/dashboard' + request.nextUrl.search, publicOrigin(request)))",
            'const u = new URL(request.url); return Response.json({ next: u.pathname + u.search })',
            "const u = (new URL(request.url) as URL)!; if (u!.pathname === '/x') g((u as URL).searchParams)",
        ].map((code) => ({ code: inFunction(code), filename: ROUTE })),
        // In the proxy Next relativizes the Location however it was built: a string of the request's URL, and a URL
        // on it whose every use is a redirect's argument or its path and query.
        ...[
            'const u = request.nextUrl.clone(); return NextResponse.redirect(u.toString())',
            'const u = request.nextUrl; return NextResponse.redirect(u.href)',
            "return NextResponse.redirect(new URL('/x', request.url).toString())",
            'return NextResponse.redirect(request.nextUrl.clone().toString())',
            "const login = new URL('/login', request.url); login.searchParams.set('from', request.nextUrl.pathname); " +
                'return NextResponse.redirect(login)',
            "const u = new URL('/x', request.url) as URL; return NextResponse.redirect(u!)",
        ].map((code) => ({ code: inFunction(code), filename: PROXY })),
        // safeinsights/sssb#242's review of the abandoned branch: a `nextUrl` on anything but the request is someone
        // else's, a clone used for its path or query, or handed to a function of the app's own, is fine.
        ...[
            'const o = new URL(data.nextUrl).origin',
            'const s = page.nextUrl.toString()',
            'const c = state.nextUrl.clone(); return NextResponse.redirect(c)',
            "const q = request.nextUrl.clone().searchParams.get('q')",
            'const { searchParams } = request.nextUrl.clone()',
            'return parseFilters(request.nextUrl.clone())',
            // A log line is not a link a visitor follows.
            'console.log(request.url)',
            'console.warn(`bad redirect from ${request.nextUrl}`)',
            "console.error('at', String(new URL(request.url)))",
            // The string request.url used as a string, not as a base.
            'return Response.json({ at: request.url })',
            "if (request.url.endsWith('/x')) return null",
            // The visitor's origin as the base, the request's path on it.
            "const base = publicOrigin(request); return NextResponse.redirect(new URL('/dash', base))",
        ].map((code) => ({ code: inFunction(code), filename: ROUTE })),
        // A route handler's first parameter is the request, by any name, but only a handler Next calls with it.
        { code: 'export function helper(r) { return new URL(r.url).origin }', filename: ROUTE },
        { code: 'function POST(r) { return new URL(r.url).origin }', filename: ROUTE },
        { code: 'export function POST(r, { params }) { return new URL(params.url).origin }', filename: ROUTE },
        // The proxy builds its redirects on the request's URL however it likes: reassigned on a branch, chosen by a
        // ternary, handed to a helper of its own.
        ...[
            "let target = new URL('/sign-in', req.url); if (a) target = new URL('/admin', req.url); return NextResponse.redirect(target)",
            "return NextResponse.redirect(a ? new URL('/x', req.url) : new URL('/y', req.url))",
            "return redirectWithCookies(new URL('/x', request.url), res)",
            "const base = request.url; return NextResponse.redirect(new URL('/dash', base))",
            "return NextResponse.rewrite(new URL('/x', request.url), { headers })",
        ].map((code) => ({ code: inFunction(code), filename: PROXY })),
        // Round 1's false positives (safeinsights/sssb#566): the URL as a string for the server's own use (a cache key,
        // a rebuilt request, a log line, a check), a redirect in a module that is not a route handler's file (a
        // proxy's helper), an origin written over before use, an exported GET outside a route file, and a local
        // named like the request.
        ...[
            'const k = new URL(request.url).toString(); return memo.has(k)',
            'return memo.get(`${request.method}:${request.nextUrl}`)',
            'const u = request.nextUrl.clone(); return handler(new Request(u.toString(), request))',
            'log.warn(`bad request ${request.nextUrl}`)',
            "if (request.nextUrl.clone().toString().includes('/api/')) return null",
            'const s = String(new URL(request.url)); return s.length',
            'const pub = new URL(publicOrigin(request)); const u = request.nextUrl.clone(); u.protocol = pub.protocol; u.host = pub.host; return NextResponse.redirect(u)',
            "const u = request.nextUrl.clone(); u.href = publicOrigin(request) + '/x'; return NextResponse.redirect(u)",
            'const request = await getPersonalDataRequest(id); return NextResponse.redirect(request.url)',
        ].map((code) => ({ code: inFunction(code), filename: ROUTE })),
        {
            code: "export function withLocale(req) { const url = req.nextUrl.clone(); url.pathname = '/en' + url.pathname; return NextResponse.redirect(url) }",
            filename: 'apps/any-app/src/lib/proxy/locale.ts',
        },
        {
            code: 'export function withAuth(request) { return NextResponse.redirect(request.nextUrl.clone()) }',
            filename: 'apps/any-app/src/middlewares/with-auth.ts',
        },
        {
            code: 'export async function GET(cfg) { return fetch(new URL(cfg.path, cfg.url)) }\nexport function POST(page) { return page.nextUrl.toString() }',
            filename: 'apps/any-app/src/lib/http.ts',
        },
        { code: inFunction('return new NextRequest(request.nextUrl.toString(), { headers: h })'), filename: PROXY },
        { code: inFunction('return inner(new Request(`${request.nextUrl}`, request))'), filename: PROXY },
        // Round 2 (safeinsights/sssb#566): an alias's `href` is a string of it like any other, followed; a wrapper's
        // function's parameter is the wrapper's to say; a `location` key that is no header; the request's URL carried
        // in another link's query.
        { code: inFunction('const u = request.nextUrl; return (u as URL).href'), filename: ROUTE },
        { code: inFunction("const u = request.nextUrl.clone(); res.headers.set('x-url', u.href)"), filename: PROXY },
        {
            code: inFunction("const login = new URL('/login', request.url); res.headers.set('x-next', login.href)"),
            filename: PROXY,
        },
        {
            code: inFunction('const u = new URL(request.url); console.log(u.href); return cache.get(u.href)'),
            filename: ROUTE,
        },
        { code: 'export const POST = withJsonBody(async (body) => new URL(body.url).hostname)', filename: ROUTE },
        {
            code: inFunction(
                'logger.info({ location: request.url }); new URLSearchParams().set("location", request.url)',
            ),
            filename: ROUTE,
        },
        { code: inFunction("return NextResponse.redirect('/sign-in?next=' + request.url)"), filename: ROUTE },
        { code: inFunction('return NextResponse.redirect(`/sign-in?next=${request.nextUrl}`)'), filename: ROUTE },
        // A string of it built in the proxy, for any use but its origin.
        {
            code: inFunction("const link = new URL('/en', request.url).toString(); res.headers.set('x-url', link)"),
            filename: PROXY,
        },
        // safeinsights/sssb#588: a `url` or `nextUrl` destructured from something that is not the request, from the request
        // and used for its path, query or as a plain string, written over before use, written again, or a parameter of
        // a function Next does not call with the request (a helper, a wrapper's function, a verb outside a route file).
        ...[
            'const { url } = row; return new URL(url).origin',
            'const { nextUrl } = page; return nextUrl.origin',
            'const { nextUrl } = request; return nextUrl.pathname + nextUrl.search',
            'const { nextUrl: { pathname, searchParams } } = request; return pathname + searchParams',
            'const { url } = request; return Response.json({ at: url })',
            "const { url } = request; return new URL(url).searchParams.get('q')",
            'const { nextUrl } = request; return (nextUrl as URL).href',
            'const { nextUrl } = request; const u = nextUrl.clone(); u.host = publicHost; return NextResponse.redirect(u)',
            "const { nextUrl: n } = request; n.host = publicHost; n.pathname = '/x'; return NextResponse.redirect(n)",
            'let { url } = request; url = publicOrigin(request); return new URL(url).origin',
            // Round 1's review: a clone or a copy of a destructured binding is judged with the binding, as an alias's is.
            'const { nextUrl: n } = request; n.host = publicHost; return NextResponse.redirect(n.clone())',
            'const { nextUrl: n } = request; n.host = publicHost; return NextResponse.redirect(new URL(n))',
            'const { nextUrl } = request; nextUrl.host = publicHost; return NextResponse.redirect(nextUrl.clone())',
            'const { nextUrl: n } = request; const key = n.clone().href; return cache.get(key)',
            // ... and a copy written over, with no other use of its source.
            'const u = request.nextUrl; const t = new URL(u); t.host = publicHost; return NextResponse.redirect(t)',
            'console.log(((({ url }) => url) as any)(request))',
        ].map((code) => ({ code: inFunction(code), filename: ROUTE })),
        { code: 'export function helper({ url }: Request) { return new URL(url).origin }', filename: ROUTE },
        {
            code: 'export function GET(r: Request, { url }: { url: string }) { return new URL(url).origin }',
            filename: ROUTE,
        },
        { code: 'export const GET = withPortErrors(async ({ url }) => new URL(url).origin)', filename: ROUTE },
        {
            code: 'export function GET({ nextUrl }: NextRequest) { return nextUrl.origin }',
            filename: 'apps/any-app/src/lib/http.ts',
        },
        // In the proxy a redirect built on a destructured URL stays on the visitor's host, as one on `request.url` does.
        ...[
            'const { nextUrl } = request; return NextResponse.redirect(nextUrl.clone())',
            "const { url } = request; return NextResponse.redirect(new URL('/x', url))",
        ].map((code) => ({ code: inFunction(code), filename: PROXY })),
        // Headers held under a name that does not say so, read for a header that names nothing of the visitor.
        { code: "const h = await headers(); h.get('content-type')", filename: ROUTE },
        { code: "const m = new Map(); m.get('host')", filename: ROUTE },
        { code: "let h = await headers(); h = other; h.get('host')", filename: ROUTE },
    ],
    invalid: [
        ...[
            // Through TypeScript's wrappers, on the use and on the initial value.
            'const url = new URL(request.url); return Response.redirect(url!)',
            'const url = new URL(request.url); return Response.redirect(url as unknown as string)',
            'const u = request.nextUrl!; return NextResponse.redirect(u)',
            'const u = new URL(request.url) as URL; return Response.redirect(String(u))',
            'const u = new URL(request.url) satisfies URL; return Response.redirect(u.toString())',
            'const u = request.nextUrl; return u?.origin',
            // Concatenated with a string.
            "const url = new URL(request.url); return Response.redirect(url + '')",
            "const url = new URL(request.url); return new Response(null, { status: 302, headers: { Location: '' + url } })",
            // A clone handed straight to a redirect.
            'return Response.redirect(request.nextUrl.clone())',
            // An alias of an alias.
            'const u = request.nextUrl; const v = u; return Response.redirect(v)',
            // The string request.url, into a redirect as a string of itself.
            'redirect(`${request.url}`)',
            'redirect(String(request.url))',
        ].map((code) => ({ code: inFunction(code), filename: ROUTE, errors: [{ messageId: 'origin' as const }] })),
        // In the proxy, a URL on the request with a use that is not a redirect's, and a string of one sent elsewhere.
        ...[].map((code) => ({ code: inFunction(code), filename: PROXY, errors: [{ messageId: 'origin' as const }] })),

        // safeinsights/sssb#242: the request's URL through an alias of its string, into a base.
        ...[
            "const base = request.url; return NextResponse.redirect(new URL('/dash', base))",
            "const base = request.nextUrl; const l = new URL('/x', base); return Response.json({ l })",
            'const { nextUrl } = request; return NextResponse.redirect(nextUrl.clone())',
            'const u = new globalThis.URL(request.url); return u.origin',
            'const p = request.nextUrl.protocol',
            'const { port } = new URL(request.url)',
            "return NextResponse.redirect(new URL('/x', request.url))",
        ].map((code) => ({ code: inFunction(code), filename: ROUTE, errors: [{ messageId: 'origin' as const }] })),
        // Round 1's misses (safeinsights/sssb#566): a hand-written redirect, a clone of an alias, a string of the URL
        // into a redirect.
        ...[
            'return new Response(null, { status: 303, headers: { Location: request.url } })',
            "const res = new Response(null, { status: 302 }); res.headers.set('Location', request.url); return res",
            "const url = request.nextUrl; const u = url.clone(); u.pathname = '/x'; return Response.redirect(u)",
            'const s = String(new URL(request.url)); return Response.redirect(s)',
            "const s = `${request.nextUrl}`; return NextResponse.redirect(s + '?x=1')",
        ].map((code) => ({ code: inFunction(code), filename: ROUTE, errors: [{ messageId: 'origin' as const }] })),
        // Round 2 (safeinsights/sssb#566): the request taken from where it is held, a port or protocol written (the host
        // is still the server's), and an `href` read off the source into a helper's redirect, as the shipped rule had them.
        ...[
            "const req = ctx.req; return new URL('/x', req.url)",
            'const { request } = ctx; return new URL(request.url).origin',
            "const u = new URL('/cb', request.url); u.protocol = 'https:'; return { redirect_uri: u.toString() }",
            "const u = new URL('/cb', request.url); u.port = ''; return u",
        ].map((code) => ({
            code: `async function f(ctx) { ${code} }`,
            filename: 'apps/any-app/src/lib/helper.ts',
            errors: [{ messageId: 'origin' as const }],
        })),
        {
            code: inFunction('return NextResponse.redirect(request.nextUrl.href)'),
            filename: 'apps/any-app/src/lib/helper.ts',
            errors: [{ messageId: 'origin' as const }],
        },
        // Its handler exported by a specifier.
        ...['function handler(r) { return Response.redirect(r.url) }\nexport { handler as GET }'].map((code) => ({
            code,
            filename: ROUTE,
            errors: [{ messageId: 'origin' as const }],
        })),
        {
            code: inFunction("let h = request.headers; return h.get('x-forwarded-for')"),
            filename: ROUTE,
            errors: [{ messageId: 'header' as const }],
        },
        // A route handler's first parameter is the request, by any name.
        ...[
            'export function POST(r) { return new URL(r.url).origin }',
            'export async function GET(incoming) { return Response.redirect(incoming.nextUrl.clone()) }',
            'export const PUT = async (r) => NextResponse.redirect(new URL("/x", r.url))',
        ].map((code) => ({ code, filename: ROUTE, errors: [{ messageId: 'origin' as const }] })),
        // safeinsights/sssb#588: a `url` or `nextUrl` destructured from the request, under its own name or another, with
        // a default, or its parts destructured in place.
        ...[
            'const { url } = request; return new URL(url).origin',
            'const { url: u } = request; return Response.redirect(u)',
            "const { url = '' } = request; return new URL('/x', url)",
            'const { url } = ctx.request; const base = url; return sendOrgInvite({ baseUrl: base })',
            'const { nextUrl } = request; return nextUrl.origin',
            'const { nextUrl: n } = req; return NextResponse.redirect(n)',
            "const { nextUrl } = request; const c = nextUrl.clone(); c.pathname = '/x'; return Response.redirect(c)",
            'const { nextUrl } = request; return NextResponse.redirect(nextUrl.href)',
            'const { nextUrl: { origin } } = request; return origin',
            'const { nextUrl: { host: h } = fallback } = request; return h',
            'const { nextUrl } = request; const { hostname } = nextUrl; return hostname',
            'const { nextUrl: n } = request; return NextResponse.redirect(new URL(n))',
            'const { url } = request; const copy = new URL(url); return copy.host',
            // A copy of an alias is the same URL again.
            'const u = request.nextUrl; return new URL(u).origin',
            // Round 2's review: a host written over on a copy or a clone is that object's, not its source's.
            "const url = request.url; const t = new URL(url); t.host = upstream; await fetch(t); return NextResponse.redirect(new URL('/done', url))",
            'const url = request.url; const t = new URL(url); t.hostname = upstream; await fetch(t); return Response.redirect(url)',
            'const u = request.nextUrl; const t = new URL(u); t.host = upstream; await fetch(t); return NextResponse.redirect(u)',
            'const u = request.nextUrl; const t = u.clone(); t.host = upstream; await fetch(t); return NextResponse.redirect(u)',
            "const { url } = request; const t = new URL(url); t.host = upstream; await fetch(t); return NextResponse.redirect(new URL('/done', url))",
        ].map((code) => ({ code: inFunction(code), filename: ROUTE, errors: [{ messageId: 'origin' as const }] })),
        // ... and a route handler's first parameter destructured the same way.
        ...[
            'export function GET({ url }: Request) { return new URL(url).origin }',
            'export function GET({ nextUrl }: NextRequest) { return nextUrl.origin }',
            'export async function POST({ url }: Request) { return Response.redirect(new URL(url)) }',
            'export const PUT = async ({ nextUrl: { host } }: NextRequest) => host',
            'export function DELETE({ url }: Request = fallback) { return new URL(url).host }',
            'function handler({ nextUrl }: NextRequest) { return Response.redirect(nextUrl.clone()) }\nexport { handler as GET }',
        ].map((code) => ({ code, filename: ROUTE, errors: [{ messageId: 'origin' as const }] })),
        // Headers held under a name that does not say so.
        ...[
            "const h = await headers(); return h.get('host')",
            "const hdrs = request.headers; return hdrs.get('x-forwarded-for')",
            "const h = headers(); return h.has('x-real-ip')",
            "const raw = req.headers; return raw['x-forwarded-for']",
        ].map((code) => ({ code: inFunction(code), filename: ROUTE, errors: [{ messageId: 'header' as const }] })),
    ],
})
