/**
 * The FRAMEWORK's reserved i18n namespaces — the top-level keys of the framework catalog
 * (`./messages/*.json`) that the framework owns: shell chrome, auth, profile, org, events, errors,
 * banner, simulator, invite acceptance, email templates, the job-status timeline, and the layered
 * subsystems (agreements, messages/sms, notifications, webhooks), and a person's copy of their data (`personalData`:
 * its README and the framework's sections; an app's own sections are labelled in its `personalDataSections`), and the
 * audit trail's labels (`auditTrail`: SSSB's own verbs; an app's are in its `auditActions`), and its list's (`auditList`:
 * SSSB's verb groups and a machine actor; an app's groups are in its `auditGroups`). The app's namespaces register through
 * the seam (src/app-config/messages.ts APP_NAMESPACES) and live in the host's `messages/*.json`.
 *
 * FRAMEWORK and APP namespaces are DISJOINT and together partition the composed catalog — enforced by
 * the conformance suite's `i18n-partition` check (../testing/conformance/i18n.ts), in every app. That partition is PHYSICAL (ADR-0012): two catalogs, composed at
 * every load site (./messages.ts), the app's over the framework's. The app's catalog may also hold a framework namespace
 * to override keys in it (safeinsights/sssb#517); the namespace stays the framework's.
 *
 * `jobTimeline` resolves the old `jobs` caveat: the status labels the framework's JobTimeline renders
 * are framework copy, so they split into their own namespace at the catalog split; the app's `jobs`
 * namespace kept the export-card copy.
 */
export const FRAMEWORK_NAMESPACES = [
    'shell',
    'auth',
    'profile',
    'org',
    'timeZone',
    'events',
    'errors',
    'banner',
    'simulator',
    'acceptInvite',
    'email',
    'agreements',
    'messages',
    'notifications',
    'webhooks',
    'jobTimeline',
    'personalData',
    'yourData',
    'personalTokens',
    'cliLogin',
    'deviceLogin',
    'personalDataRequests',
    'heldNotice',
    'auditTrail',
    'auditList',
] as const
