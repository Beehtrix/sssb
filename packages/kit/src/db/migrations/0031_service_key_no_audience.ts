import { Kysely, sql } from 'kysely'

/**
 * Lets one named service key verify a token that carries no audience (safeinsights/sssb#611).
 *
 * A service token must name this app in `aud`, which is what stops a token minted for another service that trusts the
 * same key from being replayed here. Some counterparties cannot be changed and send none. `no_audience_reason`, set on
 * the one key such a counterparty signs with, accepts a token of that key's with no `aud` at all, on a route that admits
 * one (`allowNoAudience`, safeinsights/sssb#735); its text says who and why, so the exceptions can be read back with
 * their reasons. NULL, which every key has until an operator says otherwise, is no exception
 * (../../service-auth/verify.ts holds both to it).
 *
 * - CHECK: at least one character that is not white space, and at most 500, so an exception always says something.
 * - `app_user` still has SELECT alone on the table (0005), so no tenant transaction sets it: an operator does, as the
 *   table's owner, the way keys are registered. The same grant lets every tenant's transactions READ it, as they read
 *   every team's name (the table has no row-level security: a caller is verified before its tenant is known). So the
 *   text is written as something any tenant may see: who and why, nothing confidential.
 *
 * It names the one table it touches (the order-independence rule in ./index.ts).
 */
export async function up(db: Kysely<any>): Promise<void> {
    await sql`
        ALTER TABLE service_keys ADD COLUMN no_audience_reason text
        CONSTRAINT service_keys_no_audience_reason_check
        CHECK (no_audience_reason IS NULL OR (no_audience_reason ~ '[^[:space:]]' AND length(no_audience_reason) <= 500))
    `.execute(db)
}

export async function down(db: Kysely<any>): Promise<void> {
    await sql`ALTER TABLE service_keys DROP COLUMN no_audience_reason`.execute(db)
}
