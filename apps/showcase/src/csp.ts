import type { NextRequest, NextResponse } from 'next/server'

/**
 * This app's strict Content-Security-Policy, SSSB's recipe `docs/recipes/csp.md` applied (safeinsights/sssb#453): every
 * page response allows only scripts that carry the request's nonce, and what those load (`'strict-dynamic'`). The
 * proxy (`src/proxy.ts`) makes a nonce per page request, hands it and the policy to the page on the REQUEST (`x-nonce`
 * for the locale layout's `cspNonce()`, `Content-Security-Policy` for Next, which puts the nonce on its own scripts),
 * and sends the policy on the response. A page is rendered per request here anyway (the layout reads the session), so a
 * nonce costs no static rendering.
 *
 * `devServer` adds `'unsafe-eval'`, which React's development build needs and a production build never gets. The
 * recipe sends `frame-ancestors 'none'`, which would refuse every framing of the app, its own included; the Simulator's
 * actor frames are this app's pages framed by this app, so the showcase sends `'self'`. `connect-src` allows every Clerk
 * development instance (`*.clerk.accounts.dev`), since the showcase names none; a deployment names its own host. The Clerk hosts are the ones a
 * Clerk development instance uses; a deployment names its own Frontend API host (the recipe says where to find it).
 */
export function contentSecurityPolicy(nonce: string, { devServer }: { devServer: boolean }): string {
    return [
        "default-src 'self'",
        `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${devServer ? " 'unsafe-eval'" : ''}`,
        // Mantine and Clerk write style attributes and <style> tags at run time.
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob: https://img.clerk.com",
        "font-src 'self' data:",
        "connect-src 'self' https://*.clerk.accounts.dev",
        // Clerk's bot protection; the Simulator's actor frames are this app's own pages.
        "frame-src 'self' https://challenges.cloudflare.com",
        "worker-src 'self' blob:",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'self'",
    ].join('; ')
}

/** A nonce: 16 random bytes, base64. */
export function newNonce(): string {
    return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
}

/**
 * Runs `next` (the page's routing: next-intl's middleware here) on the request with the nonce and the policy set on it,
 * and sends the policy on its response. The headers are set on the request itself, which next-intl copies into what it
 * hands the page, rather than on a rebuilt request: `new NextRequest(request, { headers })` would drop the request's
 * Next settings (`basePath`, `trailingSlash`), which only Next passes in. Setting them replaces any a client sent.
 */
export async function withContentSecurityPolicy(
    request: NextRequest,
    next: (request: NextRequest) => NextResponse | Promise<NextResponse>,
    { devServer }: { devServer: boolean },
): Promise<NextResponse> {
    const nonce = newNonce()
    const policy = contentSecurityPolicy(nonce, { devServer })
    request.headers.set('x-nonce', nonce)
    request.headers.set('content-security-policy', policy)
    const response = await next(request)
    response.headers.set('content-security-policy', policy)
    return response
}
