import { Kysely, sql } from 'kysely'

/**
 * The one step this migration adds to `sssb_erase_person`, after 0040's command-line login codes. `down` takes exactly
 * this text back out of the stored function (Postgres keeps a function's body as written), which restores 0040's.
 */
const DEVICE_STEP = `
            -- Their device logins (0043): an approval a CLI has not yet collected names them, and would mint a token
            -- that acts as them, so their rows go.
            DELETE FROM public.device_logins
            WHERE tenant_id = v_tenant AND user_id = p_user_id;
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('device_logins', v_rows);
            -- And the rate window their device page's lookups are counted in, keyed by a hash of their id.
            DELETE FROM public.device_login_rates
            WHERE tenant_id = v_tenant
              AND bucket = 'lookup:' || pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_user_id, 'UTF8')), 'hex');
`

/**
 * The device login (safeinsights/sssb#108, phase 3; OAuth's device authorization grant, RFC 8628): a CLI on a machine
 * with no browser (over SSH, in a sandbox) asks for a code, the person types the short user code into the app's page
 * from their own session and approves, and the CLI, polling, collects a personal API token
 * (`@sssb/kit/server-lib/device-login`).
 *
 * ── `device_logins` ─────────────────────────────────────────────────────────────────────────────────────────────
 * One row per request. TENANT-scoped by the standard policy, FORCED: the CLI names its tenant when it asks (or the
 * deployment has one), the device code's text names it for the poll, and the approval page looks the user code up in
 * the session's tenant alone.
 *
 * - `device_code_hash`, `user_code_hash`: SHA-256s of the device code (the CLI's secret) and of the user code (what the
 *   person types), 64 lowercase hex digits each (CHECK), both unique. Never the codes.
 * - `label`: what the CLI calls itself, 1 to 100 characters with something printable (CHECK), shown on the page.
 * - `network_key`: a SHA-256 of the network the CLI asked from (its IPv4 address, or its IPv6 /64), for the
 *   per-network caps; null where the server cannot know the address.
 * - `interval_seconds`: how often the CLI may poll, 5 to 60 (CHECK); raised on `slow_down`.
 * - `created_at`, `expires_at`: a request lives at most fifteen minutes (CHECK); the service gives it ten.
 * - `last_polled_at`: the CLI's last poll, for `slow_down`.
 * - The decision, written once by the person's approval or denial (a trigger refuses a second): `approved_at` with the
 *   person (`user_id`), their team (`org_id`, referencing the row's own tenant's team, cascading on its deletion),
 *   the token's label and life (`token_label`, `expires_in_days`); or `denied_at`. Never both (CHECK).
 *
 * `app_user` gets SELECT, INSERT and DELETE, and UPDATE of the poll's columns and the decision's alone.
 *
 * ── `device_login_rates` ────────────────────────────────────────────────────────────────────────────────────────
 * Fixed-window counters, TENANT-scoped the same way: `(tenant_id, bucket, window_start)` and `hits`. A bucket is
 * `start:<network key>` (requests asked for, per network), `poll:<network key>` (polls of codes that name no request,
 * per network) or `lookup:<hash of a person's id>` (the approval page's lookups, per person, deleted with the person).
 * No person's id or address in the clear, though an IPv4 address can be found from its hash by search. `app_user` gets SELECT, INSERT, DELETE and UPDATE of `hits`.
 *
 * ── `sssb_erase_person` ──────────────────────────────────────────────────────────────────────────────────────────
 * Replaced again, from the body 0040 wrote (0023 documents what it bounds and what it does per table), every guard,
 * its signature, its privileges and its other keys unchanged. One thing differs: it DELETES the person's
 * `device_logins` rows in the tenant, counted under `device_logins`, and their device page's `lookup:` rate window.
 *
 * It names the objects it touches (the order-independence rule in ./index.ts). `down` puts 0040's function back before
 * it drops the tables, since the function would otherwise name a table that no longer exists.
 */
export async function up(db: Kysely<any>): Promise<void> {
    await db.schema
        .createTable('device_logins')
        .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
        .addColumn('tenant_id', 'uuid', (col) => col.notNull().references('tenants.id'))
        .addColumn('device_code_hash', 'text', (col) => col.notNull())
        .addColumn('user_code_hash', 'text', (col) => col.notNull())
        .addColumn('label', 'text', (col) => col.notNull())
        .addColumn('network_key', 'text')
        .addColumn('interval_seconds', 'integer', (col) => col.notNull())
        .addColumn('created_at', 'timestamptz', (col) => col.notNull())
        .addColumn('expires_at', 'timestamptz', (col) => col.notNull())
        .addColumn('last_polled_at', 'timestamptz')
        .addColumn('org_id', 'uuid')
        .addColumn('user_id', 'text')
        .addColumn('token_label', 'text')
        .addColumn('expires_in_days', 'integer')
        .addColumn('approved_at', 'timestamptz')
        .addColumn('denied_at', 'timestamptz')
        .addUniqueConstraint('device_logins_device_hash_unique', ['device_code_hash'])
        .addUniqueConstraint('device_logins_user_hash_unique', ['user_code_hash'])
        .addForeignKeyConstraint(
            'device_logins_org_fk',
            ['tenant_id', 'org_id'],
            'organizations',
            ['tenant_id', 'id'],
            (fk) => fk.onDelete('cascade'),
        )
        .addCheckConstraint(
            'device_logins_hash_check',
            sql`device_code_hash ~ '^[0-9a-f]{64}$' AND user_code_hash ~ '^[0-9a-f]{64}$'`,
        )
        .addCheckConstraint(
            'device_logins_label_check',
            sql`char_length(label) BETWEEN 1 AND 100 AND label ~ '[^[:space:]]'`,
        )
        .addCheckConstraint('device_logins_network_check', sql`network_key IS NULL OR network_key ~ '^[0-9a-f]{64}$'`)
        .addCheckConstraint('device_logins_interval_check', sql`interval_seconds BETWEEN 5 AND 60`)
        .addCheckConstraint(
            'device_logins_expiry_check',
            sql`expires_at > created_at AND expires_at <= created_at + interval '15 minutes'`,
        )
        .addCheckConstraint(
            'device_logins_decision_check',
            sql`(approved_at IS NULL OR denied_at IS NULL)
                AND ((approved_at IS NULL) = (user_id IS NULL))
                AND ((approved_at IS NULL) = (org_id IS NULL))
                AND ((approved_at IS NULL) = (token_label IS NULL))
                AND (expires_in_days IS NULL OR approved_at IS NOT NULL)
                AND (user_id IS NULL OR (user_id <> '' AND strpos(user_id, ':') = 0))
                AND (token_label IS NULL OR (char_length(token_label) BETWEEN 1 AND 100 AND token_label ~ '[^[:space:]]'))
                AND (expires_in_days IS NULL OR expires_in_days BETWEEN 1 AND 366)`,
        )
        .execute()
    await sql`CREATE INDEX device_logins_network_idx ON device_logins (tenant_id, network_key, expires_at)`.execute(db)
    await sql`CREATE INDEX device_logins_user_idx ON device_logins (tenant_id, user_id)`.execute(db)

    await sql`GRANT SELECT, INSERT, DELETE ON device_logins TO app_user`.execute(db)
    await sql`
        GRANT UPDATE (last_polled_at, interval_seconds, org_id, user_id, token_label, expires_in_days, approved_at, denied_at)
        ON device_logins TO app_user
    `.execute(db)
    await sql`ALTER TABLE device_logins ENABLE ROW LEVEL SECURITY`.execute(db)
    await sql`ALTER TABLE device_logins FORCE ROW LEVEL SECURITY`.execute(db)
    await sql`
        CREATE POLICY tenant_isolation ON device_logins
        FOR ALL
        USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
        WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    `.execute(db)

    // A decision stands: the column grant would let a later UPDATE approve a denied request, or move an approval to
    // another person. Its function is SECURITY INVOKER, and only the trigger calls it.
    await sql`
        CREATE FUNCTION public.sssb_device_logins_decide_once() RETURNS trigger
        LANGUAGE plpgsql
        SET search_path = pg_catalog, pg_temp
        AS $fn$
        BEGIN
            IF (OLD.approved_at IS NOT NULL OR OLD.denied_at IS NOT NULL)
               AND (NEW.approved_at IS DISTINCT FROM OLD.approved_at
                    OR NEW.denied_at IS DISTINCT FROM OLD.denied_at
                    OR NEW.user_id IS DISTINCT FROM OLD.user_id
                    OR NEW.org_id IS DISTINCT FROM OLD.org_id
                    OR NEW.token_label IS DISTINCT FROM OLD.token_label
                    OR NEW.expires_in_days IS DISTINCT FROM OLD.expires_in_days) THEN
                RAISE EXCEPTION 'device_logins: a decided request stays decided'
                    USING ERRCODE = 'check_violation';
            END IF;
            RETURN NEW;
        END
        $fn$
    `.execute(db)
    await sql`REVOKE ALL ON FUNCTION public.sssb_device_logins_decide_once() FROM PUBLIC`.execute(db)
    await sql`
        CREATE TRIGGER device_logins_decide_once BEFORE UPDATE ON device_logins
        FOR EACH ROW EXECUTE FUNCTION public.sssb_device_logins_decide_once()
    `.execute(db)

    await db.schema
        .createTable('device_login_rates')
        .addColumn('tenant_id', 'uuid', (col) => col.notNull().references('tenants.id'))
        .addColumn('bucket', 'text', (col) => col.notNull())
        .addColumn('window_start', 'timestamptz', (col) => col.notNull())
        .addColumn('hits', 'integer', (col) => col.notNull())
        .addPrimaryKeyConstraint('device_login_rates_pk', ['tenant_id', 'bucket', 'window_start'])
        .addCheckConstraint('device_login_rates_bucket_check', sql`bucket ~ '^(start|poll|lookup):[0-9a-f]{64}$'`)
        .addCheckConstraint('device_login_rates_hits_check', sql`hits >= 1`)
        .execute()
    await sql`GRANT SELECT, INSERT, DELETE ON device_login_rates TO app_user`.execute(db)
    await sql`GRANT UPDATE (hits) ON device_login_rates TO app_user`.execute(db)
    await sql`ALTER TABLE device_login_rates ENABLE ROW LEVEL SECURITY`.execute(db)
    await sql`ALTER TABLE device_login_rates FORCE ROW LEVEL SECURITY`.execute(db)
    await sql`
        CREATE POLICY tenant_isolation ON device_login_rates
        FOR ALL
        USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
        WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    `.execute(db)

    await sql`
        CREATE OR REPLACE FUNCTION public.sssb_erase_person(p_user_id text, p_emails text[], p_pseudonym text, p_unlinked text)
        RETURNS jsonb
        LANGUAGE plpgsql
        SECURITY DEFINER
        SET search_path = pg_catalog, pg_temp
        AS $fn$
        DECLARE
            v_tenant uuid := NULLIF(pg_catalog.current_setting('app.current_tenant', true), '')::uuid;
            v_request uuid;
            v_emails text[];
            v_needles text[];
            v_exact text[];
            v_counts jsonb := '{}'::jsonb;
            v_rows integer;
            v_directory integer;
        BEGIN
            IF v_tenant IS NULL THEN
                RAISE EXCEPTION 'sssb_erase_person: no tenant is set (app.current_tenant); run it inside withTenant'
                    USING ERRCODE = 'insufficient_privilege';
            END IF;
            IF p_pseudonym IS NULL OR p_pseudonym !~ '^erased:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               OR p_unlinked IS NULL OR p_unlinked !~ '^erased:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
                RAISE EXCEPTION 'sssb_erase_person: each replacement must be erased:<uuid>, in lower case'
                    USING ERRCODE = 'invalid_parameter_value';
            END IF;
            IF p_pseudonym = p_unlinked THEN
                RAISE EXCEPTION 'sssb_erase_person: the pseudonym and the unlinked token must differ'
                    USING ERRCODE = 'invalid_parameter_value';
            END IF;
            IF p_user_id IS NULL OR p_user_id = '' OR p_user_id ~ '^erased:' OR pg_catalog.strpos(p_user_id, ':') > 0 THEN
                RAISE EXCEPTION 'sssb_erase_person: the person''s id must be set, must not be a replacement already written, and must not be a machine actor''s (no colon)'
                    USING ERRCODE = 'invalid_parameter_value';
            END IF;
            IF EXISTS (SELECT 1 FROM pg_catalog.unnest(COALESCE(p_emails, '{}'::text[])) AS e(address)
                       WHERE e.address IS NULL OR e.address !~ '^[^@[:space:]]+@[^@[:space:]]+$') THEN
                RAISE EXCEPTION 'sssb_erase_person: every address must look like one (local@domain)'
                    USING ERRCODE = 'invalid_parameter_value';
            END IF;

            -- The addresses, lower-cased once: every address comparison below ignores case.
            v_emails := ARRAY(SELECT DISTINCT pg_catalog.lower(e.address)
                              FROM pg_catalog.unnest(COALESCE(p_emails, '{}'::text[])) AS e(address));

            -- Only for an erase request of this tenant, running or settling, that names this person, these addresses
            -- and these replacements: every call is tied to a row app_user cannot delete. Its id is the one the notices
            -- of its hold carry. The pseudonym is unique in the tenant, so at most one request matches.
            SELECT r.id INTO v_request FROM public.personal_data_requests r
            WHERE r.tenant_id = v_tenant AND r.kind = 'erase' AND r.state IN ('running', 'settling')
              AND r.subject_user_id = p_user_id AND r.pseudonym = p_pseudonym AND r.unlinked = p_unlinked
              AND v_emails <@ ARRAY(SELECT pg_catalog.lower(s.address)
                                    FROM pg_catalog.unnest(COALESCE(r.subject_emails, '{}'::text[])) AS s(address));
            IF v_request IS NULL THEN
                RAISE EXCEPTION 'sssb_erase_person: no running erase request of this tenant names this person, these addresses and these replacements'
                    USING ERRCODE = 'insufficient_privilege';
            END IF;

            v_exact := ARRAY[p_user_id];
            -- Each target as it reads inside a jsonb's text, lower-cased: a cheap pre-filter, so the walk runs only
            -- on documents that can hold a match. The walk decides; the filter only skips documents that cannot. Each
            -- use puts the two in one CASE, which the planner cannot split: as two ANDed conditions it would run the
            -- walk on every row first, and one deep document of anyone's would fail every erasure in the tenant.
            v_needles := ARRAY(SELECT pg_catalog.lower(pg_catalog.btrim(pg_catalog.to_jsonb(t.target)::text, '"'))
                               FROM pg_catalog.unnest(v_exact || v_emails) AS t(target));

            -- Their own rows: deleted. So are the notices of THIS erasure's hold, in other people's inboxes: once it
            -- runs they have no purpose, and the request's id in each would join the unlinked token that replaces the
            -- address (below) to the request's pseudonym. Both are rows deleted from notifications, counted as one.
            DELETE FROM public.notifications
            WHERE tenant_id = v_tenant
              AND (recipient_user_id = p_user_id
                   OR (kind = 'personal-data.erasure-held' AND payload ->> 'requestId' = v_request::text));
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('notifications', v_rows);

            DELETE FROM public.notification_prefs
            WHERE tenant_id = v_tenant AND user_id = p_user_id;
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('notification_prefs', v_rows);

            -- Their directory rows (0028): the name and verified address their own sessions recorded, in each team
            -- they acted in, under any binding. Purely theirs, so deleted. Another account's row holding one of their
            -- addresses (an earlier account of theirs, say): the address cleared, the row kept. Both are rows changed in
            -- the table, counted as one.
            DELETE FROM public.people_directory
            WHERE tenant_id = v_tenant AND user_id = p_user_id;
            GET DIAGNOSTICS v_directory = ROW_COUNT;
            UPDATE public.people_directory SET email = NULL
            WHERE tenant_id = v_tenant AND user_id <> p_user_id AND pg_catalog.lower(email) = ANY (v_emails);
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('people_directory', v_directory + v_rows);

            -- Their personal API tokens (0039): purely theirs, so deleted, revoked or not. A token's row is how it
            -- becomes a person, so with the rows gone no token of theirs verifies again.
            DELETE FROM public.personal_tokens
            WHERE tenant_id = v_tenant AND user_id = p_user_id;
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('personal_tokens', v_rows);

            -- Their command-line login codes (0040): one-time and purely theirs, so deleted. A code redeemed after this
            -- would mint a token that acts as them.
            DELETE FROM public.cli_login_codes
            WHERE tenant_id = v_tenant AND user_id = p_user_id;
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('cli_login_codes', v_rows);
${sql.raw(DEVICE_STEP)}
            -- Evidence: kept, under the findable pseudonym.
            UPDATE public.agreement_acceptances SET
                user_id = CASE WHEN user_id = p_user_id THEN p_pseudonym ELSE user_id END,
                metadata = CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.unnest(v_needles) AS n(needle)
                                   WHERE pg_catalog.strpos(pg_catalog.lower(metadata::text), n.needle) > 0)
                       THEN public.sssb_jsonb_replace_strings(metadata, v_exact, v_emails, p_pseudonym)
                       ELSE metadata END
            WHERE tenant_id = v_tenant
              AND (user_id = p_user_id
                   OR CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.unnest(v_needles) AS n(needle)
                                       WHERE pg_catalog.strpos(pg_catalog.lower(metadata::text), n.needle) > 0)
                           THEN public.sssb_jsonb_replace_strings(metadata, v_exact, v_emails, p_pseudonym) <> metadata
                           ELSE false END);
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('agreement_acceptances', v_rows);

            UPDATE public.audit_events SET
                actor_user_id = CASE WHEN actor_user_id = p_user_id OR pg_catalog.lower(actor_user_id) = ANY (v_emails)
                                     THEN p_pseudonym ELSE actor_user_id END,
                subject_id = CASE WHEN subject_id = p_user_id OR pg_catalog.lower(subject_id) = ANY (v_emails)
                                  THEN p_pseudonym ELSE subject_id END,
                detail = CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.unnest(v_needles) AS n(needle)
                                   WHERE pg_catalog.strpos(pg_catalog.lower(detail::text), n.needle) > 0)
                       THEN public.sssb_jsonb_replace_strings(detail, v_exact, v_emails, p_pseudonym)
                       ELSE detail END
            WHERE tenant_id = v_tenant
              AND (actor_user_id = p_user_id
                   OR pg_catalog.lower(actor_user_id) = ANY (v_emails)
                   OR subject_id = p_user_id
                   OR pg_catalog.lower(subject_id) = ANY (v_emails)
                   OR CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.unnest(v_needles) AS n(needle)
                                       WHERE pg_catalog.strpos(pg_catalog.lower(detail::text), n.needle) > 0)
                           THEN public.sssb_jsonb_replace_strings(detail, v_exact, v_emails, p_pseudonym) <> detail
                           ELSE false END);
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('audit_events', v_rows);

            -- References: the unlinked token.
            UPDATE public.jobs SET
                requested_by = CASE WHEN requested_by = p_user_id THEN p_unlinked ELSE requested_by END,
                payload = CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.unnest(v_needles) AS n(needle)
                                   WHERE pg_catalog.strpos(pg_catalog.lower(payload::text), n.needle) > 0)
                       THEN public.sssb_jsonb_replace_strings(payload, v_exact, v_emails, p_unlinked)
                       ELSE payload END
            WHERE tenant_id = v_tenant
              AND (requested_by = p_user_id
                   OR CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.unnest(v_needles) AS n(needle)
                                       WHERE pg_catalog.strpos(pg_catalog.lower(payload::text), n.needle) > 0)
                           THEN public.sssb_jsonb_replace_strings(payload, v_exact, v_emails, p_unlinked) <> payload
                           ELSE false END);
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('jobs', v_rows);

            UPDATE public.job_schedules SET created_by = p_unlinked
            WHERE tenant_id = v_tenant AND created_by = p_user_id;
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('job_schedules', v_rows);

            UPDATE public.webhook_endpoints SET created_by = p_unlinked
            WHERE tenant_id = v_tenant AND created_by = p_user_id;
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('webhook_endpoints', v_rows);

            UPDATE public.webhook_deliveries
            SET payload = public.sssb_jsonb_replace_strings(payload, v_exact, v_emails, p_unlinked)
            WHERE tenant_id = v_tenant
              AND CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.unnest(v_needles) AS n(needle)
                                   WHERE pg_catalog.strpos(pg_catalog.lower(payload::text), n.needle) > 0)
                       THEN public.sssb_jsonb_replace_strings(payload, v_exact, v_emails, p_unlinked) <> payload
                       ELSE false END;
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('webhook_deliveries', v_rows);

            -- Mail they sent: the address unlinked, the words blanked. Mail to one of their addresses: that address
            -- unlinked, the sender's words kept.
            UPDATE public.inbound_emails SET
                subject = CASE WHEN pg_catalog.lower(from_email) = ANY (v_emails) THEN '' ELSE subject END,
                body_text = CASE WHEN pg_catalog.lower(from_email) = ANY (v_emails) THEN '' ELSE body_text END,
                body_html = CASE WHEN pg_catalog.lower(from_email) = ANY (v_emails) THEN NULL ELSE body_html END,
                error = CASE WHEN pg_catalog.lower(from_email) = ANY (v_emails) THEN NULL ELSE error END,
                from_email = CASE WHEN pg_catalog.lower(from_email) = ANY (v_emails) THEN p_unlinked ELSE from_email END,
                to_email = CASE WHEN pg_catalog.lower(to_email) = ANY (v_emails) THEN p_unlinked ELSE to_email END
            WHERE tenant_id = v_tenant
              AND (pg_catalog.lower(from_email) = ANY (v_emails) OR pg_catalog.lower(to_email) = ANY (v_emails));
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('inbound_emails', v_rows);

            -- Other people's notifications that name them: that value unlinked.
            UPDATE public.notifications
            SET payload = public.sssb_jsonb_replace_strings(payload, v_exact, v_emails, p_unlinked)
            WHERE tenant_id = v_tenant
              AND CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.unnest(v_needles) AS n(needle)
                                   WHERE pg_catalog.strpos(pg_catalog.lower(payload::text), n.needle) > 0)
                       THEN public.sssb_jsonb_replace_strings(payload, v_exact, v_emails, p_unlinked) <> payload
                       ELSE false END;
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('notifications_redacted', v_rows);

            -- Requests: their finished ones forget them (by their id: an address another person shares names that person
            -- too); the one running keeps its subject until it is done. A done export of theirs loses its subject here,
            -- so the request service removes its copy before it erases.
            UPDATE public.personal_data_requests SET
                subject_user_id = CASE WHEN state IN ('done', 'cancelled', 'expired') AND subject_user_id = p_user_id
                                       THEN NULL ELSE subject_user_id END,
                subject_emails = CASE WHEN state IN ('done', 'cancelled', 'expired') AND subject_user_id = p_user_id
                                      THEN NULL ELSE subject_emails END,
                unlinked = CASE WHEN state IN ('done', 'cancelled', 'expired') AND subject_user_id = p_user_id
                                THEN NULL ELSE unlinked END,
                requested_by = CASE WHEN requested_by = p_user_id THEN p_pseudonym ELSE requested_by END
            WHERE tenant_id = v_tenant
              AND (requested_by = p_user_id
                   OR (state IN ('done', 'cancelled', 'expired') AND subject_user_id = p_user_id));
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('personal_data_requests', v_rows);

            RETURN v_counts;
        END
        $fn$
    `.execute(db)

    await sql`REVOKE ALL ON FUNCTION public.sssb_erase_person(text, text[], text, text) FROM PUBLIC`.execute(db)
    await sql`GRANT EXECUTE ON FUNCTION public.sssb_erase_person(text, text[], text, text) TO app_user`.execute(db)
}

export async function down(db: Kysely<any>): Promise<void> {
    // 0040's eraser: the stored body less the step `up` added. CREATE OR REPLACE keeps the grants.
    const stored = await sql<{ definition: string }>`
        SELECT pg_get_functiondef('public.sssb_erase_person(text, text[], text, text)'::regprocedure) AS definition
    `.execute(db)
    const definition = stored.rows[0]?.definition ?? ''
    if (!definition.includes(DEVICE_STEP)) {
        throw new Error('0043 down: sssb_erase_person is not the body 0043 wrote; restore it by hand')
    }
    await sql.raw(definition.replace(DEVICE_STEP, '')).execute(db)
    await db.schema.dropTable('device_login_rates').execute()
    await db.schema.dropTable('device_logins').execute()
    await sql`DROP FUNCTION public.sssb_device_logins_decide_once()`.execute(db)
}
