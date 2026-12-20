import { type Kysely, sql } from 'kysely'

/** 0044's list of why a token stopped. */
const REASONS_0044 = "'owner', 'standing', 'member-removed', 'restore', 'second-factor'"
/** This migration's: the deployment's cap made room for a newer token (`cap`), and the app revoked it (`app`). */
const REASONS_0046 = "'owner', 'standing', 'member-removed', 'restore', 'second-factor', 'cap', 'app'"

/**
 * Two more reasons a personal API token stops (safeinsights/sssb#1075, #1076;
 * `docs/decisions/2026-12-20-personal-token-cap-and-app-revoke.md` in SSSB's repository): `personal_tokens.revoked_reason`
 * takes `cap`, a token revoked because its person minted another in the team past the deployment's cap under
 * `revoke-least-recently-used`, and `app`, a token the app revoked on its own transaction (`revokePersonalTokensIn`).
 * Nothing else changes: `app_user` already holds UPDATE of `revoked_at` and `revoked_reason` (0039).
 *
 * It names the objects it touches (the order-independence rule in ./index.ts).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
    await sql`ALTER TABLE public.personal_tokens DROP CONSTRAINT personal_tokens_revoked_check`.execute(db)
    await sql
        .raw(
            `ALTER TABLE public.personal_tokens ADD CONSTRAINT personal_tokens_revoked_check CHECK (
                (revoked_at IS NULL) = (revoked_reason IS NULL)
                AND (revoked_reason IS NULL OR revoked_reason IN (${REASONS_0046})))`,
        )
        .execute(db)
}

export async function down(db: Kysely<unknown>): Promise<void> {
    // 0044's list has neither reason: such tokens read `owner` (they stopped because of something done in the app, not
    // a loss of standing), with the trigger that keeps a revoked token as it is set aside for that one statement, and
    // the policy lifted for it too, as 0044's own `down` does: a migrating role that is neither a superuser nor
    // BYPASSRLS would otherwise see no rows (no tenant is set), change none, and the CHECK below would refuse them.
    await sql`ALTER TABLE public.personal_tokens DROP CONSTRAINT personal_tokens_revoked_check`.execute(db)
    await sql`ALTER TABLE public.personal_tokens DISABLE TRIGGER personal_tokens_stay_revoked`.execute(db)
    await sql`ALTER TABLE public.personal_tokens NO FORCE ROW LEVEL SECURITY`.execute(db)
    await sql`ALTER TABLE public.personal_tokens DISABLE ROW LEVEL SECURITY`.execute(db)
    await sql`UPDATE public.personal_tokens SET revoked_reason = 'owner' WHERE revoked_reason IN ('cap', 'app')`.execute(
        db,
    )
    await sql`ALTER TABLE public.personal_tokens ENABLE ROW LEVEL SECURITY`.execute(db)
    await sql`ALTER TABLE public.personal_tokens FORCE ROW LEVEL SECURITY`.execute(db)
    await sql`ALTER TABLE public.personal_tokens ENABLE TRIGGER personal_tokens_stay_revoked`.execute(db)
    await sql
        .raw(
            `ALTER TABLE public.personal_tokens ADD CONSTRAINT personal_tokens_revoked_check CHECK (
                (revoked_at IS NULL) = (revoked_reason IS NULL)
                AND (revoked_reason IS NULL OR revoked_reason IN (${REASONS_0044})))`,
        )
        .execute(db)
}
