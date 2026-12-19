import { createServer, type Server } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { freePort, get } from '../../packages/tools/src/commands/check-server.js'

/**
 * `sssb check-server` proves its port free on the address `localhost` resolves to first, and asks there: a request to
 * `localhost` falls back to the other family while the bundle's server is not up yet, where an unrelated service on the
 * same port number would answer for it (a false pass on its 2xx).
 */
const servers: Server[] = []
afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))))
})

/** A service answering `body` on `host:port`, or null where the machine has no such address (no IPv6 loopback). */
function service(host: string, port: number, body: string): Promise<Server | null> {
    return new Promise((resolve) => {
        const server = createServer((_request, response) => response.end(body))
        server.once('error', () => resolve(null))
        server.listen(port, host, () => {
            servers.push(server)
            resolve(server)
        })
    })
}

describe('sssb check-server asks at the address it proved free', () => {
    it("never takes an unrelated service on the other family's loopback for the bundle's server", async (context) => {
        const target = await freePort()
        expect(['::1', '127.0.0.1']).toContain(target.host)
        const other = await service(target.host === '::1' ? '127.0.0.1' : '::1', target.port, 'OTHER SERVICE')
        if (other === null) context.skip()
        // Nothing listens at the proved address yet: no answer, not the other service's.
        expect(await get(target, '/api/health', 2_000)).toBeNull()
        // Once something does, it is that one that answers.
        expect(await service(target.host, target.port, 'BUNDLE')).not.toBeNull()
        expect(await get(target, '/api/health', 2_000)).toMatchObject({ status: 200, body: 'BUNDLE' })
    })
})
