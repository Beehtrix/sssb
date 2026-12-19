import { type Kysely, sql } from 'kysely'

/**
 * Sign-in rows on the audit trail (safeinsights/sssb#959, safeinsights/sssb#108): two partial indexes on `audit_events`,
 * each over one verb's rows alone.
 *
 * - `audit_events_sign_in_session_key`, UNIQUE on `(tenant_id, org_id, (detail->>'session'))` where `action` is
 *   `sign-in.succeeded`: a browser session is recorded once per team, however many requests, processes or servers see
 *   it first at the same moment. The writer (../sign-ins.ts) inserts with `ON CONFLICT DO NOTHING`, which needs only the
 *   INSERT `app_user` already holds (0008), so the trail stays append-only: no UPDATE or DELETE is granted. The key
 *   holds the tenant, so a session hash another tenant also holds is that tenant's own row, and a conflict can only ever
 *   be met with a row of the writer's own tenant. A row with no `session` in its detail is never in conflict (NULLs are
 *   distinct).
 * - `audit_events_sign_in_failed_idx` on `(tenant_id, credential_id, at)` where `action` is `sign-in.failed`: the
 *   writer's rate limit asks, before each such row, whether the token already has one in the last 15 minutes, and this
 *   answers from the refused tokens' rows alone, never by reading the tenant's trail.
 *
 * Plain `CREATE INDEX`, as 0029's (its header says why). A partial index holds only its verb's rows, but building it
 * still reads the whole of `audit_events`, and writes to the trail wait while each builds. SSSB wrote neither verb
 * before this release; an app that wrote `sign-in.succeeded` itself, with one session twice in a team, fails the unique
 * index (its release note says how to move such rows first). It names the objects it creates (the order-independence
 * rule in ./index.ts). The proofs are ../sign-ins-proofs.ts.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
    await sql`
        CREATE UNIQUE INDEX audit_events_sign_in_session_key
        ON public.audit_events (tenant_id, org_id, (detail->>'session'))
        WHERE action = 'sign-in.succeeded'
    `.execute(db)
    await sql`
        CREATE INDEX audit_events_sign_in_failed_idx
        ON public.audit_events (tenant_id, credential_id, at)
        WHERE action = 'sign-in.failed'
    `.execute(db)
}

export async function down(db: Kysely<unknown>): Promise<void> {
    await sql`DROP INDEX IF EXISTS public.audit_events_sign_in_failed_idx`.execute(db)
    await sql`DROP INDEX IF EXISTS public.audit_events_sign_in_session_key`.execute(db)
}
