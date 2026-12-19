---
'@sssb/kit': minor
---

### The scheduled tick sweeps expired command-line login codes and device login requests

**Kind.** migration

**Action.** required

**What changed.** Framework migration 0045 adds `sssb_sweep_logins`, a function only the server's own database
connection may call (EXECUTE revoked from PUBLIC and `app_user`), and indexes on `cli_login_codes`, `device_logins`
and `device_login_rates` for it. The scheduled tick calls it in each tenant after the personal-data work and before the
audit purge, starting no tenant after 24 seconds of a 30-second server limit (later by as much as a longer limit
exceeds it) and, where the audit purge runs after it, none more than 2 seconds after the sweep began: it deletes a
command-line login code nobody traded, or a device login request nobody collected, fifteen minutes after it expired,
decided or not, and a device login rate window fifteen minutes after it began, at most 1,000 rows of each
table per tenant per tick, skipping any row another transaction holds, so it never waits on an erasure. Until now an
untraded code stayed in the table, naming its person, until they approved another login or were erased, and a device
request stayed until a poll saw its end or its person was erased, or for good if its CLI stopped polling. The tick's answer says what the sweep did (`loginSweep`); a tenant whose
sweep fails is a warning, and none fails the tick. A device login rate window longer than ten minutes is now refused.
The device login's verification address and the reference client trim an origin's trailing slashes with a loop rather
than a regex that backtracks on a long run of them. The migration creates, unguarded, these schema-wide names: the
indexes `cli_login_codes_tenant_expires_idx`, `device_logins_tenant_expires_idx` and
`device_login_rates_tenant_window_idx`, and the function `sssb_sweep_logins(integer)`.

**To adopt.** Required only of an app whose database already has a relation (a table, view, materialized view, index
or sequence) or a type of one of those names (an index of your own on `cli_login_codes`, say, made for a sweep of your own), or a function of that name that
takes one `integer`. On such a database 0045 fails and the upgrade's migrate stops. Rename yours in a release still on
0.35, deploy it and run its migrator, then upgrade, as the entry for migration 0043 shows (its sample already renames
the two indexes on an app's own `device_logins` and `device_login_rates`). For the other two names:

```ts
// src/app-config/db/migrations/10NN_rename_login_sweep_names.ts, listed in index.ts
export async function up(db: Kysely<unknown>): Promise<void> {
    await sql`
        DO $$ BEGIN
            IF to_regclass('public.cli_login_codes_tenant_expires_idx') IS NOT NULL
                AND to_regclass('public.app_cli_login_codes_expires_idx') IS NULL THEN
                ALTER INDEX public.cli_login_codes_tenant_expires_idx RENAME TO app_cli_login_codes_expires_idx;
            END IF;
            IF to_regprocedure('public.sssb_sweep_logins(integer)') IS NOT NULL
                AND to_regprocedure('public.app_sweep_logins(integer)') IS NULL THEN
                ALTER FUNCTION public.sssb_sweep_logins(integer) RENAME TO app_sweep_logins;
            END IF;
        END $$
    `.execute(db)
}
```

Change the migration that creates yours to create it under the new name, so the rename does nothing on a fresh
database. Apart from such a name, the migration names only the objects it creates, so it runs the same before or after
your own migrations.
