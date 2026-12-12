import type { NotificationChannel, NotificationCopy } from '@sssb/kit/core/notifications'

/**
 * The APP's notification kinds (the seam side of @sssb/kit/core/notifications.ts, ADR-0012). The framework
 * owns the channels, the resolver, and its own kinds (org.invited, job.completed).
 *
 * EMPTY REGISTRATION: no app kinds. The bell, the prefs screen and the email fan-out all keep working
 * on the framework's kinds.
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

/**
 * Copy mapping for the app kinds. Unreachable by construction: the framework's `default:` case
 * delegates here only for a kind outside its own union, and this app registers none — so both
 * parameters are `never`. Returning one is the type-safe way to say "cannot happen"; inventing a
 * placeholder NotificationCopy would be a lie the compiler could not check.
 *
 * Worth naming as a rough edge in the seam: an app that registers zero notification kinds still has
 * to write this function, because the framework calls it unconditionally from the switch's default.
 */
export function appNotificationCopy(
    kind: AppNotificationKind,
    payload: AppNotificationPayloadMap[AppNotificationKind],
): NotificationCopy {
    return payload ?? kind
}
