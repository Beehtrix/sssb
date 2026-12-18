import type { NotificationChannel } from '@sssb/kit/core/notifications'

/**
 * The APP's notification kinds (the seam side of @sssb/kit/core/notifications.ts, ADR-0012). The framework
 * owns the channels, the resolver, and its own kinds (org.invited, job.completed).
 *
 * EMPTY REGISTRATION: no app kinds, and so no copy for them. The bell, the prefs screen and the email fan-out all
 * keep working on the framework's kinds. With your first kind, export its copy too, `appNotificationCopy`
 * (`AppNotificationCopy` from `@sssb/kit/core/notifications`), which the build then requires.
 */
export const appNotificationKinds = [] as const

/**
 * The channels this app delivers notifications on, which the preferences screen offers: in the app (the bell) and by
 * email. SSSB's SMS channel sends nothing in a real deployment (no vendor is wired to it), so it is left out. Leave
 * the export out to use every channel.
 */
export const notificationChannels: readonly NotificationChannel[] = ['in_app', 'email']
export type AppNotificationKind = (typeof appNotificationKinds)[number]

// Notification emails use SSSB's template. To send your own HTML instead, export
// `notificationEmailHtml: NotificationEmailHtml` (`@sssb/kit/core/notifications`): it is handed each email's copy
// already translated and HTML-escaped, returns the whole document, and serves the server and the static demo alike.

/** Per-kind payload shapes for the app kinds. There are none, so this contributes nothing to the
 *  intersection the framework builds (`Framework & App`). */
export type AppNotificationPayloadMap = Record<never, never>
