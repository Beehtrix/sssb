// @vitest-environment node
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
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

describe('guardsLocalHosts', () => {
    afterEach(() => {
        vi.unstubAllEnvs()
        vi.resetModules()
    })

    it.each<[string, Record<string, string>, boolean]>([
        ['a simulated next dev', { APP_MODE: 'simulated', NODE_ENV: 'development' }, true],
        ['an e2e build', { APP_MODE: 'simulated', NODE_ENV: 'production', E2E_BUILD: '1' }, true],
        ['a hosted demo', { APP_MODE: 'simulated', NODE_ENV: 'production', DEMO_MODE: '1' }, false],
        ['a real build', { APP_MODE: 'real', NODE_ENV: 'production' }, false],
    ])('guards %s (%j): %s', async (_, env, expected) => {
        for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value)
        vi.resetModules()
        expect((await import('./dev-host')).guardsLocalHosts).toBe(expected)
    })

    // The registry (./index.ts) evaluates at load and imports `server-only`, so, as ./dev-server.test.ts does, its
    // reading of the demo switch is held to this one by their source.
    it('reads the demo switch as the registry does', () => {
        const flat = (file: string) => readFileSync(path.join(__dirname, file), 'utf8').replace(/\s+/g, ' ')
        expect(flat('index.ts')).toContain("export const isDemoMode = process.env['DEMO_MODE'] === '1'")
        expect(flat('dev-host.ts')).toContain("isSimulated && process.env['DEMO_MODE'] !== '1'")
    })
})
