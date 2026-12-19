import type { NotificationChannel } from '@sssb/kit/core/notifications'

/**
 * The APP's notification kinds (the seam side of @sssb/kit/core/notifications.ts). The framework
 * owns the channels, the resolver, and its own kinds (org.invited, job.completed).
 *
 * EMPTY REGISTRATION: no app kinds, and so no copy for them. The bell, the prefs screen and the email fan-out all
 * keep working on the framework's kinds. With your first kind, export its copy too, `appNotificationCopy`
 * (`AppNotificationCopy` from `@sssb/kit/core/notifications`), which the build then requires.
 */
export const appNotificationKinds = [] as const

/**
 * The channels this app delivers notifications on, which the preferences screen offers: in the app (the bell) and by
 * email, which is also the default without the export. To deliver SMS, list `'sms'` and export your SMS channel from
 * the server-only seam as `smsChannel` (./server.ts): SSSB ships no SMS vendor.
 */
export const notificationChannels: readonly NotificationChannel[] = ['in_app', 'email']
export type AppNotificationKind = (typeof appNotificationKinds)[number]

// Notification emails use SSSB's template. To send your own HTML instead, export
// `notificationEmailHtml: NotificationEmailHtml` (`@sssb/kit/core/notifications`): it is handed each email's copy
// already translated and HTML-escaped, returns the whole document, and serves the server and the static demo alike.

/** Per-kind payload shapes for the app kinds. There are none, so this contributes nothing to the
 *  intersection the framework builds (`Framework & App`). */
export type AppNotificationPayloadMap = Record<never, never>
