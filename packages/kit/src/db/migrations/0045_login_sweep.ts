import { type Kysely, sql } from 'kysely'

/**
 * The login sweep (safeinsights/sssb#1003): the scheduled tick deletes what the command-line logins leave behind once
 * nothing can use it (../../server-lib/login-sweep.ts). Until now an untraded code of phase 2 (`cli_login_codes`, 0040)
 * stayed in the table after it expired, until its person approved again or was erased; phase 3's device requests
 * (`device_logins`, 0043) were deleted only by a poll that saw their end, or with their person, and its rate windows
 * (`device_login_rates`) only by an erasure, which deletes its person's lookup window.
 *
 * `public.sssb_sweep_logins(p_limit integer) RETURNS jsonb`:
 *
 * - deletes, in the tenant the transaction names (`app.current_tenant`, as the tick sets it without switching role), at
 *   most `p_limit` rows of each of the three tables, the longest dead first, and returns how many of each:
 *   `{ "cli_login_codes": 2, "device_logins": 0, "device_login_rates": 7 }`;
 * - a code or a device request goes once it expired more than fifteen minutes ago (the GRACE), judged by the
 *   database's clock, which is what the trade and the poll judge expiry by. Neither can use a row past its expiry (the
 *   trade answers an expired code as an unknown one; a poll of an expired request answers `expired_token`, approved or
 *   not), so the grace is only for what is in flight: a poll that read an approval just before the expiry and claims
 *   it a moment after, and a CLI polling at its slowest interval (sixty seconds), which still hears `expired_token`
 *   rather than `invalid_grant`. A decided request the CLI never collected goes with the rest: an approval past its
 *   expiry can never become a token, so keeping it longer would keep only the person's id;
 * - a rate window goes once it began more than fifteen minutes ago. Every window the device login counts in is a
 *   minute long, and none may be longer than ten (`RATE_WINDOW_MAX_MS`, ../device-logins.ts, refuses one), so it has
 *   been closed at least five minutes and counts nothing any more;
 * - refuses with no tenant set and a limit outside 1 to 10,000, so one call is three bounded statements, and refuses a
 *   caller whose session has switched role (`role` is not `none`), as every request transaction has;
 * - skips a row another transaction holds (`FOR UPDATE SKIP LOCKED`): an erasure deleting its person's rows, which
 *   holds them until its pass commits, a trade or a poll taking its own, or a second tick sweeping the same tenant. A
 *   later call takes what it skipped, so the sweep never waits on an erasure, and two ticks never on each other;
 * - names the tenant in its own WHERE as well as through the policy, since a definer that is a superuser or bypasses
 *   row-level security (a pglite world, a superuser's contract pass) is not held by the policy.
 *
 * WHO MAY CALL IT: its owner, the role that ran this migration, which is the role the server connects as, exactly as
 * 0038's `sssb_purge_audit_events` (its header says why that is the tick's connection). EXECUTE is revoked from PUBLIC
 * and `app_user` and granted to nobody, and the function refuses a session that has switched role besides. Not a grant
 * of DELETE: `app_user` has DELETE on all three already, but skipping a locked row takes `FOR UPDATE`, which needs
 * UPDATE on the table, and 0040 gives `app_user` none on `cli_login_codes` on purpose (nothing may change what a
 * person approved). Nor would a route need the sweep. The coverage check (../rls-coverage.ts) sees no door, since
 * `app_user` cannot execute it.
 *
 * Each table gets an index on `(tenant_id, expires_at)` or `(tenant_id, window_start)`, so a call finds a tenant's dead
 * rows without reading the live ones, on every tick, whether or not there are any. Plain `CREATE INDEX`, as 0029's (its
 * header says why). The proofs are ../login-sweep-proofs.ts.
 *
 * It names the objects it creates (the order-independence rule in ./index.ts).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
    await db.schema
        .createIndex('cli_login_codes_tenant_expires_idx')
        .on('cli_login_codes')
        .columns(['tenant_id', 'expires_at'])
        .execute()
    await db.schema
        .createIndex('device_logins_tenant_expires_idx')
        .on('device_logins')
        .columns(['tenant_id', 'expires_at'])
        .execute()
    await db.schema
        .createIndex('device_login_rates_tenant_window_idx')
        .on('device_login_rates')
        .columns(['tenant_id', 'window_start'])
        .execute()

    await sql`
        CREATE FUNCTION public.sssb_sweep_logins(p_limit integer)
        RETURNS jsonb
        LANGUAGE plpgsql
        SECURITY DEFINER
        SET search_path = pg_catalog, pg_temp
        AS $fn$
        DECLARE
            v_tenant uuid := NULLIF(pg_catalog.current_setting('app.current_tenant', true), '')::uuid;
            -- The grace past an expiry, and past a rate window's start: the header says why fifteen minutes.
            v_cutoff timestamptz := pg_catalog.now() - interval '15 minutes';
            v_codes integer;
            v_requests integer;
            v_rates integer;
        BEGIN
            IF v_tenant IS NULL THEN
                RAISE EXCEPTION 'sssb_sweep_logins: no tenant is set (app.current_tenant)'
                    USING ERRCODE = 'insufficient_privilege';
            END IF;
            -- Never from a request transaction, whatever a grant says: there the session has switched to app_user
            -- (withTenant's role), which a definer's call leaves as it was. Only a caller that switched to no role,
            -- the owner's own connection, gets past this.
            IF pg_catalog.current_setting('role', true) IS DISTINCT FROM 'none' THEN
                RAISE EXCEPTION 'sssb_sweep_logins: only the database owner''s own connection may call it, never one that has switched role'
                    USING ERRCODE = 'insufficient_privilege';
            END IF;
            IF p_limit IS NULL OR p_limit < 1 OR p_limit > 10000 THEN
                RAISE EXCEPTION 'sssb_sweep_logins: the limit must be between 1 and 10000'
                    USING ERRCODE = 'invalid_parameter_value';
            END IF;

            WITH doomed AS (
                SELECT c.id FROM public.cli_login_codes c
                WHERE c.tenant_id = v_tenant AND c.expires_at < v_cutoff
                ORDER BY c.expires_at, c.id
                LIMIT p_limit
                FOR UPDATE SKIP LOCKED
            )
            DELETE FROM public.cli_login_codes c
            USING doomed d
            WHERE c.id = d.id AND c.tenant_id = v_tenant AND c.expires_at < v_cutoff;
            GET DIAGNOSTICS v_codes = ROW_COUNT;

            WITH doomed AS (
                SELECT r.id FROM public.device_logins r
                WHERE r.tenant_id = v_tenant AND r.expires_at < v_cutoff
                ORDER BY r.expires_at, r.id
                LIMIT p_limit
                FOR UPDATE SKIP LOCKED
            )
            DELETE FROM public.device_logins r
            USING doomed d
            WHERE r.id = d.id AND r.tenant_id = v_tenant AND r.expires_at < v_cutoff;
            GET DIAGNOSTICS v_requests = ROW_COUNT;

            WITH doomed AS (
                SELECT w.bucket, w.window_start FROM public.device_login_rates w
                WHERE w.tenant_id = v_tenant AND w.window_start < v_cutoff
                ORDER BY w.window_start, w.bucket
                LIMIT p_limit
                FOR UPDATE SKIP LOCKED
            )
            DELETE FROM public.device_login_rates w
            USING doomed d
            WHERE w.tenant_id = v_tenant AND w.bucket = d.bucket AND w.window_start = d.window_start
              AND w.window_start < v_cutoff;
            GET DIAGNOSTICS v_rates = ROW_COUNT;

            RETURN pg_catalog.jsonb_build_object(
                'cli_login_codes', v_codes, 'device_logins', v_requests, 'device_login_rates', v_rates);
        END
        $fn$
    `.execute(db)

    // From app_user too: a default privilege set outside SSSB's migrations could have granted it one on creation.
    await sql`REVOKE ALL ON FUNCTION public.sssb_sweep_logins(integer) FROM PUBLIC, app_user`.execute(db)
}

export async function down(db: Kysely<unknown>): Promise<void> {
    await sql`DROP FUNCTION IF EXISTS public.sssb_sweep_logins(integer)`.execute(db)
    await db.schema.dropIndex('device_login_rates_tenant_window_idx').ifExists().execute()
    await db.schema.dropIndex('device_logins_tenant_expires_idx').ifExists().execute()
    await db.schema.dropIndex('cli_login_codes_tenant_expires_idx').ifExists().execute()
}
