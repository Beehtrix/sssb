import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installScratchKit } from '../../../test-fixture/scratch-kit'
import { scanApp } from '../../authz/app-exemptions'
import { makeTestTmpDir } from '../tmp-dir'
import { endpointRegistrationRoutes } from './webhook-endpoints'

/**
 * The `webhook-endpoints` check (safeinsights/sssb#1115) on scratch apps beside a stand-in kit (`installScratchKit`),
 * whose `createWebhookEndpointPOST` reaches its `createEndpoint` as the kit's does; and its two tests with the seam's
 * answers swapped, since the kit project's seam is the fixture's, which registers a kind and offers endpoints.
 */

const GUARD = "import { refuseCrossSite } from '@sssb/kit/server-lib/cross-site'\n"
const GUARDED = 'const refused = refuseCrossSite(request); if (refused) return refused;'

function app(routes: Record<string, string>): string {
    const scratch = makeTestTmpDir('webhook-endpoints-')
    installScratchKit(scratch)
    const dir = path.join(scratch, 'acme')
    for (const [rel, src] of Object.entries(routes)) {
        mkdirSync(path.dirname(path.join(dir, 'src/app', rel)), { recursive: true })
        writeFileSync(path.join(dir, 'src/app', rel), src)
    }
    return dir
}

const routesOf = async (dir: string) => endpointRegistrationRoutes(await scanApp(dir))

describe('endpointRegistrationRoutes', () => {
    it("finds the kit's handler mounted by one line, and a route of the app's own that calls the kit's store", async () => {
        expect(
            await routesOf(
                app({
                    'api/webhook-endpoints/route.ts':
                        "export { createWebhookEndpointPOST as POST } from '@sssb/kit/server-lib/webhook-endpoint-handlers'\n",
                }),
            ),
        ).toEqual(['webhook-endpoints/route.ts'])
        expect(
            await routesOf(
                app({
                    'api/hooks/route.ts':
                        `import { createEndpoint } from '@sssb/kit/db/webhooks'\n${GUARD}` +
                        `export async function POST(request: Request) { ${GUARDED} return Response.json(await createEndpoint()) }\n`,
                }),
            ),
        ).toEqual(['hooks/route.ts'])
    })

    it("finds a route of the app's own that reaches the store inside its own withPortErrors, as real apps write one", async () => {
        expect(
            await routesOf(
                app({
                    'api/respond.ts':
                        GUARD +
                        'export async function withPortErrors(request: Request, work: () => Promise<Response>): Promise<Response> {\n' +
                        `    ${GUARDED}\n    return await work()\n}\n`,
                    'api/hooks/route.ts':
                        "import { createEndpoint } from '@sssb/kit/db/webhooks'\nimport { withPortErrors } from '../respond'\n" +
                        'export async function POST(request: Request) {\n' +
                        '    return withPortErrors(request, async () => Response.json(await createEndpoint(), { status: 201 }))\n}\n',
                }),
            ),
        ).toEqual(['hooks/route.ts'])
    })

    it('finds none in an app with no such route, a look-alike of its own, a GET, or a call left in a comment', async () => {
        const cases: Record<string, string>[] = [
            {},
            {
                'api/hooks/route.ts':
                    `${GUARD}async function createEndpoint() { return {} }\n` +
                    `export async function POST(request: Request) { ${GUARDED} return Response.json(await createEndpoint()) }\n`,
            },
            {
                'api/hooks/route.ts':
                    "import { createEndpoint } from '@sssb/kit/db/webhooks'\n" +
                    'export async function GET() { return Response.json(await createEndpoint()) }\n',
            },
            {
                'api/hooks/route.ts':
                    `${GUARD}// createEndpoint(db, …) from '@sssb/kit/db/webhooks'\n` +
                    `export async function POST(request: Request) { ${GUARDED} return Response.json({}) }\n`,
            },
        ]
        for (const routes of cases) expect(await routesOf(app(routes)), JSON.stringify(routes)).toEqual([])
    })
})

describe('the webhook-endpoints check', () => {
    afterEach(() => {
        vi.doUnmock('../../core/webhook-events')
        vi.doUnmock('@sssb/app-config/webhooks')
        vi.resetModules()
    })

    /** The check, loaded over a seam that registers `kinds` and offers endpoints or not. */
    async function checkWith(offered: boolean, kinds: readonly string[]) {
        vi.resetModules()
        vi.doMock('@sssb/app-config/webhooks', () => ({ appWebhookEventKinds: kinds }))
        vi.doMock('../../core/webhook-events', () => ({ WEBHOOK_ENDPOINTS_OFFERED: offered }))
        return (await import('./webhook-endpoints')).webhookEndpointsCheck.tests
    }
    const KINDS = 'an app that registers event kinds of its own offers its teams endpoints'
    const MOUNTS = 'an app that offers endpoints mounts a route that registers one'
    const mounted = () =>
        app({
            'api/webhook-endpoints/route.ts':
                "export { createWebhookEndpointPOST as POST } from '@sssb/kit/server-lib/webhook-endpoint-handlers'\n",
        })

    it('passes an app that offers endpoints and mounts the handler, whatever kinds it registers', async () => {
        for (const kinds of [[], ['parcel.shipped']]) {
            const tests = await checkWith(true, kinds)
            const appDir = mounted()
            expect(() => tests[KINDS]!({ appDir })).not.toThrow()
            await expect(tests[MOUNTS]!({ appDir })).resolves.toBeUndefined()
        }
    })

    it('passes an app that offers no endpoints and registers no kinds of its own, with no route', async () => {
        const tests = await checkWith(false, [])
        const appDir = app({})
        expect(() => tests[KINDS]!({ appDir })).not.toThrow()
        await expect(tests[MOUNTS]!({ appDir })).resolves.toBeUndefined()
    })

    it('fails an app that registers kinds and offers no endpoints, naming the kinds', async () => {
        const tests = await checkWith(false, ['parcel.shipped'])
        expect(() => tests[KINDS]!({ appDir: app({}) })).toThrow(/registers event kinds \(parcel\.shipped\)/)
    })

    it('fails an app that offers endpoints and mounts no route that registers one', async () => {
        const tests = await checkWith(true, [])
        await expect(tests[MOUNTS]!({ appDir: app({}) })).rejects.toThrow(/no route under src\/app registers one/)
    })
})
