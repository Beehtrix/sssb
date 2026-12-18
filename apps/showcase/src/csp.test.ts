// @vitest-environment node -- a browser-like environment forbids setting `cookie` on a Request, which this test checks.
import { NextRequest, NextResponse } from 'next/server'
import { describe, expect, it } from 'vitest'
import { contentSecurityPolicy, newNonce, withContentSecurityPolicy } from './csp'

/** This app's strict Content-Security-Policy (SSSB's recipe `docs/recipes/csp.md`, safeinsights/sssb#453). */
describe('the strict policy', () => {
    it('allows scripts by nonce and what they load, and eval only on `next dev`', () => {
        const production = contentSecurityPolicy('YWJj', { devServer: false })
        expect(production).toContain("script-src 'self' 'nonce-YWJj' 'strict-dynamic';")
        expect(production).not.toContain("'unsafe-eval'")
        expect(production).not.toMatch(/script-src[^;]*'unsafe-inline'/)
        for (const directive of [
            "object-src 'none'",
            "base-uri 'self'",
            "form-action 'self'",
            "frame-ancestors 'self'",
        ]) {
            expect(production).toContain(directive)
        }
        expect(contentSecurityPolicy('YWJj', { devServer: true })).toContain("'strict-dynamic' 'unsafe-eval';")
    })

    it('makes a fresh base64 nonce of 16 bytes each time', () => {
        const nonces = new Set(Array.from({ length: 50 }, () => newNonce()))
        expect(nonces.size).toBe(50)
        for (const nonce of nonces) expect(atob(nonce)).toHaveLength(16)
    })

    it('hands the nonce and the policy to the page on the request, and sends the policy on the response', async () => {
        let seen: NextRequest | undefined
        const response = await withContentSecurityPolicy(
            new NextRequest('https://app.example/en', { headers: { cookie: 'a=b' } }),
            (request) => {
                seen = request
                return NextResponse.next({ request: { headers: request.headers } })
            },
            { devServer: false },
        )
        const policy = response.headers.get('content-security-policy') ?? ''
        const nonce = seen?.headers.get('x-nonce') ?? ''
        expect(nonce).not.toBe('')
        expect(policy).toContain(`'nonce-${nonce}'`)
        expect(seen?.headers.get('content-security-policy')).toBe(policy)
        // The rest of the request goes on as it came.
        expect(seen?.headers.get('cookie')).toBe('a=b')
        expect(seen?.nextUrl.pathname).toBe('/en')
    })
})
