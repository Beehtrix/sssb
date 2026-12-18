import type { Alongside, DbPort } from '../ports/db'
import { family } from './family'

/**
 * DB access for inbound email: the row writes intake performs (insert 'received', update the
 * final status) all go through withTenant, and the recipient's org resolution + the Simulator world list are
 * raw reads of the infra tables, readable across tenants (the org-lookup / listSchedulesForWorld precedents).
 */

/** timestamptz reads back a Date on real pg, a string on pglite — normalise (the webhooks.ts iso). */
function iso(value: unknown): string {
    return value instanceof Date ? value.toISOString() : String(value)
}

export interface ResolvedInboundOrg {
    tenantId: string
    tenantSlug: string
    orgId: string
    orgSlug: string
}

/**
 * Resolve a recipient's tenant and team, the tenant FIRST: a team's slug is unique only within its tenant
 * (`organizations_tenant_slug_unique`), so the slug is looked up in the tenant the address names and nowhere else
 * (safeinsights/sssb#211). Another tenant's teams then cannot receive the mail, make it ambiguous, or take it over
 * by taking a slug a deleted team gave up: a slug freed in one tenant and taken in another is a different address.
 *
 * `tenantSlug` null is the single-tenant shape (`<org-slug>+<handler>@…`, @sssb/kit/core/inbound-email): it names
 * `fixedTenantSlug`, the tenant a fixed tenancy configures (`AUTH_TENANCY=single`), whatever else the table holds;
 * without one, the deployment's only tenant, and nothing while it has two or more, since nothing in the address says
 * which. Under a fixed tenancy an address naming any other tenant reaches nothing: the deployment serves that tenant
 * alone, so no session could see what such mail filed. Null for an unknown tenant or team. Reads the `organizations`/`tenants` infra tables, readable across
 * tenants (the org-lookup precedent): there is no tenant context yet, since this is what finds it.
 */
export async function resolveInboundOrg(
    db: DbPort,
    recipient: { tenantSlug: string | null; orgSlug: string },
    deployment: { fixedTenantSlug: string | null } = { fixedTenantSlug: null },
): Promise<ResolvedInboundOrg | null> {
    await db.ready()
    const fixed = deployment.fixedTenantSlug
    if (fixed !== null && recipient.tenantSlug !== null && recipient.tenantSlug !== fixed) return null
    let tenantSlug = recipient.tenantSlug ?? fixed
    if (tenantSlug === null) {
        const tenants = await db.getDb().selectFrom('tenants').select('slug').limit(2).execute()
        if (tenants.length !== 1) return null
        tenantSlug = tenants[0]!.slug
    }
    const row = await db
        .getDb()
        .selectFrom('organizations')
        .innerJoin('tenants', 'tenants.id', 'organizations.tenant_id')
        .select([
            'organizations.id as org_id',
            'organizations.slug as org_slug',
            'organizations.tenant_id as tenant_id',
            'tenants.slug as tenant_slug',
        ])
        .where('tenants.slug', '=', tenantSlug)
        .where('organizations.slug', '=', recipient.orgSlug)
        .executeTakeFirst()
    if (!row) return null
    return { tenantId: row.tenant_id, tenantSlug: row.tenant_slug, orgId: row.org_id, orgSlug: row.org_slug }
}

export interface InsertInboundInput {
    tenantId: string
    orgId: string | null
    fromEmail: string
    toEmail: string
    subject: string
    bodyText: string
    bodyHtml: string | null
    /** Names the message across deliveries (`inboundMessageKey`, ../inbound-email/intake.ts); null files it regardless. */
    messageKey: string | null
}

/** The row a redelivery found already filed: what the first delivery left in it. */
export interface FiledInboundEmail {
    id: string
    /** `received` (filed, its outcome not recorded), `handled`, `unmatched` or `failed` (migration 0012). */
    status: string
    handler: string | null
    error: string | null
    /** When a delivery called the handler; null while none has (migration 0032). */
    handlerStartedAt: string | null
}

function filedRow(row: {
    id: string
    status: string
    handler: string | null
    error: string | null
    handler_started_at: unknown
}): FiledInboundEmail {
    return {
        id: row.id,
        status: row.status,
        handler: row.handler,
        error: row.error,
        handlerStartedAt: row.handler_started_at === null ? null : iso(row.handler_started_at),
    }
}

/**
 * File a new inbound message as 'received' (tenant-scoped INSERT under RLS). Returns its id, `filed: true`. When the
 * tenant already holds a row with the same `messageKey` (a redelivery, migration 0032), files nothing and returns that
 * row instead, `filed: false`, in the same transaction, so two deliveries at once file one row between them.
 */
export async function insertInboundEmail(
    db: DbPort,
    input: InsertInboundInput,
): Promise<{ id: string; filed: true } | ({ filed: false } & FiledInboundEmail)> {
    return db.withTenant(input.tenantId, async (trx) => {
        const inserted = await trx
            .insertInto('inbound_emails')
            .values({
                tenant_id: input.tenantId,
                org_id: input.orgId,
                from_email: input.fromEmail,
                to_email: input.toEmail,
                subject: input.subject,
                body_text: input.bodyText,
                body_html: input.bodyHtml,
                message_key: input.messageKey,
            })
            .onConflict((conflict) => conflict.columns(['tenant_id', 'message_key']).doNothing())
            .returning('id')
            .executeTakeFirst()
        if (inserted) return { id: inserted.id, filed: true as const }
        // Only a key can conflict: a row with none is always filed (NULLs are distinct in the unique index).
        const existing = await trx
            .selectFrom('inbound_emails')
            .select(['id', 'status', 'handler', 'error', 'handler_started_at'])
            .where('tenant_id', '=', input.tenantId)
            .where('message_key', '=', input.messageKey)
            .executeTakeFirstOrThrow()
        return { filed: false as const, ...filedRow(existing) }
    })
}

/**
 * Record an inbound message's final intake outcome (the granted in-place UPDATE under RLS). `alongside` runs in the same
 * transaction, after the update: the outcome's audit row.
 */
export async function setInboundStatus(
    db: DbPort,
    tenantId: string,
    id: string,
    update: { status: 'handled' | 'unmatched' | 'failed'; handler: string | null; error: string | null },
    alongside?: Alongside<{ id: string }>,
): Promise<void> {
    await db.withTenant(tenantId, async (trx) => {
        await trx
            .updateTable('inbound_emails')
            .set({ status: update.status, handler: update.handler, error: update.error })
            .where('id', '=', id)
            .execute()
        await alongside?.(trx, { id })
    })
}

/**
 * Claims the right to call a filed message's handler: stamps `handler_started_at` on a row still `received` that no
 * delivery has claimed. Intake calls it just before the handler, so of two deliveries only one runs it, and a row left
 * `received` and unclaimed (its delivery died, or lost its answer, after filing it) is one whose handler never ran,
 * which a redelivery may run. Answers `claimed: true`, or the row as it stands when another delivery holds the claim
 * or has recorded the outcome.
 */
export async function claimInboundRun(
    db: DbPort,
    tenantId: string,
    id: string,
): Promise<{ claimed: true } | { claimed: false; row: FiledInboundEmail }> {
    return db.withTenant(tenantId, async (trx) => {
        const claimed = await trx
            .updateTable('inbound_emails')
            .set({ handler_started_at: family.currentTime() })
            .where('id', '=', id)
            .where('status', '=', 'received')
            .where('handler_started_at', 'is', null)
            .returning('id')
            .executeTakeFirst()
        if (claimed) return { claimed: true as const }
        const row = await trx
            .selectFrom('inbound_emails')
            .select(['id', 'status', 'handler', 'error', 'handler_started_at'])
            .where('id', '=', id)
            .executeTakeFirstOrThrow()
        return { claimed: false as const, row: filedRow(row) }
    })
}

/**
 * `setInboundStatus`, only on a row whose outcome was never recorded (still `received`); `alongside` runs in the same
 * transaction only when it did. Returns the row as it then stands, `changed` saying whether this call recorded it: a row
 * another delivery has recorded meanwhile is left as it is. Intake records with it every outcome that a delivery
 * decides without running the handler (no handler for the address; `outcome-unknown`), so two deliveries never both
 * record one. The outcome of a handler's run is recorded unconditionally (`setInboundStatus`), over such a mark.
 */
export async function setInboundStatusIfReceived(
    db: DbPort,
    tenantId: string,
    id: string,
    update: { status: 'handled' | 'unmatched' | 'failed'; handler: string | null; error: string | null },
    alongside?: Alongside<{ id: string }>,
): Promise<{ changed: boolean; row: FiledInboundEmail }> {
    return db.withTenant(tenantId, async (trx) => {
        const changed = await trx
            .updateTable('inbound_emails')
            .set({ status: update.status, handler: update.handler, error: update.error })
            .where('id', '=', id)
            .where('status', '=', 'received')
            .returning(['id', 'status', 'handler', 'error', 'handler_started_at'])
            .executeTakeFirst()
        if (changed) {
            await alongside?.(trx, { id })
            return { changed: true, row: filedRow(changed) }
        }
        const row = await trx
            .selectFrom('inbound_emails')
            .select(['id', 'status', 'handler', 'error', 'handler_started_at'])
            .where('id', '=', id)
            .executeTakeFirstOrThrow()
        return { changed: false, row: filedRow(row) }
    })
}

export interface WorldInboundEmail {
    id: string
    toEmail: string
    fromEmail: string
    subject: string
    status: string
    handler: string | null
    error: string | null
    createdAt: string
    tenantSlug: string
    orgSlug: string | null
}

/**
 * Every inbound message across ALL tenants, newest-first — the Simulator Mail-tab inbound view. A raw
 * cross-tenant read (the listDeliveriesForWorld precedent), reaching past the tenant RLS scope on
 * purpose; the route gates it to simulated mode. Left-joins organizations so an org-less row still lists.
 */
export async function listInboundForWorld(db: DbPort): Promise<WorldInboundEmail[]> {
    await db.ready()
    const rows = await db
        .getDb()
        .selectFrom('inbound_emails as i')
        .innerJoin('tenants', 'tenants.id', 'i.tenant_id')
        .leftJoin('organizations', 'organizations.id', 'i.org_id')
        .select([
            'i.id as id',
            'i.to_email as to_email',
            'i.from_email as from_email',
            'i.subject as subject',
            'i.status as status',
            'i.handler as handler',
            'i.error as error',
            'i.created_at as created_at',
            'tenants.slug as tenant_slug',
            'organizations.slug as org_slug',
        ])
        .orderBy('i.created_at', 'desc')
        .execute()
    return rows.map((r) => ({
        id: r.id,
        toEmail: r.to_email,
        fromEmail: r.from_email,
        subject: r.subject,
        status: r.status,
        handler: r.handler,
        error: r.error,
        createdAt: iso(r.created_at),
        tenantSlug: r.tenant_slug,
        orgSlug: r.org_slug ?? null,
    }))
}

/**
 * How many inbound messages the world holds, across ALL tenants: the Simulator's bound on what a hosted demo's
 * visitors may compose (safeinsights/sssb#203). The same raw cross-tenant read as {@link listInboundForWorld}.
 */
export async function countInboundForWorld(db: DbPort): Promise<number> {
    await db.ready()
    const row = await db
        .getDb()
        .selectFrom('inbound_emails')
        .select((eb) => eb.fn.countAll<string | number>().as('count'))
        .executeTakeFirst()
    return Number(row?.count ?? 0)
}
