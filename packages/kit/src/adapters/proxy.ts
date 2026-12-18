import type { NextFetchEvent, NextProxy, NextRequest } from 'next/server'
import { guardsLocalHosts, refuseNonLocalDevHost } from './dev-host'
import { isSimulated } from './run-mode'

/** Whether this server is `next dev` (./run-mode.ts), for a proxy's policy that differs there (`docs/recipes/csp.md`). */
export { isDevServer } from './run-mode'

type ProxyResult = Awaited<ReturnType<NextProxy>>

/**
 * The app's request proxy (`src/proxy.ts`, Next's `proxy` file convention) with what SSSB's auth adapter needs around
 * it. In real mode that is Clerk's middleware, without which the Clerk adapter's `auth()` refuses every request: the
 * app's proxy runs inside it (./real/clerk-proxy.ts). In simulated mode the app's proxy runs as it is, and no Clerk
 * code is loaded: the real half is reached only by `import()`, on the first request in real mode.
 *
 * The app's proxy still decides what each path gets (locale routing on pages, nothing on an API route); the app's
 * `config.matcher` must send it every page AND every `/api/...` route, since Clerk needs to see both. (The starter's
 * matcher leaves out a page path with a dot in it, so a page path has none.) Next runs a
 * proxy on the Node.js runtime, so the `import()` here is an ordinary one.
 *
 * On a simulated server that is not a hosted demo (a developer's `next dev`, an e2e build) it also refuses, before the
 * app's proxy runs, a request addressed to a host name a DNS server could point at the developer's machine
 * (./dev-host.ts): the guard against a rebound page driving the simulated world, its pages and its Simulator alike,
 * which signs anyone in without a credential.
 *
 * Use it as the default export of `src/proxy.ts`:
 *
 *     export default withAuthProxy((request) => locales(request))
 */
export function withAuthProxy(proxy: NextProxy): (request: NextRequest, event: NextFetchEvent) => Promise<ProxyResult> {
    const wrapped: NextProxy = (request, event) => {
        forgetClientNonce(request)
        return proxy(request, event)
    }
    return guarded(wrapped)
}

/**
 * The request headers `cspNonce()` (`@sssb/kit/server-lib/csp-nonce`) reads the page's nonce from, which only the app's
 * proxy may set (safeinsights/sssb#453). A client can send them too, so they are deleted before the app's proxy runs:
 * an app that sends a nonce policy sets them again, and one that does not hands its pages none. A page request the
 * app's proxy passes to next-intl, as the generated app's does, reaches the page without them; one it answers with a
 * bare `NextResponse.next()` keeps the headers the client sent, which only that client's own response ever reads.
 */
function forgetClientNonce(request: NextRequest): void {
    request.headers.delete('x-nonce')
    request.headers.delete('content-security-policy')
}

function guarded(proxy: NextProxy): (request: NextRequest, event: NextFetchEvent) => Promise<ProxyResult> {
    if (isSimulated) {
        return async (request, event) =>
            (guardsLocalHosts ? refuseNonLocalDevHost(request) : null) ?? proxy(request, event)
    }
    let real: Promise<(request: NextRequest, event: NextFetchEvent) => Promise<ProxyResult>> | undefined
    return async (request, event) => {
        // A failed load is forgotten, so the next request tries again rather than failing until a restart.
        real ??= import('./real/clerk-proxy')
            .then(({ withClerk }) => withClerk(proxy))
            .catch((error: unknown) => {
                real = undefined
                throw error
            })
        return (await real)(request, event)
    }
}
