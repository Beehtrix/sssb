import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { isIP, type LookupFunction } from 'node:net'
import { isSimulated } from '../adapters/index'
import { bareHostname, resolveWebhookTarget, type WebhookAddress } from './webhook-target'

/**
 * The outbound-webhook DISPATCH seam — app-owned server machinery, NOT a vendor port (there
 * is no vendor SDK; it is `node:http`). It's the same shape as packages/kit/src/service-auth: a thin interface
 * with a real implementation here and a fake selected behind `isSimulated` (the service-auth/webhook
 * `expectedSecret()` precedent for pulling a fake-only helper into shared glue). Real dispatch is a
 * signed POST with a timeout, to a public address only (below); the fake records the attempt into `.data/webhooks/` and honours a
 * per-endpoint failure toggle so retries can be exercised deterministically. See the decision log for
 * why this lives in server-lib (real POST) + adapters/fake (recorder) rather than a port.
 *
 * The drain (packages/kit/src/db/webhooks.ts) does the DB state machine; this seam is ONLY the network effect, so it
 * is called AFTER the claim commits and BEFORE the outcome is recorded — never inside a DB transaction.
 */
export interface WebhookDispatchInput {
    /** The delivery id — the fake uses it as its catch-store key; the real POST ignores it. */
    deliveryId: string
    /** The endpoint id — the fake reads the failure toggle by it; the real POST ignores it. */
    endpointId: string
    url: string
    headers: Record<string, string>
    body: string
}

export interface WebhookDispatchResult {
    delivered: boolean
    /** HTTP status when there was a response (real) or a simulated one (fake). */
    status?: number
    /** Short failure reason recorded as the delivery's last_error. */
    error?: string
}

/**
 * The dispatcher signature the drain (packages/kit/src/db/webhooks.ts) depends on. The drain takes it as a PARAMETER
 * (the runDueSchedules-injects-JobsPort precedent) rather than importing dispatchWebhook, so packages/kit/src/db
 * never imports @/adapters — which would pull `server-only` into its happy-dom unit tests. The routes,
 * which already use @/adapters, pass `dispatchWebhook`; tests pass the fake directly.
 */
export type WebhookDispatch = (input: WebhookDispatchInput) => WebhookDispatchResult | Promise<WebhookDispatchResult>

/** How long a real delivery, its DNS lookup included, may take before it's abandoned as a failed attempt. */
const WEBHOOK_TIMEOUT_MS = 10_000

/** How long registration waits for the host's DNS lookup before it refuses the host as having no public address. */
const REGISTRATION_LOOKUP_MS = 3_000

/**
 * The reasons a failed delivery records as its `last_error`, which the endpoint's org admins read back. They are a
 * fixed set, never a socket's or the resolver's own message: an org admin is a tenant's customer, and a connect
 * error's text (an address, a port, `ECONNREFUSED` against `ETIMEDOUT`) would tell them what the server can reach.
 * A host that resolves to a private address and one that does not resolve at all get the same reason: the lookup
 * goes through the deployment's own resolver, so telling them apart would let an admin find which internal names
 * exist (a private hosted zone, a database endpoint).
 */
export const WEBHOOK_DELIVERY_ERRORS = {
    noPublicAddress: 'refused: no public address',
    invalidUrl: 'invalid url',
    timeout: 'timed out',
    connection: 'connection failed',
} as const

/*
 * SSRF POSTURE (safeinsights/sssb#330; docs/decision-log.md). The server POSTs to a URL an org ADMIN registered, and
 * on SSSB's default `pg` transport it runs INSIDE the deployment's VPC, so the URL could otherwise reach the VPC's
 * hosts, loopback and the cloud metadata service. A delivery therefore goes only to a public address
 * (`webhook-target.ts`), judged after DNS resolution at every delivery (and at registration, `checkWebhookTarget`).
 * The name is resolved ONCE, and the connection is made to the addresses that were judged: the request's `lookup`
 * answers with them (an IP literal is judged as itself, and the socket connects to it with no lookup), so DNS that
 * rebinds between the check and the connect changes nothing, while the Host header and TLS's server name stay the
 * URL's host. No redirect is followed (`node:http` follows none, as `fetch` would with
 * `redirect: 'manual'`): a 3xx is a failed delivery, recorded, so a public URL cannot bounce the POST inward. There is
 * no allow-list for private targets: a receiver inside the network is reached through a public address of its own.
 */
export async function dispatchWebhook(input: WebhookDispatchInput): Promise<WebhookDispatchResult> {
    if (isSimulated) {
        // Pulled in behind isSimulated so the fake's node fs code is never reached in a real build
        // (the /api/simulator first-line-404 containment shape).
        const { fakeDispatchWebhook } = await import('../adapters/fake/webhooks')
        return fakeDispatchWebhook(input)
    }

    const url = httpUrl(input.url)
    if (!url) return failed(WEBHOOK_DELIVERY_ERRORS.invalidUrl)
    const signal = AbortSignal.timeout(WEBHOOK_TIMEOUT_MS)
    const target = await untilAborted(resolveWebhookTarget(bareHostname(url)), signal)
    if (target === 'aborted') return failed(WEBHOOK_DELIVERY_ERRORS.timeout)
    if (!target.ok) return failed(WEBHOOK_DELIVERY_ERRORS.noPublicAddress)
    return post(url, target.addresses, input, signal)
}

/**
 * Whether an org admin may register this URL as a webhook endpoint: `null` when it may, `'invalid-url'` for anything
 * but an http(s) URL, `'no-public-address'` for a host with no public address: one that is, or resolves to, an
 * address a delivery may not reach, and one that does not resolve within a few seconds (the two are one answer, for
 * the reason `WEBHOOK_DELIVERY_ERRORS` gives). A route that registers an endpoint calls it after it authorizes (a lookup
 * keyed by request input never answers before `authorize`), and answers its refusal with a 400. Every delivery checks
 * again, so a name that resolves elsewhere later is still refused then. In simulated mode, which stays off the
 * network, only an IP literal and a `localhost` name are judged, and any other name is accepted.
 */
export async function checkWebhookTarget(value: string): Promise<'invalid-url' | 'no-public-address' | null> {
    const url = httpUrl(value)
    if (!url) return 'invalid-url'
    const hostname = bareHostname(url)
    if (hostname === 'localhost' || hostname.endsWith('.localhost')) return 'no-public-address'
    if (isSimulated && isIP(hostname) === 0) return null
    const target = await untilAborted(resolveWebhookTarget(hostname), AbortSignal.timeout(REGISTRATION_LOOKUP_MS))
    return target !== 'aborted' && target.ok ? null : 'no-public-address'
}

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
function httpUrl(value: string): URL | null {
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

function failed(error: string): WebhookDispatchResult {
    return { delivered: false, error }
}

async function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | 'aborted'> {
    if (signal.aborted) return 'aborted'
    let onAbort = () => {}
    const aborted = new Promise<'aborted'>((resolve) => {
        onAbort = () => resolve('aborted')
        signal.addEventListener('abort', onAbort, { once: true })
    })
    try {
        return await Promise.race([promise, aborted])
    } finally {
        signal.removeEventListener('abort', onAbort)
    }
}

/**
 * A `lookup` that answers every query with the addresses already judged, so the connection goes nowhere else: all of
 * them where the socket asks for all (it then tries each address in turn, alternating families), else the first.
 */
function pinnedLookup(addresses: readonly [WebhookAddress, ...WebhookAddress[]]): LookupFunction {
    return (_hostname, options, callback) => {
        if (options.all) callback(null, [...addresses])
        else callback(null, addresses[0].address, addresses[0].family)
    }
}

function post(
    url: URL,
    addresses: readonly [WebhookAddress, ...WebhookAddress[]],
    input: WebhookDispatchInput,
    signal: AbortSignal,
) {
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest
    return new Promise<WebhookDispatchResult>((resolve) => {
        const request = send(
            url,
            {
                method: 'POST',
                headers: { ...input.headers, 'content-length': String(Buffer.byteLength(input.body)) },
                lookup: pinnedLookup(addresses),
                // A connection of its own, never a pooled one another delivery opened.
                agent: false,
                signal,
            },
            (response) => {
                // The outcome is the status alone, so the body is never read: close the connection rather than hold it.
                response.destroy()
                const status = response.statusCode ?? 0
                if (status >= 200 && status < 300) resolve({ delivered: true, status })
                else if (status >= 300 && status < 400) {
                    resolve({ delivered: false, status, error: `redirect not followed (HTTP ${status})` })
                } else resolve({ delivered: false, status, error: `HTTP ${status}` })
            },
        )
        const settleFailed = () =>
            resolve(failed(signal.aborted ? WEBHOOK_DELIVERY_ERRORS.timeout : WEBHOOK_DELIVERY_ERRORS.connection))
        request.on('error', settleFailed)
        // A request can end with neither a response nor an error (a `101 Switching Protocols` answer, which Node meets
        // by closing the socket): settling on `close` too means a delivery always ends. After a response or an error it is a no-op.
        request.on('close', settleFailed)
        request.end(input.body)
    })
}
