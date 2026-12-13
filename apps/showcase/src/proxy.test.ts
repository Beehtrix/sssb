// @vitest-environment node
import { NextRequest, NextResponse, type NextFetchEvent } from 'next/server'
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server'
import { describe, expect, it, vi } from 'vitest'
import proxy, { config } from './proxy'

// next-intl's middleware does not load under Vitest (its ESM imports `next/server` without an extension), so a
// stand-in marks the requests it is handed.
vi.mock('next-intl/middleware', () => ({
    default: () => (request: NextRequest) =>
        NextResponse.redirect(new URL(`/en${request.nextUrl.pathname}`, request.url)),
}))

// The proxy as Next runs it, in simulated mode (the test's run mode): which paths reach it, and what it does there.
// In real mode the same proxy runs inside the auth provider's middleware, which must see every page and API route.
function run(path: string) {
    const request = new NextRequest(`http://localhost:3100${path}`)
    return proxy(request, { waitUntil: () => {} } as unknown as NextFetchEvent)
}

describe('the proxy', () => {
    it.each(['/', '/en/items', '/es', '/api', '/api/items', '/api/webhooks/cron', '/api/items/report.csv'])(
        'is run on %s',
        (path) => {
            expect(unstable_doesMiddlewareMatch({ config, url: path })).toBe(true)
        },
    )

    it.each(['/_next/static/chunk.js', '/favicon.ico', '/_vercel/insights'])('is not run on %s', (path) => {
        expect(unstable_doesMiddlewareMatch({ config, url: path })).toBe(false)
    })

    // A prefix the pattern leaves out ends at a slash: a page whose name only begins with one is still a page.
    it.each(['/apiary', '/api-docs/x', '/_nextgen', '/_vercelish'])('is run on the page %s', (path) => {
        expect(unstable_doesMiddlewareMatch({ config, url: path })).toBe(true)
    })

    it.each(['/api', '/api/x', '/_next/x', '/en/report.csv'])('leaves %s out of the page pattern', (path) => {
        const pages = { matcher: [config.matcher[0]!] }
        expect(unstable_doesMiddlewareMatch({ config: pages, url: path })).toBe(false)
    })

    it('hands a page to the locale routing', async () => {
        const response = await run('/items')
        expect(response?.headers.get('location')).toBe('http://localhost:3100/en/items')
    })

    it('hands a page whose name begins with api to the locale routing', async () => {
        const response = await run('/apiary')
        expect(response?.headers.get('location')).toBe('http://localhost:3100/en/apiary')
    })

    it("serves a legacy machine caller's old address by the service route, its query kept", async () => {
        const served = async (path: string) => (await run(path))?.headers.get('x-middleware-rewrite')
        expect(await served('/api/v1/jobs')).toBe('http://localhost:3100/api/service/jobs')
        expect(await served('/api/v1/jobs?status=queued')).toBe('http://localhost:3100/api/service/jobs?status=queued')
        expect(await served('/api/v1/jobs/a1/status')).toBe('http://localhost:3100/api/service/jobs/a1/status')
        // Only those: not a name that begins alike, nor anything else under /api.
        for (const path of ['/api/v1', '/api/v1/jobsite', '/api/v1/tickets', '/api/service/jobs', '/v1/jobs']) {
            expect(await served(path), path).toBeFalsy()
        }
    })

    it('passes an API route through untouched', async () => {
        const response = await run('/api/items')
        expect(response?.headers.get('x-middleware-next')).toBe('1')
        expect(response?.headers.get('location')).toBeNull()
        expect(response?.headers.get('x-middleware-rewrite')).toBeNull()
    })
})
