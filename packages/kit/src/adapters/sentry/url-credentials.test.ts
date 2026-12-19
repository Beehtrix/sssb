// @vitest-environment node
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { gunzipSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

/**
 * Runs the framework's real server init (`initServerSentry`, unmocked: the installed `@sentry/nextjs` and its Node SDK)
 * against a local ingest server, and searches every envelope it sends for a secret carried in a URL
 * (safeinsights/sssb#1028). The request is an invitation link (`__clerk_ticket`, the invitee's credential) with a
 * fragment; the handler fetches an upstream with a query (a signed storage URL's shape), names a span the way Next.js
 * does with its raw `http.target`, and raises an error after a navigation-shaped breadcrumb. Outside the request, in
 * a trace of its own, a fetch span shaped as Next.js names one (`fetch GET <url>`, also in `next.span_name`) is the
 * segment, so its name is the trace context's `transaction`, in the span envelope's header and in the `baggage` the
 * fetch sends. Then a root is renamed to its raw target after its child was captured, as `@sentry/nextjs` renames an
 * `/_error` root, and raises an error whose text holds a URL. Last, with a user set whose email the SDK makes the
 * session's distinct id, it sends a message holding a connection string with its password, the SDK's own "internal
 * exception" event, a feedback event, a log and a metric (none of the last four `beforeSend` sees) and ends a
 * session. The browser's fields (pageload and navigation URLs, fetch and XHR breadcrumbs, a stack
 * frame named after the page) have the same names and shapes; `scrub.test.ts` covers them.
 */
const SECRET = 'fixture-url-secret'
const TICKET = `__clerk_ticket=${SECRET}-ticket&cursor=${SECRET}-cursor`
// Named here, far from any line an error is raised on: Sentry sends the source lines around a frame (`ContextLines`).
const USER_IP = '192.0.2.7'

// Every kind of envelope item this test may see, each scrubbed by a callback or a hook the init sets (`sessions`, the
// server's per-request aggregates, by the session hook).
const KNOWN_ITEMS = ['client_report', 'event', 'feedback', 'log', 'session', 'sessions', 'span', 'trace_metric']

const envelopes: string[] = []
// The `baggage` header each request to the upstream carried: the trace context, propagated beside the request.
const baggage: string[] = []
let ingest: http.Server
let app: http.Server
let upstream: http.Server
let Sentry: typeof import('@sentry/nextjs')

const portOf = (server: http.Server) => (server.address() as AddressInfo).port
const listen = (server: http.Server) => new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
const close = (server: http.Server) => new Promise<void>((resolve) => server.close(() => resolve()))

beforeAll(async () => {
    ingest = http.createServer((request, response) => {
        const chunks: Buffer[] = []
        request.on('data', (chunk: Buffer) => chunks.push(chunk))
        request.on('end', () => {
            const body = Buffer.concat(chunks)
            envelopes.push((request.headers['content-encoding'] === 'gzip' ? gunzipSync(body) : body).toString('utf8'))
            response.end('{}')
        })
    })
    await listen(ingest)
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', `http://fixture@127.0.0.1:${portOf(ingest)}/1`)
    vi.stubEnv('SENTRY_RELEASE', 'fixture-release')
    // Sample every span: the init's `tracesSampleRate` is 0.1.
    vi.spyOn(Math, 'random').mockReturnValue(0.05)
    Sentry = await import('@sentry/nextjs')
    const { initServerSentry } = await import('./init')
    initServerSentry()

    upstream = http.createServer((request, response) => {
        baggage.push(String(request.headers['baggage'] ?? ''))
        response.end('ok')
    })
    await listen(upstream)
    app = http.createServer(async (request, response) => {
        await Sentry.startSpan(
            { name: 'GET /en/accept-invite', attributes: { 'http.target': request.url ?? '' } },
            async () => {
                await fetch(
                    `http://127.0.0.1:${portOf(upstream)}/fixture-bucket/docket.pdf?X-Amz-Signature=${SECRET}-sig`,
                )
                Sentry.addBreadcrumb({
                    category: 'navigation',
                    data: { from: `/en/accept-invite?${TICKET}#${SECRET}-fragment`, to: `/en/dockets?${TICKET}` },
                })
                Sentry.captureException(new Error('fixture failure'))
            },
        )
        response.end('ok')
    })
    await listen(app)

    await new Promise<void>((resolve) =>
        http.get(`http://127.0.0.1:${portOf(app)}/en/accept-invite?${TICKET}#${SECRET}-fragment`, (response) => {
            response.resume()
            response.on('end', resolve)
        }),
    )
    const signed = `http://127.0.0.1:${portOf(upstream)}/fixture-bucket/docket.pdf?X-Amz-Signature=${SECRET}-next`
    await Sentry.startNewTrace(() =>
        Sentry.startSpan(
            { name: `fetch GET ${signed}`, attributes: { 'next.span_name': `fetch GET ${signed}` } },
            async () => {
                await fetch(signed)
                Sentry.captureException(new Error('fixture failure outside a request'))
            },
        ),
    )
    // A root renamed after a child was captured: the span buffer writes the live name into the child's
    // `sentry.segment.name` after `beforeSendSpan`, as `@sentry/nextjs` renames a root it rendered `/_error` for.
    await Sentry.startNewTrace(() =>
        Sentry.startSpanManual({ name: 'GET /_error' }, async (root) => {
            await Sentry.startSpan({ name: 'render /_error' }, async () => {})
            root.updateName(`GET /en/accept-invite%zz?${TICKET}`)
            Sentry.captureException(new TypeError(`Failed to parse URL from /en/x?${TICKET}`))
            root.end()
        }),
    )
    Sentry.setUser({ email: `${SECRET}@example.test`, username: `${SECRET}-username`, ip_address: USER_IP })
    // A driver's error text with a connection string, its password in the URL's userinfo.
    Sentry.captureMessage(`connect failed postgres://app:${SECRET}-password@db.fixture.test:5432/harbor`)
    // The SDK's own "internal exception" event, which it raises when its pipeline rejects: it skips the event
    // processors and `beforeSend` (`_processEvent`, @sentry/core), and carries the scope's breadcrumbs and user.
    Sentry.captureException(new Error(`fixture pipeline failure /en/x?${TICKET}`), { data: { __sentry__: true } })
    // Each sends the user and the scope's breadcrumbs (the navigation one above) by a path `beforeSend` never sees:
    // a feedback event, a log and a metric.
    Sentry.captureFeedback({ message: `stuck on /en/accept-invite?${TICKET}` })
    Sentry.logger.info(`fetched /fixture-bucket/docket.pdf?X-Amz-Signature=${SECRET}-log`)
    Sentry.metrics.count('fixture.fetches', 1, { attributes: { url: `/en/x?${TICKET}` } })
    Sentry.startSession()
    Sentry.endSession()
    await Sentry.flush(5000)
}, 30_000)

afterAll(async () => {
    await Sentry?.close(2000)
    await Promise.all([ingest, app, upstream].filter(Boolean).map(close))
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
})

/** Each item of every envelope, as `[type, payload]`. */
function items(): [string, string][] {
    return envelopes.flatMap((envelope) => {
        const lines = envelope.split('\n').filter(Boolean)
        const pairs: [string, string][] = []
        for (let i = 1; i + 1 < lines.length; i += 2) pairs.push([JSON.parse(lines[i]!).type, lines[i + 1]!])
        return pairs
    })
}

describe('the server init keeps secrets in URLs out of what it sends to Sentry', () => {
    it('sent the spans, the error and the session the request made (the search below is not of nothing)', () => {
        const sent = items()
        const types = new Set(sent.map(([type]) => type))
        expect([...types]).toEqual(
            expect.arrayContaining(['span', 'event', 'session', 'sessions', 'feedback', 'log', 'trace_metric']),
        )
        // A new kind of item is a new channel to scrub: this list changes only with the scrubbing.
        expect([...types].filter((type) => !KNOWN_ITEMS.includes(type))).toStrictEqual([])
        const all = sent.map(([, payload]) => payload).join('\n')
        // The URLs are there, cut at their query: what is gone is only what followed it.
        expect(all).toContain('/en/accept-invite')
        expect(all).toContain('/fixture-bucket/docket.pdf')
        expect(all).toContain('/en/dockets')
        expect(all).toContain('postgres://db.fixture.test:5432/harbor')
        expect(all).toContain('fixture pipeline failure /en/x')
    })

    it('sends no secret from a query string, a fragment, or the user, in any item or envelope header', () => {
        for (const [type, payload] of items()) {
            expect(payload, `a ${type} item`).not.toContain(SECRET)
            expect(payload, `a ${type} item`).not.toContain(USER_IP)
        }
        for (const envelope of envelopes) expect(envelope.split('\n')[0], 'an envelope header').not.toContain(SECRET)
        for (const header of baggage) expect(decodeURIComponent(header), 'a baggage header').not.toContain(SECRET)
    })

    it("carried the fetch segment's name in its trace context, to the span envelope and the upstream's baggage", () => {
        // The searches above are not of nothing: the name is there, cut at its query.
        const name = `fetch GET http://127.0.0.1:${portOf(upstream)}/fixture-bucket/docket.pdf`
        const spanEnvelopes = envelopes.filter((envelope) => envelope.includes('{"type":"span"'))
        expect(spanEnvelopes.some((envelope) => envelope.split('\n')[0]!.includes(`"transaction":"${name}"`))).toBe(
            true,
        )
        expect(baggage.some((header) => decodeURIComponent(header).includes(`sentry-transaction=${name}`))).toBe(true)
    })
})
