import { describe, expect, test } from 'vitest'
import {
    COLLECTED_HEADERS,
    scrubDsc,
    scrubEvent,
    scrubSession,
    scrubSpan,
    scrubTelemetry,
    withoutQueries,
} from './scrub'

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
            user: { id: 'fixture-lead', email: 'ada@example.test', ip_address: '10.0.0.1', username: 'ada' },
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

    // Shapes as Sentry 11's browser and Node SDKs write them (seen on the wire, 2026-12-19): fetch and XHR breadcrumbs
    // carry `url`, navigation ones `from` and `to`, Node's HTTP ones `url` beside `url.query` and `url.fragment`.
    test("cuts every query and fragment off the breadcrumbs' URLs, and drops their query keys", () => {
        const event = scrubEvent({
            transaction: 'GET /en/accept-invite?__clerk_ticket=t',
            breadcrumbs: [
                { category: 'fetch', data: { method: 'GET', url: '/api/dockets?cursor=c&token=t', status_code: 200 } },
                { category: 'xhr', data: { method: 'POST', url: 'api/dockets?code=c' } },
                { category: 'navigation', data: { from: '/en/accept-invite?__clerk_ticket=t#f', to: '/en/x?state=s' } },
                {
                    category: 'http',
                    data: { url: 'http://127.0.0.1/up', 'url.query': '?X-Amz-Signature=s', 'url.fragment': '#f' },
                },
                { category: 'app', message: 'kept as written', data: { note: 'a ? b', link: 'https://h.test/p?k=v' } },
                {
                    category: 'console',
                    message: 'redirect /en/x?state=s',
                    data: { arguments: ['redirect', '/en/x?state=s'] },
                },
                {
                    category: 'console',
                    message: 'upload failed [object Object]',
                    data: {
                        arguments: ['upload failed', { url: 'https://b.test/k?X-Amz-Signature=s', 'url.query': 'q' }],
                    },
                },
            ],
            contexts: { nextjs: { request_path: '/en/accept-invite?__clerk_ticket=t', router_kind: 'App Router' } },
            sdkProcessingMetadata: { dynamicSamplingContext: { trace_id: 't1', transaction: 'GET /en/x?state=s' } },
        })
        expect(event.transaction).toBe('GET /en/accept-invite')
        expect(event.breadcrumbs).toStrictEqual([
            { category: 'fetch', data: { method: 'GET', url: '/api/dockets', status_code: 200 } },
            { category: 'xhr', data: { method: 'POST', url: 'api/dockets' } },
            { category: 'navigation', data: { from: '/en/accept-invite', to: '/en/x' } },
            { category: 'http', data: { url: 'http://127.0.0.1/up' } },
            { category: 'app', message: 'kept as written', data: { note: 'a ? b', link: 'https://h.test/p' } },
            { category: 'console', message: 'redirect /en/x', data: { arguments: ['redirect', '/en/x'] } },
            {
                category: 'console',
                message: 'upload failed [object Object]',
                data: { arguments: ['upload failed', { url: 'https://b.test/k' }] },
            },
        ])
        expect(event.contexts).toStrictEqual({
            nextjs: { request_path: '/en/accept-invite', router_kind: 'App Router' },
        })
        expect(event.sdkProcessingMetadata).toStrictEqual({
            dynamicSamplingContext: { trace_id: 't1', transaction: 'GET /en/x' },
        })
    })

    test("cuts the query off any path in the error's own text", () => {
        const event = scrubEvent({
            message: 'fetch of /x?token=t failed',
            logentry: { message: 'fetch of %s failed', formatted: 'fetch of /x?token=t failed' },
            exception: { values: [{ type: 'TypeError', value: 'Failed to parse URL from /x?token=t' }] },
        })
        expect(event).toStrictEqual({
            message: 'fetch of /x failed',
            logentry: { message: 'fetch of %s failed', formatted: 'fetch of /x failed' },
            exception: { values: [{ type: 'TypeError', value: 'Failed to parse URL from /x' }] },
        })
    })

    // A browser names the page itself as the frame's file for an inline script, query and all.
    test("cuts the query off every stack frame's file, and walks every other string in the event", () => {
        const event = scrubEvent({
            exception: {
                values: [
                    {
                        type: 'Error',
                        value: 'boom',
                        stacktrace: {
                            frames: [
                                {
                                    filename: 'app:///en/accept-invite?__clerk_ticket=t',
                                    abs_path: 'https://app.test/en/accept-invite?__clerk_ticket=t#f',
                                    function: 'onload',
                                    lineno: 1,
                                },
                            ],
                        },
                    },
                ],
            },
            tags: { page: '/en/accept-invite?__clerk_ticket=t' },
            extra: { link: { href: '/en/x?state=s' } },
        })
        expect(event).toStrictEqual({
            exception: {
                values: [
                    {
                        type: 'Error',
                        value: 'boom',
                        stacktrace: {
                            frames: [
                                {
                                    filename: 'app:///en/accept-invite',
                                    abs_path: 'https://app.test/en/accept-invite',
                                    function: 'onload',
                                    lineno: 1,
                                },
                            ],
                        },
                    },
                ],
            },
            tags: { page: '/en/accept-invite' },
            extra: { link: { href: '/en/x' } },
        })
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

    test("removes the user's email, IP and name, as scrubEvent does", () => {
        const span = scrubSpan({
            attributes: {
                'user.id': 'fixture-lead',
                'user.email': 'a@example.test',
                'user.ip_address': '10.0.0.1',
                'user.name': 'ada',
            },
        })
        expect(span.attributes).toStrictEqual({ 'user.id': 'fixture-lead' })
    })

    // `url.full` and `url.query` from Sentry's HTTP spans and the browser's pageload ones, Next.js's raw `http.target`,
    // and a URL under a key no list names (the browser's `lcp.url`).
    test('cuts every query and fragment off its URLs and its name, and drops the query keys', () => {
        const span = scrubSpan({
            name: 'GET /en/accept-invite?__clerk_ticket=t',
            attributes: {
                'url.full': 'https://app.test/en/accept-invite?__clerk_ticket=t#f',
                'url.query': '__clerk_ticket=t',
                'url.fragment': 'f',
                'http.query': '__clerk_ticket=t',
                'http.fragment': 'f',
                'query.__clerk_ticket': 't',
                'http.target': '/en/accept-invite?__clerk_ticket=t',
                'http.url': 'http://127.0.0.1/up?code=c',
                'lcp.url': 'https://bucket.test/k.png?X-Amz-Signature=s',
                'url.path': '/en/accept-invite',
                'http.route': '/en/accept-invite',
                'sentry.op': 'http.server',
                'db.system': 'postgresql',
                // Next.js names its fetch spans after the whole URL, and a segment's name lands on every span in it.
                'next.span_name': 'fetch GET https://bucket.test/k.pdf?X-Amz-Signature=s',
                'sentry.segment.name': 'fetch GET https://bucket.test/k.pdf?X-Amz-Signature=s',
                // Text that holds no path keeps its `?` and `#`, a leading `/` or not.
                'db.statement': "/* c */ SELECT * FROM t WHERE data ? 'k' -- #1",
                // The cut runs to the next whitespace: a query can hold a raw `"` or backtick, so the rest of the word goes.
                'app.payload': '{"url":"/p?token=t","n":1}',
                'app.raw': 'GET /x?q=`a`&t=s next',
            },
        })
        expect(span).toStrictEqual({
            name: 'GET /en/accept-invite',
            attributes: {
                'url.full': 'https://app.test/en/accept-invite',
                'http.target': '/en/accept-invite',
                'http.url': 'http://127.0.0.1/up',
                'lcp.url': 'https://bucket.test/k.png',
                'url.path': '/en/accept-invite',
                'http.route': '/en/accept-invite',
                'sentry.op': 'http.server',
                'db.system': 'postgresql',
                'next.span_name': 'fetch GET https://bucket.test/k.pdf',
                'sentry.segment.name': 'fetch GET https://bucket.test/k.pdf',
                'db.statement': "/* c */ SELECT * FROM t WHERE data ? 'k' -- #1",
                'app.payload': '{"url":"/p',
                'app.raw': 'GET /x next',
            },
        })
    })

    test('cuts a query only off a path in a name, never other text with ? or #', () => {
        expect(scrubSpan({ name: 'GET https://h.test/p?k=v' }).name).toBe('GET https://h.test/p')
        expect(scrubSpan({ name: 'render C# sample?' }).name).toBe('render C# sample?')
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

test("scrubDsc cuts the query off the trace context's transaction, and leaves the rest", () => {
    const dsc = { trace_id: 't1', sample_rate: '0.1', transaction: 'GET /en/accept-invite?__clerk_ticket=t' }
    scrubDsc(dsc)
    expect(dsc).toStrictEqual({ trace_id: 't1', sample_rate: '0.1', transaction: 'GET /en/accept-invite' })
})

describe('withoutQueries', () => {
    test('cuts each word at its first ? or # after a /', () => {
        expect(withoutQueries('GET /a?b=1#c then x?y and /p#h and a?b/c?d')).toBe('GET /a then x?y and /p and a?b/c')
    })

    test('cuts a query with no path before it, and leaves text that only holds a ? or #', () => {
        expect(withoutQueries('?__clerk_ticket=t invite?state=s #access_token=t')).toBe(' invite ')
        expect(withoutQueries('why? a ? b C# #1 x?y q=1')).toBe('why? a ? b C# #1 x?y q=1')
    })

    // A query whose first parameter has no `=` still holds a credential after it (`?flag&token=…`).
    test('cuts a query with no path before it at its ? or #, wherever the = in it stands', () => {
        expect(withoutQueries('invite?flag&token=s ?flag&t=s ?&t=s ?=s x#y&t=s a?b?c=s')).toBe('invite    x a')
        expect(withoutQueries('host?secret why?not C#9 q=1?x')).toBe('host?secret why?not C#9 q=1?x')
    })

    // A connection string or a proxy URL in a driver's error text: `scheme://user:password@host`, any scheme.
    test("removes a URL's user name and password, whatever its scheme, and keeps its host", () => {
        expect(
            withoutQueries(
                'connect postgres://app:p@ss@db.internal:5432/app?sslmode=require failed via ' +
                    'https://u:s@h.test/p?x=1 redis://:s@cache:6379/0 //u:s@cdn.test/a.js user@example.test',
            ),
        ).toBe(
            'connect postgres://db.internal:5432/app failed via https://h.test/p redis://cache:6379/0 ' +
                '//cdn.test/a.js user@example.test',
        )
    })

    // The user name and password sit in the authority, between `//` and the first `/`, `?` or `#`: an `@` after that is
    // a query's or a path's, never a host's, and an empty user name (`webpack://@scope/…`) is no credential.
    test("keeps a URL's host when the only @ is in its query or path, and a scoped package's @", () => {
        expect(withoutQueries('https://app.example?email=ann@gmail.com https://h.test/@ann/x')).toBe(
            'https://app.example https://h.test/@ann/x',
        )
        expect(withoutQueries('webpack://@acme/web/./src/x.ts //@ts-check')).toBe(
            'webpack://@acme/web/./src/x.ts //@ts-check',
        )
    })

    // A connection string written with no `//` (a Redis or MySQL client's `user:pass@host`, `https:u:p@host`).
    test('removes a name:secret@ before a host that has no // before it, and leaves an address alone', () => {
        expect(
            withoutQueries(
                'auth user:s@proxy.test:8080 and "app:s@tcp(db.test:3306)/harbor" via https:u:s@h.test/x ' +
                    "url=app:s@cache.test pw:p@s@h.test 'u:s@h.test'",
            ),
        ).toBe('auth proxy.test:8080 and "tcp(db.test:3306)/harbor" via h.test/x url=cache.test h.test \'h.test\'')
        expect(withoutQueries('ann@gmail.com mailto:ann@gmail.com Error: ann@x.test a:b c@d')).toBe(
            'ann@gmail.com mailto:ann@gmail.com Error: ann@x.test a:b c@d',
        )
    })

    // It runs on every string Sentry is sent, so a long one must cost time in its length, never its square.
    test('takes linear time on a long word of slashes with no query', () => {
        const started = performance.now()
        for (const hostile of [
            '/'.repeat(512 * 1024),
            `?${'a'.repeat(1024)}`.repeat(512),
            '?'.repeat(1024 * 1024),
            `//${'a'.repeat(1024 * 1024)}`,
            `//${'a@'.repeat(512 * 1024)}`,
            '//a'.repeat(340 * 1024),
            `a${'://'.repeat(340 * 1024)}`,
            `${'a'.repeat(1024 * 1024)}:`,
            `${'a:'.repeat(512 * 1024)}@`,
            `${'a'.repeat(1024 * 1024)}:@`,
            ':@'.repeat(512 * 1024),
            `//${'a@'.repeat(512 * 1024)}/`,
        ]) {
            expect(withoutQueries(hostile).length).toBeLessThanOrEqual(hostile.length)
        }
        expect(performance.now() - started).toBeLessThan(1000)
    })
})

test('scrubTelemetry walks a log or metric and drops the user, parameterized message included', () => {
    const log = scrubTelemetry({
        level: 'info',
        message: Object.assign(new String('fetched /k?X-Amz-Signature=s'), {
            __sentry_template_string__: 'fetched %s',
        }),
        attributes: {
            'user.id': 'fixture-lead',
            'user.email': 'a@example.test',
            'user.name': 'ada',
            'sentry.message.parameter.0': '/k?X-Amz-Signature=s',
        },
    })
    expect(log).toStrictEqual({
        level: 'info',
        message: 'fetched /k',
        attributes: { 'user.id': 'fixture-lead', 'sentry.message.parameter.0': '/k' },
    })
})

test("cuts a URL's user name and password off a URL key's value too", () => {
    const event = scrubEvent({
        request: { url: 'https://u:s@app.test/api?x=1' },
        breadcrumbs: [{ category: 'http', data: { url: 'postgres://app:s@db:5432/app' } }],
    })
    expect(event.request.url).toBe('https://app.test/api')
    expect(event.breadcrumbs[0]!.data.url).toBe('postgres://db:5432/app')
})

// The `beforeSendEvent` hook runs it again on an error event `beforeSend` already scrubbed.
test('scrubEvent is idempotent: a second pass changes nothing', () => {
    const raw = () => ({
        message: 'GET /a?b=1 then invite?flag&t=s and postgres://u:p@db/x?y=1#z and a?b/c?d',
        request: {
            url: 'https://u:p@app.test/p?q=1#f',
            headers: { ...CREDENTIAL_HEADERS, accept: 'text/html' },
            cookies: 'c=1',
            query_string: 'q=1',
        },
        user: { id: 'fixture-lead', email: 'a@example.test', ip_address: '10.0.0.1', username: 'ada' },
        breadcrumbs: [{ data: { from: '/x?t=s#f', to: '//u:p@h/y?t=s', 'url.query': 't=s' } }],
        extra: { nested: [{ link: 'x#y&t=s ?=s' }] },
    })
    const once = scrubEvent(raw())
    expect(scrubEvent(structuredClone(once))).toStrictEqual(once)
})

test('the walk fails closed: what it cannot read is replaced, and a nested query_string dropped', () => {
    let deep: Record<string, unknown> = { leaf: '/x?t=s' }
    for (let i = 0; i < 14; i++) deep = { deep }
    const event = scrubEvent({
        extra: {
            deep,
            bare: Object.assign(Object.create(null), { link: '/x?t=s' }),
            nested: { query_string: 't=s', kept: 1 },
        },
    }) as { extra: Record<string, unknown> }
    expect(JSON.stringify(event)).not.toContain('t=s')
    expect(event.extra['bare']).toBe('[Filtered]')
    expect(event.extra['nested']).toStrictEqual({ kept: 1 })
})

describe('scrubSession', () => {
    test("removes a session's distinct id and IP, and an aggregate's IP", () => {
        const session = { sid: 's1', did: 'ada@example.test', ipAddress: '10.0.0.1', status: 'ok' }
        scrubSession(session)
        expect(session).toStrictEqual({ sid: 's1', status: 'ok' })
        const aggregates = { attrs: { release: 'r1', ip_address: '{{auto}}' }, aggregates: [] }
        scrubSession(aggregates)
        expect(aggregates).toStrictEqual({ attrs: { release: 'r1' }, aggregates: [] })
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
