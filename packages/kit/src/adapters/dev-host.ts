import { addressedHost } from './edge-headers'
import { isSimulated } from './run-mode'

/**
 * The DNS-rebinding guard of a simulated server on a developer's machine (safeinsights/sssb#203).
 *
 * A simulated world signs anyone in without a credential (the Simulator's `viewpoint`, the dev sign-in route) and
 * answers its Simulator signed out: a reset, a snapshot's deletion, every caught email, the per-checkout webhook secret.
 * The cross-site guard (`refuseCrossSite`, ../server-lib/cross-site.ts) stops a page on another origin from driving
 * that, but not a page whose own hostname a DNS server it controls points at the developer's machine (`evil.example`
 * answered first with the attacker's address, then with `127.0.0.1`): to the browser that page and its requests are
 * one origin, so `Sec-Fetch-Site` says `same-origin`, a JSON POST needs no preflight, and the page reads every answer.
 * What such a request cannot change is the `Host` it carries: the attacker's own name. So a guarded server
 * ({@link guardsLocalHosts}) answers only a request addressed to a name that cannot be rebound:
 *
 * - `localhost`, or a name under it (`<name>.app.localhost`, as SSSB's guide serves dev and e2e hosts): RFC 6761
 *   reserves them for the loopback address, and Chromium and Firefox resolve them there without asking DNS;
 * - an IP address (`127.0.0.1`, `[::1]`, the machine's LAN address for a phone on the same network): a page served
 *   from an address is that address's, not the attacker's.
 *
 * Any other name (a `.local` mDNS name, a tunnel's hostname) is refused with 403 `{ "error": "dev-host" }`, and the
 * server's log says why, once per name. Every simulated server asks but a hosted demo (`DEMO_MODE=1`), which is served
 * under a name of its own ({@link guardsLocalHosts}): a developer's `next dev`, and an e2e build (`E2E_BUILD=1`), which
 * runs on the developer's machine as well as on CI's and is only ever addressed at `localhost`. A real build has no
 * simulated world to guard. A client other than a browser writes `Host` as it likes: this stops a page, not a program
 * on the network that can reach the server by its address.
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
 * Whether this server answers only local names: a simulated one that is not a hosted demo. The request proxy
 * (./proxy.ts) reads it here, since it must not load the registry (./index.ts), whose `isSimulated` and `isDemoMode`
 * are the same reading of the same variables; ../server-lib/simulator-api.ts asks the registry's.
 */
export const guardsLocalHosts = isSimulated && process.env['DEMO_MODE'] !== '1'

/** The names already logged, so a page that keeps calling logs its name once; bounded, since a page chooses them. */
const warned = new Set<string>()
const MAX_WARNED = 100

function warnOnce(host: string | null): void {
    const key = host ?? '(none)'
    if (warned.has(key) || warned.size >= MAX_WARNED) return
    warned.add(key)
    console.warn(
        `SSSB: refused a request addressed to ${JSON.stringify(key)}. A simulated server other than a hosted demo answers only ` +
            'localhost, a name under it (<name>.localhost) and IP addresses, so a page on a rebound DNS name cannot ' +
            'drive its world (safeinsights/sssb#203).',
    )
}
