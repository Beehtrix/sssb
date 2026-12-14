import type { MessageTree } from '@sssb/kit/i18n/messages'

/**
 * The APP's i18n registration (the seam side of @sssb/kit/i18n/namespaces.ts, ADR-0012). The catalogs are
 * PHYSICALLY split along the namespace partition: the framework owns FRAMEWORK_NAMESPACES in
 * `packages/kit/src/i18n/messages/*.json`; this app owns APP_NAMESPACES in `apps/showcase/messages/*.json`.
 * Together they partition the composed catalog (DISJOINT + exhaustive), enforced by
 * the conformance suite's `i18n-partition` check (src/sssb.conformance.test.ts). The catalog also overrides a framework
 * message under its framework namespace (not listed here): `auth.signInSubtitle`, the developer-facing subtitle this
 * demonstration app keeps on its sign-in screen.
 *
 * `actors`, `appNotifications`, `tours` and `presets` are here because the copy for an app-registered
 * Simulator actor, notification kind, walkthrough and demo preset belongs to the app that
 * registered it — the framework renders those surfaces but is handed finished strings (actors),
 * told which namespace to resolve in (notifications), or given a fully-qualified key to resolve with
 * the root translator (tours, presets). A real adopter replaces this list — and the catalogs — with its own.
 */
export const APP_NAMESPACES = [
    'welcome',
    'dashboard',
    'nav',
    'tickets',
    // A ticket's own page, and the app's account page that holds SSSB's security screen (src/components).
    'ticketPage',
    'account',
    'jobs',
    'escalations',
    'attachments',
    'actors',
    'appNotifications',
    'tours',
    'presets',
    'personalDataSections',
    // Labels for this app's own audit verbs (`@sssb/kit/core/audit` reads `auditActions.<verb>`).
    'auditActions',
    // Labels for this app's groups of verbs in the audit list's filter (`auditGroups.<id>`, ./audit.ts).
    'auditGroups',
] as const

/**
 * The app's catalog for one locale. Framework code (the next-intl request config, the parity tests)
 * reaches the app's messages ONLY through this loader — the seam's one message door.
 */
export async function loadAppMessages(locale: string): Promise<MessageTree> {
    return (await import(`../../messages/${locale}.json`)).default as MessageTree
}
