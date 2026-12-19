import type { NotificationChannel, NotificationCopy, NotificationEmailHtml } from '@sssb/kit/core/notifications'

/**
 * The APP's notification kinds (the seam side of packages/kit/src/core/notifications.ts, ADR-0012). The framework
 * owns the channels + resolver + its own kinds; the app registers its OWN kinds, payload shapes, and
 * copy mapping here. A real adopter replaces this file. PURE TypeScript, framework-free.
 *
 * The KEYS returned below resolve in the APP catalog's `appNotifications` namespace, not the
 * framework's `notifications` one — the framework renders the bell, the email and the prefs grid, but
 * it resolves an app kind's copy in the app's own catalog (@sssb/kit/core/notifications.ts,
 * APP_NOTIFICATION_NAMESPACE). Registering a kind therefore never means editing SSSB's catalog.
 *
 * TWO kinds, because the interesting question about a notification registry is whether a SECOND kind
 * composes — different audience, different trigger, same fan-out:
 * - `escalation.received` — a desk handed work to another team; addressed to the RECEIVING team's
 *   admins (the bell rises on the other team, the headline cross-team flow).
 * - `ticket.assigned` — a ticket was handed to a specific person; addressed to THAT PERSON, not to a
 *   team's admins. It is the registry's proof that recipient selection is the caller's business.
 */
export const appNotificationKinds = ['escalation.received', 'ticket.assigned'] as const

/**
 * Every channel, SMS included, so the simulated world shows SMS in the Simulator's Messages tab. An app that delivers SMS
 * supplies the channel its deployment sends it through, the server-only seam's `smsChannel`; the showcase is deployed
 * nowhere and supplies none, so its conformance suite opts the `sms-channel` check out (../sssb.conformance.test.ts).
 */
export const notificationChannels: readonly NotificationChannel[] = ['in_app', 'email', 'sms']
export type AppNotificationKind = (typeof appNotificationKinds)[number]

/** Per-kind payload shapes (jsonb-serializable) for the app kinds — the machine-readable facts. */
export interface AppNotificationPayloadMap {
    'escalation.received': { escalationId: string; subject: string; requesterOrgName: string }
    'ticket.assigned': { ticketId: string; ref: string; subject: string; assignedByName: string }
}

/** Copy mapping for the app kinds — same shape the framework's notificationCopy returns. */
export function appNotificationCopy(
    kind: AppNotificationKind,
    payload: AppNotificationPayloadMap[AppNotificationKind],
): NotificationCopy {
    switch (kind) {
        case 'escalation.received': {
            const p = payload as AppNotificationPayloadMap['escalation.received']
            return {
                titleKey: 'titleEscalationReceived',
                bodyKey: 'bodyEscalationReceived',
                smsKey: 'smsEscalationReceived',
                subjectKey: 'subjectEscalationReceived',
                values: { subject: p.subject, org: p.requesterOrgName },
            }
        }
        case 'ticket.assigned': {
            const p = payload as AppNotificationPayloadMap['ticket.assigned']
            return {
                titleKey: 'titleTicketAssigned',
                bodyKey: 'bodyTicketAssigned',
                smsKey: 'smsTicketAssigned',
                subjectKey: 'subjectTicketAssigned',
                values: { ref: p.ref, subject: p.subject, by: p.assignedByName },
            }
        }
    }
}

/**
 * The app's own notification email (`notificationEmailHtml`): every notification email the app sends, SSSB's kinds
 * included, in the app's look, on the server and in the static demo alike. SSSB hands it the copy already translated
 * and HTML-escaped (and the link checked), so it interpolates the labels as they are; it never escapes them again and
 * never builds a label of its own from a payload. SSSB keeps the plain-text part. Delete it to send SSSB's template.
 */
export const notificationEmailHtml: NotificationEmailHtml = ({ locale, labels, action }) =>
    `<!DOCTYPE html><html lang="${locale}"><head><meta charset="utf-8"></head>` +
    `<body style="margin:0;background-color:#eef1f8;font-family:system-ui,sans-serif;color:#1f2433">` +
    `<div style="display:none">${labels.preview}</div>` +
    `<div style="max-width:520px;margin:32px auto;background-color:#ffffff;border-radius:10px;overflow:hidden">` +
    `<div style="height:8px;background-color:#5b4cdb"></div>` +
    `<div style="padding:24px 28px">` +
    `<h2 style="margin:0 0 12px;font-size:20px">${labels.heading}</h2>` +
    `<p style="margin:0 0 16px;line-height:1.5">${labels.body}</p>` +
    (action
        ? `<p style="margin:24px 0;text-align:center"><a href="${action.href}" style="background-color:#5b4cdb;` +
          `color:#ffffff;border-radius:6px;padding:12px 24px;text-decoration:none;display:inline-block">` +
          `${action.label}</a></p>`
        : '') +
    `<p style="margin:16px 0 0;font-size:12px;color:#6b7080">${labels.footer}</p>` +
    `</div></div></body></html>`
