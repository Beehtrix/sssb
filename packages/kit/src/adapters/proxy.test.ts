// @vitest-environment node
import { NextRequest, NextResponse, type NextFetchEvent } from 'next/server'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

// The run mode, and a stand-in for the real half (realHalf): its factory runs only when the module is loaded, so
// `loads` is the module-load spy that proves simulated mode never reaches Clerk's code.
const h = vi.hoisted(() => ({
    simulated: true,
    loads: 0,
    seen: [] as string[],
    failNext: false,
    nonceHeaders: [] as Array<[string | null, string | null]>,
}))
vi.mock('./run-mode', () => ({
    get isSimulated() {
        return h.simulated
    },
    isDevServer: false,
}))
function realHalf() {
    h.loads += 1
    return {
        withClerk: (proxy: (request: NextRequest, event: NextFetchEvent) => unknown) => {
            if (h.failNext) {
                h.failNext = false
                throw new Error('Clerk failed to load')
            }
            return async (request: NextRequest, event: NextFetchEvent) => {
                h.seen.push('clerk')
                return proxy(request, event)
            }
        },
    }
}

const event = { waitUntil: () => {} } as unknown as NextFetchEvent
const appProxy = vi.fn((request: NextRequest) => {
    h.seen.push(`app ${request.nextUrl.pathname}`)
    // What the app's proxy is handed, read when it runs: next-intl copies the request's headers then.
    h.nonceHeaders.push([request.headers.get('x-nonce'), request.headers.get('content-security-policy')])
    const response = NextResponse.next()
    response.headers.set('x-app-proxy', 'ran')
    return response
})

async function load() {
    return (await import('./proxy')).withAuthProxy(appProxy)
}

afterEach(() => {
    vi.unstubAllEnvs()
})

beforeEach(() => {
    vi.resetModules()
    // Registered afresh for each test (a hoisted vi.mock's factory result outlives vi.resetModules), so `loads`
    // counts this test's loads only.
    vi.doMock('./real/clerk-proxy', realHalf)
    h.loads = 0
    h.seen = []
    h.failNext = false
    h.nonceHeaders = []
    appProxy.mockClear()
})

describe("withAuthProxy forgets a client's CSP nonce headers before the app's proxy runs (#453)", () => {
    test.each([true, false])('simulated: %s', async (simulated) => {
        h.simulated = simulated
        const proxy = await load()
        const request = new NextRequest('http://localhost:3100/en/items', {
            headers: { 'x-nonce': 'QUFBQQ==', 'content-security-policy': "script-src 'nonce-QUFBQQ=='", cookie: 'a=b' },
        })
        await proxy(request, event)
        expect(h.nonceHeaders).toEqual([[null, null]])
        expect(appProxy.mock.calls[0]![0].headers.get('cookie')).toBe('a=b')
    })
})

describe('withAuthProxy in simulated mode', () => {
    test("runs the app's proxy as it is and never loads Clerk's middleware", async () => {
        h.simulated = true
        const proxy = await load()
        const request = new NextRequest('http://localhost:3100/en/items')
        const response = await proxy(request, event)
        expect(response?.headers.get('x-app-proxy')).toBe('ran')
        expect(appProxy).toHaveBeenCalledWith(request, event)
        expect(h.seen).toEqual(['app /en/items'])
        expect(h.loads).toBe(0)
    })

    describe('on a simulated server that is not a hosted demo: next dev, an e2e build (safeinsights/sssb#203)', () => {
        beforeEach(() => {
            h.simulated = true
        })

        test.each(['http://rebound.example:3100', 'http://devbox.local:3100'])(
            'refuses a request addressed to %s before the app proxy runs, pages and API routes alike',
            async (origin) => {
                const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
                const proxy = await load()
                for (const path of ['/api/simulator/reset', '/en/items']) {
                    const response = await proxy(new NextRequest(`${origin}${path}`, { method: 'POST' }), event)
                    expect(response?.status).toBe(403)
                    expect(await response?.json()).toEqual({ error: 'dev-host' })
                }
                expect(appProxy).not.toHaveBeenCalled()
                expect(warn).toHaveBeenCalledTimes(1)
                warn.mockRestore()
            },
        )

        test.each([
            'http://localhost:3100',
            'http://showcase.app.localhost:3100',
            'http://127.0.0.1:3100',
            'http://[::1]:3100',
            'http://192.168.1.20:3100',
        ])('lets a request addressed to %s through', async (origin) => {
            const proxy = await load()
            const response = await proxy(new NextRequest(`${origin}/api/simulator/summary`), event)
            expect(response?.headers.get('x-app-proxy')).toBe('ran')
        })

        test('reads the Host the browser sent, not the URL the server was bound to', async () => {
            vi.spyOn(console, 'warn').mockImplementation(() => {})
            const proxy = await load()
            const request = new NextRequest('http://localhost:3100/api/simulator/summary', {
                headers: { host: 'rebound.example:3100' },
            })
            expect((await proxy(request, event))?.status).toBe(403)
        })
    })

    test('leaves every host alone on a hosted demo (DEMO_MODE=1), which is served under a name of its own', async () => {
        h.simulated = true
        vi.stubEnv('DEMO_MODE', '1')
        const proxy = await load()
        const response = await proxy(new NextRequest('https://demo.example.org/api/simulator/summary'), event)
        expect(response?.headers.get('x-app-proxy')).toBe('ran')
    })
})

describe('withAuthProxy in real mode', () => {
    test("runs the app's proxy inside Clerk's middleware, on pages and API routes alike", async () => {
        h.simulated = false
        const proxy = await load()
        expect(h.loads).toBe(0) // nothing is loaded before the first request
        const page = await proxy(new NextRequest('https://app.example.org/en/items'), event)
        await proxy(new NextRequest('https://app.example.org/api/items'), event)
        expect(page?.headers.get('x-app-proxy')).toBe('ran')
        expect(h.seen).toEqual(['clerk', 'app /en/items', 'clerk', 'app /api/items'])
        expect(h.loads).toBe(1)
    })

    test('tries again on the next request when loading Clerk failed', async () => {
        h.simulated = false
        h.failNext = true
        const proxy = await load()
        await expect(proxy(new NextRequest('https://app.example.org/en/items'), event)).rejects.toThrow(
            'Clerk failed to load',
        )
        await proxy(new NextRequest('https://app.example.org/en/items'), event)
        expect(h.seen).toEqual(['clerk', 'app /en/items'])
    })
})
