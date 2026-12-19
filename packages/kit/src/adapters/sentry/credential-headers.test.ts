// @vitest-environment node
import { createRequire } from 'node:module'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Proves, through the INSTALLED SDK's own code, that no credential header reaches Sentry on a span or an error event
 * (safeinsights/sssb#992). Each request's headers go through `@sentry/core`'s `httpHeadersToSpanAttributes` (what the
 * Node HTTP server span, the Next.js and edge root spans and `RequestData` all call) under the baseline's
 * `dataCollection`, into a real span that `captureSpan` serializes with the `beforeSendSpan` the framework's init
 * passes; and through `RequestData`'s `processEvent` and then `beforeSend` for an event. `@sentry/nextjs` is mocked
 * only to capture what each init passes it; `@sentry/core` is the real one `@sentry/nextjs` installs.
 */
const init = vi.fn()
vi.mock('@sentry/nextjs', () => ({ init, getClient: () => undefined, captureRouterTransitionStart: vi.fn() }))

const { initServerSentry } = await import('./init')
const { initClientSentry } = await import('./client')

interface SpanAttributes {
    [key: string]: unknown
}
interface SentryCore {
    httpHeadersToSpanAttributes(
        headers: Record<string, string>,
        dataCollection: unknown,
        lifecycle?: string,
    ): SpanAttributes
    SentrySpan: new (context: { name: string; attributes: SpanAttributes; sampled: boolean }) => { end(): void }
    captureSpan(span: unknown, client: unknown): { attributes?: Record<string, { value: unknown }> }
    requestDataIntegration(): { processEvent(event: object, hint: object, client: unknown): EventShape }
}
interface EventShape {
    request?: { headers?: Record<string, string> }
}
interface InitOptions {
    dataCollection: unknown
    beforeSend(event: object): object
    beforeSendSpan(span: object): object
    traceLifecycle?: string
}

const fromNextjs = createRequire(createRequire(import.meta.url).resolve('@sentry/nextjs'))
const core = fromNextjs('@sentry/core') as SentryCore

// Every credential an SSSB app's request can carry: the session cookie, a bearer token, a person's API token in
// SSSB's own header, a service token, the webhook secret, an API key, a person credential in the header an APP's
// `PersonCredentialVerifier` names, and a provider's webhook signature.
const CREDENTIALS = {
    cookie: 'fixture_session=secret-cookie',
    authorization: 'Bearer secret-bearer',
    'x-sssb-token': 'sssb_pat_secret-token',
    'x-sssb-service-token': 'secret-service-jwt',
    'x-sssb-webhook-secret': 'secret-webhook',
    'x-api-key': 'secret-api-key',
    'x-fixture-credential': 'secret-app-credential',
    'x-fixture-signature': 'secret-signature',
}
const SECRETS = Object.values(CREDENTIALS)
const HARMLESS = { accept: 'text/html', 'user-agent': 'fixture-agent/1' }

describe.each([
    ['server/edge', initServerSentry],
    ['browser', initClientSentry],
])('the %s Sentry init keeps credential headers out of Sentry', (_runtime, initSentry) => {
    let options: InitOptions
    beforeEach(() => {
        init.mockClear()
        initSentry()
        options = init.mock.calls[0]![0] as InitOptions
    })

    const client = () => ({
        getOptions: () => ({ beforeSendSpan: options.beforeSendSpan, traceLifecycle: options.traceLifecycle }),
        getDataCollectionOptions: () => options.dataCollection,
        emit: () => {},
        getSdkMetadata: () => undefined,
        getIntegrationNames: () => [],
    })

    it('the SDK alone passes an app-named credential header onto a span (why the scrubber exists)', () => {
        const attributes = core.httpHeadersToSpanAttributes(CREDENTIALS, options.dataCollection)
        expect(attributes['http.request.header.x-fixture-credential']).toStrictEqual(['secret-app-credential'])
        expect(attributes['http.request.header.x-fixture-signature']).toStrictEqual(['secret-signature'])
    })

    it.each(['request', 'response'])('drops every credential %s header from a captured span', (lifecycle) => {
        const headers = { ...CREDENTIALS, ...HARMLESS, ...(lifecycle === 'response' ? { 'set-cookie': 'a=b' } : {}) }
        const span = new core.SentrySpan({
            name: 'GET /api/dockets',
            attributes: core.httpHeadersToSpanAttributes(headers, options.dataCollection, lifecycle),
            sampled: true,
        })
        span.end()
        // `captureSpan` returns the serialized span plus `_segmentSpan` and `_segmentNameAtCapture`, which the span
        // buffer reads and strips before it sends (`spanBuffer.js`, @sentry/core); the rest is what goes on the wire.
        const sent = Object.fromEntries(
            Object.entries(core.captureSpan(span, client())).filter(([k]) => !k.startsWith('_')),
        )
        const headerKeys = Object.keys(sent['attributes'] ?? {}).filter((key) => key.includes('.header.'))
        expect(headerKeys.sort()).toStrictEqual([
            `http.${lifecycle}.header.accept`,
            `http.${lifecycle}.header.user-agent`,
        ])
        for (const secret of SECRETS) expect(JSON.stringify(sent)).not.toContain(secret)
    })

    it('drops every credential header from an error event', () => {
        const event = {
            exception: { values: [{ type: 'Error', value: 'boom' }] },
            sdkProcessingMetadata: {
                normalizedRequest: {
                    method: 'POST',
                    url: 'https://app.test/api/dockets',
                    headers: { ...CREDENTIALS, ...HARMLESS },
                },
            },
        }
        const collected = core.requestDataIntegration().processEvent(event, {}, client())
        const sent = options.beforeSend(collected) as EventShape
        expect(sent.request?.headers).toStrictEqual(HARMLESS)
        for (const secret of SECRETS) expect(JSON.stringify(sent.request)).not.toContain(secret)
    })
})
