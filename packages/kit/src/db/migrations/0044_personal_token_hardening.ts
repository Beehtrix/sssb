import { type Kysely, sql } from 'kysely'

/** 0043's decide-once trigger function, with `extra` conditions: a decided device login stays as it was decided. */
const decideOnce = (extra: string) => `
        CREATE OR REPLACE FUNCTION public.sssb_device_logins_decide_once() RETURNS trigger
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
                    OR NEW.expires_in_days IS DISTINCT FROM OLD.expires_in_days${extra}) THEN
                RAISE EXCEPTION 'device_logins: a decided request stays decided'
                    USING ERRCODE = 'check_violation';
            END IF;
            RETURN NEW;
        END
        $fn$
`

/** 0039's list of why a token stopped. */
const REASONS_0039 = "'owner', 'standing', 'member-removed'"
/** This migration's: a restore detected (`restore`), and a token minted without a second factor its person now needs. */
const REASONS_0044 = "'owner', 'standing', 'member-removed', 'restore', 'second-factor'"

/**
 * Personal API tokens, hardened (safeinsights/sssb#991, #985; `docs/decisions/2026-12-19-personal-token-hardening.md`
 * in SSSB's repository).
 *
 * ── `personal_tokens` ───────────────────────────────────────────────────────────────────────────────────────────
 * - `second_factor`: whether the session that minted the token (or approved its command-line login) had passed a
 *   second factor. Every token minted before this migration reads `false`. SSSB's verifier
 *   (../../server-lib/personal-tokens.ts) revokes a `false` one once the deployment requires a second factor of its
 *   person. Set at insert alone: `app_user` holds no UPDATE of it.
 * - `revocation_noted`: whether the restore guard (../personal-token-restore-guard.ts) has counted this revocation
 *   yet. `app_user` gets UPDATE of it, and of nothing else new.
 * - `revoked_reason` takes two more values: `restore` (the guard revoked every live token after detecting a restore)
 *   and `second-factor`.
 *
 * ── `cli_login_codes` ───────────────────────────────────────────────────────────────────────────────────────────
 * - `second_factor`: the approving session's answer, kept until the trade issues the token with it. Set at insert.
 *
 * ── `device_logins` (0043) ──────────────────────────────────────────────────────────────────────────────────────
 * - `second_factor`: the approving session's answer, written with the approval (`app_user` gets UPDATE of it) and kept
 *   until the poll issues the token with it; only an approved request holds `true` (CHECK). 0043's trigger function is
 *   replaced to keep it as decided, like the rest of the decision.
 *
 * ── `personal_token_restore_guard` ──────────────────────────────────────────────────────────────────────────────
 * One row per tenant: `beat`, the counter the guard moves on each tick that noted a revocation. The guard writes it to
 * storage only after the database committed it, so storage holding a higher one means the database was restored.
 * TENANT-scoped by the standard policy, FORCED. `app_user` gets SELECT, INSERT and UPDATE of `beat`; no DELETE.
 *
 * It names the objects it touches (the order-independence rule in ./index.ts).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
    await sql`
        ALTER TABLE public.personal_tokens
            ADD COLUMN second_factor boolean NOT NULL DEFAULT false,
            ADD COLUMN revocation_noted boolean NOT NULL DEFAULT false
    `.execute(db)
    await sql`ALTER TABLE public.personal_tokens DROP CONSTRAINT personal_tokens_revoked_check`.execute(db)
    await sql
        .raw(
            `ALTER TABLE public.personal_tokens ADD CONSTRAINT personal_tokens_revoked_check CHECK (
                (revoked_at IS NULL) = (revoked_reason IS NULL)
                AND (revoked_reason IS NULL OR revoked_reason IN (${REASONS_0044})))`,
        )
        .execute(db)
    await sql`GRANT UPDATE (revocation_noted) ON public.personal_tokens TO app_user`.execute(db)
    // The guard's tick asks each tenant for its revocations not yet noted: these alone, never the tenant's tokens.
    await sql`
        CREATE INDEX personal_tokens_unnoted_idx ON public.personal_tokens (tenant_id)
        WHERE revoked_at IS NOT NULL AND NOT revocation_noted
    `.execute(db)

    await sql`ALTER TABLE public.cli_login_codes ADD COLUMN second_factor boolean NOT NULL DEFAULT false`.execute(db)

    await sql`
        ALTER TABLE public.device_logins
            ADD COLUMN second_factor boolean NOT NULL DEFAULT false
            CONSTRAINT device_logins_second_factor_check CHECK (NOT second_factor OR approved_at IS NOT NULL)
    `.execute(db)
    await sql`GRANT UPDATE (second_factor) ON public.device_logins TO app_user`.execute(db)
    await sql
        .raw(decideOnce('\n                    OR NEW.second_factor IS DISTINCT FROM OLD.second_factor'))
        .execute(db)

    await sql`
        CREATE TABLE public.personal_token_restore_guard (
            tenant_id uuid PRIMARY KEY REFERENCES public.tenants (id),
            beat bigint NOT NULL DEFAULT 0 CONSTRAINT personal_token_restore_guard_beat_check CHECK (beat >= 0)
        )
    `.execute(db)
    await sql`GRANT SELECT, INSERT ON public.personal_token_restore_guard TO app_user`.execute(db)
    await sql`GRANT UPDATE (beat) ON public.personal_token_restore_guard TO app_user`.execute(db)
    await sql`ALTER TABLE public.personal_token_restore_guard ENABLE ROW LEVEL SECURITY`.execute(db)
    await sql`ALTER TABLE public.personal_token_restore_guard FORCE ROW LEVEL SECURITY`.execute(db)
    // NULLIF: unset tenant context must mean zero rows, never a cast error (see ADR-0002 spike findings).
    await sql`
        CREATE POLICY tenant_isolation ON public.personal_token_restore_guard
        FOR ALL
        USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
        WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
    `.execute(db)
}

export async function down(db: Kysely<unknown>): Promise<void> {
    await sql`DROP TABLE public.personal_token_restore_guard`.execute(db)
    await sql.raw(decideOnce('')).execute(db)
    await sql`REVOKE UPDATE (second_factor) ON public.device_logins FROM app_user`.execute(db)
    await sql`ALTER TABLE public.device_logins DROP COLUMN second_factor`.execute(db)
    await sql`ALTER TABLE public.cli_login_codes DROP COLUMN second_factor`.execute(db)
    // 0039's list has neither new reason: such tokens read `standing` (they stopped for a reason of SSSB's), with the
    // trigger that keeps a revoked token as it is set aside for that one statement.
    await sql`ALTER TABLE public.personal_tokens DROP CONSTRAINT personal_tokens_revoked_check`.execute(db)
    // The policy is lifted for that statement too: a migrating role that is neither a superuser nor BYPASSRLS would
    // otherwise see no rows (no tenant is set), change none, and the CHECK below would refuse them.
    await sql`ALTER TABLE public.personal_tokens DISABLE TRIGGER personal_tokens_stay_revoked`.execute(db)
    await sql`ALTER TABLE public.personal_tokens NO FORCE ROW LEVEL SECURITY`.execute(db)
    await sql`ALTER TABLE public.personal_tokens DISABLE ROW LEVEL SECURITY`.execute(db)
    await sql`
        UPDATE public.personal_tokens SET revoked_reason = 'standing'
        WHERE revoked_reason IN ('restore', 'second-factor')
    `.execute(db)
    await sql`ALTER TABLE public.personal_tokens ENABLE ROW LEVEL SECURITY`.execute(db)
    await sql`ALTER TABLE public.personal_tokens FORCE ROW LEVEL SECURITY`.execute(db)
    await sql`ALTER TABLE public.personal_tokens ENABLE TRIGGER personal_tokens_stay_revoked`.execute(db)
    await sql
        .raw(
            `ALTER TABLE public.personal_tokens ADD CONSTRAINT personal_tokens_revoked_check CHECK (
                (revoked_at IS NULL) = (revoked_reason IS NULL)
                AND (revoked_reason IS NULL OR revoked_reason IN (${REASONS_0039})))`,
        )
        .execute(db)
    await sql`DROP INDEX public.personal_tokens_unnoted_idx`.execute(db)
    await sql`REVOKE UPDATE (revocation_noted) ON public.personal_tokens FROM app_user`.execute(db)
    await sql`
        ALTER TABLE public.personal_tokens
            DROP COLUMN revocation_noted,
            DROP COLUMN second_factor
    `.execute(db)
}
