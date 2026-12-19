---
'@sssb/kit': minor
---

### Framework migration 0043 adds `device_logins` and `device_login_rates`, the store of a device login

**Kind.** migration

**Action.** required

**What changed.** Framework migration 0043 adds `device_logins` and `device_login_rates`, the store of OAuth's device
authorization grant (RFC 8628) for a CLI the person's browser cannot reach (over SSH, an agent in a sandbox): a request
holds SHA-256s of its device code and its user code (never the codes), the CLI's label, a hash of its network, its
poll interval and, once the person decides, the approval (person, team, token label and life) or the denial, written
once (a trigger refuses a second). Both tables are tenant-scoped under the standard forced policy; `app_user` may
insert, read and delete, and update only a poll's columns, the decision's, and a rate window's count.
`sssb_erase_person` is replaced to delete a person's requests, and their device page's rate window, when they are
erased. It creates, unguarded, these schema-wide names: the tables `device_logins` and `device_login_rates`, the index
of `device_logins`' primary key `device_logins_pkey`, its unique constraints (indexes) `device_logins_device_hash_unique`
and `device_logins_user_hash_unique`, the indexes `device_logins_network_idx` and `device_logins_user_idx`, the primary
key constraint (an index) `device_login_rates_pk`, and the function `sssb_device_logins_decide_once()`. Their check and
foreign-key constraints, policies and the trigger are named on their own tables alone. What the app mounts is the entry
"A device login: a CLI with no browser gets a personal API token from the person's own session", under Seam changes.

**To adopt.** Required only of an app whose database already has a relation (a table, view, materialized view, index
or sequence) or a type of one of those names, or that function with no arguments (an app that built its own device login is the likely one; an index
`device_logins_pkey` alone fails nothing, since SSSB's primary key then takes the next free name,
`device_logins_pkey1`). On such a database 0043 fails (`relation "device_logins" already exists`) and the upgrade's
migrate stops; on a fresh one, 0043 runs first and your own migration fails instead. A migration of yours sorts after
0043, so the rename cannot come with the upgrade: rename yours in a release still on 0.35, deploy it and run its
migrator, then upgrade. Change the migration that creates yours to create it under the new names, and add one that
renames an existing one only where the new name is not there yet, so it does nothing on a fresh database and never
touches SSSB's objects:

```ts
// src/app-config/db/migrations/10NN_rename_device_logins.ts, listed in index.ts
export async function up(db: Kysely<unknown>): Promise<void> {
    await sql`
        DO $$ BEGIN
            IF to_regclass('public.device_logins') IS NOT NULL
                AND to_regclass('public.app_device_logins') IS NULL THEN
                ALTER TABLE public.device_logins RENAME TO app_device_logins;
                ALTER INDEX IF EXISTS public.device_logins_pkey RENAME TO app_device_logins_pkey;
                ALTER INDEX IF EXISTS public.device_logins_device_hash_unique RENAME TO app_device_logins_device_hash_unique;
                ALTER INDEX IF EXISTS public.device_logins_user_hash_unique RENAME TO app_device_logins_user_hash_unique;
                ALTER INDEX IF EXISTS public.device_logins_network_idx RENAME TO app_device_logins_network_idx;
                ALTER INDEX IF EXISTS public.device_logins_user_idx RENAME TO app_device_logins_user_idx;
                ALTER INDEX IF EXISTS public.device_logins_tenant_expires_idx RENAME TO app_device_logins_tenant_expires_idx;
            END IF;
            IF to_regclass('public.device_login_rates') IS NOT NULL
                AND to_regclass('public.app_device_login_rates') IS NULL THEN
                ALTER TABLE public.device_login_rates RENAME TO app_device_login_rates;
                ALTER INDEX IF EXISTS public.device_login_rates_pk RENAME TO app_device_login_rates_pk;
                ALTER INDEX IF EXISTS public.device_login_rates_tenant_window_idx RENAME TO app_device_login_rates_tenant_window_idx;
            END IF;
            IF to_regprocedure('public.sssb_device_logins_decide_once()') IS NOT NULL
                AND to_regprocedure('public.app_device_logins_decide_once()') IS NULL THEN
                ALTER FUNCTION public.sssb_device_logins_decide_once() RENAME TO app_device_logins_decide_once;
            END IF;
        END $$
    `.execute(db)
}
```

Keep in the sample each of SSSB's names your tables, their constraints, their indexes and your functions hold, and
drop the rest (renaming a constraint's index renames the constraint). It also renames the indexes migration 0045 adds
to these tables (`device_logins_tenant_expires_idx`, `device_login_rates_tenant_window_idx`), where yours hold those
names. A view or materialized view of a table's name is renamed by its block too. A type of yours of a table's name
(an enum, a domain, or a composite type made with `CREATE TYPE`) fails 0043 as well, and that block would not rename
it: on a fresh database it would try to rename SSSB's table instead. Inside the sample's `DO` block, put this one in
place of that table's, before the others:

```sql
IF EXISTS (SELECT FROM pg_catalog.pg_type ty LEFT JOIN pg_catalog.pg_class c ON c.oid = ty.typrelid
           WHERE ty.typnamespace = 'public'::regnamespace AND ty.typname = 'device_logins'
             AND (c.oid IS NULL OR c.relkind = 'c'))
    AND to_regtype('public.app_device_logins') IS NULL THEN
    ALTER TYPE public.device_logins RENAME TO app_device_logins;
END IF;
```

It renames the type only where it is no table's row type. Then rename the tables (or types) everywhere your app names
them: queries, the schema types, the personal-data inventory and the RLS proofs. Apart from such a name, the migration names only the objects it creates or replaces, so it runs the
same before or after your own migrations.

**Now deletable.** An app-built device login's request and rate tables and the migration that created them, once
nothing reads them.
