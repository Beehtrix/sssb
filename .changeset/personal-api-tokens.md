---
'@sssb/kit': minor
---

### Framework migration 0039 adds `personal_tokens`, the store for personal API tokens

**Kind.** migration

**Action.** required

**What changed.** Framework migration 0039 adds `personal_tokens`, SSSB's store for personal API tokens: one row per
token, holding the person, the team it acts in, a label, a SHA-256 of the token (never the token), and when it was made,
expires, was last used and was revoked. It is tenant-scoped under the standard forced policy, `app_user` may only
insert, read, and update the use and the revocation (a trigger keeps a revoked token revoked), and `sssb_erase_person`
is replaced to delete a person's tokens when they are erased. It creates, unguarded, these schema-wide names: the table
`personal_tokens`, the index of its primary key `personal_tokens_pkey`, its unique constraint (an index)
`personal_tokens_hash_unique`, the index `personal_tokens_owner_idx`, and the function
`sssb_personal_tokens_stay_revoked()`. Its check and foreign-key constraints, policy and trigger are named on its own
table alone. What the app mounts and names is the entry "Personal API tokens, minted from the profile and taken by
`requirePersonCaller`", under Seam changes.

**To adopt.** Required only of an app whose database already has a table, index or function of one of those names (an
app that built its own personal API tokens is the likely one; an index `personal_tokens_pkey` alone fails nothing, since
SSSB's primary key then takes the next free name, `personal_tokens_pkey1`). On such a database 0039 fails with `relation
"personal_tokens" already exists` and the upgrade's migrate stops; on a fresh one, 0039 runs first and your own
migration fails instead. A migration of yours sorts after 0039, so the rename cannot come with the upgrade: rename yours
in a release still on 0.34, deploy it and run its migrator, then upgrade. Change the migration that creates yours to
create it under the new name, and add one that renames an existing one only where the new name is not there yet, so it
does nothing on a fresh database and never touches SSSB's table:

```ts
// src/app-config/db/migrations/10NN_rename_personal_tokens.ts, listed in index.ts
export async function up(db: Kysely<unknown>): Promise<void> {
    await sql`
        DO $$ BEGIN
            IF to_regclass('public.personal_tokens') IS NOT NULL
                AND to_regclass('public.app_personal_tokens') IS NULL THEN
                ALTER TABLE public.personal_tokens RENAME TO app_personal_tokens;
                ALTER INDEX IF EXISTS public.personal_tokens_pkey RENAME TO app_personal_tokens_pkey;
                ALTER INDEX IF EXISTS public.personal_tokens_hash_unique RENAME TO app_personal_tokens_hash_unique;
                ALTER INDEX IF EXISTS public.personal_tokens_owner_idx RENAME TO app_personal_tokens_owner_idx;
            END IF;
        END $$
    `.execute(db)
}
```

Name in the sample each of SSSB's names your table, its constraints or its indexes hold (renaming a constraint's index
renames the constraint), then rename the table everywhere your app names it: queries, the schema types, the
personal-data inventory and the RLS proofs. A function of yours named `sssb_personal_tokens_stay_revoked` that takes no
arguments is renamed the same way (`ALTER FUNCTION public.sssb_personal_tokens_stay_revoked() RENAME TO ...`). Apart
from such a name, the migration names only the objects it creates or replaces, so it runs the same before or after your
own migrations.

**Now deletable.** An app-built personal API token table and the migration that created it, once nothing reads it.
