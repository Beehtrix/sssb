/**
 * What the framework's part of a person's copy of their data holds (safeinsights/sssb#101, ADR-0016 decision 6): its
 * sections, in the order the copy lists them, and the columns each section's rows carry, in order. One list for both
 * builders of a copy: the server's (`../db/personal-data-export.ts`, which says why each column left out is left out)
 * and the static demo's (`../demo-static/personal-data-twin.ts`), which fills what its world does not keep with null.
 * Each builds every row with {@link exportRow}, so a row holds exactly its section's columns: never a notification's
 * `payload` or an audit row's `subject_id`, which name other people.
 */

/** The framework's sections, in the order the copy lists them. */
export const FRAMEWORK_EXPORT_SECTIONS = [
    'notifications',
    'notificationPreferences',
    'agreements',
    'activity',
    'jobs',
    'schedules',
    'webhookEndpoints',
    'inboundMail',
    'peopleDirectory',
    'personalTokens',
] as const
export type FrameworkExportSection = (typeof FRAMEWORK_EXPORT_SECTIONS)[number]

/** The columns of each section's rows, in order: what a copy says about the person, and nothing else. */
export const FRAMEWORK_EXPORT_COLUMNS = {
    notifications: ['org_id', 'kind', 'read_at', 'created_at'],
    notificationPreferences: ['org_id', 'kind', 'channel', 'enabled', 'updated_at'],
    agreements: ['kind', 'title', 'version', 'accepted_at', 'metadata'],
    activity: ['org_id', 'action', 'subject_type', 'credential_kind', 'at'],
    jobs: ['id', 'org_id', 'kind', 'status', 'attempt', 'created_at', 'updated_at'],
    schedules: ['id', 'org_id', 'kind', 'enabled', 'next_run_at', 'created_at'],
    webhookEndpoints: ['id', 'org_id', 'url', 'event_kinds', 'enabled', 'created_at'],
    inboundMail: ['id', 'org_id', 'from_email', 'subject', 'body_text', 'body_html', 'status', 'received_at'],
    peopleDirectory: ['org_id', 'name', 'email', 'first_seen_at', 'last_seen_at'],
    personalTokens: ['org_id', 'label', 'created_at', 'expires_at', 'last_used_at', 'revoked_at', 'revoked_reason'],
} as const satisfies Record<FrameworkExportSection, readonly string[]>

/** One row of `S`: a value for each of its columns, and no other key. */
export type FrameworkExportRow<S extends FrameworkExportSection> = {
    [C in (typeof FRAMEWORK_EXPORT_COLUMNS)[S][number]]: unknown
}

/**
 * A row of section `S`, holding exactly its columns in their order: what both builders make every row with. The type
 * asks for every column (an object literal with another key fails to compile); at run time a key that is not a
 * column is dropped, so nothing outside the list reaches a copy whatever a caller passes.
 */
export function exportRow<S extends FrameworkExportSection>(
    section: S,
    values: FrameworkExportRow<S>,
): Record<string, unknown> {
    const given = values as Record<string, unknown>
    const row: Record<string, unknown> = {}
    for (const column of FRAMEWORK_EXPORT_COLUMNS[section]) row[column] = given[column]
    return row
}
