import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'

/**
 * Where an outbound webhook may be delivered (safeinsights/sssb#330). An org admin registers the URL, and an org admin
 * is a tenant's customer, not the platform's staff, while the server that delivers runs inside the deployment's VPC on
 * the default `pg` transport. So a delivery goes only to a PUBLIC address: never loopback, a private or shared network,
 * link-local (the cloud metadata service, 169.254.169.254, among them), a unique-local IPv6 network, an unspecified,
 * multicast, reserved or documentation address, nor an IPv6 form that embeds one of those IPv4 addresses (mapped,
 * NAT64, 6to4). The address is judged after DNS resolution, at registration and again at every delivery, and the
 * delivery connects only to the addresses judged here (`webhook-dispatch.ts`), so a name that rebinds between the two cannot
 * move it inward. Internal; the published entry point is `checkWebhookTarget` in `webhook-dispatch.ts`.
 */

/** An IPv4 network as [first address as an unsigned 32-bit number, prefix length]. */
type V4Net = readonly [number, number]

function v4(dotted: string, prefix: number): V4Net {
    return [v4Number(dotted), prefix]
}

function v4Number(dotted: string): number {
    return dotted.split('.').reduce((n, octet) => n * 256 + Number(octet), 0)
}

/** Every IPv4 network a delivery may not reach (IANA's special-purpose registry, less nothing that is public). */
const REFUSED_V4: readonly V4Net[] = [
    v4('0.0.0.0', 8), // "this network", the unspecified address among them
    v4('10.0.0.0', 8), // private (RFC 1918)
    v4('100.64.0.0', 10), // shared address space, carrier-grade NAT (RFC 6598)
    v4('127.0.0.0', 8), // loopback
    v4('169.254.0.0', 16), // link-local, the cloud metadata service's 169.254.169.254 among them
    v4('172.16.0.0', 12), // private (RFC 1918)
    v4('192.0.0.0', 24), // IETF protocol assignments
    v4('192.0.2.0', 24), // documentation
    v4('192.88.99.0', 24), // the deprecated 6to4 relay anycast
    v4('192.168.0.0', 16), // private (RFC 1918)
    v4('198.18.0.0', 15), // benchmarking
    v4('198.51.100.0', 24), // documentation
    v4('203.0.113.0', 24), // documentation
    v4('224.0.0.0', 4), // multicast
    v4('240.0.0.0', 4), // reserved, the broadcast address among them
]

function v4InNet(address: number, [base, prefix]: V4Net): boolean {
    const size = 2 ** (32 - prefix)
    return address >= base && address < base + size
}

function isPublicV4(dotted: string): boolean {
    const address = v4Number(dotted)
    return !REFUSED_V4.some((net) => v4InNet(address, net))
}

/** The eight 16-bit groups of a valid IPv6 address (`isIP` has already said it is one), its zone dropped. */
function v6Groups(address: string): number[] {
    let text = address
    // A dotted IPv4 tail (`::ffff:10.0.0.1`) is two groups.
    const lastColon = text.lastIndexOf(':')
    const tailText = text.slice(lastColon + 1)
    if (tailText.includes('.')) {
        const n = v4Number(tailText)
        text = `${text.slice(0, lastColon + 1)}${Math.floor(n / 65536).toString(16)}:${(n % 65536).toString(16)}`
    }
    const [head = '', tail] = text.split('::')
    const parse = (part: string) => (part === '' ? [] : part.split(':').map((group) => Number.parseInt(group, 16)))
    const before = parse(head)
    const after = tail === undefined ? [] : parse(tail)
    const fill = tail === undefined ? [] : new Array<number>(8 - before.length - after.length).fill(0)
    return [...before, ...fill, ...after]
}

function embeddedV4(high: number, low: number): string {
    return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.')
}

function isPublicV6(address: string): boolean {
    const g = v6Groups(address)
    // IPv4-mapped (::ffff:a.b.c.d) and the NAT64 well-known prefix (64:ff9b::a.b.c.d) reach the IPv4 address inside.
    const mapped = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff
    const nat64 = g[0] === 0x64 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0
    if (mapped || nat64) return isPublicV4(embeddedV4(g[6] ?? 0, g[7] ?? 0))
    const first = g[0] ?? 0
    // Only global unicast (2000::/3) is public; that leaves out the unspecified address and loopback, IPv4-compatible
    // addresses, unique-local (fc00::/7), link-local (fe80::/10), the old site-local (fec0::/10) and multicast (ff00::/8).
    if (first < 0x2000 || first > 0x3fff) return false
    // 6to4 (2002::/16) reaches the IPv4 address in its next 32 bits.
    if (first === 0x2002) return isPublicV4(embeddedV4(g[1] ?? 0, g[2] ?? 0))
    // IETF protocol assignments (2001::/23: Teredo, benchmarking, ORCHID), documentation (2001:db8::/32, 3fff::/20).
    if (first === 0x2001 && (g[1] ?? 0) < 0x200) return false
    if (first === 0x2001 && g[1] === 0xdb8) return false
    if (first === 0x3fff && (g[1] ?? 0) < 0x1000) return false
    return true
}

/**
 * Whether a delivery may connect to this address: a public unicast IPv4 or IPv6 address, judged as above. Anything
 * that is not an IP address at all is not public.
 */
export function isPublicAddress(address: string): boolean {
    const bare = address.replace(/%.*$/, '')
    const family = isIP(bare)
    if (family === 4) return isPublicV4(bare)
    if (family === 6) return isPublicV6(bare)
    return false
}

/** A URL's host as DNS and `isIP` read it: an IPv6 literal without its brackets. */
export function bareHostname(url: URL): string {
    return url.hostname.replace(/^\[(.*)\]$/, '$1')
}

/** The address a delivery connects to, already judged public. */
export interface WebhookAddress {
    address: string
    family: 4 | 6
}

export type WebhookTargetResolution =
    | { ok: true; addresses: [WebhookAddress, ...WebhookAddress[]] }
    | { ok: false; reason: 'private-address' | 'unresolvable' }

/**
 * Resolves a host ONCE and judges every address it resolves to: one address that is not public refuses the host, so
 * a name that answers with a public and a private address cannot be used to reach the private one. The addresses to
 * connect to are those, in the resolver's order. An IP literal resolves to itself, with no query.
 */
export async function resolveWebhookTarget(hostname: string): Promise<WebhookTargetResolution> {
    let answers: { address: string; family: number }[]
    try {
        answers = await lookup(hostname, { all: true, verbatim: true })
    } catch {
        return { ok: false, reason: 'unresolvable' }
    }
    const addresses = answers.map(({ address, family }): WebhookAddress => ({ address, family: family === 6 ? 6 : 4 }))
    const [first, ...rest] = addresses
    if (!first) return { ok: false, reason: 'unresolvable' }
    if (!addresses.every((answer) => isPublicAddress(answer.address))) return { ok: false, reason: 'private-address' }
    return { ok: true, addresses: [first, ...rest] }
}
