import { type Kysely, sql } from 'kysely'

/**
 * Audit retention: the one way a row leaves `audit_events` (safeinsights/sssb#982). The trail is append-only for
 * `app_user` (0008: SELECT and INSERT, nothing else), and stays so. A deployment that keeps its trail for a bounded
 * period sets `AUDIT_RETENTION_DAYS`, and the scheduled tick deletes what is older (../../server-lib/audit-retention.ts), through this
 * function and nothing else.
 *
 * `public.sssb_purge_audit_events(p_cutoff timestamptz, p_limit integer) RETURNS jsonb`:
 *
 * - deletes, in the tenant the transaction names (`app.current_tenant`, as `withTenant` sets it, and as the tick sets
 *   it without switching role), at most `p_limit` of its rows whose `at` is before `p_cutoff`, the oldest first, and
 *   returns, for each org it deleted from, how many rows (`deleted`) and how many of them were not themselves
 *   `audit.purged` rows (`others`): `{ "<org id>": { "deleted": 3, "others": 2 } }` (`{}` for none). The tick records a
 *   purge only where `others` is above zero, so the purge's own rows, which age out too, never keep it recording;
 * - spares the rows about a personal-data request (`subject_type` `PersonalDataRequest`, `subject_id` its id) that is
 *   still open, or finished with a run still due (an export's copy waiting to expire, an ended one's cleanup): the
 *   personal-data service reads a request's own events as its state (`../personal-data-lookups.ts`: whether its hold
 *   was announced, its start recorded, what a replay found), so deleting them under a long hold would restart the hold
 *   at every run. They go at their age once the request has nothing left to run (`done`, `cancelled` or `expired`, with
 *   no run due);
 * - refuses with no tenant set, a null cut-off, and a limit outside 1 to 10,000, so one call is one bounded statement,
 *   and refuses a caller whose session has switched role (`role` is not `none`), as every request transaction has;
 * - skips a row another transaction holds (`FOR UPDATE SKIP LOCKED`: an erasure rewriting it, or a second tick purging
 *   the same tenant), which a later call takes, so two overlapping ticks never wait on each other nor count a row twice;
 * - names the tenant in its own WHERE as well as through the policy, since a definer that is a superuser or bypasses
 *   row-level security (a pglite world, a superuser's contract pass) is not held by the policy.
 *
 * WHO MAY CALL IT: its owner, the role that ran this migration, which is the role the server connects as (the raw
 * handle the inbound webhooks' replay store writes through: `webhook_replay_claims`, 0035; under `SssbApp` the migrator
 * and the server use one secret). EXECUTE is revoked from PUBLIC and
 * `app_user` and granted to nobody, and the function refuses a session that has switched role besides, so `app_user`, and every request transaction, can never call it: a route cannot purge the trail
 * by any path, early or late. The coverage check (../rls-coverage.ts) sees no door, since `app_user` cannot execute it,
 * and fails, on any database it runs against, the day anything grants it one (it is not among SSSB's own exposed
 * definers). It is `SECURITY DEFINER` so
 * that what it does, and as whom, is fixed here whoever is later granted EXECUTE; its `search_path` is pinned. Its
 * cut-off is the caller's, not a floor of its own: the only caller is the owner, who could delete the rows directly,
 * so the floor (`AUDIT_RETENTION_MIN_DAYS`) is checked where the setting is read (../../adapters/audit-retention.ts).
 *
 * The index `audit_events_tenant_at_idx` on `(tenant_id, at, id)` lets each call find the tenant's oldest rows without
 * reading the tenant's trail, on every tick, whether or not anything is old enough. A plain `CREATE INDEX`, as 0029's
 * (its header says why). The proofs are ../audit-retention-proofs.ts.
 *
 * It names the objects it creates (the order-independence rule in ./index.ts).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
    await db.schema
        .createIndex('audit_events_tenant_at_idx')
        .on('audit_events')
        .columns(['tenant_id', 'at', 'id'])
        .execute()

    await sql`
        CREATE FUNCTION public.sssb_purge_audit_events(p_cutoff timestamptz, p_limit integer)
        RETURNS jsonb
        LANGUAGE plpgsql
        SECURITY DEFINER
        SET search_path = pg_catalog, pg_temp
        AS $fn$
        DECLARE
            v_tenant uuid := NULLIF(pg_catalog.current_setting('app.current_tenant', true), '')::uuid;
            v_counts jsonb;
        BEGIN
            IF v_tenant IS NULL THEN
                RAISE EXCEPTION 'sssb_purge_audit_events: no tenant is set (app.current_tenant)'
                    USING ERRCODE = 'insufficient_privilege';
            END IF;
            -- Never from a request transaction, whatever a grant says: there the session has switched to app_user
            -- (withTenant's role), which a definer's call leaves as it was. Only a caller that switched to no role,
            -- the owner's own connection, gets past this.
            IF pg_catalog.current_setting('role', true) IS DISTINCT FROM 'none' THEN
                RAISE EXCEPTION 'sssb_purge_audit_events: only the database owner''s own connection may call it, never one that has switched role'
                    USING ERRCODE = 'insufficient_privilege';
            END IF;
            IF p_cutoff IS NULL OR p_limit IS NULL OR p_limit < 1 OR p_limit > 10000 THEN
                RAISE EXCEPTION 'sssb_purge_audit_events: the cut-off must be set and the limit between 1 and 10000'
                    USING ERRCODE = 'invalid_parameter_value';
            END IF;

            WITH doomed AS (
                SELECT e.id FROM public.audit_events e
                WHERE e.tenant_id = v_tenant AND e.at < p_cutoff
                  -- A personal-data request reads its own events as state (its hold announced, its start recorded, a
                  -- replay's findings): they stay while the request is open or still has a run due.
                  -- Uncorrelated, so it is read once per call and hashed, on every Postgres version; COALESCE keeps a
                  -- row with no subject id deletable. The finished states are named, not the open ones, so a state
                  -- added later keeps its rows until this learns it.
                  AND NOT (e.subject_type = 'PersonalDataRequest' AND COALESCE(e.subject_id IN (
                      SELECT r.id::text FROM public.personal_data_requests r
                      WHERE r.tenant_id = v_tenant
                        AND (r.state NOT IN ('done', 'cancelled', 'expired') OR r.next_run_at IS NOT NULL)), false))
                ORDER BY e.at, e.id
                LIMIT p_limit
                FOR UPDATE SKIP LOCKED
            ), gone AS (
                DELETE FROM public.audit_events e
                USING doomed d
                WHERE e.id = d.id AND e.tenant_id = v_tenant AND e.at < p_cutoff
                RETURNING e.org_id, e.action
            )
            SELECT COALESCE(pg_catalog.jsonb_object_agg(c.org_id::text,
                       pg_catalog.jsonb_build_object('deleted', c.n, 'others', c.others)), '{}'::jsonb) INTO v_counts
            FROM (SELECT g.org_id, pg_catalog.count(*) AS n,
                         pg_catalog.count(*) FILTER (WHERE g.action <> 'audit.purged') AS others
                  FROM gone g GROUP BY g.org_id) c;

            RETURN v_counts;
        END
        $fn$
    `.execute(db)

    // From app_user too: a default privilege set outside SSSB's migrations could have granted it one on creation.
    await sql`REVOKE ALL ON FUNCTION public.sssb_purge_audit_events(timestamptz, integer) FROM PUBLIC, app_user`.execute(
        db,
    )
}

export async function down(db: Kysely<unknown>): Promise<void> {
    await sql`DROP FUNCTION IF EXISTS public.sssb_purge_audit_events(timestamptz, integer)`.execute(db)
    await db.schema.dropIndex('audit_events_tenant_at_idx').ifExists().execute()
}
