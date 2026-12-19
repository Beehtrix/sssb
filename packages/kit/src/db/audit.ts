import type { AppAuditAction } from '@sssb/app-config/audit'
import type { Transaction } from 'kysely'
import { type Actor, type Credential, principalIdOf, type SubjectType } from '../core/abilities'
import type { FrameworkAuditAction } from '../core/audit'
import type { DbPort } from '../ports/db'
import { family } from './family'
import type { DB } from './schema'

/**
 * The FRAMEWORK's audit-action vocabulary is `FRAMEWORK_AUDIT_ACTIONS` (`@sssb/kit/core/audit`, where each verb's
 * label and detail are described). The app's own verbs register through the seam (src/app-config/audit.ts
 * AppAuditAction), composed into AuditAction below exactly like SubjectType composes base + app (ADR-0012):
 * the full audit-action union, framework verbs + the app's registered verbs.
 */
type AuditAction = FrameworkAuditAction | AppAuditAction

/**
 * What one audit row says. The row is written on the mutation path — the natural
 * choke point is NOT authorize() (a pure, side-effect-free decision) but the line immediately after
 * a successfully-authorized write, where the action's real subject id is finally known. Each mutating
 * product route records its write with an `action` from the AuditAction vocabulary (e.g.
 * `membership.invited`, or whichever verbs the app registered); it is a deliberate convention + helper,
 * not middleware magic, so the call is visible at every site (the same reasoning that made authorize()
 * an explicit per-handler call).
 *
 * TWO WRITERS, by what made the change (safeinsights/sssb#613):
 *
 * - {@link recordAuditEventIn}, for a change made in THIS database: the row is written through the mutation's own
 *   transaction, so both commit or neither does. The default choice.
 * - {@link recordAuditEvent}, for a change made somewhere else (a role changed at the identity provider), which no
 *   transaction of ours can hold: the row is written in a transaction of its own, after the change. A failure between
 *   the two leaves the change without its row, and surfaces as the route's 500 (safeinsights/sssb#572).
 *
 * Each is one tenant-scoped INSERT through withTenant — RLS pins tenant_id, so an event can never be planted
 * into another tenant, and the table's SELECT/INSERT-only grant makes it append-only at the privilege
 * layer (`app_user` can never rewrite or erase a recorded event; proved in packages/kit/src/db/rls-proofs.ts). The
 * one exception is erasing a person (`sssb_erase_person`, migration 0023): it replaces their id and addresses with a
 * pseudonym, in the actor, the subject and the detail's string values, and changes nothing else.
 *
 * SCOPE: per-actor authorized product mutations are audited, and SSSB's own sign-in rows: a session's first request
 * in a team (`sign-in.succeeded`) and a refused personal API token (`sign-in.failed`), written by ./sign-ins.ts alone.
 * Self-service (own profile), the rest of a session's life (org switch, sign-out), and token-authorized flows (invite
 * ACCEPTANCE — a simulated-mode-only app route; real mode accepts via Clerk's client-side ticket flow that never hits an
 * app route, so auditing it here would record fake acceptances while real ones stay invisible) are deliberately outside
 * the trail. When a real-mode acceptance route exists, audit it there.
 */
export interface AuditEventInput {
    // There is deliberately no `at`. An audit log's time must not be forgeable by whoever records the event,
    // so it comes from the database port: the database's own clock, or, in a simulated world only, the
    // Simulator's clock (DbPort.now). A caller that tried to pass one would be ignored.
    tenantId: string
    /** The active org the action happened in (NOT NULL in the table). */
    orgId: string
    /**
     * WHO acted: a person's user id (AuthUser.id), a machine's `<kind>:<id>`, or a `system:*` writer.
     * From an actor, spread {@link auditActorOf} instead of writing this and `credential` by hand.
     */
    actorUserId: string
    /**
     * HOW they proved it: the credential's kind and id, never a secret. Omitted, the row records NULL,
     * which reads as "not recorded" (every row before migration 0014, and writers that don't say).
     */
    credential?: Credential | null
    /** The audited verb — a framework verb (e.g. `membership.invited`) or one the app registered. */
    action: AuditAction
    /** The ability subject the action targeted. */
    subjectType: SubjectType
    /** The affected row's id — known by the time this is called (a create records AFTER the insert). */
    subjectId?: string | null
    /**
     * WHY it came out as it did, as a small JSON object: a refusal's code, how many rows a purge removed.
     * Omitted, the row records NULL. Never a secret, a token, a password or free-form personal data: the
     * trail is append-only, and erasing a person replaces only string values equal to their id or one of their
     * addresses, so anything else about them that lands here stays. See {@link AuditDetail} for the rules this call
     * enforces before it writes.
     */
    detail?: AuditDetail | null
}

/**
 * A value inside an {@link AuditDetail}: JSON. A function, a Date, a class instance or an explicit
 * `undefined` does not compile; an optional property left undefined does, and is written absent.
 */
export type AuditDetailValue =
    string | number | boolean | null | readonly AuditDetailValue[] | { readonly [key: string]: AuditDetailValue }

/**
 * An audit row's `detail` (migration 0016): codes and counts that say WHY, such as
 * `{ refusal: 'revoked' }` or `{ removed: 42 }`. The row's other columns already say who, what and when.
 *
 * Both writers check it before they write anything, and refuse it with an error that names
 * the rule and the path, never the value (a key that is long or fails a shape check is withheld from the
 * path too). In order:
 *
 * 1. What you pass must be JSON: a plain object at the top, holding strings, finite numbers, booleans,
 *    null, arrays and plain objects, nested at most {@link AUDIT_DETAIL_MAX_DEPTH} deep. An object
 *    property left undefined is skipped; `undefined` in an array is refused.
 * 2. It is serialized once, and that text must be at most {@link AUDIT_DETAIL_MAX_BYTES} bytes (UTF-8).
 *    A list that grows with your data does not belong here.
 * 3. The serialized detail, which is what gets written, must hold:
 *    - no NUL character and no unpaired surrogate in any string (Postgres's jsonb refuses both);
 *    - no key that NAMES a secret, judged by its last word or last two (`token`, `password`, `secret`,
 *      `cookie`, `pin`, `apiKey`, `accessKey`, `cardNumber`, `ssn` and the like; a number or `v2` on
 *      the end is ignored). A boolean or null under such a key passes (`missingToken: true`). A plural
 *      passes only as a number under a qualifying word, which counts them (`revokedTokens: 3`); a bare
 *      `otps: 482913` may be the code itself. `tokenId` and `tokenCount` pass;
 *    - no key or string value shaped like an email address (international domains included), a JWT or
 *      a `Bearer` credential.
 *
 * The key and shape rules are a backstop for the likely accident (spreading a request, a member or an
 * error into the detail), not a scrubber: a secret under an innocent key, in an innocent shape, passes.
 * The rule is the contract. Record a code or a count, never what a person typed, and never a credential.
 *
 * Use a `type` alias for your detail's shape, not an `interface`: TypeScript gives an interface no index
 * signature, so it does not assign to this type (spread it, `{ ...detail }`, if it already is one).
 */
export type AuditDetail = { readonly [key: string]: AuditDetailValue }

/** The bound on an audit detail, in bytes of its JSON (UTF-8). Codes and counts take a few dozen. */
export const AUDIT_DETAIL_MAX_BYTES = 1024

/** How deep an audit detail may nest; the top object is level 1. Also what stops a cycle. */
const AUDIT_DETAIL_MAX_DEPTH = 4

/**
 * A key whose LAST word, or last two words joined, is one of these names a secret (`secretNamed`). Words
 * split on camelCase and on anything not a letter or digit, lower-cased, with a trailing number or
 * version dropped.
 */
const SECRET_KEY_WORDS = new Set([
    'password',
    'passwd',
    'pwd',
    'passphrase',
    'passcode',
    'secret',
    'token',
    'cookie',
    'authorization',
    'bearer',
    'jwt',
    'otp',
    'totp',
    'pin',
    'pem',
    'apikey',
    'accesskey',
    'privatekey',
    'secretkey',
    'signingkey',
    'sessionkey',
    'encryptionkey',
    'hmackey',
    'passwordhash',
    'cardnumber',
    'cvv',
    'cvc',
    'ssn',
])

// No pattern reads a string longer than AUDIT_DETAIL_MAX_BYTES: they run on the serialized detail, which
// is bounded first, and on keys of at most 64 characters that `shownKey` puts in an error's path.
// (EMAIL_SHAPE's leading run backtracks, quadratically in a string's length.) The domain classes take
// combining marks (\p{M}) as well as letters, which Devanagari, Thai and Tamil domains need.
const EMAIL_SHAPE = /[^\s@]+@[\p{L}\p{M}\p{N}-]+(?:\.[\p{L}\p{M}\p{N}-]+)*\.[\p{L}\p{M}]{2,}/u
const JWT_SHAPE = /eyJ[\w-]+\.[\w-]+\./
const BEARER_SHAPE = /\bbearer\s+[\w.~+/=-]{16,}/i
const UNPAIRED_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

function keyWords(key: string): string[] {
    return (
        key
            .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
            .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
            .toLowerCase()
            .split(/[^a-z0-9]+/)
            .filter(Boolean)
            // A version or a number on the end names the same thing: `password2`, `apiKey_v2`.
            .filter((word) => !/^v?\d+$/.test(word))
            .map((word) => word.replace(/(?<=[a-z])\d+$/, ''))
    )
}

/**
 * Whether a key names a secret. `plural` for `tokens` or `revokedApiKeys`; `qualified` when a word comes
 * before the secret's own name (`revoked`), which is what makes a number under it read as a count.
 */
function secretNamed(key: string): { plural: boolean; qualified: boolean } | null {
    const words = keyWords(key)
    const last = words.at(-1)
    if (last === undefined) return null
    const before = words.length > 1 ? words.at(-2) : ''
    const own = (word: string): number => {
        if (SECRET_KEY_WORDS.has(`${before}${word}`) && before) return 2
        return SECRET_KEY_WORDS.has(word) ? 1 : 0
    }
    const singular = own(last)
    if (singular) return { plural: false, qualified: words.length > singular }
    if (last.length < 2 || !last.endsWith('s')) return null
    // `tokens` and `passwordHashes`: try the word without its `s`, then without `es`.
    const plural = own(last.slice(0, -1)) || (last.endsWith('es') ? own(last.slice(0, -2)) : 0)
    return plural ? { plural: true, qualified: words.length > plural } : null
}

/** What is wrong with a string, without repeating it. */
function stringProblem(value: string): string | null {
    if (value.includes('\u0000')) return 'holds a NUL character, which Postgres jsonb cannot store'
    if (UNPAIRED_SURROGATE.test(value)) return 'holds an unpaired surrogate, which Postgres jsonb cannot store'
    if (value.includes('@') && EMAIL_SHAPE.test(value)) return 'looks like an email address'
    if (value.includes('eyJ') && JWT_SHAPE.test(value)) return 'looks like a JWT'
    if (BEARER_SHAPE.test(value)) return 'looks like a Bearer credential'
    return null
}

/**
 * A key as it may appear in an error's path: itself when it is short and passes every shape check,
 * otherwise withheld. Bounded before any pattern reads it, so it costs the same however long the key is.
 */
function shownKey(key: string): string {
    return key.length <= 64 && stringProblem(key) === null ? key : '<key withheld>'
}

function isPlainObject(value: object): boolean {
    const proto: unknown = Object.getPrototypeOf(value)
    return proto === Object.prototype || proto === null
}

function isTopLevelObject(value: unknown): value is object {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function refuse(path: string, problem: string): never {
    throw new Error(
        `SSSB: audit detail refused: ${path} ${problem}. An audit row is never rewritten (erasing a person replaces only their id and addresses), so record a ` +
            'code or a count, never a secret or personal data (@sssb/kit/db/audit AuditDetail).',
    )
}

/**
 * One walk, run twice. `content: false` checks only that the value is JSON (types, depth, plain objects):
 * it runs on what the caller handed over, before anything bounds it. `content: true` adds every rule about
 * what a string or key says, and runs only on the serialized, bounded detail.
 */
function checkValue(value: unknown, path: string, depth: number, content: boolean): void {
    if (value === null || typeof value === 'boolean') return
    if (typeof value === 'string') {
        const problem = content ? stringProblem(value) : null
        if (problem) refuse(path, problem)
        return
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) refuse(path, 'is not a finite number')
        return
    }
    if (value === undefined) refuse(path, 'is undefined, which JSON writes as null in an array')
    if (typeof value !== 'object') refuse(path, `is a ${typeof value}, not JSON`)
    if (depth > AUDIT_DETAIL_MAX_DEPTH) refuse(path, `nests deeper than ${AUDIT_DETAIL_MAX_DEPTH} levels`)
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) checkValue(value[i], `${path}[${i}]`, depth + 1, content)
        return
    }
    checkObject(value, path, depth, content)
}

function checkObject(value: object, path: string, depth: number, content: boolean): void {
    if (!isPlainObject(value)) refuse(path, 'is not a plain object (a Date, a Map or a class instance)')
    if (Object.getOwnPropertySymbols(value).length > 0) refuse(path, 'has a symbol key')
    for (const [key, child] of Object.entries(value)) {
        // An optional property left undefined is absent, as JSON writes it (and as the type allows).
        if (child === undefined) continue
        if (content) checkKey(key, child, path)
        checkValue(child, `${path}.${shownKey(key)}`, depth + 1, content)
    }
}

function checkKey(key: string, child: unknown, path: string): void {
    const keyProblem = stringProblem(key)
    // A key that fails a shape check is not repeated: it may be the very thing refused.
    if (keyProblem) refuse(path, `has a key that ${keyProblem}`)
    const named = secretNamed(key)
    // A flag or a null cannot carry a secret (`missingToken: true`), and a number under a qualified plural
    // counts them (`revokedTokens: 3`). A bare plural's number may be the secret itself (`otps: 482913`).
    if (!named || child === null || typeof child === 'boolean') return
    if (named.plural && named.qualified && typeof child === 'number') return
    refuse(
        `${path}.${shownKey(key)}`,
        named.plural
            ? 'names secrets, and is not a count of them (a number under a key like revokedTokens)'
            : 'names a secret',
    )
}

/**
 * The detail as it will be WRITTEN, or a refusal naming the rule and the path. What the caller handed
 * over is checked for JSON's types first, so nothing is silently converted (a Date to a string, a
 * function dropped). It is then serialized ONCE, and that text is bounded before any pattern reads it
 * (apart from `shownKey`'s check of a short key it may put in an error's path).
 * The parsed text is what every content rule checks and what is written: a `toJSON`, a getter or a Proxy
 * can make it differ from what the caller handed over.
 */
function writableDetail(detail: unknown): AuditDetail {
    if (!isTopLevelObject(detail)) refuse('detail', 'is not an object')
    checkObject(detail, 'detail', 1, false)
    let text: unknown
    try {
        text = JSON.stringify(detail)
    } catch {
        refuse('detail', 'cannot be serialized as JSON')
    }
    if (typeof text !== 'string') refuse('detail', 'cannot be serialized as JSON')
    const bytes = new TextEncoder().encode(text).length
    if (bytes > AUDIT_DETAIL_MAX_BYTES)
        refuse('detail', `is ${bytes} bytes of JSON, over the ${AUDIT_DETAIL_MAX_BYTES}-byte bound`)
    const written: unknown = JSON.parse(text)
    if (!isTopLevelObject(written)) refuse('detail', 'is not an object once serialized')
    checkObject(written, 'detail', 1, true)
    return written as AuditDetail
}

/**
 * What {@link recordAuditEventIn} records: an {@link AuditEventInput} without its tenant, which is the transaction's.
 * `tenantId` is `never`, so an input spread from one that has a tenant does not compile; one that gets past the types
 * is refused at run time.
 */
export type AuditEventInTransaction = Omit<AuditEventInput, 'tenantId'> & { tenantId?: never }

/**
 * Records an audit event in the transaction that makes the change it describes, so both commit or neither does
 * (safeinsights/sssb#613):
 *
 *     await db.withTenant(tenantId, async (trx) => {
 *         const ticket = await trx.insertInto('tickets').values(…).returning('id').executeTakeFirstOrThrow()
 *         await recordAuditEventIn(db, trx, { orgId, …auditActorOf(actor), action: 'ticket.created', … })
 *     })
 *
 * `trx` is a `withTenant` transaction. The row's tenant is the one that transaction is scoped to, read from the
 * transaction itself: there is no `tenantId` to pass, so none to get wrong, and outside such a transaction there is no
 * tenant and the database refuses the row. `db` is the port the transaction came from, and gives only the simulated
 * world's clock (`DbPort.now`).
 *
 * Await it, and let what it throws end the transaction: a `catch` around it that carries on would commit the change
 * without its row when a detail is refused. Never call {@link recordAuditEvent} inside a transaction: it opens one of
 * its own.
 */
export async function recordAuditEventIn(
    db: DbPort,
    trx: Transaction<DB>,
    input: AuditEventInTransaction,
): Promise<void> {
    if ('tenantId' in input) {
        throw new Error(
            'SSSB: recordAuditEventIn takes no tenantId: the event is recorded in the tenant its transaction is scoped to',
        )
    }
    await insertEvent(db, trx, input, detailToWrite(input.detail))
}

/**
 * {@link recordAuditEventIn} for several events at once, in one statement through `trx` (the replay's batch of
 * reopenings, safeinsights/sssb#842): each recorded in the transaction's tenant, at the database's clock as the
 * statement writes it (or the world clock's instant, where there is one).
 */
export async function recordAuditEventsIn(
    db: DbPort,
    trx: Transaction<DB>,
    inputs: readonly AuditEventInTransaction[],
): Promise<void> {
    if (inputs.length === 0) return
    for (const input of inputs) {
        if ('tenantId' in input) {
            throw new Error(
                'SSSB: recordAuditEventsIn takes no tenantId: each event is recorded in the tenant its transaction is scoped to',
            )
        }
    }
    const rows = inputs.map((input) => eventRow(db, input, detailToWrite(input.detail)))
    await trx.insertInto('audit_events').values(rows).execute()
}

/**
 * Records an audit event in a transaction of its own: for a change that was NOT made in this database (a provider
 * call), once it has been made. A change made in this database records its event in its own transaction, with
 * {@link recordAuditEventIn}.
 */
export async function recordAuditEvent(db: DbPort, input: AuditEventInput): Promise<void> {
    // Checked before anything opens, so a refused detail never half-writes.
    const detail = detailToWrite(input.detail)
    await db.withTenant(input.tenantId, (trx) => insertEvent(db, trx, input, detail))
}

function detailToWrite(detail: AuditDetail | null | undefined): AuditDetail | null {
    return detail === undefined || detail === null ? null : writableDetail(detail)
}

async function insertEvent(
    db: DbPort,
    trx: Transaction<DB>,
    input: Omit<AuditEventInput, 'tenantId' | 'detail'>,
    detail: AuditDetail | null,
): Promise<void> {
    await trx
        .insertInto('audit_events')
        .values(eventRow(db, input, detail))
        .execute()
}

/** One event's row. */
function eventRow(db: DbPort, input: Omit<AuditEventInput, 'tenantId' | 'detail'>, detail: AuditDetail | null) {
    return {
        // The tenant the transaction is scoped to, never one the caller names: NULL (refused) outside one.
        tenant_id: family.scopedTenant(),
        org_id: input.orgId,
        actor_user_id: input.actorUserId,
        action: input.action,
        subject_type: input.subjectType,
        subject_id: input.subjectId ?? null,
        credential_kind: input.credential?.kind ?? null,
        credential_id: input.credential?.id ?? null,
        // Without a world clock, the database's own, at this statement: the column's default is the
        // transaction's start, which two events of one transaction would share.
        at: db.now?.().toISOString() ?? family.writeTime(),
        detail: detail === null ? null : family.json(detail),
    }
}

/**
 * The audit fields for an actor: who it is (`principalIdOf`) and the credential it came with. A person
 * actor that states no credential records none (NULL), never a guessed `session`.
 */
export function auditActorOf(actor: Actor): Pick<AuditEventInput, 'actorUserId' | 'credential'> {
    return {
        actorUserId: principalIdOf(actor),
        credential: actor.credential ?? null,
    }
}
