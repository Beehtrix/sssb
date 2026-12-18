import createMiddleware from 'next-intl/middleware'
import { NextResponse } from 'next/server'
import { isDevServer, withAuthProxy } from '@sssb/kit/adapters/proxy'
import { routing } from '@sssb/kit/i18n/routing'
import { withContentSecurityPolicy } from './csp'

// Next 16 renamed middleware.ts -> proxy.ts. next-intl negotiates the locale on pages; an API route passes through.
// withAuthProxy runs this inside the auth provider's middleware in real mode, which SSSB's auth adapter needs. Every page
// gets this app's strict Content-Security-Policy (./csp.ts, SSSB's recipe docs/recipes/csp.md).
const locales = createMiddleware(routing)

export default withAuthProxy((request) => {
    const { pathname } = request.nextUrl
    const served = legacyServicePath(pathname)
    if (served !== null) {
        const url = request.nextUrl.clone()
        url.pathname = served
        return NextResponse.rewrite(url)
    }
    return isApiRoute(pathname)
        ? NextResponse.next()
        : withContentSecurityPolicy(request, locales, { devServer: isDevServer })
})

/**
 * The address the desk's job API had before it was this app, for a machine caller whose system cannot be changed
 * (SSSB's recipe docs/recipes/legacy-machine-api.md): `/api/v1/jobs` and what is under it is served by the `service/`
 * route of the same shape. A rewrite rather than a route of its own: under `service/` the caller is verified by
 * `withServiceCaller`, and the cross-site guard, which a machine's request would fail, is not asked for. Null for any
 * other path.
 */
function legacyServicePath(pathname: string): string | null {
    return pathname === '/api/v1/jobs' || pathname.startsWith('/api/v1/jobs/')
        ? `/api/service/jobs${pathname.slice('/api/v1/jobs'.length)}`
        : null
}

/** `/api` and what is under it; `/apiary` or `/api-docs` is a page like any other. */
function isApiRoute(pathname: string): boolean {
    return pathname === '/api' || pathname.startsWith('/api/')
}

export const config = {
    // Pages for the locale routing, and every API route, since the auth provider's middleware must see those too.
    // Outside `/api/`, a path with a dot in it (a static file) is left out, as is what is under `/_next/` and
    // `/_vercel/`. Each prefix ends at a slash, so a page named `/apiary` or `/_nextgen` still reaches the proxy.
    matcher: ['/((?!api(?:/|$)|_next/|_vercel/|.*\\..*).*)', '/api/:path*'],
}
