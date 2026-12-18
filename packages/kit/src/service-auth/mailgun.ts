import { isSimulated } from '../adapters/index'
import { devWebhookSecret } from '../adapters/fake/service-auth'
import { verifyMailgunSignature, WEBHOOK_REPLAY_TOLERANCE_MS } from '../core/webhook-signing'
import { normalizeEmailAddress, type SenderVerdict } from '../core/inbound-email'
import { AuthRequiredError } from '../ports/errors'
import { claimReplay } from './replay-claim'
import { inProcessReplayStore, REPLAY_CLAIM_MARGIN_MS, type WebhookReplayStore } from './replay-store'

/**
 * Mailgun inbound-webhook verification — the RECEIVING half of the Mailgun vendor, beside the
 * shared-secret job verifier (webhook.ts). It is the counterpart of that file: the pure signature math
 * lives in packages/kit/src/core/webhook-hmac.ts (verifyMailgunSignature, cross-checked against node:crypto),
 * while the two STATEFUL pieces live here — the signing-key lookup and the token replay guard.
 *
 * SIGNING KEY. Simulated mode reuses the per-checkout dev webhook secret (devWebhookSecret — the same
 * lazily-generated secret the job webhook uses; a shared "the dev secret" is fine for a hermetic world,
 * and it lets an integration test SIGN a request Mailgun-style and have it verify). Real mode uses
 * MAILGUN_WEBHOOK_SIGNING_KEY from the environment (the `email-inbound` cutover row). Null when real
 * mode has no key configured → verification always fails.
 *
 * NOTE ON FAKE MODE. The Simulator "compose inbound" flow does NOT go through this verifier — it calls
 * the shared intake function directly through a simulated-mode route (the honest mechanism; spoofing a
 * signature from the panel would be theater). This verifier still runs in simulated mode for the real
 * webhook route so its unit/integration test can exercise the true signed path.
 *
 * REPLAY GUARD. Mailgun sends a unique `token` per request; a replay of the same token inside the
 * freshness window is rejected. `verifyAndClaimMailgunWebhook` claims the token in the replay store
 * (./replay-store.ts): in real mode the database, which every server instance shares, so a captured request
 * sent to several Lambda environments at once is processed once (safeinsights/sssb#205); in simulated mode
 * this process. The timestamp freshness window is the primary, stateless guard; the claim is the in-window
 * dedupe on top. The older `verifyMailgunWebhook` is synchronous, so it cannot reach the database: its guard
 * stays in the process, and it is deprecated. Like the shared-secret verifier, this ships in REAL builds;
 * never add `runtime = 'edge'` upstream.
 */

export interface MailgunSignatureFields {
    timestamp: string
    token: string
    signature: string
}

function signingKey(): string | null {
    return isSimulated ? devWebhookSecret() : (process.env['MAILGUN_WEBHOOK_SIGNING_KEY'] ?? null)
}

/**
 * The in-process claims: simulated mode's store, and the deprecated synchronous verifier's in every mode. A claim
 * lasts until the token's SIGNATURE stops being fresh, plus the store's margin, never "tolerance from now": the
 * timestamp may run up to the tolerance AHEAD of our clock (verifyMailgunSignature checks both directions), so a token
 * remembered for only `now + tolerance` would be forgotten while a replay of it still verified.
 */
const inProcess = inProcessReplayStore()

/**
 * The deprecated synchronous verifier's claims, apart, keyed by the token alone, since `forgetMailgunToken` is handed
 * nothing else. A timestamp of digits alone (`verifyMailgunSignature`) is what keeps a token from being re-split there.
 */
const deprecatedInProcess = inProcessReplayStore()

/**
 * The replay store's key for a request: the verifier's name beside the string Mailgun signed, its timestamp and token
 * joined as they were signed. So no other verifier's key can be the same, and the same signature split another way
 * between timestamp and token is the same key, never another one.
 */
function claimKey(fields: MailgunSignatureFields): string {
    return JSON.stringify(['mailgun', `${fields.timestamp}${fields.token}`])
}

/** Checks the signature and freshness at `now`, or throws the opaque AuthRequiredError; answers the claim's expiry. */
function verifiedExpiry(fields: MailgunSignatureFields, now: Date): number {
    const key = signingKey()
    if (!key) throw new AuthRequiredError()
    const result = verifyMailgunSignature({ ...fields, signingKey: key, toleranceMs: WEBHOOK_REPLAY_TOLERANCE_MS, now })
    if (!result.ok) throw new AuthRequiredError()
    return (
        Math.max(now.getTime(), Number(fields.timestamp) * 1000) + WEBHOOK_REPLAY_TOLERANCE_MS + REPLAY_CLAIM_MARGIN_MS
    )
}

export interface MailgunVerifyOptions {
    /**
     * Where claimed tokens are remembered (`WebhookReplayStore`, `@sssb/kit/service-auth/replay-store`). Default: the
     * database in real mode, which every server instance shares; this process in simulated mode.
     */
    replayStore?: WebhookReplayStore
    /** The instant to check freshness at; injectable for deterministic tests. Default: now. */
    now?: Date
}

/** A verified, claimed Mailgun request. */
export interface ClaimedMailgunWebhook {
    /**
     * Forget the token, for a request that was verified but NOT processed: the route's handler threw or answered 5xx.
     * The sender's retry of that message carries the same token, and refusing it as a replay would lose the message. A
     * replay of an unprocessed message is a retry, not a second delivery, so forgetting it opens nothing the timestamp
     * window does not already bound.
     */
    release(): Promise<void>
}

/**
 * Verify a Mailgun inbound request's signature, freshness and single use, and claim its token in the replay store
 * (in real mode the database every server instance shares), or refuse it with the opaque AuthRequiredError (→ 401 at
 * the route). Await it, inside the `try` that answers the 401: a signature or a timestamp that fails throws at the call
 * itself, before any promise, so a `.catch` chained on the call never sees it, and a call left unawaited still refuses
 * an unsigned request; the claim, and its refusal of a replay, come with the promise. A
 * store that cannot answer rejects with its own error, which the route lets propagate (→ 5xx), so Mailgun retries
 * later. Call `release()` on what it resolves to when the handler throws or answers 5xx.
 *
 * `now` sets the freshness check and the claim's expiry. The database store judges a lapse by the database's own
 * clock, so a test that passes a `now` far from the real one and claims through it sees every claim lapse at once.
 */
export function verifyAndClaimMailgunWebhook(
    fields: MailgunSignatureFields,
    options: MailgunVerifyOptions = {},
): Promise<ClaimedMailgunWebhook> {
    const now = options.now ?? new Date()
    const expiresAtMs = verifiedExpiry(fields, now)
    return claimReplay({
        store: options.replayStore,
        inProcess,
        key: claimKey(fields),
        expiresAtMs,
        nowMs: now.getTime(),
    }).then((claim) => {
        if (!claim.claimed) throw new AuthRequiredError()
        return { release: claim.release }
    })
}

let warnedInProcess = false

/**
 * Verify a Mailgun inbound request's signature + freshness + single-use token, or throw the opaque
 * AuthRequiredError (→ 401 at the route). `now` is injectable for deterministic tests.
 *
 * @deprecated Synchronous, so its replay guard is this process's alone: in a deployment, each Lambda environment
 * remembers only the tokens it saw. Use `verifyAndClaimMailgunWebhook`, which claims the token in the database every
 * instance shares, and its `release()` in place of `forgetMailgunToken`. In real mode this logs a warning once.
 */
export function verifyMailgunWebhook(fields: MailgunSignatureFields, now: Date = new Date()): void {
    const expiresAtMs = verifiedExpiry(fields, now)
    if (!isSimulated && !warnedInProcess) {
        warnedInProcess = true
        console.warn(
            'SSSB Mailgun: verifyMailgunWebhook keeps its replay guard in this process only; use ' +
                'verifyAndClaimMailgunWebhook, whose guard every server instance shares (safeinsights/sssb#205)',
        )
    }
    if (!deprecatedInProcess.claimAt(fields.token, expiresAtMs, now.getTime())) throw new AuthRequiredError()
}

/**
 * Forget a token `verifyMailgunWebhook` claimed, whose request was verified but NOT processed (see
 * `ClaimedMailgunWebhook.release`).
 *
 * @deprecated With `verifyMailgunWebhook`. Use the `release()` that `verifyAndClaimMailgunWebhook` returns.
 */
export function forgetMailgunToken(token: string): void {
    deprecatedInProcess.release(token)
}

/**
 * Test-only: clear the in-process replay set between cases so a reused fixture token doesn't leak across tests, and
 * let the deprecated verifier's real-mode warning be given again.
 */
export function __resetMailgunReplayGuard(): void {
    inProcess.clear()
    deprecatedInProcess.clear()
    warnedInProcess = false
}

/**
 * The authserv-ids of Mailgun's inbound MX hosts, US and EU, as the `Authentication-Results` header Mailgun writes
 * names itself (`Authentication-Results: mxa.mailgun.org; dkim=pass header.d=example.com …`). Only `mxa.mailgun.org`
 * was seen, in a field report of a live route (docs/decision-log.md, "Correction: the inbound sender was never
 * authenticated"); the other three are assumed by analogy, and the `email-inbound` cutover row checks them.
 */
export const MAILGUN_AUTHSERV_IDS: readonly string[] = [
    'mxa.mailgun.org',
    'mxb.mailgun.org',
    'mxa.eu.mailgun.org',
    'mxb.eu.mailgun.org',
]

/**
 * The sender verdict (`SenderVerdict`, @sssb/kit/core/inbound-email) of a message Mailgun's inbound route forwarded, read
 * from the form it posted: the domain (`header.d`) of each DKIM result that says `pass` in the `Authentication-Results`
 * header Mailgun wrote. Hand it to intake as `senderVerdict`, beside the `from` field (never `sender`).
 *
 * Mailgun posts the message's headers, in order, as `message-headers`: "a list of MIME headers dumped to a JSON string"
 * (its documentation, "Receiving Messages via HTTP through a forward() action", which does not give an entry's shape;
 * this reads `[name, value]` pairs). Everything here fails closed, to null or to no passing domain:
 *
 * - Which header is Mailgun's. A receiving server writes its `Received` line and its `Authentication-Results` above
 *   every header the message arrived with. So the first `Received` must name one of Mailgun's hosts after `by`
 *   (`authservIds`, `MAILGUN_AUTHSERV_IDS`), and the one read is the first `Authentication-Results` above it, only when
 *   its authserv-id is Mailgun's. If any other `Authentication-Results` in the message names a Mailgun authserv-id,
 *   someone wrote it to be mistaken for Mailgun's: no verdict.
 * - Which headers were signed. A DKIM signature covers the bottom-most instance of each header it lists, so one added
 *   on top would pass beside it: the message must carry exactly one `From`, naming the same address
 *   (`normalizeEmailAddress`) as the `from` field the route hands intake, and none of `REPEAT_REFUSED` (`Subject`,
 *   `To`, `Cc`, `Date`, `Message-ID`, `Reply-To`, the content headers) twice. One `from` field and one
 *   `message-headers` field, too. A `DKIM-Signature` with a body-length limit (`l=`) refuses the message.
 * - What the header says. The value is parsed strictly (`dkimPassDomains`): a quoted string, a backslash, anything but
 *   printable ASCII and its whitespace, or an unbalanced comment anywhere in it refuses the whole header, as does one
 *   over 4096 characters. Text the sender chose (an envelope address, a signature's `i=`) can put a quote there; so may
 *   Mailgun, in a quoted `reason=` for a failing signature, which the cutover row checks. The header must hold as many
 *   DKIM results as the message has `DKIM-Signature` headers (by their exact name, case aside), and each `dkim=pass`
 *   must name exactly one `header.d`, the `d=` of one of those signatures.
 *
 * Mailgun's `X-Mailgun-Dkim-Check-Result` (its "Storing and Retrieving Messages" page, "Spam Filter") is not read: it
 * says `Pass` or `Fail` without the signing domain. What this rests on, which the `email-inbound` cutover row checks on
 * a live route: that Mailgun writes its `Authentication-Results`, with `header.d` and one DKIM result per
 * `DKIM-Signature`, above its own `Received` line, which names a Mailgun host after `by`. Where it does not, every
 * sender is unauthenticated.
 */
export function mailgunSenderVerdict(
    form: FormData,
    authservIds: readonly string[] = MAILGUN_AUTHSERV_IDS,
): SenderVerdict | null {
    const fields = form.getAll('message-headers')
    const froms = form.getAll('from')
    const [raw] = fields
    const [fromField] = froms
    if (fields.length !== 1 || typeof raw !== 'string' || froms.length !== 1 || typeof fromField !== 'string')
        return null
    let parsed: unknown
    try {
        parsed = JSON.parse(raw)
    } catch {
        return null
    }
    if (!Array.isArray(parsed)) return null
    // Each name read two ways. Liberally (trimmed, lowercased) where finding more is the safe side: a second From, an
    // early Received, a look-alike result, a repeated signed header. Exactly (ASCII-lowercased only) where it is not:
    // a signature counted under a name no verifier reads as one would make room for an injected result.
    const headers: Array<[string, string, string]> = []
    for (const header of parsed) {
        if (!Array.isArray(header) || typeof header[0] !== 'string' || typeof header[1] !== 'string') return null
        headers.push([header[0].trim().toLowerCase(), header[1], header[0].replace(/[A-Z]/g, (c) => c.toLowerCase())])
    }
    // A signature covers the bottom-most instance of each header it lists, so a second one added above it rides beside
    // it: the reason for exactly one From, and for none of these twice.
    for (const name of REPEAT_REFUSED) {
        if (headers.filter(([liberal]) => liberal === name).length > 1) return null
    }
    const fromHeaders = headers.filter(([name]) => name === 'from')
    const signedFrom = fromHeaders.length === 1 ? normalizeEmailAddress(fromHeaders[0]![1]) : ''
    if (!signedFrom || signedFrom !== normalizeEmailAddress(fromField)) return null

    // The boundary is Mailgun's own Received line: the first one, and only when it says it was received by one of
    // Mailgun's hosts. A message whose first Received is anyone else's has no line of Mailgun's to stand above.
    const firstReceived = headers.findIndex(([name]) => name === 'received')
    const received = headers[firstReceived]?.[1] ?? ''
    const byMailgun = authservIds.some((id) =>
        new RegExp(`(?:^|\\s)by\\s+${escapeRegExp(id)}(?:\\s|;|$)`, 'i').test(received),
    )
    const above = firstReceived < 0 || !byMailgun ? [] : headers.slice(0, firstReceived)
    const ours = above.find(([name]) => name === 'authentication-results')
    if (!ours) return null
    const isMailguns = (value: string) => authservIds.some((id) => id.toLowerCase() === authservIdOf(value))
    const lookAlikes = headers.filter(([name, value]) => name === 'authentication-results' && isMailguns(value))
    if (lookAlikes.length !== 1 || lookAlikes[0] !== ours) return null
    const signatures = headers.filter(([, , exact]) => exact === 'dkim-signature').map(([, value]) => tagsOf(value))
    // A body-length limit (`l=`) signs only part of the body, so text appended after it would pass as the member's.
    if (signatures.some((tags) => tags.has('l'))) return null
    return dkimPassDomains(ours[1], signatures)
}

/**
 * The `Message-Id` of a message Mailgun's inbound route forwarded, read from the form it posted, for intake to tell a
 * redelivery from a new message (`IntakeInput.messageId`, @sssb/kit/inbound-email/intake): the one `Message-Id` header
 * in `message-headers` (the `[name, value]` pairs `mailgunSenderVerdict` reads), else a lone `Message-Id` form field,
 * if the form carries one (which of the two a live route posts is the `email-inbound` cutover row's to confirm). Null when neither names exactly one non-blank value, and intake then files every delivery.
 *
 * Not an identity: the sender writes it. It only keeps one message from running its handler twice, and a sender who
 * reuses one has a later message to the same address taken for a redelivery (`inboundMessageKey`, which adds the
 * claimed sender and the DKIM verdict, so a forged copy is another message).
 */
export function mailgunMessageId(form: FormData): string | null {
    const fields = form.getAll('message-headers')
    const [raw] = fields
    if (fields.length === 1 && typeof raw === 'string') {
        let parsed: unknown = null
        try {
            parsed = JSON.parse(raw)
        } catch {
            // Unreadable headers: fall back to the field.
        }
        if (Array.isArray(parsed)) {
            const ids = parsed.filter(
                (header): header is [string, string] =>
                    Array.isArray(header) &&
                    typeof header[0] === 'string' &&
                    typeof header[1] === 'string' &&
                    header[0].trim().toLowerCase() === 'message-id',
            )
            if (ids.length > 1) return null
            const id = ids[0]?.[1].trim()
            if (id) return id
        }
    }
    const posted = [...form.getAll('Message-Id'), ...form.getAll('message-id')]
    const [only] = posted
    if (posted.length !== 1 || typeof only !== 'string') return null
    return only.trim() || null
}

/** The headers a message may carry once only (beside `From`), each one a signature commonly covers. */
const REPEAT_REFUSED = [
    'subject',
    'to',
    'cc',
    'date',
    'message-id',
    'reply-to',
    'content-type',
    'content-transfer-encoding',
    'mime-version',
]

/** A `DKIM-Signature` value's tags (`d=example.test; s=s1; …`): names trimmed, case kept (RFC 6376 tag names are case-sensitive), values with whitespace removed. */
function tagsOf(value: string): Map<string, string> {
    const tags = new Map<string, string>()
    for (const tag of value.split(';')) {
        const at = tag.indexOf('=')
        if (at > 0) tags.set(tag.slice(0, at).trim(), tag.slice(at + 1).replace(/\s+/g, ''))
    }
    return tags
}

function escapeRegExp(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** An `Authentication-Results` value's authserv-id, lowercased: its leading token, before any version or `;`. */
function authservIdOf(value: string): string {
    return /^\s*([A-Za-z0-9.-]+)/.exec(value)?.[1]?.toLowerCase() ?? ''
}

const MAX_AUTHENTICATION_RESULTS = 4096

/**
 * The `header.d` of each `dkim=pass` result in one `Authentication-Results` value (RFC 8601), given the message's
 * `DKIM-Signature` tags (`signatures`), or null when the value is not one this reads safely: over
 * `MAX_AUTHENTICATION_RESULTS` characters, holding a `"` or `\` (a quoted string or a quoted-pair) or anything but
 * printable ASCII, tab, CR and LF, or with comments that do not balance; or when its count of DKIM results is not the
 * count of signatures. Comments are dropped in one pass. A result counts only when its first token is `dkim=pass`, and
 * then names exactly one `header.d`, which must be the `d=` of one of `signatures`; `header.i` is never read, since an
 * `i=` tag may name a subdomain of `d=`.
 */
function dkimPassDomains(value: string, signatures: ReadonlyArray<ReadonlyMap<string, string>>): SenderVerdict | null {
    // Printable ASCII and its whitespace only: Mailgun's own text is expected to be ASCII, and JavaScript's \s would
    // split on a no-break space a sender's text could carry.
    if (value.length > MAX_AUTHENTICATION_RESULTS || /["\\]|[^\x20-\x7e\t\r\n]/.test(value)) return null
    let text = ''
    let depth = 0
    for (const char of value) {
        if (char === '(') depth++
        else if (char === ')') {
            if (depth === 0) return null
            depth--
        } else if (depth === 0) text += char
    }
    if (depth !== 0) return null
    const dkimPass: string[] = []
    const results = text
        .split(';')
        .slice(1)
        .map((result) => result.trim().split(/[ \t\r\n]+/))
    // Exactly one DKIM result per signature the message carries, as Mailgun writes them: a result more than that may be
    // one the sender's text wrote into the header (a HELO name with a `;` in it, say), and one fewer is a layout this
    // does not know.
    if (results.filter((tokens) => /^dkim=/i.test(tokens[0] ?? '')).length !== signatures.length) return null
    const signed = new Set(signatures.map((tags) => tags.get('d')?.toLowerCase().replace(/\.$/, '') ?? ''))
    for (const tokens of results) {
        if (tokens[0]?.toLowerCase() !== 'dkim=pass') continue
        const domains = tokens
            .filter((token) => /^header\.d=/i.test(token))
            .map((token) => token.slice('header.d='.length))
        if (domains.length !== 1 || !domains[0]) return null
        // A passing result names the domain of a signature the message carries, or it is not one Mailgun wrote.
        const domain = domains[0].toLowerCase().replace(/\.$/, '')
        if (!signed.has(domain)) return null
        dkimPass.push(domain)
    }
    return { dkimPass }
}
