import { describe, expect, test } from 'vitest'
import { COLLECTED_HEADERS, scrubEvent, scrubSpan } from './scrub'

// Every credential header an app's request can carry: SSSB's own, an app verifier's (`x-fixture-credential`), and a
// provider's webhook signature (`x-fixture-signature`).
const CREDENTIAL_HEADERS = {
    Cookie: 'app_session=secret',
    Authorization: 'Bearer t',
    'X-Sssb-Webhook-Secret': 's',
    'x-sssb-service-token': 'jwt',
    'X-Sssb-Token': 'sssb_pat_secret',
    'x-api-key': 'k',
    'x-fixture-credential': 'fixture-secret',
    'x-fixture-signature': 'v1=abc',
}

describe('scrubEvent', () => {
    test('removes cookies, every header off the allowlist, query strings, and user pii', () => {
        const event = scrubEvent({
            request: {
                cookies: { app_session: 'secret' },
                query_string: 'returnTo=/x',
                headers: { ...CREDENTIAL_HEADERS, accept: 'text/html', 'User-Agent': 'fixture-agent/1' },
            },
            user: { id: 'fixture-lead', email: 'ada@example.test', ip_address: '10.0.0.1' },
        })
        expect(event.request?.cookies).toBeUndefined()
        expect(event.request?.query_string).toBeUndefined()
        expect(event.request?.headers).toEqual({ accept: 'text/html', 'User-Agent': 'fixture-agent/1' })
        expect(event.user).toEqual({ id: 'fixture-lead' })
    })

    test('cuts the query and fragment off request.url', () => {
        const event = scrubEvent({ request: { url: 'https://app.test/api/dockets?cursor=abc&tenant=harbor#top' } })
        expect(event.request?.url).toBe('https://app.test/api/dockets')
        expect(scrubEvent({ request: { url: 'https://app.test/api/dockets' } }).request?.url).toBe(
            'https://app.test/api/dockets',
        )
    })

    test('passes through events without request/user', () => {
        expect(scrubEvent({ message: 'plain' })).toEqual({ message: 'plain' })
    })
})

describe('scrubSpan', () => {
    const asAttributes = (lifecycle: 'request' | 'response', headers: Record<string, string>) =>
        Object.fromEntries(
            Object.entries(headers).map(([name, value]) => [`http.${lifecycle}.header.${name.toLowerCase()}`, [value]]),
        )

    test.each(['request', 'response'] as const)('removes every %s header off the allowlist', (lifecycle) => {
        const span = scrubSpan({
            name: 'GET /api/dockets',
            attributes: {
                ...asAttributes(lifecycle, { ...CREDENTIAL_HEADERS, 'set-cookie': 'a=b', accept: 'text/html' }),
                'http.request.method': 'GET',
                'sentry.op': 'http.server',
            },
        })
        expect(span.attributes).toStrictEqual({
            [`http.${lifecycle}.header.accept`]: ['text/html'],
            'http.request.method': 'GET',
            'sentry.op': 'http.server',
        })
    })

    test("removes the user's email and IP, as scrubEvent does", () => {
        const span = scrubSpan({
            attributes: { 'user.id': 'fixture-lead', 'user.email': 'a@example.test', 'user.ip_address': '10.0.0.1' },
        })
        expect(span.attributes).toStrictEqual({ 'user.id': 'fixture-lead' })
    })

    test('scrubs a span whose attributes are frozen, without throwing', () => {
        const span = scrubSpan(
            Object.freeze({ attributes: Object.freeze({ 'http.request.header.x-fixture-credential': ['s'] }) }),
        )
        expect(span.attributes).toStrictEqual({})
    })

    test('passes through a span without attributes', () => {
        expect(scrubSpan({ name: 'plain' })).toEqual({ name: 'plain' })
    })
})

test('the header allowlist is exactly this literal: adding a header is a privacy decision (ADR-0010)', () => {
    expect(COLLECTED_HEADERS).toStrictEqual([
        ...['accept', 'accept-encoding', 'accept-language', 'age', 'cache-control', 'content-encoding'],
        ...['content-language', 'content-length', 'content-type', 'etag', 'expires', 'host', 'if-modified-since'],
        ...['if-none-match', 'last-modified', 'next-action', 'next-router-prefetch', 'origin', 'pragma', 'rsc'],
        ...['sec-fetch-dest', 'sec-fetch-mode', 'sec-fetch-site', 'user-agent', 'vary'],
    ])
})
