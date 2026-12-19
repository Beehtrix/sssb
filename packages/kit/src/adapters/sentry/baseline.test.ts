import { beforeEach, describe, expect, it, vi } from 'vitest'

const init = vi.fn()
const on = vi.fn()
vi.mock('@sentry/nextjs', () => ({
    init,
    getClient: () => ({ on }),
    getRootSpan: (span: object) => span,
    spanToJSON: (span: { name: string; attributes: object }) => ({ name: span.name, attributes: span.attributes }),
    captureRouterTransitionStart: vi.fn(),
}))

const { initServerSentry } = await import('./init')
const { initClientSentry } = await import('./client')

// Written out here rather than imported from ./baseline: the pin is this literal, so editing the module
// cannot move it. It is at or below what v10 collected with `sendDefaultPii` unset (ADR-0010, addendum 2026-11-17).
const denied = ['forwarded', '-ip', 'remote-', 'via', '-user']
const V10_DATA_COLLECTION = {
    userInfo: false,
    cookies: false,
    httpHeaders: { request: { deny: denied }, response: { deny: denied } },
    httpBodies: [],
    urlQueryParams: { deny: denied },
    genAI: { inputs: false, outputs: false },
    mcp: { inputs: false, outputs: false },
    databaseQueryData: false,
    queues: false,
    graphQL: { document: false, variables: false },
    stackFrameVariables: false,
    frameContextLines: 5,
}

describe.each([
    ['server/edge', initServerSentry],
    ['browser', initClientSentry],
])('the %s Sentry init keeps the v10 data-collection baseline', (_runtime, initSentry) => {
    beforeEach(() => {
        init.mockClear()
        on.mockClear()
    })

    it('sets every dataCollection key explicitly, to exactly the pinned literal', () => {
        initSentry()
        expect(init).toHaveBeenCalledTimes(1)
        // toStrictEqual: a removed key, a widened value, or a new category (which v11 would default to "collect")
        // each fail here. Widening is a privacy decision; change this literal and ADR-0010 together.
        expect(init.mock.calls[0]![0].dataCollection).toStrictEqual(V10_DATA_COLLECTION)
    })

    it('keeps the v10 attachStacktrace default and the scrubber', () => {
        initSentry()
        const options = init.mock.calls[0]![0]
        expect(options.attachStacktrace).toBe(false)
        expect(options.beforeSend).toBeTypeOf('function')
        // The removed v10 switch must not creep back in: 11.x ignores it, so it would only mislead a reader.
        expect(options).not.toHaveProperty('sendDefaultPii')
    })

    it('scrubs streamed spans: a beforeSendSpan not wrapped in withStaticSpan, with the trace lifecycle pinned to stream', () => {
        initSentry()
        const options = init.mock.calls[0]![0]
        expect(options.beforeSendSpan).toBeTypeOf('function')
        // 11.x ignores an unwrapped callback under `traceLifecycle: 'static'`, and a wrapped one under `'stream'`
        // (`processBeforeSend` and `captureSpan`, @sentry/core). Left unset, the server and edge SDKs read the lifecycle
        // from `SENTRY_TRACE_LIFECYCLE`, so an environment could turn the scrubber off: the option is set.
        expect(options.traceLifecycle).toBe('stream')
        expect(options.beforeSendSpan).not.toHaveProperty('_static')
    })

    it("scrubs sessions and the trace context on the client's hooks, which neither callback reaches", () => {
        initSentry()
        const hooks = new Map(on.mock.calls as [string, (value: object) => void][])
        expect([...hooks.keys()].sort()).toStrictEqual(['beforeSendEvent', 'beforeSendSession', 'createDsc', 'spanEnd'])
        // An event of another type than an error (feedback) is scrubbed as `beforeSend` scrubs an error.
        const feedback = { type: 'feedback', request: { url: '/en/x?state=s' }, user: { email: 'a@example.test' } }
        hooks.get('beforeSendEvent')!(feedback)
        expect(feedback).toStrictEqual({ type: 'feedback', request: { url: '/en/x' }, user: {} })
        // So is an error event with no `type`: the SDK's own "internal exception" event skips `beforeSend`.
        const internal = { message: 'failed /en/x?state=s', user: { email: 'a@example.test' } }
        hooks.get('beforeSendEvent')!(internal)
        expect(internal).toStrictEqual({ message: 'failed /en/x', user: {} })
        const session = { sid: 's1', did: 'ada@example.test', ipAddress: '10.0.0.1', attrs: { release: 'r1' } }
        hooks.get('beforeSendSession')!(session)
        expect(session).toStrictEqual({ sid: 's1', attrs: { release: 'r1' } })
        const dsc = { trace_id: 't1', transaction: 'fetch GET https://bucket.test/k?X-Amz-Signature=s' }
        hooks.get('createDsc')!(dsc)
        expect(dsc).toStrictEqual({ trace_id: 't1', transaction: 'fetch GET https://bucket.test/k' })
        // A root span renamed to its raw target (`@sentry/nextjs`'s `/_error`) is cut as it ends, keeping its source.
        const root = {
            name: 'GET /en/accept-invite?__clerk_ticket=t',
            attributes: { 'sentry.segment.name.source': 'url' } as Record<string, unknown>,
            updateName(name: string) {
                this.name = name
                this.attributes['sentry.segment.name.source'] = 'custom'
            },
            setAttribute(key: string, value: unknown) {
                this.attributes[key] = value
            },
        }
        hooks.get('spanEnd')!(root)
        expect(root.name).toBe('GET /en/accept-invite')
        expect(root.attributes).toStrictEqual({ 'sentry.segment.name.source': 'url' })
    })

    it('scrubs logs and metrics, which 11.x sends with no switch to turn them on', () => {
        initSentry()
        const options = init.mock.calls[0]![0]
        for (const hook of ['beforeSendLog', 'beforeSendMetric']) {
            const sent = options[hook]({ message: 'at /en/x?state=s', attributes: { 'user.email': 'a@example.test' } })
            expect(sent).toStrictEqual({ message: 'at /en/x', attributes: {} })
        }
    })

    it('passes init a filter that keeps v10 defaults and drops ones v11 added', () => {
        initSentry()
        const keep = ['Http', 'Console', 'LinkedErrors', 'EventFilters'].map((name) => ({ name }))
        const v11Only = ['Aws', 'Dataloader', 'NextjsUseCache'].map((name) => ({ name }))
        const filter = init.mock.calls[0]![0].integrations as (defaults: { name: string }[]) => { name: string }[]
        expect(filter([...v11Only, ...keep])).toStrictEqual(keep)
    })
})
