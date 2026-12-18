import { simulatedDevServer } from './dev-server'
import { addressedHost } from './edge-headers'
import { isSimulated } from './run-mode'

/**
 * The DNS-rebinding guard of a developer's simulated `next dev` (safeinsights/sssb#203).
 *
 * A simulated world signs anyone in without a credential (the Simulator's `viewpoint`, the dev sign-in route) and
 * answers its Simulator signed out: a reset, a snapshot's deletion, every caught email, the per-checkout webhook secret.
 * The cross-site guard (`refuseCrossSite`, ../server-lib/cross-site.ts) stops a page on another origin from driving
 * that, but not a page whose own hostname a DNS server it controls points at the developer's machine (`evil.example`
 * answered first with the attacker's address, then with `127.0.0.1`): to the browser that page and its requests are
 * one origin, so `Sec-Fetch-Site` says `same-origin`, a JSON POST needs no preflight, and the page reads every answer.
 * What such a request cannot change is the `Host` it carries: the attacker's own name. So a simulated dev server
 * answers only a request addressed to a name that cannot be rebound:
 *
 * - `localhost`, or a name under it (`<name>.app.localhost`, as SSSB's guide serves dev and e2e hosts): browsers
 *   resolve these to the loopback address themselves, never through DNS;
 * - an IP address (`127.0.0.1`, `[::1]`, the machine's LAN address for a phone on the same network): a page served
 *   from an address is that address's, not the attacker's.
 *
 * Any other name (a `.local` mDNS name, a tunnel's hostname) is refused with 403 `{ "error": "dev-host" }`, and the
 * server's log says why, once per name. Only a developer's own `next dev` of a simulated world asks
 * (`isSimulatedDevServer`): a hosted demo, CI's e2e build and every real build are served under names of their own.
 */
export function refuseNonLocalDevHost(request: Request): Response | null {
    const host = addressedHost(request)
    if (isLocalDevHostname(host)) return null
    warnOnce(host)
    return Response.json({ error: 'dev-host' }, { status: 403 })
}

/**
 * Whether a hostname, as `URL` normalizes it (lowercase, an IPv6 address in brackets), cannot be rebound:
 * `localhost`, a name under it, or an IP address. Null (no host to read) is not.
 */
export function isLocalDevHostname(hostname: string | null): boolean {
    if (hostname === null || hostname === '') return false
    if (hostname === 'localhost' || hostname.endsWith('.localhost')) return true
    if (hostname.startsWith('[') && hostname.endsWith(']')) return true
    // `URL` has already turned every IPv4 form (`0x7f.1`, `2130706433`) into four decimal parts.
    return /^(?:\d{1,3}\.){3}\d{1,3}$/.test(hostname)
}

/**
 * Whether this process is a developer's own simulated `next dev`: `isSimulatedDevServer` (./index.ts) over the same
 * variables, read here for the request proxy (./proxy.ts), which must not load the registry. ./dev-host.test.ts holds
 * the two readings to one.
 */
export const isSimulatedDevServerForProxy = simulatedDevServer({
    isSimulated,
    nodeEnv: process.env.NODE_ENV,
    isDemoMode: process.env['DEMO_MODE'] === '1',
    isE2eBuild: process.env['E2E_BUILD'] === '1',
})

/** The names already logged, so a page that keeps calling logs its name once; bounded, since a page chooses them. */
const warned = new Set<string>()
const MAX_WARNED = 100

function warnOnce(host: string | null): void {
    const key = host ?? '(none)'
    if (warned.has(key) || warned.size >= MAX_WARNED) return
    warned.add(key)
    console.warn(
        `SSSB dev server: refused a request addressed to ${JSON.stringify(key)}. A simulated dev server answers only ` +
            'localhost, a name under it (<name>.localhost) and IP addresses, so a page on a rebound DNS name cannot ' +
            'drive its world (safeinsights/sssb#203).',
    )
}
