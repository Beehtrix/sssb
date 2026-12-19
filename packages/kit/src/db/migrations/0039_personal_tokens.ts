import { Kysely, sql } from 'kysely'

/**
 * The one step this migration adds to `sssb_erase_person`, after the people directory's. `down` takes exactly this text
 * back out of the stored function (Postgres keeps a function's body as written), which restores 0028's.
 */
const TOKENS_STEP = `
            -- Their personal API tokens (0039): purely theirs, so deleted, revoked or not. A token's row is how it
            -- becomes a person, so with the rows gone no token of theirs verifies again.
            DELETE FROM public.personal_tokens
            WHERE tenant_id = v_tenant AND user_id = p_user_id;
            GET DIAGNOSTICS v_rows = ROW_COUNT;
            v_counts := v_counts || pg_catalog.jsonb_build_object('personal_tokens', v_rows);
`

/**
 * Personal API tokens (safeinsights/sssb#108, phase 1): the store behind `@sssb/kit/server-lib/personal-tokens`, a
 * secret a person mints from a session they hold and a command-line tool, a script or an agent then sends in a header
 * (`requirePersonCaller`), acting as that person in one team.
 *
 * ── `personal_tokens` ───────────────────────────────────────────────────────────────────────────────────────────
 * One row per token. TENANT-scoped by the standard policy, FORCED: the token's text names its tenant, so its row is
 * looked up inside `withTenant` before the caller is known (../personal-tokens.ts).
 *
 * - `user_id`: the identity provider's id of the person it acts as. Never empty and never holding a `:` (CHECK), so no
 *   machine, no `system:` writer and no erased person's pseudonym owns one.
 * - `(tenant_id, org_id)`: the team the token acts in, the session's active team when it was minted. It references the
 *   team in the row's own tenant (0018's unique pair), since a foreign key checks no policy, and cascades on the team's
 *   deletion: a token of a team that is gone can act nowhere.
 * - `label`: what the person called it, 1 to 100 characters with something other than white space (CHECK).
 * - `token_hash`: the SHA-256 of the whole token, as 64 lowercase hex digits (CHECK; text, which every driver reads
 *   alike), unique across every tenant. Never the token: a copy
 *   of the table (a backup, a person's copy of their data) holds nothing that acts as anyone.
 * - `expires_at`: when it stops verifying, or null for never; after `created_at` (CHECK).
 * - `last_used_at`: when it last verified, written at most once a minute (../personal-tokens.ts), or null.
 * - `revoked_at`, `revoked_reason`: when and why it stopped (`owner`, the person revoked it; `standing`, the person was
 *   no longer a member of its team when it was next used; `member-removed`, a manager took them out of the team), both
 *   or neither (CHECK). A revoked row is kept, for the person's list and the audit trail, until their erasure.
 *
 * `app_user` gets SELECT, INSERT, and UPDATE of `last_used_at`, `revoked_at` and `revoked_reason` alone: a request can
 * never move a token to another person, team or tenant, give it another secret or label, or lengthen its life. No
 * DELETE: nothing on the request path removes a row, and the person's erasure deletes theirs through
 * `sssb_erase_person`. A trigger refuses an UPDATE that would bring a revoked token back, since the column grant alone
 * would let one clear `revoked_at`. Its function is SECURITY INVOKER and only a trigger calls it.
 *
 * ── `sssb_erase_person` ──────────────────────────────────────────────────────────────────────────────────────────
 * Replaced again, from the body 0028 wrote (0023 documents what it bounds and what it does per table), every guard,
 * its signature, its privileges and its other keys unchanged. One thing differs: it DELETES the person's
 * `personal_tokens` rows in the tenant, revoked or not, and counts them under `personal_tokens`.
 *
 * It names the objects it touches (the order-independence rule in ./index.ts). `down` puts 0028's function back before
 * it drops the table, since the function would otherwise name a table that no longer exists.
 */
export async function up(db: Kysely<any>): Promise<void> {
    await db.schema
        .createTable('personal_tokens')
        .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`gen_random_uuid()`))
        .addColumn('tenant_id', 'uuid', (col) => col.notNull().references('tenants.id'))
        .addColumn('org_id', 'uuid', (col) => col.notNull())
        .addColumn('user_id', 'text', (col) => col.notNull())
        .addColumn('label', 'text', (col) => col.notNull())
        .addColumn('token_hash', 'text', (col) => col.notNull())
        .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
        .addColumn('expires_at', 'timestamptz')
        .addColumn('last_used_at', 'timestamptz')
        .addColumn('revoked_at', 'timestamptz')
        .addColumn('revoked_reason', 'text')
        .addUniqueConstraint('personal_tokens_hash_unique', ['token_hash'])
        // The team is the row's own tenant's: a foreign key checks no policy, so `org_id` alone would let a row of one
        // tenant point at another's team. 0018's unique pair is what it references.
        .addForeignKeyConstraint(
            'personal_tokens_org_fk',
            ['tenant_id', 'org_id'],
            'organizations',
            ['tenant_id', 'id'],
            (fk) => fk.onDelete('cascade'),
        )
        .addCheckConstraint('personal_tokens_user_check', sql`user_id <> '' AND strpos(user_id, ':') = 0`)
        .addCheckConstraint(
            'personal_tokens_label_check',
            sql`char_length(label) BETWEEN 1 AND 100 AND label ~ '[^[:space:]]'`,
        )
        .addCheckConstraint('personal_tokens_hash_check', sql`token_hash ~ '^[0-9a-f]{64}$'`)
        .addCheckConstraint('personal_tokens_expiry_check', sql`expires_at IS NULL OR expires_at > created_at`)
        .addCheckConstraint(
            'personal_tokens_revoked_check',
            sql`(revoked_at IS NULL) = (revoked_reason IS NULL)
                AND (revoked_reason IS NULL OR revoked_reason IN ('owner', 'standing', 'member-removed'))`,
        )
        .execute()
    // A person's own list, in one team or all of them.
    await sql`CREATE INDEX personal_tokens_owner_idx ON personal_tokens (tenant_id, user_id, created_at)`.execute(db)

    // SELECT and INSERT; UPDATE of the use and the revocation, and nothing else; no DELETE (the header says why).
    await sql`GRANT SELECT, INSERT ON personal_tokens TO app_user`.execute(db)
    await sql`GRANT UPDATE (last_used_at, revoked_at, revoked_reason) ON personal_tokens TO app_user`.execute(db)
    await sql`ALTER TABLE personal_tokens ENABLE ROW LEVEL SECURITY`.execute(db)
    await sql`ALTER TABLE personal_tokens FORCE ROW LEVEL SECURITY`.execute(db)
    // NULLIF: unset tenant context must mean zero rows, never a cast error (see ADR-0002 spike findings).
    await sql`
        CREATE POLICY tenant_isolation ON personal_tokens
        FOR ALL
        USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
        WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    `.execute(db)

    // A revoked token stays revoked: the column grant would let an UPDATE clear `revoked_at` (or rewrite when and why).
    await sql`
        CREATE FUNCTION public.sssb_personal_tokens_stay_revoked() RETURNS trigger
        LANGUAGE plpgsql
        SET search_path = pg_catalog, pg_temp
        AS $fn$
        BEGIN
            IF OLD.revoked_at IS NOT NULL
               AND (NEW.revoked_at IS DISTINCT FROM OLD.revoked_at
                    OR NEW.revoked_reason IS DISTINCT FROM OLD.revoked_reason) THEN
                RAISE EXCEPTION 'personal_tokens: a revoked token stays revoked'
                    USING ERRCODE = 'check_violation';
            END IF;
            RETURN NEW;
        END
        $fn$
    `.execute(db)
    await sql`REVOKE ALL ON FUNCTION public.sssb_personal_tokens_stay_revoked() FROM PUBLIC`.execute(db)
    await sql`
        CREATE TRIGGER personal_tokens_stay_revoked BEFORE UPDATE ON personal_tokens
        FOR EACH ROW EXECUTE FUNCTION public.sssb_personal_tokens_stay_revoked()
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
${sql.raw(TOKENS_STEP)}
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
    // 0028's eraser: the stored body less the step `up` added. CREATE OR REPLACE keeps the grants.
    const stored = await sql<{ definition: string }>`
        SELECT pg_get_functiondef('public.sssb_erase_person(text, text[], text, text)'::regprocedure) AS definition
    `.execute(db)
    const definition = stored.rows[0]?.definition ?? ''
    if (!definition.includes(TOKENS_STEP)) {
        throw new Error('0039 down: sssb_erase_person is not the body 0039 wrote; restore it by hand')
    }
    await sql.raw(definition.replace(TOKENS_STEP, '')).execute(db)
    await db.schema.dropTable('personal_tokens').execute()
    await sql`DROP FUNCTION public.sssb_personal_tokens_stay_revoked()`.execute(db)
}
