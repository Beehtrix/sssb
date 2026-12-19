import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { createServer as createTcpServer, type AddressInfo, type Server as TcpServer, type Socket } from 'node:net'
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
    realResolve: undefined as unknown as typeof import('./webhook-target').resolveWebhookTarget,
}))
vi.mock('../adapters/index', () => ({
    get isSimulated() {
        return h.simulated
    },
}))
vi.mock('./webhook-target', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./webhook-target')>()
    h.realResolve = actual.resolveWebhookTarget
    return { ...actual, resolveWebhookTarget: h.resolve }
})

const LOOPBACK = { ok: true, addresses: [{ address: '127.0.0.1', family: 4 }] }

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
    h.resolve.mockResolvedValue(LOOPBACK)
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
    vi.restoreAllMocks()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
})

/** A raw TCP server on loopback, for answers no HTTP server gives; `onSocket` sees each connection. */
async function rawServer(onSocket: (socket: Socket) => void): Promise<{ server: TcpServer; port: number }> {
    const raw = createTcpServer(onSocket)
    await new Promise<void>((resolve) => raw.listen(0, '127.0.0.1', resolve))
    return { server: raw, port: (raw.address() as AddressInfo).port }
}

async function closeRaw(raw: TcpServer): Promise<void> {
    await new Promise((resolve) => raw.close(resolve))
}

/** Every `AbortSignal.timeout` the dispatcher asks for runs out after `ms` instead. */
function shortenDeadlines(ms: number): void {
    const timeout = AbortSignal.timeout.bind(AbortSignal)
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => timeout(ms))
}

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

    test('the name is resolved once: the connection goes where the judged answer says, never to a later one', async () => {
        // Any later answer would point inward; the connection reaching the server proves it used the first.
        h.resolve.mockResolvedValueOnce(LOOPBACK).mockResolvedValue({
            ok: true,
            addresses: [{ address: '10.0.0.9', family: 4 }],
        })
        expect(await dispatchWebhook(input())).toEqual({ delivered: true, status: 200 })
        expect(received).toHaveLength(1)
        expect(h.resolve).toHaveBeenCalledTimes(1)
    })

    test('a private address is refused before anything connects, and says only that', async () => {
        h.resolve.mockResolvedValue({ ok: false, reason: 'private-address' })
        expect(await dispatchWebhook(input())).toEqual({ delivered: false, error: 'refused: no public address' })
        expect(received).toEqual([])
    })

    test('a host that does not resolve says the same, so an internal name cannot be told from a missing one', async () => {
        h.resolve.mockResolvedValue({ ok: false, reason: 'unresolvable' })
        expect(await dispatchWebhook(input())).toEqual({
            delivered: false,
            error: WEBHOOK_DELIVERY_ERRORS.noPublicAddress,
        })
    })

    test('an IP literal URL is judged by the real resolver and refused, with nothing connected', async () => {
        h.resolve.mockImplementation(h.realResolve)
        for (const host of ['127.0.0.1', '[::ffff:127.0.0.1]', '2130706433']) {
            expect(await dispatchWebhook(input(`http://${host}:${port}/in`))).toEqual({
                delivered: false,
                error: 'refused: no public address',
            })
        }
        expect(received).toEqual([])
    })

    test('every judged address is handed to the socket, so it falls back across families', async () => {
        // ::1 has no listener on this port (or the host has no IPv6): the socket moves on to 127.0.0.1.
        h.resolve.mockResolvedValue({
            ok: true,
            addresses: [
                { address: '::1', family: 6 },
                { address: '127.0.0.1', family: 4 },
            ],
        })
        expect(await dispatchWebhook(input())).toEqual({ delivered: true, status: 200 })
        expect(received).toHaveLength(1)
    })

    test('https: connects to the judged address and names the URL host in TLS (SNI)', async () => {
        // No certificate is needed to read the ClientHello, whose server name is sent in the clear.
        let hello = ''
        const raw = await rawServer((socket) =>
            socket.once('data', (chunk: Buffer) => {
                hello = chunk.toString('latin1')
                socket.destroy()
            }),
        )
        try {
            const result = await dispatchWebhook(input(`https://hooks.example.test:${raw.port}/in`))
            expect(result).toEqual({ delivered: false, error: 'connection failed' })
            expect(hello).toContain('hooks.example.test')
        } finally {
            await closeRaw(raw.server)
        }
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

    test('a 101 answer, which ends the request with neither a response nor an error, still settles', async () => {
        const raw = await rawServer((socket) =>
            socket.once('data', () =>
                socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n'),
            ),
        )
        try {
            expect(await dispatchWebhook(input(`http://hooks.example.test:${raw.port}/in`))).toEqual({
                delivered: false,
                error: 'connection failed',
            })
        } finally {
            await closeRaw(raw.server)
        }
    })

    test('a receiver that never answers is abandoned at the deadline', async () => {
        shortenDeadlines(200)
        const sockets: Socket[] = []
        const raw = await rawServer((socket) => sockets.push(socket))
        try {
            expect(await dispatchWebhook(input(`http://hooks.example.test:${raw.port}/in`))).toEqual({
                delivered: false,
                error: 'timed out',
            })
        } finally {
            for (const socket of sockets) socket.destroy()
            await closeRaw(raw.server)
        }
    })

    test("a connect error records a fixed reason, never the socket's message (address, port, errno)", async () => {
        server.closeAllConnections()
        await new Promise((resolve) => server.close(resolve))
        const result = await dispatchWebhook(input())
        expect(result).toEqual({ delivered: false, error: 'connection failed' })
        // Reopened so afterEach can close it.
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    })

    test('a URL that is not http(s), carries credentials or names a bad port is refused without a lookup', async () => {
        for (const url of [
            'ftp://hooks.example.test/in',
            `http://user:secret@hooks.example.test:${port}/in`,
            `http://user@hooks.example.test:${port}/in`,
            'http://hooks.example.test:25/in',
            'https://hooks.example.test:22/in',
        ]) {
            expect(await dispatchWebhook(input(url)), url).toEqual({ delivered: false, error: 'invalid url' })
        }
        expect(h.resolve).not.toHaveBeenCalled()
        expect(received).toEqual([])
    })
})

describe('checkWebhookTarget (registration)', () => {
    test('refuses what is not http(s), and a host that resolves to a private address', async () => {
        expect(await checkWebhookTarget('not a url')).toBe('invalid-url')
        expect(await checkWebhookTarget('ftp://hooks.example.com/x')).toBe('invalid-url')
        expect(await checkWebhookTarget('https://user:secret@hooks.example.com/x')).toBe('invalid-url')
        expect(await checkWebhookTarget('http://hooks.example.com:25/x')).toBe('invalid-url')
        h.resolve.mockResolvedValue({ ok: false, reason: 'private-address' })
        expect(await checkWebhookTarget('https://inward.example.com/x')).toBe('no-public-address')
        h.resolve.mockResolvedValue({ ok: true, addresses: [{ address: '93.184.216.34', family: 4 }] })
        expect(await checkWebhookTarget('https://hooks.example.com/x')).toBeNull()
    })

    test('a name that does not resolve, or not in time, gets the same answer as a private one', async () => {
        h.resolve.mockResolvedValue({ ok: false, reason: 'unresolvable' })
        expect(await checkWebhookTarget('https://missing.example.com/x')).toBe('no-public-address')
        shortenDeadlines(50)
        h.resolve.mockReturnValue(new Promise(() => {}))
        expect(await checkWebhookTarget('https://tarpit.example.com/x')).toBe('no-public-address')
    })

    test('a localhost name is refused by its name, in either mode, with no lookup', async () => {
        for (const simulated of [false, true]) {
            h.simulated = simulated
            expect(await checkWebhookTarget('http://localhost:3000/x')).toBe('no-public-address')
            expect(await checkWebhookTarget('http://api.app.localhost/x')).toBe('no-public-address')
        }
        expect(h.resolve).not.toHaveBeenCalled()
    })

    test('simulated mode stays off the network: it judges an IP literal, never a name', async () => {
        h.simulated = true
        h.resolve.mockResolvedValue({ ok: false, reason: 'private-address' })
        expect(await checkWebhookTarget('https://hooks.example.test/x')).toBeNull()
        expect(h.resolve).not.toHaveBeenCalled()
        // A private literal is refused from the URL alone (`@sssb/kit/core/webhook-url`, the static demo's rule too), with
        // no lookup; a public one is still judged by the resolver, which answers a literal with itself.
        expect(await checkWebhookTarget('http://10.0.0.1/x')).toBe('no-public-address')
        expect(h.resolve).not.toHaveBeenCalled()
        h.resolve.mockResolvedValue({ ok: true, addresses: [{ address: '8.8.8.8', family: 4 }] })
        expect(await checkWebhookTarget('http://8.8.8.8/x')).toBeNull()
        expect(h.resolve).toHaveBeenCalledWith('8.8.8.8')
    })
})
