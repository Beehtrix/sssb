/**
 * Inbound email address scheme + normalization — PURE, ISOMORPHIC TypeScript (ADR-0006,
 * lint-enforced): no framework, no node builtins. The SAME parser runs on the server intake AND inside
 * the file:// static-demo twin, so an inbound-email demo works with no server at all.
 *
 * ## Address scheme — plus (sub-addressing) convention: `<org-slug>+<handler>@<domain>`
 *
 * e.g. `sales+support@mg.example.com`. The base local part is the ORG slug, the `+tag` is the HANDLER
 * slug. Chosen over the subdomain form (`support@sales.example.com`) because it needs a SINGLE Mailgun
 * domain and a SINGLE catch-all route — no per-org DNS/MX. The plus sign is RFC-5321-valid in a local
 * part and Mailgun routes match it with a regex (`match_recipient(".*\\+.*@domain")`); the classic
 * client-side worry that a mail client strips `+tag` only bites addresses a HUMAN types as their own
 * From/To — this is an intake address the app HANDS OUT for the world to send to, so stripping never
 * applies. See the decision log.
 *
 * ## Org resolution
 *
 * The address names only the org slug (no tenant). Org slugs are unique per tenant in the schema, so a
 * caller resolves the org GLOBALLY by slug (unique across the seed) which yields the tenant too; an
 * ambiguous slug across tenants can't be disambiguated from the address alone and is treated as
 * unresolved. A real MULTI-domain instance maps the recipient DOMAIN to the tenant first — documented
 * as the single-domain simplification in the decision log. This module owns only the pure PARSE; the
 * DB resolution lives in packages/kit/src/inbound-email/intake.ts.
 */

/**
 * The fake-world display domain the Simulator "compose inbound" flow and the static twin build intake
 * addresses under (`sales+support@inbound.example.test`). It is a SIMULATED-WORLD value, not a
 * deployment parameter — the real inbound domain is Mailgun's (`config/params.ts` mailgun.domain), and
 * the real webhook only ever PARSES the domain a message arrives on, never constructs one. Matches the
 * seed's `@example.test` person convention.
 */
export const DEMO_INBOUND_DOMAIN = 'inbound.example.test'

/** A parsed recipient: which org's which handler the message is addressed to. */
export interface InboundRecipient {
    orgSlug: string
    handler: string
}

/** Slug shape shared by org slugs and handler slugs: lowercase alnum, internal hyphens. */
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/**
 * `raw` with each double-quoted string taken out, a backslash escaping the character after it. A quote that never
 * closes is left where it is, with everything after it. One pass by hand: the regular expression for this
 * (`"(?:[^"\\]|\\.)*"`) rescans from every opening quote, which is quadratic on a header an attacker writes.
 */
function withoutQuotedStrings(raw: string): string {
    let out = ''
    let at = 0
    while (at < raw.length) {
        if (raw[at] !== '"') {
            out += raw[at]
            at += 1
            continue
        }
        let end = at + 1
        while (end < raw.length && raw[end] !== '"') end += raw[end] === '\\' ? 2 : 1
        if (end >= raw.length) return out + raw.slice(at)
        at = end + 1
    }
    return out
}

/**
 * Pull the bare addr-spec out of a possibly-decorated address: `"Ada Keeper" <ada@x.test>` → `ada@x.test`, a bare
 * `ada@x.test` → itself. Lowercased and trimmed (email domains are case-insensitive, and local parts are
 * case-insensitive in every practical mail system — we normalize so a sender/member match is not defeated by case).
 *
 * It fails closed: anything it cannot read one way only returns '' ("no address"), never a guess. Double-quoted
 * strings (a display name) are dropped first, so `"<victim@org.test>" <attacker@evil.test>` is the attacker's own
 * address. Then a value with angle brackets must hold exactly one `<...>` with nothing but whitespace after its `>`:
 * a comment after the address (`<a@x> (<b@y>)`), a second address (`<a@x>, <b@y>`) or text after the brackets
 * (`x<b@y>a@x`) each name another address, so they return ''. Returns '' for anything without an addr-spec too.
 */
export function normalizeEmailAddress(raw: string): string {
    const unquoted = withoutQuotedStrings(raw)
    let candidate: string
    if (/[<>]/.test(unquoted)) {
        const only = /^[^<>]*<([^<>]*)>\s*$/.exec(unquoted)
        if (!only) return ''
        candidate = only[1]!
    } else {
        candidate = unquoted
    }
    candidate = candidate.trim().toLowerCase()
    // A single '@' with non-empty both sides, else not a usable address.
    const at = candidate.indexOf('@')
    if (at <= 0 || at !== candidate.lastIndexOf('@') || at === candidate.length - 1) return ''
    return candidate
}

/**
 * Parse a recipient address into `{ orgSlug, handler }`, or null when it doesn't fit the scheme. The
 * local part must be `<org-slug>+<handler>`; both halves must be non-empty slugs. Everything is
 * lowercased first (see normalizeEmailAddress). A recipient with no `+`, an empty half, or a
 * non-slug half returns null (→ the message is filed 'unmatched' with no handler).
 */
export function parseInboundRecipient(rawRecipient: string): InboundRecipient | null {
    const address = normalizeEmailAddress(rawRecipient)
    if (!address) return null
    const localPart = address.slice(0, address.indexOf('@'))
    const plus = localPart.indexOf('+')
    if (plus <= 0 || plus === localPart.length - 1) return null
    const orgSlug = localPart.slice(0, plus)
    const handler = localPart.slice(plus + 1)
    if (!SLUG.test(orgSlug) || !SLUG.test(handler)) return null
    return { orgSlug, handler }
}

/**
 * WHY intake filed an inbound email as it did: the `detail` of its `inbound-email.received` audit row
 * (@sssb/kit/db/audit, migration 0016), written by the server intake and its static twin alike.
 *
 * A closed vocabulary on purpose. A handler's refusal `reason` is free text, and the reference handlers
 * (the showcase's and SSSB's test fixture's) put the sender's address in it ("sender … is not a member of …"). It stays on the inbound_emails row, which
 * `app_user` may UPDATE. The audit trail grants no UPDATE, so nothing a sender wrote goes there.
 */
export type InboundReceivedDetail =
    | { outcome: 'handled' }
    | { outcome: 'unmatched'; cause: 'no-handler' | 'declined' }
    /**
     * `handler-threw`: the handler did. `intake-threw`: the handler returned, and SSSB's own recording of
     * its result then threw, so whatever the handler did may already have happened. `outcome-unknown`: the provider
     * redelivered a message whose handler a delivery had called (it claimed the run) more than
     * `INBOUND_RUN_IN_FLIGHT_MS` before, with no outcome recorded, so intake did not run the handler again; whatever
     * the handler did may have happened, and a person decides. A run still going past that window records its own
     * outcome after this row.
     */
    | { outcome: 'failed'; cause: 'handler-threw' | 'intake-threw' | 'outcome-unknown' }

/**
 * What the mail provider verified about an inbound message's author, as the inbound route hands it to intake
 * (`IntakeInput.senderVerdict`, @sssb/kit/inbound-email/intake): the signing domain (`d=`) of each DKIM signature it
 * verified as passing. A provider's webhook signature proves only that the provider posted the message, never who
 * wrote it, so this is the one thing that can tie the message to its `From` address. Null, or no domain, is no
 * verdict: the sender is unauthenticated (`isSenderAuthenticated`).
 */
export interface SenderVerdict {
    dkimPass: readonly string[]
}

/**
 * Whether a message whose `From` header is `from` is authenticated by `verdict`: the header names one plain address
 * (`plainFromAddress`), and some DKIM signature the provider verified as passing was made by exactly that address's
 * domain. The `From` address, never the envelope sender: a signature covers the `From` header, while the envelope is
 * not signed, so a signed message can be replayed under any envelope sender. Exact (`canonicalDomain` on both sides),
 * as DMARC's strict alignment, not its relaxed one, which needs the public-suffix list to apply safely in either
 * direction: a parent's signature would let whoever can publish a key at a shared parent (`co.uk`, a free-DNS zone)
 * sign for every domain under it, and a subdomain's would trust whoever runs it. Default closed: no verdict, no passing
 * signature, no plain address, or a `From` domain `canonicalDomain` refuses is false.
 */
export function isSenderAuthenticated(from: string, verdict: SenderVerdict | null | undefined): boolean {
    const address = plainFromAddress(from)
    if (!address || !verdict) return false
    const fromDomain = canonicalDomain(address.slice(address.indexOf('@') + 1))
    return fromDomain !== '' && verdict.dkimPass.some((raw) => canonicalDomain(raw) === fromDomain)
}

/**
 * The address a `From` header names, normalized (`normalizeEmailAddress`), only in one of two plain forms; else ''. The
 * value, with spaces and tabs trimmed (no other whitespace), is either a bare addr-spec, or ends with `<addr-spec>`
 * whose `<` is the last one in the value, after a display name of atext, dots, spaces, tabs, CRs and LFs outside its
 * quoted strings. The addr-spec is ASCII letters, digits, dots and the RFC 5322 atext symbols, with one `@` and a
 * domain of letters, digits, dots and hyphens: no quote, bracket, comment or other whitespace, and nothing after it.
 * And it must equal, once ASCII letters are lowercased, what `normalizeEmailAddress` reads from the whole value.
 * Between them, the ASCII addr-spec and that equality keep a quoted local part that normalizing unquotes
 * (`vic"x"tim@…`) or a letter only Unicode case folding makes ASCII (the Kelvin sign) from ever being matched to the
 * address it folds into: another mailbox at the same domain could have written it. (Each check alone refuses the
 * tests' cases of these; only removing both lets them through.) The display-name rule and the closing `>` do the same
 * for decoy text that puts another `<…>` where one reader looks and the other does not.
 */
/** `text` without leading and trailing spaces and tabs, in one linear pass each way (a regex anchored at the end is not). */
function trimSpacesAndTabs(text: string): string {
    let start = 0
    let end = text.length
    while (start < end && (text[start] === ' ' || text[start] === '\t')) start++
    while (end > start && (text[end - 1] === ' ' || text[end - 1] === '\t')) end--
    return text.slice(start, end)
}

function plainFromAddress(from: string): string {
    const value = trimSpacesAndTabs(from)
    const open = value.lastIndexOf('<')
    const spec = open < 0 ? value : value.endsWith('>') ? value.slice(open + 1, -1) : ''
    if (!/^[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~.]+@[A-Za-z0-9.-]+$/.test(spec)) return ''
    // Before the `<`, a display name only: atext, dots and whitespace outside its quoted strings, so no second mailbox,
    // list separator, group or comment can sit there for another reader to take as the sender.
    const name = open < 0 ? '' : withoutQuotedStrings(value.slice(0, open))
    if (!/^[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~. \t\r\n]*$/.test(name)) return ''
    const address = normalizeEmailAddress(from)
    return address !== '' && spec.replace(/[A-Z]/g, (letter) => letter.toLowerCase()) === address ? address : ''
}

/**
 * The verdict for a message of the SIMULATED world (the Simulator's compose, a demo preset's email; the static demo's
 * twin of intake takes no verdict): signed by its `From` domain, as a real member's mail from a domain that signs its
 * own. Never for a real message.
 */
export function simulatedSenderVerdict(from: string): SenderVerdict {
    const address = normalizeEmailAddress(from)
    return { dkimPass: address ? [address.slice(address.indexOf('@') + 1)] : [] }
}

/**
 * A domain as alignment compares it, trimmed, lowercased and with no trailing dot; '' unless it has two or more labels,
 * each one or more ASCII letters, digits or hyphens.
 */
function canonicalDomain(raw: string): string {
    const domain = raw.trim().toLowerCase().replace(/\.$/, '')
    const labels = domain.split('.')
    return labels.length >= 2 && labels.every((label) => /^[a-z0-9-]+$/.test(label)) ? domain : ''
}

/** Build the intake address for an org+handler under a domain — the inverse of parseInboundRecipient. */
export function formatInboundRecipient(orgSlug: string, handler: string, domain: string): string {
    return `${orgSlug}+${handler}@${domain}`
}

// Reply-chain boundaries we recognize. Deliberately conservative (see normalizeInboundBody): only the
// top-posted reply above one of these markers is kept.
const REPLY_MARKERS: RegExp[] = [
    // Gmail / Apple Mail: "On Tue, Jul 22, 2026 at 3:04 PM Ada Keeper <ada@x> wrote:"
    /^\s*On .+ wrote:\s*$/m,
    // Outlook / many clients: "-----Original Message-----"
    /^\s*-{2,}\s*Original Message\s*-{2,}\s*$/im,
    // Outlook header block: "From: someone" at the start of a line
    /^\s*From:\s.+$/m,
]

/**
 * Normalize an inbound body to plain text, stripping the quoted reply chain MINIMALLY and HONESTLY:
 * keep everything up to the FIRST recognized reply marker (see REPLY_MARKERS), trimmed. This keeps the
 * top-posted new message and drops the quoted history — the common case — without pretending to a full
 * MIME/quote parser. Its limits, recorded on purpose: bottom-posting and interleaved inline quoting are
 * NOT handled (the whole body is kept if no marker appears), and a body that is ENTIRELY quoted would
 * trim to empty — so if stripping would leave nothing, the original trimmed text is kept instead. In
 * real mode Mailgun's own `stripped-text` is preferred upstream; this is the fallback and the twin's
 * only stripper.
 */
export function normalizeInboundBody(raw: string): string {
    const text = (raw ?? '').replace(/\r\n/g, '\n')
    let cut = text.length
    for (const marker of REPLY_MARKERS) {
        const match = marker.exec(text)
        if (match && match.index < cut) cut = match.index
    }
    const stripped = text.slice(0, cut).trim()
    return stripped.length > 0 ? stripped : text.trim()
}
