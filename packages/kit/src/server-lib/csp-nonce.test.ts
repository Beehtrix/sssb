import { describe, expect, it, vi } from 'vitest'
import { nonceFromPolicy, nonceFromRequestHeaders } from './csp-nonce'

/**
 * The request's Content-Security-Policy nonce for the locale layout (safeinsights/sssb#453): `x-nonce` first, else the
 * policy's `script-src`, else its `default-src`, and only a value a browser accepts as a nonce.
 */
const headers = (entries: Record<string, string>) => new Headers(entries)

vi.mock('next/headers', () => ({ headers: async () => new Headers({ 'x-nonce': 'bmV4dC1oZWFkZXJz' }) }))

describe('cspNonce', () => {
    it("reads the request's own headers", async () => {
        const { cspNonce } = await import('./csp-nonce')
        expect(await cspNonce()).toBe('bmV4dC1oZWFkZXJz')
    })
})

describe('nonceFromRequestHeaders', () => {
    it('answers the x-nonce header, trimmed, before the policy', () => {
        expect(
            nonceFromRequestHeaders(
                headers({ 'x-nonce': ' YWJj ', 'content-security-policy': "script-src 'nonce-b3RoZXI='" }),
            ),
        ).toBe('YWJj')
    })

    it("falls back to the policy's nonce, and is undefined with neither", () => {
        expect(
            nonceFromRequestHeaders(headers({ 'content-security-policy': "script-src 'self' 'nonce-YWJj+/=='" })),
        ).toBe('YWJj+/==')
        expect(nonceFromRequestHeaders(headers({}))).toBeUndefined()
    })

    it('answers nothing for an x-nonce that is not a nonce, rather than reading the policy instead', () => {
        for (const bad of ['', '"><script>', 'a b', 'x'.repeat(257), 'abc===']) {
            expect(
                nonceFromRequestHeaders(
                    headers({ 'x-nonce': bad, 'content-security-policy': "script-src 'nonce-YWJj'" }),
                ),
                bad,
            ).toBeUndefined()
        }
    })
})

describe('nonceFromPolicy', () => {
    it('reads script-src, else default-src, the first of a repeated directive, in any case', () => {
        expect(nonceFromPolicy("default-src 'nonce-ZGVm'; script-src 'self' 'nonce-c2Ny'")).toBe('c2Ny')
        expect(nonceFromPolicy("default-src 'self' 'nonce-ZGVm'")).toBe('ZGVm')
        expect(nonceFromPolicy("SCRIPT-SRC 'NONCE-YWJj'; script-src 'nonce-bGF0ZXI='")).toBe('YWJj')
        // A script-src without a nonce is the policy a browser applies, so default-src's is not read.
        expect(nonceFromPolicy("default-src 'nonce-ZGVm'; script-src 'self'")).toBeUndefined()
    })

    it('answers nothing for a nonce source that is not base64 or base64url', () => {
        expect(nonceFromPolicy("script-src 'nonce-a\"b'")).toBeUndefined()
        expect(nonceFromPolicy("style-src 'nonce-YWJj'")).toBeUndefined()
        expect(nonceFromPolicy('')).toBeUndefined()
    })
})
