---
'@sssb/kit': minor
---

### Framework migration 0044: personal tokens' second-factor mark and restore guard

**Kind.** migration

**Action.** required

**What changed.** Migration 0044 adds two columns to `personal_tokens`: `second_factor` and `revocation_noted`, with a
partial index `personal_tokens_unnoted_idx`. `revoked_reason` gains `restore` and `second-factor`. It adds
`cli_login_codes.second_factor` and `device_logins.second_factor` (0043's table, whose decide-once trigger function
it replaces to hold the mark as decided), and creates `personal_token_restore_guard`, a tenant-scoped table under the
standard policy. Every existing token reads `second_factor = false`: nothing recorded whether its session had passed a second
factor. So on a deployment that already requires a second factor of a token's person, the token is revoked on its next
use after the upgrade, and the person mints again; elsewhere, that happens once the requirement reaches them.

**To adopt.** Where `AUTH_SECOND_FACTOR` is on, or before you turn it on, tell the people it covers that their tokens
will need minting again.

Beyond that, required only of an app whose database already has a relation (a table, view, materialized view, index
or sequence) or a type of one of the schema-wide names 0044 creates, unguarded: the table `personal_token_restore_guard` and the index
`personal_tokens_unnoted_idx`. (Its check constraints are named on SSSB's own tables, and an index
`personal_token_restore_guard_pkey` alone fails nothing, since SSSB's primary key then takes the next free name.) On
such a database 0044 fails and the upgrade's migrate stops. A migration of yours sorts after 0044, so rename yours in a
release still on 0.35, deploy it and run its migrator, then upgrade: change the migration that creates yours to create
it under the new name, and add one that renames an existing one only where the new name is not there yet, as the entry
for migration 0043 does:

```ts
// src/app-config/db/migrations/10NN_rename_restore_guard.ts, listed in index.ts
export async function up(db: Kysely<unknown>): Promise<void> {
    await sql`
        DO $$ BEGIN
            IF to_regclass('public.personal_token_restore_guard') IS NOT NULL
                AND to_regclass('public.app_personal_token_restore_guard') IS NULL THEN
                ALTER TABLE public.personal_token_restore_guard RENAME TO app_personal_token_restore_guard;
                ALTER INDEX IF EXISTS public.personal_token_restore_guard_pkey RENAME TO app_personal_token_restore_guard_pkey;
            END IF;
            IF to_regclass('public.personal_tokens_unnoted_idx') IS NOT NULL
                AND to_regclass('public.app_tokens_unnoted_idx') IS NULL THEN
                ALTER INDEX public.personal_tokens_unnoted_idx RENAME TO app_tokens_unnoted_idx;
            END IF;
        END $$
    `.execute(db)
}
```

Keep the block for each name yours holds, and drop the other. Where yours named `personal_token_restore_guard` is a
type (an enum, a domain, or a composite type made with `CREATE TYPE`), put the type block the entry for migration 0043
shows, with this name, in place of the first block. Apart from such a name, the migration names only the
objects it creates or changes, so it runs the same before or after your own migrations, and an app migration needs no
reordering.
