import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/**
 * Installs a stand-in `@sssb/kit` at `<dir>/node_modules/@sssb/kit`, holding only the modules the scan identifies by
 * the file they resolve to (safeinsights/sssb#478): a case's spelled `@sssb/kit/authz/authorize` counts only where it
 * resolves, from the app's directory, to the file the kit's `exports` names. A case below `dir` finds it as an
 * installed package; a case that links its own `node_modules/@sssb/kit` gets that one instead. The authorization scan's
 * own tests use it (`packages/kit/src/authz`); nothing of the fixture's app seam does.
 *
 * It also holds the files a framework `calls` gate pins its callee to (safeinsights/sssb#1001, `KitCallee` in
 * ../src/authz/route-scan.ts): the ports' registry and the simulated identity provider, published, and the command-line
 * login's redeeming module, the device login's module and the simulated download's serving module, NOT published, as in
 * the kit, so only the published handlers that import them relatively (`cliLoginTokenPOST`, `startDeviceLoginPOST`,
 * `deviceLoginTokenPOST`, `simulatedDownloadGET`) reach them. And the webhook endpoints' store and the handler that
 * registers one, which the `webhook-endpoints` conformance check knows by the store's file (safeinsights/sssb#1115).
 */
export function installScratchKit(dir: string): void {
    const kit = path.join(dir, 'node_modules/@sssb/kit')
    const modules: Record<string, string> = {
        './authz/authorize': 'export function authorize(..._args: unknown[]): void {}\n',
        './adapters/index':
            'export const auth = { updateProfile: async (..._a: unknown[]) => ({}), setActiveOrg: async (..._a: unknown[]) => {}, ' +
            'signOut: async () => {} }\nexport const analytics = { capture: async (..._a: unknown[]) => {} }\n' +
            'export const isSimulated = true\n',
        './adapters/fake/auth': 'export async function acceptInvite(..._args: unknown[]) { return {} }\n',
        './server-lib/cross-site':
            'export function refuseCrossSite(_request: Request): Response | null { return null }\n',
        './server-lib/person-caller': 'export async function requirePersonCaller(..._args: unknown[]) { return {} }\n',
        './server-lib/service-caller':
            'export function withServiceCaller(handler: unknown, _options?: unknown) { return handler }\n',
        './server-lib/cli-login-handlers':
            "import { refuseCrossSite } from './cross-site'\nimport { redeemCliLoginCode } from './cli-login'\n" +
            'export async function cliLoginTokenPOST(request: Request): Promise<Response> {\n' +
            '    const refused = refuseCrossSite(request)\n    if (refused) return refused\n' +
            '    return Response.json(await redeemCliLoginCode(await request.json()))\n}\n',
        './server-lib/device-login-handlers':
            "import { refuseCrossSite } from './cross-site'\n" +
            "import { pollDeviceLogin, startDeviceLogin } from './device-login'\n" +
            'export async function startDeviceLoginPOST(request: Request): Promise<Response> {\n' +
            '    const refused = refuseCrossSite(request)\n    if (refused) return refused\n' +
            '    return Response.json(await startDeviceLogin(await request.json()))\n}\n' +
            'export async function deviceLoginTokenPOST(request: Request): Promise<Response> {\n' +
            '    const refused = refuseCrossSite(request)\n    if (refused) return refused\n' +
            '    return Response.json(await pollDeviceLogin(await request.json()))\n}\n',
        './db/webhooks': "export async function createEndpoint(..._args: unknown[]) { return { id: 'e' } }\n",
        './server-lib/webhook-endpoint-handlers':
            "import { createEndpoint } from '../db/webhooks'\n" +
            'export async function createWebhookEndpointPOST(_request: Request): Promise<Response> {\n' +
            '    return Response.json(await createEndpoint(), { status: 201 })\n}\n',
        './adapters/fake/storage':
            'export function refuseUnsignedDownload(..._args: unknown[]): Response | null { return null }\n',
        './server-lib/simulated-storage-handlers':
            "import { isSimulated } from '../adapters/index'\n" +
            "import { serveSimulatedDownload } from './simulated-download'\n" +
            'export async function simulatedDownloadGET(request: Request): Promise<Response> {\n' +
            "    if (!isSimulated) return Response.json({ error: 'not found' }, { status: 404 })\n" +
            "    return serveSimulatedDownload(request, 'fixture/key')\n}\n",
    }
    /** Files the kit holds and does not publish: no `exports` entry names them. */
    const internal: Record<string, string> = {
        'src/server-lib/cli-login.ts':
            'export async function redeemCliLoginCode(..._args: unknown[]) { return null }\n',
        'src/server-lib/device-login.ts':
            'export async function startDeviceLogin(..._args: unknown[]) { return {} }\n' +
            'export async function pollDeviceLogin(..._args: unknown[]) { return {} }\n',
        'src/server-lib/simulated-download.ts':
            'export async function serveSimulatedDownload(..._args: unknown[]) { return new Response(null) }\n',
    }
    const exports: Record<string, string> = { './package.json': './package.json' }
    const files: Record<string, string> = { ...internal }
    for (const [subpath, source] of Object.entries(modules)) {
        exports[subpath] = `./src/${subpath.slice(2)}.ts`
        files[exports[subpath].slice(2)] = source
    }
    for (const [rel, source] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(kit, rel)), { recursive: true })
        writeFileSync(path.join(kit, rel), source)
    }
    writeFileSync(path.join(kit, 'package.json'), JSON.stringify({ name: '@sssb/kit', exports }))
}
