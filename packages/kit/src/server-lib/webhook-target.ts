import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { isPublicV4, isPublicV6 } from '../core/webhook-url'

export { bareHostname } from '../core/webhook-url'

/**
 * Where an outbound webhook may be delivered (safeinsights/sssb#330). An org admin registers the URL, and an org admin
 * is a tenant's customer, not the platform's staff, while the server that delivers runs inside the deployment's VPC on
 * the default `pg` transport. So a delivery goes only to a PUBLIC address: never loopback, a private or shared network,
 * link-local (the cloud metadata service, 169.254.169.254, among them), a unique-local IPv6 network, an unspecified,
 * multicast, reserved or documentation address, nor an IPv6 form that embeds one of those IPv4 addresses (mapped,
 * NAT64, 6to4): the tables are `../core/webhook-url.ts`'s, which the static demo judges a literal host by too. The address is judged after DNS resolution, at registration and again at every delivery, and the
 * delivery connects only to the addresses judged here (`webhook-dispatch.ts`), so a name that rebinds between the two cannot
 * move it inward. Internal; the published entry point is `checkWebhookTarget` in `webhook-dispatch.ts`.
 */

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
