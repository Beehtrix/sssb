/**
 * Reading an audit row as one line: what happened, to which thing, and who did it (safeinsights/sssb#455). Pure, so a
 * server page and a client screen label rows the same way; where the names come from is
 * `@sssb/kit/server-lib/audit-actors`.
 *
 * - **What**: SSSB's own verbs are labelled in the framework catalog (`auditTrail.actions.<verb>`), an app's verbs in
 *   the app's own catalog under its `auditActions` namespace (`auditActions.ticket.created`), which the app registers
 *   in `APP_NAMESPACES`. A label is plain text: an app verb with no label, or a label holding an ICU argument (a `{` or
 *   `}`) or a rich-text tag, reads as the verb itself, so nothing a row holds is ever formatted by next-intl.
 * - **Which**: for SSSB's verbs, the code in the row's detail that says which thing (`schedule.fired`'s `jobKind`). An
 *   app shows what its own detail says itself.
 * - **Who**: {@link resolveAuditActor}, from the members of the row's org the app already holds and may show.
 *
 * A row's columns are data, never markup: every value here comes back as plain text for the screen to escape (React
 * does), and a row inserted other than through SSSB's writers is read the same, trusting nothing in it.
 */

/**
 * SSSB's own audit verbs; an app's register through the seam (`src/app-config/audit.ts`'s `AppAuditAction`). A list
 * rather than a bare union so the catalog test can prove every verb has a label in every locale.
 */
export const FRAMEWORK_AUDIT_ACTIONS = [
    'membership.invited',
    // Team management (safeinsights/sssb#123, ../server-lib/team.ts), each with the subject `Membership`: a member's role
    // changed (the member's user id; detail `from` and `to`), a member removed (their user id; detail `role`), a pending
    // invitation revoked (its id; detail `role`, the role it offered).
    'membership.role-changed',
    'membership.removed',
    'membership.invite-revoked',
    'job.submitted',
    'agreement.accepted',
    'schedule.fired',
    'schedule.disabled',
    'webhook-endpoint.created',
    'webhook-endpoint.enabled',
    'webhook-endpoint.disabled',
    'webhook-endpoint.deleted',
    'webhook.delivered',
    'webhook.dead',
    'inbound-email.received',
    // The auth port refused to place a person in an org through a provider organization whose id its row is not bound
    // to (safeinsights/sssb#438, ../adapters/configured-auth.ts): subject `Org`, the row's id; detail `reason`
    // (`unbound` or `mismatch`) and the refused `providerOrgId`.
    'org.binding-refused',
    // An org admin set or cleared the org's display time zone (safeinsights/sssb#454, ../db/org-time-zone.ts): subject
    // `Org`, the row's id; detail `timeZone`, the IANA name, or null when cleared.
    'org.time-zone-set',
    // A team's manager renamed it (safeinsights/sssb#123, ../db/org-name.ts): subject `Org`, the row's id; no detail,
    // since the row holds the name and an audit row is never rewritten.
    'org.renamed',
    // The scheduled tick deleted the org's audit rows older than the deployment's period (safeinsights/sssb#982,
    // ../server-lib/audit-retention.ts), by `system:audit-retention`: subject `AuditEvent`, no id; detail `deleted`, how many of
    // the org's rows that run deleted, and `retentionDays`, the period.
    'audit.purged',
    // A personal API token (safeinsights/sssb#108, ../db/personal-tokens.ts), each with the subject `PersonalToken` and
    // the token's id, in the team it acts in: minted (detail `owner`, the person it acts as, and `expires`, `set` or
    // `never`), and revoked (detail `owner` and `reason`: `owner`, the person revoked it; `standing`, they were no longer
    // a member of its team when it was next used, written by `system:personal-tokens`; `member-removed`, a manager took
    // them out of the team; `restore`, a database restore was detected; `second-factor`, it was minted without a second
    // factor the deployment now requires; `cap`, a mint past the deployment's cap made room; `app`, the app revoked it on
    // its own transaction, with the app's `code` beside it). Never the token or its label.
    'personal-token.created',
    'personal-token.revoked',
    // A person approved a command-line login in the browser (safeinsights/sssb#108, ../server-lib/cli-login.ts): subject
    // `PersonalToken`, no id (the token does not exist until the CLI trades the code); detail `owner`. The trade itself
    // is the `personal-token.created` row it writes, whose detail says `via: 'cli-login'`.
    'cli-login.approved',
    // A person approved, or denied, a device login (safeinsights/sssb#108 phase 3, ../server-lib/device-login.ts):
    // subject `PersonalToken`, no id (the token does not exist until the CLI collects it); detail `owner`. The CLI's
    // collection is the `personal-token.created` row it writes, whose detail says `via: 'device-login'`.
    'device-login.approved',
    'device-login.denied',
    // A person's browser session, first seen acting in a team (safeinsights/sssb#959, ../adapters/sign-in-audit.ts):
    // once per session per team, by the person, with the subject `User` and their id; detail `session`, the first 16
    // hex digits of the SHA-256 of the identity provider's session id (never the id itself), and `startedAt`, when the
    // session began, where the provider says.
    'sign-in.succeeded',
    // A personal API token that matches its row was refused (safeinsights/sssb#108, ../server-lib/failed-sign-ins.ts):
    // by the token's owner, with the token as its credential, the subject `PersonalToken` and its id; detail `reason`
    // (`revoked`, `expired`, or `standing`: its owner is no longer a member of its team). At most one per token in 15
    // minutes. A token that matches no row names no team, and writes nothing. The list hides these unless asked.
    'sign-in.failed',
    // A personal-data erasure's life (safeinsights/sssb#101, `@sssb/kit/server-lib/personal-data`), each with the
    // subject `PersonalDataRequest` and the request's id.
    'personal-data.erasure-requested',
    // An operator approved the person's own request, or started what the person had asked for: written with the move to
    // `held`, naming the operator, whether or not the hold's notices then go out (safeinsights/sssb#644).
    'personal-data.erasure-approved',
    'personal-data.erasure-held',
    'personal-data.erasure-paused',
    'personal-data.erasure-resumed',
    'personal-data.erased',
    'personal-data.erasure-cancelled',
    'personal-data.erasure-replayed',
    // An erasure kept failing (or waited for the replay after a restore for a day) and the operators were told, once
    // (safeinsights/sssb#379): detail `code`, the failing step's, and `attempts`.
    'personal-data.erasure-stuck',
    // A person's copy of their data (safeinsights/sssb#101): asked for, made, downloaded by the person, cancelled (an
    // erasure opened, the account or the storage gone, or blocked and not asked for again), and expired (the copy
    // deleted).
    'personal-data.export-requested',
    'personal-data.exported',
    'personal-data.export-downloaded',
    'personal-data.export-cancelled',
    'personal-data.export-expired',
] as const

/**
 * SSSB's writers of the system events on the trail, as the server's drains record them and the static demo's twins
 * record them too: a schedule that fired or was turned off (`../db/schedules.ts`), a webhook delivery that was delivered
 * or died (`../db/webhooks.ts`).
 */
export const SCHEDULER_AUDIT_ACTOR = 'system:scheduler'
export const WEBHOOKS_AUDIT_ACTOR = 'system:webhooks'

/** SSSB's own audit verbs (`recordAuditEventIn` and `recordAuditEvent` take these and the app's `AppAuditAction`). */
export type FrameworkAuditAction = (typeof FRAMEWORK_AUDIT_ACTIONS)[number]

/**
 * The verbs of a person's own copy of their data: asked for, made, downloaded, cancelled and expired. Each is recorded
 * in the org the request was opened from, under whoever asked for the copy (the person, or an operator who asked for
 * them; `auditActor` in ../server-lib/personal-data.ts), as evidence for the personal-data service. A team's audit list
 * (../db/audit-list.ts) never shows them: the copy is the person's alone (only they may download it),
 * the trail's scope leaves a person's self-service out, and a team admin, often the person's manager, has no part in
 * it. Erasure verbs stay in the list, because admins already see an erasure's hold and may pause it
 * (safeinsights/sssb#473, the maintainer's decision of 2026-12-10). The rows themselves stay in the table.
 */
export const PERSONAL_COPY_AUDIT_ACTIONS = [
    'personal-data.export-requested',
    'personal-data.exported',
    'personal-data.export-downloaded',
    'personal-data.export-cancelled',
    'personal-data.export-expired',
] as const satisfies readonly FrameworkAuditAction[]

const FRAMEWORK_ACTION_SET: ReadonlySet<string> = new Set(FRAMEWORK_AUDIT_ACTIONS)

/** Whether `action` is one of SSSB's own verbs, labelled in the framework catalog. */
export function isFrameworkAuditAction(action: string): action is FrameworkAuditAction {
    return FRAMEWORK_ACTION_SET.has(action)
}

/**
 * The detail key that says WHICH thing a framework verb acted on, or why it came out as it did, where the subject id
 * alone does not: a code its writer records (../db/schedules.ts, ../db/webhooks.ts, ../server-lib/invite.ts,
 * ../inbound-email/intake.ts, ../server-lib/personal-data.ts), never a person's data. A verb not named here has
 * nothing to add to its label.
 */
const WHICH_KEY: Partial<Record<FrameworkAuditAction, string>> = {
    'membership.invited': 'role',
    'membership.role-changed': 'to',
    'membership.removed': 'role',
    'membership.invite-revoked': 'role',
    'job.submitted': 'jobKind',
    'agreement.accepted': 'version',
    'schedule.fired': 'jobKind',
    'schedule.disabled': 'jobKind',
    'webhook.delivered': 'eventKind',
    'webhook.dead': 'eventKind',
    'inbound-email.received': 'outcome',
    'org.binding-refused': 'reason',
    'org.time-zone-set': 'timeZone',
    'audit.purged': 'deleted',
    'personal-token.revoked': 'reason',
    'sign-in.failed': 'reason',
    'personal-data.erasure-paused': 'reason',
    'personal-data.erasure-stuck': 'code',
    'personal-data.export-cancelled': 'reason',
}

/** The longest value a line repeats from a row's detail; a row written another way is not bounded. */
const VALUE_MAX = 120

/**
 * A next-intl translator over the MERGED catalog, without a namespace: `getTranslations()` or `useTranslations()`, as
 * they come. Its keys are typed `never` so that a translator whose keys are narrowed to the app's own catalog type (an
 * app that declares next-intl's `AppConfig` `Messages`) is accepted as readily as an untyped one: the keys asked for
 * here are built from a row, which no catalog type can name in advance.
 */
export interface AuditTranslator {
    (key: never, values?: never): string
    has(key: never): boolean
    raw(key: never): unknown
}

/** What the helpers call: a translator asked by any key, each asked for only once `messageAt` has found it. */
interface AnyKeyTranslator {
    (key: string, values?: Record<string, string>): string
    has(key: string): boolean
    raw(key: string): unknown
}

/**
 * The translator, asked by any key. One with a namespace (`getTranslations('org')`) would look every key up under it
 * and find none, so it is refused with an error that says so, rather than turning every line into fallback keys.
 */
function anyKey(translator: AuditTranslator): AnyKeyTranslator {
    const t = translator as unknown as AnyKeyTranslator
    if (!t.has('auditTrail.line'))
        throw new Error(
            "SSSB: the audit helpers (@sssb/kit/core/audit) found no auditTrail.line: they need a translator with no namespace, over the merged catalog with SSSB's auditTrail namespace in it (getTranslations() or useTranslations(), never getTranslations('…'))",
        )
    return t
}

/** What makes a label more than plain text: an ICU argument or escape's brace, or a rich-text tag. */
const NOT_PLAIN = /[{}]|<\/?[A-Za-z][\w-]*\s*\/?>/

/**
 * The label at `key` when it is plain text, which `t(key)` formats without an error whatever the row holds: a string
 * (not a branch of the catalog, nor a name every object inherits, such as `constructor`, both of which `t.has` answers
 * true for) with no brace and no tag. Null otherwise, so the caller falls back before next-intl's `onError` is called.
 */
function messageAt(t: AnyKeyTranslator, key: string): string | null {
    if (!t.has(key)) return null
    const raw = t.raw(key)
    return typeof raw === 'string' && !NOT_PLAIN.test(raw) ? raw : null
}

/** The columns of an audit row a line is made from (`audit_events`, camel-cased as the app reads them). */
export interface AuditRowView {
    /** The org the action happened in (`org_id`). */
    orgId: string
    actorUserId: string
    action: string
    /** The row's `detail`: whatever it holds, read as untrusted. */
    detail?: unknown
}

/** A member of the row's org, as the auth port lists them (`Membership`, `@sssb/kit/ports/auth`). */
export interface AuditActorMember {
    id: string
    name: string | null
    email: string
    /** An invitation's id is not a person's: `invited` members are never matched. */
    status: 'active' | 'invited'
}

/** The people one org's rows can be attributed to by name: build it with {@link auditActorsOf}. */
export interface AuditActors {
    /** The org whose members these are: a row of any other org is never named from them. */
    readonly orgId: string
    readonly names: ReadonlyMap<string, string>
}

/** Who acted on a row, as far as the names in hand say. */
export type AuditActorView =
    /** A person: `label` is their name, else their address, or null when they are not among the members in hand. */
    | { kind: 'person'; id: string; label: string | null }
    /**
     * An erased person: the pseudonym the erasure wrote, unchanged, and nothing else. The line does not print it (one
     * string across the tenant, it ties every row of theirs together for whoever reads the trail); an operator's screen
     * that needs it to find the person's evidence again reads it here.
     */
    | { kind: 'erased'; pseudonym: string }
    /** One of SSSB's own writers (`system:scheduler`): `name` is what follows `system:`. */
    | { kind: 'system'; name: string }
    /** A machine credential's principal (`service-key:<id>`, an app's kind). */
    | { kind: 'machine'; id: string }

const ERASED_PREFIX = 'erased:'
const SYSTEM_PREFIX = 'system:'

/**
 * The names for one org's audit rows, from its members as the app holds them, and may show to whoever reads the rows:
 * the member list a page already authorized (`authorize(user, orgId, 'read', { type: 'Membership', … })`). It looks
 * nothing up. `@sssb/kit/server-lib/audit-actors` builds one for the session's own org, authorizing on the way.
 */
export function auditActorsOf(orgId: string, members: readonly AuditActorMember[]): AuditActors {
    const names = new Map<string, string>()
    for (const member of members) {
        // A pending invitation's id names an invitation; an id with a `:` is never a person's (a machine, a
        // `system:` writer, an erased person's pseudonym), so no member list can name one.
        if (member.status === 'invited' || member.id.includes(':')) continue
        const label = member.name?.trim() || member.email.trim()
        if (label) names.set(member.id, clip(label))
    }
    return { orgId, names }
}

/**
 * Who acted on `row`. An erased person's pseudonym comes back unchanged and is never looked up: an erasure replaced
 * their id with it everywhere, and no list of living people can hold it. A person is named only from `actors` of the
 * row's own org; one who is not there now (they left, or `actors` is null or another org's) is a person with no label.
 */
export function resolveAuditActor(
    row: Pick<AuditRowView, 'orgId' | 'actorUserId'>,
    actors: AuditActors | null,
): AuditActorView {
    const id = row.actorUserId
    if (id.startsWith(ERASED_PREFIX)) return { kind: 'erased', pseudonym: id }
    if (id.startsWith(SYSTEM_PREFIX)) return { kind: 'system', name: id.slice(SYSTEM_PREFIX.length) }
    if (id.includes(':')) return { kind: 'machine', id }
    const label = actors !== null && actors.orgId === row.orgId ? (actors.names.get(id) ?? null) : null
    return { kind: 'person', id, label }
}

/** A plain catalog segment: a verb or system writer's name a key may carry, without a dot of its own. */
const SEGMENT = /^[a-z0-9][a-z0-9-]*$/i
/** A verb as a key path: segments joined by dots. */
const VERB = /^[a-z0-9][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)*$/i

/** Whether `value` is shaped like an audit verb: segments of letters, digits and hyphens, joined by dots. */
export function isAuditVerb(value: string): boolean {
    return VERB.test(value)
}

/** `text` cut to the longest a line repeats from a row (120 code points), an ellipsis marking the cut. */
export function clipAuditText(text: string): string {
    return clip(text)
}

function clip(text: string): string {
    const points = Array.from(text)
    return points.length > VALUE_MAX ? `${points.slice(0, VALUE_MAX - 1).join('')}…` : text
}

function scalar(value: unknown): string | null {
    if (typeof value === 'string') return clip(value)
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
    if (typeof value === 'boolean') return String(value)
    return null
}

function topLevel(detail: unknown): Record<string, string> {
    const values: Record<string, string> = {}
    if (typeof detail !== 'object' || detail === null || Array.isArray(detail)) return values
    for (const [key, value] of Object.entries(detail)) {
        const text = scalar(value)
        if (text !== null) values[key] = text
    }
    return values
}

/**
 * What a row's verb says, in the reader's language: SSSB's from `auditTrail.actions.<verb>`, an app's from
 * `auditActions.<verb>` when that is plain text, or the verb itself.
 */
export function auditActionLabel(translator: AuditTranslator, row: Pick<AuditRowView, 'action' | 'detail'>): string {
    const t = anyKey(translator)
    if (isFrameworkAuditAction(row.action)) return t(`auditTrail.actions.${row.action}`)
    if (!VERB.test(row.action)) return clip(row.action)
    const key = `auditActions.${row.action}`
    return messageAt(t, key) === null ? row.action : t(key)
}

/** Which thing a framework verb acted on, from its detail (`schedule.fired`'s job kind), or null. */
export function auditWhich(row: Pick<AuditRowView, 'action' | 'detail'>): string | null {
    if (!isFrameworkAuditAction(row.action)) return null
    const key = WHICH_KEY[row.action]
    if (key === undefined) return null
    return topLevel(row.detail)[key] ?? null
}

/** Who acted, in words: a member's name or address, or SSSB's label for the rest (an erased person included). */
export function auditActorLabel(translator: AuditTranslator, actor: AuditActorView): string {
    const t = anyKey(translator)
    switch (actor.kind) {
        case 'person':
            return actor.label ?? t('auditTrail.actor.someone')
        case 'erased':
            return t('auditTrail.actor.erased')
        case 'machine':
            return t('auditTrail.actor.machine', { id: clip(actor.id) })
        case 'system': {
            const key = `auditTrail.systemActors.${actor.name}`
            return SEGMENT.test(actor.name) && messageAt(t, key) !== null ? t(key) : t('auditTrail.actor.system')
        }
    }
}

/**
 * The row as one line, "who: what (which)", in the reader's language. `actors` are the names of the row's org that
 * the reader may see ({@link auditActorsOf}); null names nobody.
 */
export function describeAuditEvent(translator: AuditTranslator, row: AuditRowView, actors: AuditActors | null): string {
    const t = anyKey(translator)
    const who = auditActorLabel(translator, resolveAuditActor(row, actors))
    const what = auditActionLabel(translator, row)
    const which = auditWhich(row)
    return which === null ? t('auditTrail.line', { who, what }) : t('auditTrail.lineWhich', { who, what, which })
}
