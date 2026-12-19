import * as jobsSeam from '@sssb/app-config/jobs'
import { getTranslations } from 'next-intl/server'
import { deploymentTimeZone } from '../adapters/display-time-zone'
import { isJobNotify, type JobNotify, notifiesOn } from '../core/jobs'
import { DEFAULT_LOCALE, type Locale } from '../core/locale'
import {
    appNotificationEmailHtml,
    notificationEmailAction,
    FRAMEWORK_NOTIFICATION_NAMESPACE,
    type NotificationChannel,
    type NotificationCopy,
    type NotificationDisplay,
    type NotificationKind,
    type NotificationPayload,
    notificationCopy,
    notificationNamesDay,
    resolveEnabledChannels,
} from '../core/notifications'
import { canManageOrg, type Role } from '../core/roles'
import { BROWSER_TIME_ZONE, resolveDisplayTimeZone } from '../core/time-zone'
import { jobKindAndOrg } from '../db/jobs'
import { insertNotification, readPrefRows } from '../db/notifications'
import { orgForId } from '../db/org-lookup'
import { orgTimeZone } from '../db/org-time-zone'
import { sendTemplate } from '../email/send'
import { NotificationEmail } from '../email/templates/notification-email'
import type { AuthPort, Membership } from '../ports/auth'
import type { DbPort } from '../ports/db'
import type { EmailPort } from '../ports/email'
import { deferAfterResponse } from './defer'
import type { SmsChannel } from './sms'

/**
 * The notification FAN-OUT seam — app-owned server machinery, NOT a vendor port (the same
 * settlement as webhook-dispatch: no vendor SDK is involved; in_app is the db, email is the existing
 * port, sms is the app-owned channel seam). It reads the recipient's prefs, resolves the enabled
 * channels via the PURE core resolver (shared verbatim with the twin), and fans out with PER-CHANNEL
 * FAULT ISOLATION: in_app is written synchronously so the header bell is durable before the response,
 * while email and sms ride deferAfterResponse (post-response in real mode, inline in simulated mode) — which
 * already swallows-and-records failures, so a dead mail provider can never lose the in_app row or block
 * the sms. Producers (the invite / app mutation routes, the job-terminal sites) call this AFTER their own
 * mutation commits, the same after-commit posture as the audit and webhook emissions beside them.
 *
 * Dependencies are INJECTED (db/email/sms + an optional locale resolver) — the runDueSchedules(db, jobs)
 * precedent — so the same code is exercised by unit tests with fakes; the twin re-implements the fan-out
 * in-memory over the shared core resolver rather than importing this server module.
 */
export interface NotifyDeps {
    db: DbPort
    email: EmailPort
    sms: SmsChannel
    /**
     * Optional simulated-mode enrichment: resolve a recipient's preferred locale so their email/SMS render
     * in their language (the digest-email precedent). The auth port's Membership carries no
     * locale, so real mode omits this and copy falls back to the app default — a noted simplification a
     * real instance closes by enriching from its IdP. Never affects in_app (rendered client-side).
     */
    resolveLocale?: ((userId: string) => Locale | undefined) | undefined
    /**
     * Optional, beside `resolveLocale`: a recipient's own display time zone (an IANA name, or `browser`), so the days
     * their email and SMS name are shown in it (safeinsights/sssb#460). Simulated mode fills it from the person's
     * profile; real mode omits it, as it omits `resolveLocale`, so a recipient's team's zone, then the deployment's
     * (`DISPLAY_TIME_ZONE`), applies. `browser` names no zone outside a browser, so it is passed over the same way.
     */
    resolveTimeZone?: ((userId: string) => string | undefined) | undefined
}

/**
 * The recipient's locale and display zone, for the days and times their email and SMS name (safeinsights/sssb#460):
 * their own zone where `deps` can say it, then the zone of the team the notice is in, then the deployment's, as the
 * screens resolve it (`@sssb/kit/core/time-zone`); none set, the copy names days as it did before. A layer that cannot
 * be read (the team's row, a malformed `DISPLAY_TIME_ZONE`) is passed over, with a line in the log: a display setting
 * never costs a notice its delivery.
 */
async function recipientDisplay(
    deps: NotifyDeps,
    input: { tenantId: string; orgId: string; recipientUserId: string },
    locale: Locale,
): Promise<NotificationDisplay> {
    const passOver = (layer: string, error: unknown) => {
        const message = error instanceof Error ? error.message : String(error)
        console.warn(`SSSB notification: the recipient's ${layer} display time zone could not be read (${message})`)
    }
    let person: string | undefined
    let org: string | null | undefined
    let deployment: string | undefined
    try {
        person = deps.resolveTimeZone?.(input.recipientUserId)
    } catch (error) {
        passOver('own', error)
    }
    try {
        org = await orgTimeZone(deps.db, input.tenantId, input.orgId)
    } catch (error) {
        passOver("team's", error)
    }
    try {
        deployment = deploymentTimeZone()
    } catch (error) {
        passOver("deployment's", error)
    }
    const timeZone = resolveDisplayTimeZone({
        person: person === BROWSER_TIME_ZONE ? undefined : person,
        org,
        deployment,
    })
    return { locale, timeZone }
}

interface NotifyInput {
    tenantId: string
    orgId: string
    recipientUserId: string
    /** The recipient's email — required to address the `email` channel; absent = skip email. */
    recipientEmail?: string
    /** A display name for the `to` line of the fake SMS (people carry no phone number). */
    recipientName?: string
    kind: NotificationKind
    payload: NotificationPayload
    /**
     * The absolute URL the email's one link goes to, for a kind whose copy has an `actionKey`
     * (`personal-data.export-ready`). Absent, or for a kind without one: the email has no link.
     */
    actionUrl?: string
}

/** Kinds already warned about, so a bad `actionUrl` is said once per process rather than on every send. */
const refusedActionUrlKinds = new Set<string>()

/**
 * A kind whose copy has a link was sent with an `actionUrl` that is not an absolute `http:` or `https:` URL: the email
 * goes without its link, and the log says so once per kind (never the URL itself, which may carry a token).
 */
function warnRefusedActionUrl(kind: string) {
    if (refusedActionUrlKinds.has(kind)) return
    refusedActionUrlKinds.add(kind)
    console.warn(
        `SSSB notification "${kind}": its actionUrl is not an absolute http(s) URL without credentials, so the email has no link`,
    )
}

/** What one recipient's fan-out did: the channels their preferences enabled, and those it wrote or handed off. */
interface Fanned {
    enabled: readonly NotificationChannel[]
    written: readonly NotificationChannel[]
}

/**
 * Fan ONE notification out to one recipient across their enabled channels (per-channel isolated).
 * INTERNAL — producers call the higher-level `notifyAdmins` / `notifyMember` / `notifyJobTerminal` below.
 *
 * Answers the channels due (`enabled`: the recipient's, less `email` when they have no address) and those it wrote
 * (`in_app`, once its row is inserted) or handed off (`email` and `sms`, deferred: a failure after the hand-off is the
 * defer seam's to record). An in-app insert that fails is THROWN, after the deferred channels have been handed off,
 * so a producer never counts as told someone whose bell got nothing (safeinsights/sssb#568); `notifyAdmins` and
 * `notifyMember` turn the throw into "not reached".
 */
async function notify(deps: NotifyDeps, input: NotifyInput): Promise<Fanned> {
    const prefs = await readPrefRows(deps.db, input.tenantId, input.orgId, input.recipientUserId)
    // Email to a recipient with no address (a member list's account known by a phone or a username) cannot be tried, so
    // it is not due: a member whose own preferences leave only that channel counts as reached, as one who turned the
    // kind off does, and never holds back a producer's "sent" mark on every run.
    const channels = resolveEnabledChannels(prefs, input.kind).filter(
        (channel) => channel !== 'email' || Boolean(input.recipientEmail),
    )
    const written: NotificationChannel[] = []
    let inAppFailure: unknown = undefined

    // in_app — synchronous + durable (the bell must reflect it immediately). Isolated: a failure here never loses
    // the deferred channels; it is thrown once they are handed off.
    if (channels.includes('in_app')) {
        try {
            await insertNotification(deps.db, {
                tenantId: input.tenantId,
                orgId: input.orgId,
                recipientUserId: input.recipientUserId,
                kind: input.kind,
                payload: input.payload,
            })
            written.push('in_app')
        } catch (error) {
            inAppFailure = error ?? new Error('the in-app notification could not be written')
        }
    }

    // The copy is made here, before any hand-off, so a copy that throws (an app's, for a payload it cannot read) still
    // fails the notice rather than a deferred send nobody counts.
    const zoneless = notificationCopy(input.kind, input.payload)
    const locale = deps.resolveLocale?.(input.recipientUserId) ?? DEFAULT_LOCALE
    // A kind whose copy names a day (`notificationNamesDay`) is made again with the recipient's display zone, read once
    // for the email and the SMS, inside the deferred send. The bell's row stores the payload alone: its reader's own page
    // formats it.
    let zoned: Promise<NotificationCopy> | undefined
    const copyForRecipient = (): Promise<NotificationCopy> => {
        if (!notificationNamesDay(input.kind)) return Promise.resolve(zoneless)
        return (zoned ??= recipientDisplay(deps, input, locale).then((display) =>
            notificationCopy(input.kind, input.payload, display),
        ))
    }

    // email — deferred (a slow provider must not add request latency); deferAfterResponse isolates
    // failures. Skipped when the recipient has no address to send to.
    if (channels.includes('email') && input.recipientEmail) {
        const to = input.recipientEmail
        const actionUrl = input.actionUrl
        await deferAfterResponse(`notify-email:${input.kind}`, async () => {
            // Root translator, not a namespace-scoped one: an APP kind's copy lives in the app's own
            // catalog, so the namespace comes from the copy itself (core/notifications.ts).
            const t = await getTranslations({ locale })
            const copy = await copyForRecipient()
            const ns = copy.namespace ?? FRAMEWORK_NOTIFICATION_NAMESPACE
            const labels = {
                preview: t(`${ns}.${copy.titleKey}`, copy.values),
                heading: t(`${ns}.${copy.titleKey}`, copy.values),
                body: t(`${ns}.${copy.bodyKey}`, copy.values),
                footer: t(`${FRAMEWORK_NOTIFICATION_NAMESPACE}.emailFooter`),
            }
            // The link, built as the static demo's twin builds it (`notificationEmailAction`): an absolute http(s) URL only.
            const action = notificationEmailAction(
                copy,
                actionUrl,
                (key, values) => t(key, values),
                () => warnRefusedActionUrl(input.kind),
            )
            // The app's template, if it registers one (`notificationEmailHtml`), makes the HTML part from escaped copy;
            // SSSB's template still makes the plain-text part, from the same copy.
            const html = appNotificationEmailHtml(
                { kind: input.kind, locale, labels, ...(action && { action }) },
                (error) =>
                    // One line, and only the start of the template's own message: it may quote the copy it was given.
                    console.warn(
                        `SSSB notificationEmailHtml failed for "${input.kind}", sent SSSB's template instead: ${(error instanceof Error ? `${error.name}: ${error.message}` : String(error)).replace(/\s+/g, ' ').slice(0, 200)}`,
                    ),
            )
            await sendTemplate(deps.email, {
                to,
                subject: t(`${ns}.${copy.subjectKey}`, copy.values),
                template: NotificationEmail({ labels, ...(action && { action }) }),
                ...(html !== undefined && { html }),
            })
        })
        written.push('email')
    }

    // sms — the app's own channel (./sms.ts: the server-only seam's `smsChannel`; the catch-store in simulated mode).
    // Deferred + isolated like email.
    if (channels.includes('sms')) {
        const to = input.recipientName ?? input.recipientEmail ?? input.recipientUserId
        await deferAfterResponse(`notify-sms:${input.kind}`, async () => {
            const t = await getTranslations({ locale })
            const copy = await copyForRecipient()
            const ns = copy.namespace ?? FRAMEWORK_NOTIFICATION_NAMESPACE
            await deps.sms({
                to,
                body: t(`${ns}.${copy.smsKey}`, copy.values),
                kind: input.kind,
                recipientUserId: input.recipientUserId,
            })
        })
        written.push('sms')
    }
    if (inAppFailure !== undefined) throw inAppFailure
    return { enabled: channels, written }
}

/** What `notifyAdmins` is handed: the org's member list (the auth port's `listMembers`) and the notice. */
export interface NotifyAdminsInput {
    members: Membership[]
    tenantId: string
    orgId: string
    kind: NotificationKind
    payload: NotificationPayload
    excludeUserId?: string
    /** The email's link, for a kind whose copy has one (`NotifyInput.actionUrl`), the same for every admin. */
    actionUrl?: string | undefined
}

/** What `notifyMember` is handed: the org's member list, the member to tell, and the notice. */
export interface NotifyMemberInput {
    members: Membership[]
    tenantId: string
    orgId: string
    recipientUserId: string
    kind: NotificationKind
    payload: NotificationPayload
    excludeUserId?: string
    /** The email's link, for a kind whose copy has one (`NotifyInput.actionUrl`). */
    actionUrl?: string | undefined
}

/**
 * Fan a notification out to every ADMIN of an org (the recipient decision for org.invited / job.completed
 * and the app's own admin-addressed kinds — see the decision log). `members` is the auth port's
 * listMembers result for
 * the org; admins are its ACTIVE, org-managing members (canManageOrg). `excludeUserId` drops the actor
 * so an inviter isn't told about their own invite. Each admin is notified independently — one bad
 * recipient never stalls the rest (the fan-out already isolates per channel). Returns how many admins were reached,
 * as `notifyMember` counts one.
 */
export async function notifyAdmins(deps: NotifyDeps, input: NotifyAdminsInput): Promise<number> {
    const admins = input.members.filter(
        (m) => m.status === 'active' && canManageOrg(m.role as Role) && m.id !== input.excludeUserId,
    )
    // Best-effort per recipient: producers call this AFTER their mutation committed, so a notify
    // failure (a prefs read, even the durable insert) must neither 500 a succeeded action nor
    // stall the remaining admins — allSettled keeps that isolation while the admins' independent
    // prefs-read + insert pairs run concurrently instead of serially in the request path.
    const results = await Promise.allSettled(
        admins.map((admin) =>
            notify(deps, {
                tenantId: input.tenantId,
                orgId: input.orgId,
                recipientUserId: admin.id,
                recipientEmail: admin.email,
                recipientName: admin.name ?? admin.email,
                kind: input.kind,
                payload: input.payload,
                ...(input.actionUrl !== undefined && { actionUrl: input.actionUrl }),
            }),
        ),
    )
    return results.filter((result) => result.status === 'fulfilled' && reached(result.value)).length
}

/**
 * Whether a fan-out reached its recipient: a channel took it, or none was due (their own preferences turned the kind off,
 * or left only email and they have no address).
 */
const reached = ({ enabled, written }: Fanned): boolean => written.length > 0 || enabled.length === 0

/**
 * Fan a notification out to ONE named member of an org — the recipient decision for a kind that is
 * addressed to a person rather than to whoever happens to manage the team — being handed a piece of
 * work is news for the person it was handed to, not for the admins. `members` is the auth port's
 * listMembers result; the recipient must be ACTIVE, and
 * `excludeUserId` drops the actor so assigning something to yourself does not notify you about it.
 *
 * Returns whether the member was reached: false for "no such member", and for a notice that could not be delivered
 * (its in-app row could not be written, or their preferences could not be read). A member due nothing (their own
 * preferences turn the kind off, or leave only email and they have no address) counts as reached.
 */
export async function notifyMember(deps: NotifyDeps, input: NotifyMemberInput): Promise<boolean> {
    if (input.recipientUserId === input.excludeUserId) return false
    const member = input.members.find((m) => m.status === 'active' && m.id === input.recipientUserId)
    if (!member) return false
    try {
        const fanned = await notify(deps, {
            tenantId: input.tenantId,
            orgId: input.orgId,
            recipientUserId: member.id,
            recipientEmail: member.email,
            recipientName: member.name ?? member.email,
            kind: input.kind,
            payload: input.payload,
            ...(input.actionUrl !== undefined && { actionUrl: input.actionUrl }),
        })
        return reached(fanned)
    } catch {
        // Same posture as notifyAdmins: the notification layer is never load-bearing for the request.
        return false
    }
}

/** Job kinds whose terminal state can notify the team. The app's OWN job kinds (appJobKinds,
 *  the seam) are user-submitted work someone is waiting on; the framework's scheduled kinds (e.g.
 *  digest-email) are internal machinery and would just be noise (see the decision log). */
function isNotifiedJobKind(kind: string): boolean {
    // Read when a job ends, never as this module loads (safeinsights/sssb#851): a job handler the seam imports may load
    // this module while the seam is still being evaluated, when its exports cannot be read yet.
    return (jobsSeam.appJobKinds as readonly string[]).includes(kind)
}

/**
 * When a kind's terminal state notifies: the app's `jobNotify` entry (`@sssb/app-config/jobs`, optional as an
 * export and as an entry), else `always`, which every app kind did before the setting existed. Read through the
 * namespace, as `db/seed.ts` reads `appSeedRows`, so an app that has not added the export still builds. A value that is
 * not one of the three (an untyped seam) counts as absent: the kind notifies as it always did, and is never silenced by
 * a typo.
 */
function notifyModeFor(kind: string): JobNotify {
    const setting = (jobsSeam as Record<string, unknown>)['jobNotify'] as Record<string, unknown> | undefined
    const mode = setting?.[kind]
    return isJobNotify(mode) ? mode : 'always'
}

/**
 * Notify a job's org admins that a user-facing job reached a terminal state; when the org has no active admin to
 * tell, the person who submitted the job (`requested_by`), while the auth port still lists them in the org (`getMember`
 * is not null), whatever their role: under a fixed org source every requester is `none`.
 * An org without admins is what a fixed org source makes (everyone in one org with one role, and an empty members
 * list), and an org whose admins have all left. A job no person submitted (a scheduled run) then reaches no one, so a
 * routine kind there says `jobNotify` `never` to skip the lookup. Resolves the job's
 * kind + org itself from (tenantId, jobId) so both terminal sites — the fake in-process executor and
 * the real completion webhook — call it with the same three facts. A no-op for internal job kinds, a
 * job with no org, an unknown job/org, or a status the kind's `jobNotify` setting does not notify (checked before
 * the org is read, so a kind that opts out costs no `listMembers` call, the IdP call in real mode). Called AFTER the terminal status commits, like the webhook
 * emission beside it.
 */
export async function notifyJobTerminal(
    deps: NotifyDeps,
    authPort: AuthPort,
    input: { tenantId: string; jobId: string; status: 'completed' | 'failed' },
): Promise<void> {
    // Best-effort end to end: this path adds an EXTERNAL failure surface (listMembers is a real IdP
    // call in real mode) after the terminal status already committed — a throw here would 500 the
    // completion webhook into a vendor retry that then no-ops as idempotent, silently losing the
    // notification AND lying to the vendor. Swallow instead; the job outcome itself is already durable.
    try {
        const job = await jobKindAndOrg(deps.db, input.tenantId, input.jobId)
        if (!job || job.orgId === null || !isNotifiedJobKind(job.kind)) return
        // A failure that armed a retry is not the job's end (safeinsights/sssb#135): its timeline says so, and the last
        // attempt's outcome is what notifies, so `failure` means a failure with no attempts left.
        if (input.status === 'failed' && job.retried) return
        if (!notifiesOn(notifyModeFor(job.kind), input.status)) return
        const org = await orgForId(deps.db, job.orgId)
        if (!org) return
        const members = await authPort.listMembers(org.slug, { tenantId: input.tenantId })
        const payload = {
            jobId: input.jobId,
            jobKind: job.kind,
            status: input.status,
            ...(job.attempt > 1 && { attempts: job.attempt }),
        }
        if (members.some((m) => m.status === 'active' && canManageOrg(m.role as Role))) {
            await notifyAdmins(deps, {
                members,
                tenantId: input.tenantId,
                orgId: job.orgId,
                kind: 'job.completed',
                payload,
            })
            return
        }
        if (!job.requestedBy) return
        // Read afresh, like a credential: someone removed from the org, or barred, is told nothing more.
        const requester = await authPort.getMember(org.slug, job.requestedBy, { tenantId: input.tenantId })
        if (!requester) return
        const recipient: Membership = {
            id: job.requestedBy,
            name: requester.name ?? null,
            email: requester.email ?? '',
            role: requester.role,
            status: 'active',
        }
        await notifyMember(deps, {
            members: [recipient],
            tenantId: input.tenantId,
            orgId: job.orgId,
            recipientUserId: recipient.id,
            kind: 'job.completed',
            payload,
        })
    } catch {
        // Swallowed by design — see above.
    }
}
