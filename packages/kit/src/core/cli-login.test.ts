import { describe, expect, test } from 'vitest'
import {
    cliLoginRequestFrom,
    isCliLoginChallenge,
    isCliLoginVerifier,
    loopbackRedirect,
    loopbackRedirectWith,
} from './cli-login'

describe('a loopback redirect (RFC 8252)', () => {
    test.each(['http://127.0.0.1:53682/callback', 'http://[::1]:8080/callback', 'http://127.0.0.1:65535/callback'])(
        'takes %s',
        (value) => {
            expect(loopbackRedirect(value)).toBe(value)
        },
    )

    test.each([
        ['localhost, which a resolver may point anywhere', 'http://localhost:1/callback'],
        ['https', 'https://127.0.0.1:1/callback'],
        ['an upper-case scheme', 'HTTP://127.0.0.1:1/callback'],
        ['another address', 'http://127.0.0.2:1/callback'],
        ['an IPv4-mapped IPv6 form', 'http://[::ffff:127.0.0.1]:1/callback'],
        ['no port', 'http://127.0.0.1/callback'],
        ['port 0', 'http://127.0.0.1:0/callback'],
        ['port 65536', 'http://127.0.0.1:65536/callback'],
        ['a zero-padded port', 'http://127.0.0.1:080/callback'],
        ['no path', 'http://127.0.0.1:1'],
        ['an empty segment, read as another host by some local servers', 'http://127.0.0.1:1//evil.test/'],
        ['another path', 'http://127.0.0.1:1/cb'],
        ['a trailing slash', 'http://127.0.0.1:1/callback/'],
        [
            'a host in the path, which a local path-style proxy would forward to',
            'http://127.0.0.1:1/evil.test/callback',
        ],
        ['a dot segment', 'http://127.0.0.1:1/./callback'],
        ['a dot-dot segment', 'http://127.0.0.1:1/a/../callback'],
        ['a query', 'http://127.0.0.1:1/callback?x=1'],
        ['a fragment', 'http://127.0.0.1:1/callback#x'],
        ['a user', 'http://u@127.0.0.1:1/callback'],
        ['a percent-encoding', 'http://127.0.0.1:1/call%62ack'],
        ['a backslash', 'http://127.0.0.1:1/call\\back'],
        ['white space', 'http://127.0.0.1:1/call back'],
        ['too long', `http://127.0.0.1:1/${'a'.repeat(200)}`],
    ])('refuses %s', (_, value) => {
        expect(loopbackRedirect(value)).toBe(null)
    })

    test('carries its parameters in a query of its own', () => {
        expect(loopbackRedirectWith('http://127.0.0.1:1/callback', { code: 'c', state: 's&t' })).toBe(
            'http://127.0.0.1:1/callback?code=c&state=s%26t',
        )
        expect(() => loopbackRedirectWith('https://evil.test/cb', { code: 'c' })).toThrow()
    })
})

describe('PKCE', () => {
    test('a challenge is S256: 43 base64url characters', () => {
        expect(isCliLoginChallenge('A'.repeat(43))).toBe(true)
        for (const value of ['A'.repeat(42), 'A'.repeat(44), `${'A'.repeat(42)}=`, `${'A'.repeat(42)}+`, 7]) {
            expect(isCliLoginChallenge(value)).toBe(false)
        }
    })

    test('a verifier is 43 to 128 unreserved characters', () => {
        expect(isCliLoginVerifier('a'.repeat(43))).toBe(true)
        expect(isCliLoginVerifier('a.b_c~d-'.repeat(16))).toBe(true)
        for (const value of ['a'.repeat(42), 'a'.repeat(129), `${'a'.repeat(42)} `]) {
            expect(isCliLoginVerifier(value)).toBe(false)
        }
    })
})

describe("the approval page's request", () => {
    const query = (over: Record<string, string>) =>
        new URLSearchParams({
            redirect_uri: 'http://127.0.0.1:1/callback',
            code_challenge: 'A'.repeat(43),
            code_challenge_method: 'S256',
            state: 's',
            label: 'laptop',
            ...over,
        })

    test('reads a well-formed one', () => {
        expect(cliLoginRequestFrom(query({}))).toEqual({
            ok: true,
            request: {
                redirectUri: 'http://127.0.0.1:1/callback',
                codeChallenge: 'A'.repeat(43),
                state: 's',
                label: 'laptop',
            },
        })
    })

    test('a redirect that is not a loopback one is a request nothing may be sent back to', () => {
        expect(cliLoginRequestFrom(query({ redirect_uri: 'https://evil.test/cb' }))).toEqual({
            ok: false,
            error: 'invalid-redirect',
        })
    })

    test('any other fault may be told to the loopback, with the state when it is one', () => {
        expect(cliLoginRequestFrom(query({ code_challenge_method: 'plain' }))).toEqual({
            ok: false,
            error: 'invalid-request',
            redirectUri: 'http://127.0.0.1:1/callback',
            state: 's',
        })
        expect(cliLoginRequestFrom(query({ state: 'a b' }))).toMatchObject({ error: 'invalid-request', state: null })
    })
})
