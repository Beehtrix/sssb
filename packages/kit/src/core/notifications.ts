import * as notificationsSeam from '@sssb/app-config/notifications'
import {
    appNotificationKinds,
    type AppNotificationKind,
    type AppNotificationPayloadMap,
} from '@sssb/app-config/notifications'
import { personalData } from '@sssb/app-config/personal-data'
import { DEFAULT_LOCALE, isLocale, type Locale } from './locale'
import { formatInstant, isIanaTimeZone } from './time-zone'

/**
 * The notification registry. PURE TypeScript — imports only the app-config seam (ADR-0006/
 * -0012, lint-enforced): the single source of truth for "what kinds of notification exist, over what
 * channels, and which channels a user's preferences leave enabled", shared VERBATIM by the server
 * fan-out (packages/kit/src/server-lib/notify.ts) and the static-demo twin. Copy is NOT here — it lives in the i18n
 * `notifications` namespace keyed by kind; this module is only the machine-facing shape.
 *
 * FRAMEWORK/APP LINE (ADR-0012): the framework owns the channels + the enabled-channel resolver + its
 * OWN kinds (org.invited, job.completed); app kinds register through the seam (appNotificationKinds),
 * composed below like the migration registry. notificationCopy delegates unknown (app) kinds to
 * appNotificationCopy, which an app exports once it registers a kind (safeinsights/sssb#115). An adopter adds kinds by
 * editing src/app-config/notifications.ts.
 */

/**
 * The channels a notification can fan out to. in_app = a `notifications` row (the header bell); email = the email port;
 * sms = the app's own SMS channel, the server-only seam's `smsChannel` (`@sssb/kit/server-lib/sms`; SSSB ships no SMS
 * vendor), which the simulated world replaces with its catch-store.
 */
export const NOTIFICATION_CHANNELS = ['in_app', 'email', 'sms'] as const
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number]

/**
 * The channels an app delivers on when its notifications seam declares none: every channel SSSB delivers itself. SMS is
 * not one: it needs the app's own channel, so an app offers it only by listing it.
 */
export const DEFAULT_NOTIFICATION_CHANNELS: readonly NotificationChannel[] = ['in_app', 'email']

export function isNotificationChannel(value: string): value is NotificationChannel {
    return (NOTIFICATION_CHANNELS as readonly string[]).includes(value)
}

/**
 * The channels this app delivers notifications on (safeinsights/sssb#515): the seam's optional `notificationChannels`
 * export (`@sssb/app-config/notifications`), in `NOTIFICATION_CHANNELS`' order, else `DEFAULT_NOTIFICATION_CHANNELS`
 * (`in_app` and `email`), in every mode, so the simulated world offers SMS only where the deployment can send it. The
 * fan-out sends on no other channel, but for `in_app` on the framework's notices that must reach someone
 * (`resolveEnabledChannels`, safeinsights/sssb#568), and the preferences grid offers no other. Read through the
 * namespace, as `jobNotify` is, so an app without the export still builds; a value that is not a non-empty list of
 * channels (an untyped seam, or `[]`) counts as absent, and so gives the default.
 */
export const NOTIFICATION_CHANNELS_IN_USE: readonly NotificationChannel[] = (() => {
    const declared = (notificationsSeam as Record<string, unknown>)['notificationChannels']
    const valid =
        Array.isArray(declared) &&
        declared.length > 0 &&
        declared.every((value) => typeof value === 'string' && isNotificationChannel(value))
    if (!valid) {
        return DEFAULT_NOTIFICATION_CHANNELS
    }
    return NOTIFICATION_CHANNELS.filter((channel) => declared.includes(channel))
})()

/**
 * What an app's notification email template is handed (`notificationEmailHtml`, safeinsights/sssb#623): the kind, the
 * recipient's locale, and the email's copy, already translated. **Every label is already HTML-escaped**, for text and
 * for a quoted attribute alike (`&`, `<`, `>`, `"` and `'`), and `action.href` is an absolute `http:` or `https:` URL,
 * escaped the same way, so a template interpolates them as they are and never escapes them again. `kind` is one of the
 * registry's kinds and `locale` one the app serves (`LOCALES`), so neither carries markup either. The copy carries what people
 * typed (an invited address, a ticket's subject), and this is the only form of it a template is ever given.
 */
export interface NotificationEmailInput {
    readonly kind: NotificationKind
    readonly locale: Locale
    readonly labels: {
        readonly preview: string
        readonly heading: string
        readonly body: string
        readonly footer: string
    }
    /** The email's one link, for a kind whose copy has one (`personal-data.export-ready`). Absent: no link. */
    readonly action?: { readonly href: string; readonly label: string }
}

/**
 * An app's notification email template: the notifications seam's optional `notificationEmailHtml` export
 * (`export const notificationEmailHtml: NotificationEmailHtml = (input) => \`...\``). It returns the whole HTML document
 * of the email, and it is pure: no React, no DOM, no I/O, because the server's send and the static demo both call it.
 * The plain-text part stays SSSB's. Notifications only: invitations and the digest keep SSSB's templates.
 */
export type NotificationEmailHtml = (input: NotificationEmailInput) => string

/** The copy of one notification email before escaping: what the server's send and the static demo hold. */
export interface NotificationEmailCopy {
    kind: NotificationKind
    locale: Locale
    labels: { preview: string; heading: string; body: string; footer: string }
    action?: { href: string; label: string }
}

const HTML_ESCAPES: Readonly<Record<string, string>> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
}

/** Escapes text for HTML element content and for a quoted attribute value, single or double. */
function escapeHtml(value: string): string {
    return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char)
}

/**
 * The URL, when `href` is an absolute `http:` or `https:` one with no user name or password in it; anything else (a
 * relative path, `javascript:`, `https://trusted.example@elsewhere.example`, which reads as one host and goes to
 * another) is none.
 */
function absoluteHttpUrl(href: string): URL | undefined {
    let url: URL
    try {
        url = new URL(href)
    } catch {
        return undefined
    }
    if (url.username !== '' || url.password !== '') return undefined
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : undefined
}

/** An absolute `http:` or `https:` URL, escaped; anything else (a relative path, `javascript:`) is no link. */
function emailHref(href: string): string | undefined {
    const url = absoluteHttpUrl(href)
    return url ? escapeHtml(url.href) : undefined
}

/**
 * The app's HTML for one notification email (safeinsights/sssb#623), or `undefined` where the sender keeps SSSB's own
 * template: the seam declares no `notificationEmailHtml` (read through the namespace, behind an `in` guard as
 * `auditVerbGroups` is, so an app without the export still builds), the kind is not a registered one, or the app's
 * function threw or answered something other than a non-empty string (a blank string, a promise), which `onError` hears
 * of. Falling back keeps the notice delivered: an operator's alarm is not lost to a template that throws or answers
 * blank.
 *
 * This is the ONLY place that calls the app's function, and it hands it nothing but escaped copy: each label escaped,
 * the link dropped unless it is an absolute http(s) URL, the locale one of SSSB's, and the input frozen. The server's send
 * (`server-lib/notify.ts`) and the static demo's (`demo-static/world.ts`) both come through here, so the same copy gives
 * the same HTML on both; either carries a link only when its caller passes the URL (`notificationEmailAction`).
 */
export function appNotificationEmailHtml(
    copy: NotificationEmailCopy,
    onError?: (error: unknown) => void,
): string | undefined {
    // An `in` guard, as `auditVerbGroups` is read: a test's mock of the seam that leaves the export out throws on a
    // plain read of it.
    const template =
        'notificationEmailHtml' in notificationsSeam
            ? (notificationsSeam as Record<string, unknown>)['notificationEmailHtml']
            : undefined
    if (typeof template !== 'function') return undefined
    // `kind` and `locale` go to the template unescaped, so only the registry's kinds and SSSB's locales do: a locale
    // a deployment's own resolver read from a person's account is never markup.
    if (!isNotificationKind(copy.kind)) return undefined
    const locale: Locale = isLocale(copy.locale) ? copy.locale : DEFAULT_LOCALE
    const href = copy.action ? emailHref(copy.action.href) : undefined
    const input: NotificationEmailInput = Object.freeze({
        kind: copy.kind,
        locale,
        labels: Object.freeze({
            preview: escapeHtml(copy.labels.preview),
            heading: escapeHtml(copy.labels.heading),
            body: escapeHtml(copy.labels.body),
            footer: escapeHtml(copy.labels.footer),
        }),
        ...(copy.action &&
            href !== undefined && { action: Object.freeze({ href, label: escapeHtml(copy.action.label) }) }),
    })
    try {
        const html: unknown = (template as NotificationEmailHtml)(input)
        if (typeof html === 'string' && html.trim() !== '') return html
        // An async template's promise: its rejection, if any, is not left unhandled.
        if (typeof html === 'object' && html !== null && typeof (html as PromiseLike<unknown>).then === 'function') {
            ;(html as PromiseLike<unknown>).then(undefined, () => undefined)
        }
        onError?.(new TypeError('notificationEmailHtml did not return a non-empty string'))
    } catch (error) {
        onError?.(error)
    }
    return undefined
}

/**
 * The FRAMEWORK's own notification kinds:
 * - `org.invited` — someone was invited to a team; addressed to the team's OTHER admins (the invitee
 *   has no account yet, so they can't hold an in-app row — see the decision log).
 * - `job.completed` — a user-facing job reached a terminal state; addressed to the team's admins
 *   (jobs carry no creator column — see the decision log). Payload `status` is completed | failed.
 * - `personal-data.erasure-held` — a person's erasure is held before it runs (safeinsights/sssb#101); addressed, as
 *   the app's `notifyDuringHold` says, to the admins of each of the person's teams and the tenant's operators, or to
 *   the operators only. Its payload names the person by address only, which their erasure replaces.
 * - `personal-data.erasure-stuck` — a person's erasure keeps failing, or has waited a day for the replay after a backup
 *   restore (safeinsights/sssb#379); addressed to the tenant's operators, once per request. Its payload names the
 *   request and the failing step's code, never the person.
 * - `personal-data.export-ready` — a person's copy of their data is ready (safeinsights/sssb#101); addressed to that
 *   person alone. Its email links to the page the person downloads it from (`personalDataPagePath`), never the copy.
 * App kinds register through the seam (src/app-config/notifications.ts).
 */
export const FRAMEWORK_NOTIFICATION_KINDS = [
    'org.invited',
    'job.completed',
    'personal-data.erasure-held',
    'personal-data.erasure-stuck',
    'personal-data.export-ready',
] as const
type FrameworkNotificationKind = (typeof FRAMEWORK_NOTIFICATION_KINDS)[number]

/** The full kind union: framework base + the app's registered kinds. */
export type NotificationKind = FrameworkNotificationKind | AppNotificationKind

/** The composed registry (framework kinds + app kinds), name-order preserved. */
export const NOTIFICATION_KINDS: readonly NotificationKind[] = [
    ...FRAMEWORK_NOTIFICATION_KINDS,
    ...appNotificationKinds,
]

export function isNotificationKind(value: string): value is NotificationKind {
    return (NOTIFICATION_KINDS as readonly string[]).includes(value)
}

/**
 * The kinds nobody may turn off: an operators' safety alarm, `personal-data.erasure-stuck` (safeinsights/sssb#379). A
 * preference row for one is ignored (`resolveEnabledChannels`), and the preferences grid does not offer it.
 */
const MANDATORY_KINDS: ReadonlySet<NotificationKind> = new Set<NotificationKind>(['personal-data.erasure-stuck'])

/**
 * Whether nobody may turn `kind` off (`personal-data.erasure-stuck`): the preferences grid never offers it, and a route
 * that stores a person's preferences answers 400 for it (as the showcase's does), since the resolver would ignore the
 * row anyway.
 */
export function isMandatoryNotificationKind(kind: NotificationKind): boolean {
    return MANDATORY_KINDS.has(kind)
}

/**
 * The framework's kinds that must reach someone, delivered in-app whatever the app's `notificationChannels` says
 * (safeinsights/sssb#568): the held-erasure notice, from whose bell entry a team admin pauses the erasure, and the
 * operators' stuck-erasure alarm. A notice due in-app counts as sent only once its row is written: the fan-out throws
 * when that write fails (`notifyMember` then answers false). A person's own preferences still turn the held notice off
 * for themselves, though the preferences grid offers its in-app box only where the app declares `in_app`; nobody's
 * turn off the alarm (`MANDATORY_KINDS`).
 */
const IN_APP_ALWAYS_KINDS: ReadonlySet<NotificationKind> = new Set<NotificationKind>([
    'personal-data.erasure-held',
    'personal-data.erasure-stuck',
])

/** The channels `kind` may go out on: the app's, plus `in_app` for a kind that must reach someone. */
function channelsFor(kind: NotificationKind): readonly NotificationChannel[] {
    if (!IN_APP_ALWAYS_KINDS.has(kind) || NOTIFICATION_CHANNELS_IN_USE.includes('in_app')) {
        return NOTIFICATION_CHANNELS_IN_USE
    }
    return NOTIFICATION_CHANNELS.filter(
        (channel) => channel === 'in_app' || NOTIFICATION_CHANNELS_IN_USE.includes(channel),
    )
}

/**
 * The kinds the preferences grid offers by default (safeinsights/sssb#515): every
 * registered kind, less one nobody may turn off (`personal-data.erasure-stuck`), less `personal-data.erasure-held` where the app's personal-data policy sends no notice during the
 * hold (`notifyDuringHold: 'none'`). Derived only from client-safe seam modules: `job.completed`, which only an app
 * job kind sends, stays, since the jobs seam carries the server's handlers and never reaches a client bundle; a screen
 * that knows the app has no job kinds passes `kinds` to the grid.
 */
export const NOTIFICATION_KINDS_IN_USE: readonly NotificationKind[] = NOTIFICATION_KINDS.filter(
    (kind) =>
        !MANDATORY_KINDS.has(kind) &&
        (kind !== 'personal-data.erasure-held' || personalData.policy.notifyDuringHold !== 'none'),
)

/** Per-kind payload shapes for the framework kinds. Kept small and serializable (jsonb). */
interface FrameworkNotificationPayloadMap {
    'org.invited': { email: string; role: string; orgName: string }
    /** `attempts`: how many attempts a kind that retries made, when more than one (safeinsights/sssb#135). */
    'job.completed': { jobId: string; jobKind: string; status: 'completed' | 'failed'; attempts?: number }
    /**
     * `email`: the person's address, the one thing that tells a reader who it is (no name: an erasure replaces
     * an address or an id in another person's notification, never a name). `holdUntil`: the instant the hold ends,
     * an ISO 8601 string in UTC, shown as a day in its reader's display zone (`notificationCopy`); a notice written
     * before safeinsights/sssb#460 carries the UTC day, `YYYY-MM-DD`, shown as written.
     */
    'personal-data.erasure-held': { requestId: string; email: string; holdUntil: string }
    /**
     * `code`: the failing step's (`subject`, `step-3.auth`, ...), or `erase.deadline` or `erase.replay`; `attempts`: the
     * attempts spent so far. No address: the request id is what an operator looks it up by.
     */
    'personal-data.erasure-stuck': { requestId: string; code: string; attempts: number }
    /**
     * `expiresAt`: the instant the copy stops being downloadable, an ISO 8601 string in UTC, shown as a day as
     * `holdUntil` is; a notice written before safeinsights/sssb#460 carries the UTC day, `YYYY-MM-DD`.
     */
    'personal-data.export-ready': { requestId: string; expiresAt: string }
}

/** The composed payload map (framework + app), so NotificationPayload covers every registered kind. */
type NotificationPayloadMap = FrameworkNotificationPayloadMap & AppNotificationPayloadMap

export type NotificationPayload = NotificationPayloadMap[NotificationKind]

/**
 * The i18n key set + interpolation values that render a notification (returned by notificationCopy).
 *
 * `namespace` is filled in by `notificationCopy`, never by the app: a framework kind's copy lives in the
 * framework catalog's `notifications` namespace, an APP kind's in the app catalog's
 * `appNotifications` one. The seam only returns keys, so an app's `appNotificationCopy` is unchanged by
 * this and an app that registers no kinds notices nothing.
 */
export interface NotificationCopy {
    titleKey: string
    bodyKey: string
    smsKey: string
    subjectKey: string
    values: Record<string, string>
    /**
     * The label of the email's one link, for a kind whose email links somewhere (`personal-data.export-ready`); the
     * producer passes the link's URL. Absent: the email has no link.
     */
    actionKey?: string
    /** Set by notificationCopy; absent from what the seam returns. Callers resolve `${namespace}.${key}`. */
    namespace?: string
}

/**
 * An app's copy for its own kinds: the notifications seam's `appNotificationCopy`, the same shape `notificationCopy`
 * returns, without the namespace (`notificationCopy` stamps it).
 */
export type AppNotificationCopy = (
    kind: AppNotificationKind,
    payload: AppNotificationPayloadMap[AppNotificationKind],
) => NotificationCopy

/**
 * What the notifications seam must export about copy (safeinsights/sssb#115): an app that registers a kind exports
 * `appNotificationCopy`, and an app that registers none may leave it out, so an empty registration is the whole off
 * switch, as every other seam module's is. Assigning the seam to it is the compile-time check: an app with kinds and no
 * copy fails to build here, naming the missing export, and one whose copy does not take its kinds and payloads fails on
 * its type. `appNotificationKinds` is in it so the type is never one with only optional properties, which TypeScript
 * refuses to assign a module to.
 */
type NotificationsSeamCopy = [AppNotificationKind] extends [never]
    ? {
          readonly appNotificationKinds: readonly AppNotificationKind[]
          readonly appNotificationCopy?: AppNotificationCopy
      }
    : {
          readonly appNotificationKinds: readonly AppNotificationKind[]
          readonly appNotificationCopy: AppNotificationCopy
      }

/**
 * That the seam's copy takes every registered kind with its payload, checked on its parameter list as a tuple. Assigning
 * the copy to `AppNotificationCopy` alone compares parameters bivariantly where an app compiles the kit with
 * `strictFunctionTypes` off, which would let a copy for fewer kinds through; a tuple's elements are compared one way
 * under every option, as the direct call this replaced was.
 */
type NotificationsSeamCopyCoversKinds = typeof notificationsSeam extends {
    readonly appNotificationCopy: (...args: infer Parameters) => unknown
}
    ? [AppNotificationKind, AppNotificationPayloadMap[AppNotificationKind]] extends Parameters
        ? unknown
        : {
              readonly appNotificationCopy: 'appNotificationCopy must take every kind the seam registers, with its payload'
          }
    : unknown

const seamCopy: NotificationsSeamCopy & NotificationsSeamCopyCoversKinds = notificationsSeam

/**
 * The app's copy function, or undefined where the seam leaves it out (an app with no kinds). Read behind an `in` guard,
 * as `notificationEmailHtml` is: a test's mock of the seam that leaves the export out throws on a plain read of it.
 */
function appCopy(): AppNotificationCopy | undefined {
    if (!('appNotificationCopy' in notificationsSeam)) return undefined
    const copy: unknown = seamCopy.appNotificationCopy
    return typeof copy === 'function' ? (copy as AppNotificationCopy) : undefined
}

/** Where a FRAMEWORK kind's copy lives — the framework catalog's own namespace. */
export const FRAMEWORK_NOTIFICATION_NAMESPACE = 'notifications'

/**
 * Where an APP-registered kind's copy lives: a namespace in the APP's catalog, by convention.
 *
 * This closes the last place where adding an app feature meant editing SSSB's catalog. The framework
 * renders the bell, the emails, the SMS and the prefs grid, so it needs copy for kinds it does not
 * know — and it used to get that by having app keys (`titleOrgRequestReceived` and friends) sit inside
 * its own `notifications` namespace, which the framework/app line forbids. The settlement is option 2
 * of the three that were on the table: the framework declares a copy CONTRACT — "your kinds' copy lives
 * in the `appNotifications` namespace of your catalog, keyed the way notificationCopy says" — and the
 * app satisfies it entirely app-side. The namespace partition test keeps the two halves disjoint.
 */
export const APP_NOTIFICATION_NAMESPACE = 'appNotifications'

/** Which catalog namespace a kind's copy resolves in. Framework kinds are the enumerated ones. */
export function notificationNamespace(kind: NotificationKind): string {
    return (FRAMEWORK_NOTIFICATION_KINDS as readonly string[]).includes(kind)
        ? FRAMEWORK_NOTIFICATION_NAMESPACE
        : APP_NOTIFICATION_NAMESPACE
}

/**
 * The preferences label's key for a kind, in its copy's namespace (`notificationNamespace`): DERIVED, not enumerated,
 * because `NotificationKind` includes whatever kinds the app registers through the seam, which no literal in the
 * framework could list. The kind in PascalCase after `kind`: `org.invited` is `kindOrgInvited`, an app's
 * `ticket.assigned` is `kindTicketAssigned`. The preferences grid labels its rows with it, and the conformance suite's
 * `notification-copy` check asks every locale of the app's composed catalog for it, so the two cannot differ.
 */
export function kindLabelKey(kind: NotificationKind): string {
    return kind.split(/[._-]/).reduce((key, part) => key + part.charAt(0).toUpperCase() + part.slice(1), 'kind')
}

/** The label's full path, `<namespace>.<key>`, in the catalog that owns the kind's copy. */
export function kindLabelPath(kind: NotificationKind): string {
    return `${notificationNamespace(kind)}.${kindLabelKey(kind)}`
}

/**
 * The email's one link for a kind (safeinsights/sssb#671): the label the copy's `actionKey` names, in the namespace the
 * kind's copy lives in, over the absolute URL the caller passes. Undefined, and no link, when the kind has no `actionKey`,
 * the caller gave no URL, or the URL is not an absolute `http:` or `https:` one (or carries a user name or password);
 * `onRefused` hears of that last case, so a sender can say why the link is gone. `t` is the ROOT translator, so a key
 * is `namespace.key`, and the label is not asked for unless there is a link.
 *
 * The server's send (`server-lib/notify.ts`) and the static demo's (`demo-static/world.ts`) both build the link here,
 * so the two cannot differ in which kinds have one or what labels it. `href` is the URL as the platform parses it
 * (`URL.href`: a stray space or control character in the caller's string is gone), not yet escaped: the app's template is
 * handed it escaped by `appNotificationEmailHtml`, SSSB's by its own.
 */
export function notificationEmailAction(
    copy: Pick<NotificationCopy, 'actionKey' | 'namespace' | 'values'>,
    actionUrl: string | undefined,
    t: (key: string, values?: Record<string, string>) => string,
    onRefused?: () => void,
): { href: string; label: string } | undefined {
    if (!copy.actionKey || !actionUrl) return undefined
    const url = absoluteHttpUrl(actionUrl)
    if (!url) {
        onRefused?.()
        return undefined
    }
    return {
        href: url.href,
        label: t(`${copy.namespace ?? FRAMEWORK_NOTIFICATION_NAMESPACE}.${copy.actionKey}`, copy.values),
    }
}

/** One preference row as the resolver sees it (the persisted `notification_prefs` shape, sans ids). */
export interface NotificationPrefRow {
    kind: NotificationKind
    channel: NotificationChannel
    enabled: boolean
}

/**
 * Resolve which channels a notification of `kind` should fan out to, given a user's stored prefs.
 *
 * OPT-OUT / DEFAULT-ON (the recorded posture): every channel is enabled unless the user has an
 * explicit pref row for exactly that (kind, channel) with `enabled = false`. Absence of a row means
 * "on", so a brand-new user (no rows) receives on every channel — the least-surprising default for a
 * template, and the cheapest to persist (rows exist only to record deviations). A stray row with a
 * kind/channel outside the registry is ignored defensively. A channel the app does not deliver on
 * (`NOTIFICATION_CHANNELS_IN_USE`) is never enabled, but for `in_app` on a framework kind that must reach someone
 * (`personal-data.erasure-held` and `personal-data.erasure-stuck`, safeinsights/sssb#568). A kind nobody may turn off
 * (`personal-data.erasure-stuck`) goes out on all of its channels, whatever the rows say.
 */
export function resolveEnabledChannels(prefs: NotificationPrefRow[], kind: NotificationKind): NotificationChannel[] {
    const channels = channelsFor(kind)
    if (MANDATORY_KINDS.has(kind)) return [...channels]
    const disabled = new Set(prefs.filter((p) => p.kind === kind && p.enabled === false).map((p) => p.channel))
    return channels.filter((channel) => !disabled.has(channel))
}

/** True iff the user's prefs leave `channel` enabled for `kind` (the single-channel form of the above). */
export function isChannelEnabled(
    prefs: NotificationPrefRow[],
    kind: NotificationKind,
    channel: NotificationChannel,
): boolean {
    return resolveEnabledChannels(prefs, kind).includes(channel)
}

/** Unread count over a recipient's notification list — a read row has a non-null `readAt`. Shared by
 *  the bell badge (server + twin) so the two can never compute "unread" differently. */
export function unreadCount(items: { readAt: string | null }[]): number {
    return items.reduce((n, item) => (item.readAt === null ? n + 1 : n), 0)
}

/**
 * Who reads a notification's copy, for the days and times it names (safeinsights/sssb#460): their locale, and their
 * display time zone (`@sssb/kit/core/time-zone`), undefined when no layer of it is set. The bell passes its reader's
 * (`useDisplayTimeZone()`); the server's email and SMS pass their recipient's, resolved as the screens resolve it (their
 * own zone where the deployment can say it, then their team's, then the deployment's).
 */
export interface NotificationDisplay {
    readonly locale: string
    readonly timeZone: string | undefined
}

const UTC_DAY = /^\d{4}-\d{2}-\d{2}$/

/** The framework's kinds whose copy names a day (`holdUntil`, `expiresAt`), shown in the reader's zone. */
const KINDS_NAMING_A_DAY: ReadonlySet<NotificationKind> = new Set<NotificationKind>([
    'personal-data.erasure-held',
    'personal-data.export-ready',
])

/**
 * Whether `kind`'s copy names a day, and so reads its reader's display zone (`NotificationDisplay`): the server's fan-out
 * resolves a recipient's zone only for these, since every other kind's copy is the same in any zone.
 */
export function notificationNamesDay(kind: NotificationKind): boolean {
    return KINDS_NAMING_A_DAY.has(kind)
}

/**
 * A day a framework notice names (`holdUntil`, `expiresAt`), for its reader: with a display zone, the day in that zone
 * with the zone's short name ("Dec 5, 2026 CST"), as the personal-data screens show it; without one, or with no reader
 * given, the UTC day `YYYY-MM-DD`, as every notice showed it before there was a display zone. A notice written before
 * the payload carried the instant holds the UTC day already, and is shown as written: re-reading a bare day as an
 * instant would move it to the day before, west of UTC.
 */
function noticeDay(value: string, display: NotificationDisplay | undefined): string {
    if (UTC_DAY.test(value)) return value
    const at = Date.parse(value)
    if (Number.isNaN(at)) return value
    const timeZone = display?.timeZone
    if (timeZone === undefined || !isIanaTimeZone(timeZone)) return new Date(at).toISOString().slice(0, 10)
    return formatInstant(at, { locale: display?.locale ?? DEFAULT_LOCALE, style: 'day', timeZone })
}

/**
 * Map a notification (kind + payload) to the i18n message keys and interpolation values that render it.
 * PURE and framework-free: it returns RELATIVE keys in the `notifications` namespace plus a values bag,
 * so the SAME mapping drives the email/SMS copy (server, `getTranslations`), the header bell list
 * (client, `useTranslations`), and the static-demo twin — the copy can never drift between surfaces.
 * The job kind splits on status here (completed vs failed) so callers never re-derive that branch. App
 * kinds delegate to appNotificationCopy (the seam), keeping app copy out of the framework switch — and
 * the returned `namespace` tells the caller which CATALOG to resolve those keys in, so app copy stays
 * out of the framework's catalog too.
 */
export function notificationCopy(
    kind: NotificationKind,
    payload: NotificationPayload,
    display?: NotificationDisplay,
): NotificationCopy {
    return { ...copyKeys(kind, payload, display), namespace: notificationNamespace(kind) }
}

function copyKeys(
    kind: NotificationKind,
    payload: NotificationPayload,
    display: NotificationDisplay | undefined,
): NotificationCopy {
    switch (kind) {
        case 'org.invited': {
            const p = payload as FrameworkNotificationPayloadMap['org.invited']
            return {
                titleKey: 'titleOrgInvited',
                bodyKey: 'bodyOrgInvited',
                smsKey: 'smsOrgInvited',
                subjectKey: 'subjectOrgInvited',
                values: { email: p.email, role: p.role, org: p.orgName },
            }
        }
        case 'job.completed': {
            const p = payload as FrameworkNotificationPayloadMap['job.completed']
            const failed = p.status === 'failed'
            // A kind that retried says how many attempts it made before it gave up.
            const afterAttempts = failed && typeof p.attempts === 'number' && p.attempts > 1
            return {
                titleKey: failed ? 'titleJobFailed' : 'titleJobCompleted',
                bodyKey: afterAttempts ? 'bodyJobFailedAfterAttempts' : failed ? 'bodyJobFailed' : 'bodyJobCompleted',
                smsKey: afterAttempts ? 'smsJobFailedAfterAttempts' : failed ? 'smsJobFailed' : 'smsJobCompleted',
                subjectKey: failed ? 'subjectJobFailed' : 'subjectJobCompleted',
                values: afterAttempts ? { jobKind: p.jobKind, attempts: String(p.attempts) } : { jobKind: p.jobKind },
            }
        }
        case 'personal-data.erasure-held': {
            const p = payload as FrameworkNotificationPayloadMap['personal-data.erasure-held']
            return {
                titleKey: 'titlePersonalDataErasureHeld',
                bodyKey: 'bodyPersonalDataErasureHeld',
                smsKey: 'smsPersonalDataErasureHeld',
                subjectKey: 'subjectPersonalDataErasureHeld',
                values: { email: p.email, holdUntil: noticeDay(p.holdUntil, display) },
            }
        }
        case 'personal-data.erasure-stuck': {
            const p = payload as FrameworkNotificationPayloadMap['personal-data.erasure-stuck']
            // Two causes read differently: the replay after a restore that has not reached it, and the person's
            // address that the identity provider could not place (several accounts hold it, or it was unreachable).
            const variant = p.code === 'erase.replay' ? 'Replay' : p.code === 'subject' ? 'Subject' : ''
            return {
                titleKey: 'titlePersonalDataErasureStuck',
                bodyKey: `bodyPersonalDataErasureStuck${variant}`,
                smsKey: 'smsPersonalDataErasureStuck',
                subjectKey: 'subjectPersonalDataErasureStuck',
                values: { requestId: p.requestId, code: p.code, attempts: String(p.attempts) },
            }
        }
        case 'personal-data.export-ready': {
            const p = payload as FrameworkNotificationPayloadMap['personal-data.export-ready']
            return {
                titleKey: 'titlePersonalDataExportReady',
                bodyKey: 'bodyPersonalDataExportReady',
                smsKey: 'smsPersonalDataExportReady',
                subjectKey: 'subjectPersonalDataExportReady',
                actionKey: 'actionPersonalDataExportReady',
                values: { expiresAt: noticeDay(p.expiresAt, display) },
            }
        }
        default: {
            // Unreachable for an app whose seam type-checks (`NotificationsSeamCopy`); an untyped seam that registers a
            // kind and no copy is told which export it lacks.
            const copy = appCopy()
            if (copy === undefined) {
                throw new Error(
                    `SSSB notifications: the kind "${kind}" has no copy: the notifications seam registers it, so it must export appNotificationCopy as a function`,
                )
            }
            return copy(kind, payload as AppNotificationPayloadMap[AppNotificationKind])
        }
    }
}
