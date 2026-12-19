import type { NotificationChannel, NotificationCopy, NotificationEmailHtml } from '@sssb/kit/core/notifications'

/**
 * The APP's notification kinds (the seam side of @sssb/kit/core/notifications.ts, ADR-0012). The framework
 * owns the channels, the resolver, and its own kinds (org.invited, job.completed).
 *
 * ONE kind, because `server-lib/notify.test.ts` fans an APP kind out to prove the composed registry and
 * the per-recipient fault isolation work for kinds the framework has never heard of.
 *
 * The KEYS returned below resolve in the APP catalog's `appNotifications` namespace, not the
 * framework's `notifications` one (@sssb/kit/core/notifications.ts, APP_NOTIFICATION_NAMESPACE) — see
 * ../messages/en.json.
 */
export const appNotificationKinds = ['docket.flagged'] as const

/**
 * Every channel, SMS included, so the kit's tests fan out on all three: the fixture's server seam supplies the SMS channel
 * a deployment needs (`smsChannel`, ./server.ts), as the conformance suite's `sms-channel` check asks.
 */
export const notificationChannels: readonly NotificationChannel[] = ['in_app', 'email', 'sms']
export type AppNotificationKind = (typeof appNotificationKinds)[number]

/** Per-kind payload shapes (jsonb-serializable) for the app kinds. */
export interface AppNotificationPayloadMap {
    'docket.flagged': { docketId: string; label: string; orgName: string }
}

/** Copy mapping for the app kinds — same shape the framework's notificationCopy returns. */
export function appNotificationCopy(
    kind: AppNotificationKind,
    payload: AppNotificationPayloadMap[AppNotificationKind],
): NotificationCopy {
    switch (kind) {
        case 'docket.flagged': {
            const p = payload as AppNotificationPayloadMap['docket.flagged']
            return {
                titleKey: 'titleDocketFlagged',
                bodyKey: 'bodyDocketFlagged',
                smsKey: 'smsDocketFlagged',
                subjectKey: 'subjectDocketFlagged',
                values: { label: p.label, org: p.orgName },
            }
        }
    }
}

/**
 * The fixture's notification email template (`notificationEmailHtml`, safeinsights/sssb#623), so the kit's own tests
 * send through the seam: `core/notification-email-html.test.ts` and `server-lib/notify-email.test.ts` read what it is handed and
 * what it makes. It interpolates the labels as it is handed them, which is safe only because they arrive escaped;
 * those tests prove they do. Its markers (`fixture-notification`, the kind and the locale) say which template made a
 * message.
 */
export const notificationEmailHtml: NotificationEmailHtml = ({ kind, locale, labels, action }) =>
    `<html lang="${locale}"><body data-template="fixture-notification" data-kind="${kind}">` +
    `<span hidden>${labels.preview}</span><h1>${labels.heading}</h1><p>${labels.body}</p>` +
    (action ? `<p><a href="${action.href}">${action.label}</a></p>` : '') +
    `<footer>${labels.footer}</footer></body></html>`
