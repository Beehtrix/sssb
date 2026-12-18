// @vitest-environment node
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { isLocalDevHostname, refuseNonLocalDevHost } from './dev-host'

/** A hostname as the guard reads it: through `URL`, which lowercases it and normalizes an IP address. */
const hostnameOf = (host: string) => new URL(`http://${host}`).hostname

describe('isLocalDevHostname', () => {
    it.each([
        'localhost',
        'LOCALHOST:3000',
        'showcase.app.localhost:3100',
        '127.0.0.1',
        '0x7f.1',
        '2130706433',
        '[::1]:3000',
        '192.168.1.20:3000',
    ])('lets %s through: it cannot be rebound', (host) => {
        expect(isLocalDevHostname(hostnameOf(host))).toBe(true)
    })

    it.each([
        'rebound.example',
        'devbox.local',
        'localhost.rebound.example',
        'localhostx',
        '127.0.0.1.nip.io',
        'xlocalhost',
    ])('refuses %s: a DNS server could point it at this machine', (host) => {
        expect(isLocalDevHostname(hostnameOf(host))).toBe(false)
    })

    it('refuses a request with no host to read', () => {
        expect(isLocalDevHostname(null)).toBe(false)
        expect(isLocalDevHostname('')).toBe(false)
    })
})

describe('refuseNonLocalDevHost', () => {
    it('reads the Host the browser sent, and names nothing of it in the answer', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const refused = refuseNonLocalDevHost(
            new Request('http://localhost:3000/api/simulator/summary', { headers: { host: 'rebound.example:3000' } }),
        )
        expect(refused?.status).toBe(403)
        expect(await refused?.json()).toEqual({ error: 'dev-host' })
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('"rebound.example"'))
        expect(
            refuseNonLocalDevHost(
                new Request('http://x/api/simulator/summary', { headers: { host: 'localhost:3000' } }),
            ),
        ).toBeNull()
        warn.mockRestore()
    })
})

describe('isSimulatedDevServerForProxy', () => {
    // The registry (./index.ts) evaluates at load and imports `server-only`, so, as ./dev-server.test.ts does, the two
    // readings are held to one by their source: the same function over the same variables.
    const flat = (file: string) => readFileSync(path.join(__dirname, file), 'utf8').replace(/\s+/g, ' ')

    it('reads the variables the registry reads', () => {
        expect(flat('index.ts')).toContain("export const isDemoMode = process.env['DEMO_MODE'] === '1'")
        expect(flat('index.ts')).toContain("const isE2eBuild = process.env['E2E_BUILD'] === '1'")
        expect(flat('dev-host.ts')).toContain(
            "export const isSimulatedDevServerForProxy = simulatedDevServer({ isSimulated, nodeEnv: process.env.NODE_ENV, isDemoMode: process.env['DEMO_MODE'] === '1', isE2eBuild: process.env['E2E_BUILD'] === '1', })",
        )
    })
})
