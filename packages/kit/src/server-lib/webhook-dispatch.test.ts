import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { checkWebhookTarget, dispatchWebhook, WEBHOOK_DELIVERY_ERRORS } from './webhook-dispatch'

/*
 * The real path, over a real socket. A test cannot reach a public address, so the resolver
 * (`resolveWebhookTarget`, judged in webhook-target.test.ts) is replaced here by one that "judges" the local test
 * server's loopback address public. The URL names a host under `.test`, which no DNS resolves: a delivery that
 * reaches the server therefore connected to the address the resolver answered, never to a second lookup of the name.
 */
const h = vi.hoisted(() => ({
    simulated: false,
    resolve: vi.fn(),
}))
vi.mock('../adapters/index', () => ({
    get isSimulated() {
        return h.simulated
    },
}))
vi.mock('./webhook-target', async (importOriginal) => ({
    ...(await importOriginal<typeof import('./webhook-target')>()),
    resolveWebhookTarget: h.resolve,
}))

interface Received {
    host: string | undefined
    body: string
    path: string | undefined
}

let server: Server
let port: number
let received: Received[]
let answer: (request: IncomingMessage, response: ServerResponse) => void

beforeEach(async () => {
    h.simulated = false
    h.resolve.mockReset()
    h.resolve.mockResolvedValue({ ok: true, address: { address: '127.0.0.1', family: 4 } })
    received = []
    answer = (_request, response) => response.writeHead(200).end('a body nobody reads')
    server = createServer((request, response) => {
        let body = ''
        request.on('data', (chunk: Buffer) => (body += chunk.toString()))
        request.on('end', () => {
            received.push({ host: request.headers.host, body, path: request.url })
            answer(request, response)
        })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
})

afterEach(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
})

function input(url = `http://hooks.example.test:${port}/in`) {
    return { deliveryId: 'delivery-one', endpointId: 'endpoint-one', url, headers: { 'x-sig': 'v1' }, body: '{"a":1}' }
}

describe('dispatchWebhook (real mode, safeinsights/sssb#330)', () => {
    test('delivers to the address it judged, with the URL host in the Host header', async () => {
        expect(await dispatchWebhook(input())).toEqual({ delivered: true, status: 200 })
        expect(received).toEqual([{ host: `hooks.example.test:${port}`, body: '{"a":1}', path: '/in' }])
        expect(h.resolve).toHaveBeenCalledTimes(1)
        expect(h.resolve).toHaveBeenCalledWith('hooks.example.test')
    })

    test('DNS rebinding: the name is resolved once, and a later answer never moves the connection', async () => {
        // The first answer is the one judged; every later one would point inward.
        h.resolve
            .mockResolvedValueOnce({ ok: true, address: { address: '127.0.0.1', family: 4 } })
            .mockResolvedValue({ ok: true, address: { address: '10.0.0.9', family: 4 } })
        expect(await dispatchWebhook(input())).toEqual({ delivered: true, status: 200 })
        expect(received).toHaveLength(1)
        expect(h.resolve).toHaveBeenCalledTimes(1)
    })

    test('a private address is refused before anything connects, and says only that', async () => {
        h.resolve.mockResolvedValue({ ok: false, reason: 'private-address' })
        expect(await dispatchWebhook(input())).toEqual({ delivered: false, error: 'refused: private address' })
        expect(received).toEqual([])
    })

    test('a host that does not resolve is a failed attempt', async () => {
        h.resolve.mockResolvedValue({ ok: false, reason: 'unresolvable' })
        expect(await dispatchWebhook(input())).toEqual({
            delivered: false,
            error: WEBHOOK_DELIVERY_ERRORS.unresolvable,
        })
    })

    test('a redirect is not followed: it is a failed delivery, recorded, and the Location is never asked', async () => {
        answer = (_request, response) => response.writeHead(307, { location: 'http://169.254.169.254/latest' }).end()
        expect(await dispatchWebhook(input())).toEqual({
            delivered: false,
            status: 307,
            error: 'redirect not followed (HTTP 307)',
        })
        expect(received).toHaveLength(1)
        expect(h.resolve).toHaveBeenCalledTimes(1)
    })

    test('a non-2xx answer is a failed attempt with its status', async () => {
        answer = (_request, response) => response.writeHead(500).end('a body nobody reads')
        expect(await dispatchWebhook(input())).toEqual({ delivered: false, status: 500, error: 'HTTP 500' })
    })

    test("a connect error records a fixed reason, never the socket's message (address, port, errno)", async () => {
        server.closeAllConnections()
        await new Promise((resolve) => server.close(resolve))
        const result = await dispatchWebhook(input())
        expect(result).toEqual({ delivered: false, error: 'connection failed' })
        // Reopened so afterEach can close it.
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    })

    test('a URL that is not http(s) is refused without a lookup', async () => {
        expect(await dispatchWebhook(input('ftp://hooks.example.test/in'))).toEqual({
            delivered: false,
            error: 'invalid url',
        })
        expect(h.resolve).not.toHaveBeenCalled()
    })
})

describe('checkWebhookTarget (registration)', () => {
    test('refuses what is not http(s), and a host that resolves to a private address', async () => {
        expect(await checkWebhookTarget('not a url')).toBe('invalid-url')
        expect(await checkWebhookTarget('ftp://hooks.example.com/x')).toBe('invalid-url')
        h.resolve.mockResolvedValue({ ok: false, reason: 'private-address' })
        expect(await checkWebhookTarget('https://inward.example.com/x')).toBe('private-address')
        h.resolve.mockResolvedValue({ ok: true, address: { address: '93.184.216.34', family: 4 } })
        expect(await checkWebhookTarget('https://hooks.example.com/x')).toBeNull()
    })

    test('a name that does not resolve yet is accepted: every delivery checks it again', async () => {
        h.resolve.mockResolvedValue({ ok: false, reason: 'unresolvable' })
        expect(await checkWebhookTarget('https://not-yet.example.com/x')).toBeNull()
    })

    test('a localhost name is refused by its name, in either mode, with no lookup', async () => {
        for (const simulated of [false, true]) {
            h.simulated = simulated
            expect(await checkWebhookTarget('http://localhost:3000/x')).toBe('private-address')
            expect(await checkWebhookTarget('http://api.app.localhost/x')).toBe('private-address')
        }
        expect(h.resolve).not.toHaveBeenCalled()
    })

    test('simulated mode stays off the network: it judges an IP literal, never a name', async () => {
        h.simulated = true
        h.resolve.mockResolvedValue({ ok: false, reason: 'private-address' })
        expect(await checkWebhookTarget('https://hooks.example.test/x')).toBeNull()
        expect(h.resolve).not.toHaveBeenCalled()
        expect(await checkWebhookTarget('http://10.0.0.1/x')).toBe('private-address')
        expect(h.resolve).toHaveBeenCalledWith('10.0.0.1')
    })
})
