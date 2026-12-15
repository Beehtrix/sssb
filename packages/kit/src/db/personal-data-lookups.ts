import type { Transaction } from 'kysely'
import type { DbPort } from '../ports/db'
import { OPEN_PERSONAL_DATA_REQUEST_STATES, type PersonalDataRequestState } from './personal-data'
import type { DB } from './schema'

/**
 * The reads the personal-data request service needs beside `./personal-data.ts` (safeinsights/sssb#101): which tenant a
 * request is in, the tenant's orgs, the person's export requests, and the org a request was opened from. Internal: the
 * service (`@sssb/kit/server-lib/personal-data`) is the only caller.
 */

/** The tenant's slug, by its id: the auth port names a tenant by slug. Null when there is no such tenant. */
export async function tenantSlugForId(db: DbPort, tenantId: string): Promise<string | null> {
    // The tenant-less `tenants` infra table, read as `tenantIdForSlug` (./tenant-lookup.ts) reads it.
    await db.ready()
    const row = await db.getDb().selectFrom('tenants').select('slug').where('id', '=', tenantId).executeTakeFirst()
    return row?.slug ?? null
}

/**
 * The tenant's own orgs, read inside `withTenant` and filtered by the tenant as well, in slug order. Their slugs are
 * what the auth port's personal-data methods are confined to, so a revocation or a removal never leaves the tenant.
 */
export async function tenantOrgs(db: DbPort, tenantId: string): Promise<{ id: string; slug: string }[]> {
    return db.withTenant(tenantId, (trx) => tenantOrgsIn(trx, tenantId))
}

/** {@link tenantOrgs}, read through the tenant transaction the caller already has open. */
export async function tenantOrgsIn(trx: Transaction<DB>, tenantId: string): Promise<{ id: string; slug: string }[]> {
    return trx
        .selectFrom('organizations')
        .select(['id', 'slug'])
        .where('tenant_id', '=', tenantId)
        .orderBy('slug', 'asc')
        .execute()
}

/**
 * Every export request that still names the person, whatever its state, with its copy's key: an erasure deletes the
 * copies of each, and drops the open and done ones.
 */
export async function exportsOfPerson(
    db: DbPort,
    tenantId: string,
    subjectUserId: string,
): Promise<{ id: string; state: PersonalDataRequestState; artifactKey: string | null }[]> {
    const rows = await db.withTenant(tenantId, (trx) =>
        trx
            .selectFrom('personal_data_requests')
            .select(['id', 'state', 'artifact_key'])
            .where('tenant_id', '=', tenantId)
            .where('kind', '=', 'export')
            .where('subject_user_id', '=', subjectUserId)
            .orderBy('created_at', 'asc')
            .orderBy('id', 'asc')
            .execute(),
    )
    return rows.map((row) => ({
        id: row.id,
        state: row.state as PersonalDataRequestState,
        artifactKey: row.artifact_key,
    }))
}

/**
 * The org a request was opened from: the org of its first `<event>` audit row (the `-requested` one), found by the
 * request's id. Null when there is none (a request opened by something that records no such event).
 */
export async function auditedRequestOrg(
    db: DbPort,
    tenantId: string,
    requestId: string,
    action: string,
): Promise<string | null> {
    return db.withTenant(tenantId, (trx) => auditedRequestOrgIn(trx, tenantId, requestId, action))
}

/** {@link auditedRequestOrg}, read through the tenant transaction the caller already has open. */
export async function auditedRequestOrgIn(
    trx: Transaction<DB>,
    tenantId: string,
    requestId: string,
    action: string,
): Promise<string | null> {
    const row = await trx
        .selectFrom('audit_events')
        .select('org_id')
        .where('tenant_id', '=', tenantId)
        .where('subject_type', '=', 'PersonalDataRequest')
        .where('subject_id', '=', requestId)
        .where('action', '=', action)
        .orderBy('at', 'asc')
        .orderBy('id', 'asc')
        .limit(1)
        .executeTakeFirst()
    return row?.org_id ?? null
}

/**
 * Who in `orgId` already holds an in-app notice of `kind` about the request (its payload's `requestId`): the record of
 * whom a report that must go out once, to each, has reached (`personal-data.erasure-stuck`, safeinsights/sssb#568). The
 * kind is delivered in-app whatever the app's channels say, so its row is there for everyone it reached.
 */
export async function notifiedOfRequest(
    db: DbPort,
    tenantId: string,
    orgId: string,
    kind: string,
    requestId: string,
): Promise<Set<string>> {
    const rows = await db.withTenant(tenantId, (trx) =>
        trx
            .selectFrom('notifications')
            .select(['recipient_user_id', 'payload'])
            .where('tenant_id', '=', tenantId)
            .where('org_id', '=', orgId)
            .where('kind', '=', kind)
            .execute(),
    )
    // Matched here rather than in SQL, which would be engine SQL (the database family's fence): an org holds few
    // notices of one such kind.
    return new Set(
        rows
            .filter((row) => (row.payload as { requestId?: unknown } | null)?.requestId === requestId)
            .map((row) => row.recipient_user_id),
    )
}

/**
 * The tenant's open erase requests, each with its subject and addresses, oldest first and with no cap: the few an
 * erasure without an account converges on or is refused beside (`requestErasureWithoutAccount`). Matched by address in
 * TypeScript, as an array overlap in SQL would be engine SQL.
 */
export async function openErasures(
    db: DbPort,
    tenantId: string,
): Promise<{ id: string; subjectUserId: string | null; subjectEmails: string[] }[]> {
    const rows = await db.withTenant(tenantId, (trx) =>
        trx
            .selectFrom('personal_data_requests')
            .select(['id', 'subject_user_id', 'subject_emails'])
            .where('tenant_id', '=', tenantId)
            .where('kind', '=', 'erase')
            .where('state', 'in', OPEN_PERSONAL_DATA_REQUEST_STATES)
            .orderBy('created_at', 'asc')
            .orderBy('id', 'asc')
            .execute(),
    )
    return rows.map((row) => ({
        id: row.id,
        subjectUserId: row.subject_user_id,
        subjectEmails: (row.subject_emails ?? []).map((email) => email.toLowerCase()),
    }))
}

/** The details of a request's `<event>` audit rows, oldest first (each a parsed object; one with none is `{}`). */
export async function auditDetails(
    db: DbPort,
    tenantId: string,
    requestId: string,
    action: string,
): Promise<Record<string, unknown>[]> {
    const rows = await db.withTenant(tenantId, (trx) =>
        trx
            .selectFrom('audit_events')
            .select('detail')
            .where('tenant_id', '=', tenantId)
            .where('subject_type', '=', 'PersonalDataRequest')
            .where('subject_id', '=', requestId)
            .where('action', '=', action)
            .orderBy('at', 'asc')
            .orderBy('id', 'asc')
            .execute(),
    )
    return rows.map((row) => {
        const detail: unknown = typeof row.detail === 'string' ? JSON.parse(row.detail) : row.detail
        return typeof detail === 'object' && detail !== null ? (detail as Record<string, unknown>) : {}
    })
}
