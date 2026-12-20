/**
 * Where an outbound webhook may be delivered, as far as a URL alone can tell (safeinsights/sssb#330): pure, so the
 * server and the static demo's twin judge it with one rule. An http(s) URL with no user name or password and no port
 * `fetch` refuses, whose host is not `localhost` (or a name under it) nor an IP literal a delivery may not reach. What
 * only DNS can tell, a name that resolves to such an address or to nothing, is the server's alone
 * (`../server-lib/webhook-target.ts`, `checkWebhookTarget` in `../server-lib/webhook-dispatch.ts`): the demo, which has
 * no resolver, accepts any other name, as the server does in simulated mode.
 *
 * The networks refused are those `../server-lib/webhook-target.ts` documents: loopback, private and shared networks,
 * link-local (the cloud metadata service's 169.254.169.254 among them), unique-local IPv6, unspecified, multicast,
 * reserved and documentation addresses, and an IPv6 form that embeds one of those IPv4 addresses.
 */

/**
 * The ports `fetch` refuses (the WHATWG Fetch standard's "bad ports": mail, shell, DNS, IRC and other protocols an
 * HTTP request must not reach), refused here too now that a delivery goes through `node:http`, which connects to any.
 */
const BAD_PORTS = new Set([
    1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110,
    111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532,
    540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061,
    6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
])

/**
 * An http(s) URL a delivery may be sent to, or null: as `fetch` did, never one with a user name or password in it
 * (`node:http` would send them as `Authorization`) nor one on a bad port.
 */
export function webhookHttpUrl(value: string): URL | null {
    try {
        const url = new URL(value)
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
        if (url.username !== '' || url.password !== '') return null
        if (url.port !== '' && BAD_PORTS.has(Number(url.port))) return null
        return url
    } catch {
        return null
    }
}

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

export function isPublicV4(dotted: string): boolean {
    const address = v4Number(dotted)
    return !REFUSED_V4.some((net) => v4InNet(address, net))
}

/** The eight 16-bit groups of a valid IPv6 address (the caller has already checked it is one), its zone dropped. */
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

export function isPublicV6(address: string): boolean {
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

/** A URL's host as DNS reads it: an IPv6 literal without its brackets. */
export function bareHostname(url: URL): string {
    return url.hostname.replace(/^\[(.*)\]$/, '$1')
}

/**
 * Whether a URL's host is an address a delivery may not reach, judged from the URL alone: `localhost` or a name under
 * it, or an IP literal that is not public. A URL's parser writes an IPv4 literal in dotted form, whatever form it was
 * typed in (`0x7f.1` is `127.0.0.1`), and an IPv6 literal in brackets, so those two shapes are every literal there is.
 * Any other name is not judged here.
 */
export function literalHostRefused(url: URL): boolean {
    const hostname = url.hostname
    if (hostname === 'localhost' || hostname.endsWith('.localhost')) return true
    if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) return !isPublicV4(hostname)
    if (hostname.startsWith('[')) return !isPublicV6(bareHostname(url))
    return false
}

/**
 * What the server answers a webhook endpoint's URL with before it resolves the host: `'invalid-url'` for anything but an
 * http(s) URL a delivery may be sent to, `'no-public-address'` for a host the URL alone shows a delivery may not reach,
 * and null when only DNS can tell more. The static demo's twin refuses with it where the server answers 400.
 */
export function webhookUrlRefusal(value: string): 'invalid-url' | 'no-public-address' | null {
    const url = webhookHttpUrl(value)
    if (!url) return 'invalid-url'
    return literalHostRefused(url) ? 'no-public-address' : null
}
