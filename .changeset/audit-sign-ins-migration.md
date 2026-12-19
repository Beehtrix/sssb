---
'@sssb/kit': minor
---

### Framework migration 0041 adds two partial indexes on the audit trail for its sign-in rows

**Kind.** migration

**Action.** required

**What changed.** Migration `0041_audit_sign_ins` adds `audit_events_sign_in_session_key`, a partial UNIQUE index on
`(tenant_id, org_id, (detail->>'session'))` for the verb `sign-in.succeeded`, which keeps a browser session to one row
per team, and `audit_events_sign_in_failed_idx` on `(tenant_id, credential_id, at)` for `sign-in.failed`, which the
refused tokens' rate limit reads. Both are built with a plain `CREATE INDEX`: a partial index holds only that verb's
rows, but building it still reads the whole of `audit_events`, and every write to the trail waits while each builds.
`app_user` keeps SELECT and INSERT on `audit_events` and nothing more.

**To adopt.** On a deployment with a large trail, run the upgrade's migrator at a quiet time. Required only of an app
that recorded audit rows under a verb of its own named `sign-in.succeeded` or `sign-in.failed` (SSSB wrote neither
before this release): SSSB's list now labels and groups them as SSSB's, and two `sign-in.succeeded` rows with the same
`session` in their detail, in one tenant and team, fail the unique index, and with it the upgrade's migrate.
`audit_events` forces row-level security even on its owner, so find them tenant by tenant (`SELECT id FROM tenants`), as
the owner, after `SELECT set_config('app.current_tenant', '<tenant id>', false)`:

```sql
SELECT org_id, detail->>'session' AS session, count(*)
FROM audit_events
WHERE action = 'sign-in.succeeded' AND detail->>'session' IS NOT NULL
GROUP BY org_id, detail->>'session'
HAVING count(*) > 1;
```

Whether or not it finds any, move your rows to verbs of your own in a release still on 0.34, deployed before you
upgrade, and have your code write those verbs from then on (in `AppAuditAction` too). A migration of yours does it in
every tenant (`app_user` may not update the trail; the migration's owner may):

```ts
// src/app-config/db/migrations/10NN_own_sign_in_verbs.ts, listed in index.ts
export async function up(db: Kysely<unknown>): Promise<void> {
    await sql`
        DO $$
        DECLARE v_tenant uuid;
        BEGIN
            FOR v_tenant IN SELECT id FROM public.tenants LOOP
                PERFORM pg_catalog.set_config('app.current_tenant', v_tenant::text, true);
                UPDATE public.audit_events SET action = 'app.signed-in' WHERE action = 'sign-in.succeeded';
                UPDATE public.audit_events SET action = 'app.sign-in-failed' WHERE action = 'sign-in.failed';
            END LOOP;
            PERFORM pg_catalog.set_config('app.current_tenant', '', true);
        END $$
    `.execute(db)
}
```

Never write either of SSSB's verbs yourself after the upgrade. An index of your own named
`audit_events_sign_in_session_key` or `audit_events_sign_in_failed_idx` fails 0041 too: drop or rename it in the same
release.
