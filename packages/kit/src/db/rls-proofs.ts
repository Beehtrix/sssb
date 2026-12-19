import { sql, type Kysely } from 'kysely'
import { KEYSET_MAX_LIMIT, encodeKeysetCursor } from '../core/keyset'
import { recordAuditEventIn } from './audit'
import { claimInboundRun } from './inbound-email'
import { auditListProofs } from './audit-list-proofs'
import type { DbPort } from '../ports/db'
import { jsonb } from './jsonb'
import { keysetPage, parseDbKeysetCursor } from './keyset'
import { peopleDirectoryProofs } from './people-directory-proofs'
import { personalTokensProofs } from './personal-tokens-proofs'
import { cliLoginCodesProofs } from './cli-login-codes-proofs'
import { deviceLoginsProofs } from './device-logins-proofs'
import { personalDataReplayProofs } from './personal-data-replay-proofs'
import { personalDataProofs } from './personal-data-proofs'
import { auditRetentionProofs } from './audit-retention-proofs'
import { loginSweepProofs } from './login-sweep-proofs'
import { signInsProofs } from './sign-ins-proofs'
import { valueTypeProofs } from './value-type-proofs'
import { webhookReplayProofs } from './webhook-replay-proofs'
import type { DB } from './schema'
import { runWithTenant } from './with-tenant'

/**
 * THE tenant-isolation proof suite (ADR-0004) — the FRAMEWORK half. Engine-agnostic on purpose: the
 * pglite unit test and the embedded-postgres/CI-service contract test run these exact assertions
 * against the real migrations, so if the fakes ever drift from real Postgres, one of the two breaks.
 *
 * FRAMEWORK/APP LINE (ADR-0012): this file touches ONLY framework tables (migrations 0001–0999) and
 * FRAMEWORK vocabulary — the job kind `digest-email`, the audit verb `membership.invited`, the
 * notification kind `org.invited`, the webhook event kind `job.status_changed`. That is what makes it
 * a framework asset: delete the demo app and SSSB still proves its own tenancy. The app's own tables
 * are proved by its seam module (src/app-config/db/rls-proofs.ts, conforming to `RlsProofSuite`
 * below); ./rls-proof-runner composes the two and runs them as ONE suite on both engines.
 *
 * Returns nothing; throws (via the injected expect) on any violation.
 */
export interface ProofExpectation {
    toBe(expected: unknown): void
}

/**
 * The fixtures both halves share, seeded by the runner as the privileged migration user before either
 * half runs. Two tenants to isolate against, plus one organization inside EACH: the org-scoped tables
 * on both sides of the line need a valid org id on the right tenant, and their cross-tenant WITH CHECK
 * proofs need a valid org id on the WRONG tenant — so that the rejection is attributable to the tenant
 * boundary and not to a fabricated foreign key.
 */
export interface RlsProofContext {
    /**
     * The PRIVILEGED connection: it seeds the fixtures and runs the negative control (a read WITHOUT the
     * role switch sees every tenant). A superuser, in every pass.
     */
    db: Kysely<DB>
    /**
     * The connection that SWITCHES to `app_user`, and the one every `runWithTenant` and every
     * `SET LOCAL ROLE app_user` in a proof must use. It is `db` itself in the default passes. In the
     * contract suite's non-superuser pass it is the database OWNER, the way Aurora's master user connects,
     * so a proof that switches on `db` instead would hide whether the owner may switch at all
     * (`owner-pass.ts`, migration 0015).
     */
    appDb: Kysely<DB>
    /**
     * The same handle behind the `DbPort` interface, so a proof can drive PRODUCT code that takes the
     * port — `keysetPage`, which opens its own `withTenant` transaction — instead of re-implementing it
     * and proving a copy. Built by the runner.
     */
    dbPort: DbPort
    /** Injected, not imported, so one suite runs unchanged under both vitest configs (unit + contract). */
    expect: (actual: unknown) => ProofExpectation
    alphaTenantId: string
    demoTenantId: string
    /** An organization under `alphaTenantId`. */
    alphaOrgId: string
    /** An organization under `demoTenantId` — a VALID org id on the WRONG tenant. */
    demoOrgId: string
}

/**
 * The contract an RLS proof suite conforms to: the framework's half below, and the app's half on the
 * seam (src/app-config/db/rls-proofs.ts). An adopter with no tenant tables of its own registers a
 * no-op — "unused capability = empty registration" (ADR-0012).
 */
export type RlsProofSuite = (context: RlsProofContext) => Promise<void>

/**
 * The app's named exceptions to the coverage check's tenant predicate (`./rls-coverage.ts`): an OPTIONAL export of the
 * app's `@sssb/app-config/db/rls-proofs` module, beside `appRlsProofs`, keyed by schema-qualified relation, then by
 * policy name, each with the reason the policy isolates tenants another way:
 *
 *     export const rlsPolicyExceptions: RlsPolicyExceptions = {
 *         'public.notes': { notes_by_org: 'scoped through the org, whose tenant the subquery compares' },
 *     }
 *
 * An excepted policy must still read the tenant setting in each expression, and its proof belongs beside it in
 * `appRlsProofs`, since nothing else shows it isolates. An entry the check never needed fails as stale.
 */
export type RlsPolicyExceptions = Readonly<Record<string, Readonly<Record<string, string>>>>

/**
 * The app's named exceptions to the coverage check's rule on SECURITY DEFINER functions (`./rls-coverage.ts`,
 * safeinsights/sssb#538): an OPTIONAL export of the app's `@sssb/app-config/db/rls-proofs` module, beside
 * `appRlsProofs`, keyed by the function's signature as the check's failure prints it (each name as `quote_ident` writes
 * it, then the argument types as `oidvectortypes` lists them), each with the reason `app_user` may reach it:
 *
 *     export const rlsDefinerExceptions: RlsDefinerExceptions = {
 *         'public.audit_digest(uuid, integer)': 'reads one tenant, the one app.current_tenant names, and refuses none',
 *     }
 *
 * A definer function runs as its owner, past row-level security, so its proof that it keeps to the request's tenant
 * belongs beside it in `appRlsProofs`. An eraser `createPersonEraser` wrote needs no entry (`provePersonEraser` proves
 * it), and one the app need not let `app_user` call needs none either: revoke its EXECUTE from PUBLIC, which closes
 * every way but the ones Postgres takes without asking (an aggregate's, a type's or an operator family's support), where
 * the failure says so. An entry the check never needed fails as stale.
 */
export type RlsDefinerExceptions = Readonly<Record<string, string>>

export const frameworkRlsProofs: RlsProofSuite = async (context) => {
    const { db, appDb, dbPort, expect, alphaTenantId, demoTenantId, alphaOrgId, demoOrgId } = context
    // ---- jobs + job_status_changes: tenant isolation, plus an append-only history ----
    //
    // The framework's first-class tenant-scoped table (0004), and therefore where the BASE guarantees
    // are proved: read isolation both directions, the negative control that proves those reads aren't
    // passing vacuously, fail-closed with the role set but no tenant context, and WITH CHECK on write.
    // `digest-email` is the framework's own job kind (@sssb/kit/core/jobs.ts FRAMEWORK_JOB_KINDS) — the kind
    // is incidental to the isolation being proved, and app kinds are the app suite's business.

    // seed one job + its opening timeline row per tenant, as the privileged migration user
    const [alphaJob] = await db
        .insertInto('jobs')
        .values({ tenant_id: alphaTenantId, kind: 'digest-email', payload: { scope: 'alpha' } })
        .returning('id')
        .execute()
    const [demoJob] = await db
        .insertInto('jobs')
        .values({ tenant_id: demoTenantId, kind: 'digest-email', payload: { scope: 'demo' } })
        .returning('id')
        .execute()
    await db
        .insertInto('job_status_changes')
        .values([
            { tenant_id: alphaTenantId, job_id: alphaJob!.id, status: 'queued', message: null },
            { tenant_id: demoTenantId, job_id: demoJob!.id, status: 'queued', message: null },
        ])
        .execute()

    // jsonb payload round-trips as a parsed object (read as the privileged user)
    const [alphaJobRow] = await db.selectFrom('jobs').select('payload').where('id', '=', alphaJob!.id).execute()
    expect((alphaJobRow!.payload as { scope: string }).scope).toBe('alpha')

    // read isolation, both directions, on BOTH tables, via UNFILTERED selects under RLS
    const alphaJobs = await runWithTenant(appDb, alphaTenantId, (trx) => trx.selectFrom('jobs').selectAll().execute())
    expect(alphaJobs.filter((r) => r.tenant_id === demoTenantId).length).toBe(0)
    expect(alphaJobs.filter((r) => r.tenant_id === alphaTenantId).length).toBe(1)
    const demoJobs = await runWithTenant(appDb, demoTenantId, (trx) => trx.selectFrom('jobs').selectAll().execute())
    expect(demoJobs.filter((r) => r.tenant_id === alphaTenantId).length).toBe(0)
    expect(demoJobs.filter((r) => r.tenant_id === demoTenantId).length).toBe(1)

    // negative control: WITHOUT SET LOCAL ROLE the privileged user bypasses RLS — proves the isolation
    // assertions above aren't passing vacuously
    const allJobs = await db.selectFrom('jobs').selectAll().execute()
    expect(allJobs.length >= 2).toBe(true)

    // fail-closed: role set, no tenant context -> zero rows (and no cast error)
    const noContextJobs = await appDb.transaction().execute(async (trx) => {
        await sql`SET LOCAL ROLE app_user`.execute(trx)
        return trx.selectFrom('jobs').selectAll().execute()
    })
    expect(noContextJobs.length).toBe(0)

    const alphaChanges = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.selectFrom('job_status_changes').selectAll().execute(),
    )
    expect(alphaChanges.filter((r) => r.tenant_id === demoTenantId).length).toBe(0)
    expect(alphaChanges.filter((r) => r.tenant_id === alphaTenantId).length).toBe(1)
    const demoChanges = await runWithTenant(appDb, demoTenantId, (trx) =>
        trx.selectFrom('job_status_changes').selectAll().execute(),
    )
    expect(demoChanges.filter((r) => r.tenant_id === alphaTenantId).length).toBe(0)
    expect(demoChanges.filter((r) => r.tenant_id === demoTenantId).length).toBe(1)

    // write isolation on jobs: INSERT carrying the other tenant's id is rejected by WITH CHECK
    let jobWriteRejected = false
    try {
        await runWithTenant(appDb, alphaTenantId, (trx) =>
            trx.insertInto('jobs').values({ tenant_id: demoTenantId, kind: 'digest-email', payload: {} }).execute(),
        )
    } catch (error) {
        jobWriteRejected = /row-level security/.test(String(error))
    }
    expect(jobWriteRejected).toBe(true)

    // append-only history: as app_user (with tenant context set) an UPDATE on job_status_changes
    // FAILS at the privilege layer — the table's only grants are SELECT, INSERT
    let changeUpdateRejected = false
    try {
        await appDb.transaction().execute(async (trx) => {
            await sql`SET LOCAL ROLE app_user`.execute(trx)
            await sql`SELECT set_config('app.current_tenant', ${alphaTenantId}, true)`.execute(trx)
            await sql`UPDATE job_status_changes SET message = 'tampered'`.execute(trx)
        })
    } catch (error) {
        changeUpdateRejected = /permission denied/.test(String(error))
    }
    expect(changeUpdateRejected).toBe(true)

    // ...and a DELETE fails the same way — history rows can never be erased
    let changeDeleteRejected = false
    try {
        await appDb.transaction().execute(async (trx) => {
            await sql`SET LOCAL ROLE app_user`.execute(trx)
            await sql`SELECT set_config('app.current_tenant', ${alphaTenantId}, true)`.execute(trx)
            await sql`DELETE FROM job_status_changes`.execute(trx)
        })
    } catch (error) {
        changeDeleteRejected = /permission denied/.test(String(error))
    }
    expect(changeDeleteRejected).toBe(true)

    // ---- service_keys: infra table (NO RLS), SELECT-only at the privilege layer ----

    // one service key under alpha's org, seeded as the privileged migration user
    await db
        .insertInto('service_keys')
        .values({ tenant_id: alphaTenantId, org_id: alphaOrgId, public_key_pem: '-----BEGIN PUBLIC KEY-----proof' })
        .execute()

    // app_user CAN SELECT service_keys — verification reads these during request auth (no RLS, so
    // the row is visible even with tenant context set to alpha)
    const keyRows = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.selectFrom('service_keys').selectAll().execute(),
    )
    expect(keyRows.some((r) => r.org_id === alphaOrgId)).toBe(true)

    // ...but INSERT fails at the privilege layer — only SELECT is granted (writes are owner-only)
    let keyInsertRejected = false
    try {
        await appDb.transaction().execute(async (trx) => {
            await sql`SET LOCAL ROLE app_user`.execute(trx)
            await sql`SELECT set_config('app.current_tenant', ${alphaTenantId}, true)`.execute(trx)
            await sql`INSERT INTO service_keys (tenant_id, org_id, public_key_pem)
                      VALUES (${alphaTenantId}, ${alphaOrgId}, 'smuggled')`.execute(trx)
        })
    } catch (error) {
        keyInsertRejected = /permission denied/.test(String(error))
    }
    expect(keyInsertRejected).toBe(true)

    // ...and UPDATE fails the same way — a key row can never be rewritten by the app role, nor named as one whose
    // tokens may carry no audience (0031)
    for (const change of [
        sql`UPDATE service_keys SET public_key_pem = 'tampered'`,
        sql`UPDATE service_keys SET no_audience_reason = 'smuggled'`,
    ]) {
        let keyUpdateRejected = false
        try {
            await appDb.transaction().execute(async (trx) => {
                await sql`SET LOCAL ROLE app_user`.execute(trx)
                await sql`SELECT set_config('app.current_tenant', ${alphaTenantId}, true)`.execute(trx)
                await change.execute(trx)
            })
        } catch (error) {
            keyUpdateRejected = /permission denied/.test(String(error))
        }
        expect(keyUpdateRejected).toBe(true)
    }

    // ...and DELETE fails the same way — revocation is an owner-only write
    let keyDeleteRejected = false
    try {
        await appDb.transaction().execute(async (trx) => {
            await sql`SET LOCAL ROLE app_user`.execute(trx)
            await sql`SELECT set_config('app.current_tenant', ${alphaTenantId}, true)`.execute(trx)
            await sql`DELETE FROM service_keys`.execute(trx)
        })
    } catch (error) {
        keyDeleteRejected = /permission denied/.test(String(error))
    }
    expect(keyDeleteRejected).toBe(true)

    // ---- organizations: cross-tenant READ, tenant-scoped WRITES (0018_organizations_write) ----
    //
    // An infra table like service_keys for reading: a request reads any tenant's teams (callers are resolved
    // before a tenant context exists). But app_user also holds INSERT, UPDATE and DELETE, so a request can
    // create, rename and delete teams, and row-level security confines each of those to the request's own tenant.
    // Every write below is the shape a route would send; each cross-tenant one must land nowhere.
    const orgStamp = Date.now()
    // Every write through orgWriteFails ROLLS BACK, whatever it does, so a regression shows as a red proof and never leaves a
    // stray or rewritten team behind in a contract database that is reused.
    const rolledBack = new Error('rolled back')
    const orgWriteFails = async (tenantId: string | null, write: (trx: Kysely<DB>) => Promise<unknown>) => {
        try {
            await appDb.transaction().execute(async (trx) => {
                await sql`SET LOCAL ROLE app_user`.execute(trx)
                if (tenantId !== null) {
                    await sql`SELECT set_config('app.current_tenant', ${tenantId}, true)`.execute(trx)
                }
                await write(trx)
                throw rolledBack
            })
        } catch (error) {
            return error === rolledBack ? 'no error' : String(error)
        }
        return 'no error'
    }
    const demoOrgName = async () =>
        (await db.selectFrom('organizations').select('name').where('id', '=', demoOrgId).executeTakeFirstOrThrow()).name

    // the read stays cross-tenant: alpha's request sees demo's team (the exemption, unchanged)
    const orgsSeenByAlpha = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.selectFrom('organizations').select('id').where('id', 'in', [alphaOrgId, demoOrgId]).execute(),
    )
    expect(orgsSeenByAlpha.length).toBe(2)

    // a request creates, renames and deletes a team of its OWN tenant
    const [ownOrg] = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx
            .insertInto('organizations')
            .values({ tenant_id: alphaTenantId, slug: `alpha-own-${orgStamp}`, name: 'Alpha Own' })
            .returning('id')
            .execute(),
    )
    const renamed = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.updateTable('organizations').set({ name: 'Alpha Renamed' }).where('id', '=', ownOrg!.id).executeTakeFirst(),
    )
    expect(Number(renamed.numUpdatedRows)).toBe(1)

    // INSERT carrying the other tenant's id is rejected by WITH CHECK
    const foreignInsert = await orgWriteFails(alphaTenantId, (trx) =>
        trx
            .insertInto('organizations')
            .values({ tenant_id: demoTenantId, slug: `smuggled-${orgStamp}`, name: 'Smuggled' })
            .execute(),
    )
    expect(/row-level security/.test(foreignInsert)).toBe(true)

    // UPDATE and DELETE never reach the other tenant's team: zero rows, and the row is untouched
    const foreignRename = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.updateTable('organizations').set({ name: 'Hijacked' }).where('id', '=', demoOrgId).executeTakeFirst(),
    )
    expect(Number(foreignRename.numUpdatedRows)).toBe(0)
    const foreignDelete = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.deleteFrom('organizations').where('id', '=', demoOrgId).executeTakeFirst(),
    )
    expect(Number(foreignDelete.numDeletedRows)).toBe(0)
    expect(await demoOrgName()).toBe('Demo Proof Org')

    // only a team's name is a request's to change: its tenant, its slug and its id are not, and a new team's id is the
    // default (the grants are column grants)
    for (const change of [
        { tenant_id: demoTenantId },
        { slug: `alpha-moved-${orgStamp}` },
        { id: '00000000-0000-4000-8000-000000000018' },
    ]) {
        const refused = await orgWriteFails(alphaTenantId, (trx) =>
            trx.updateTable('organizations').set(change).where('id', '=', ownOrg!.id).execute(),
        )
        expect(/permission denied/.test(refused)).toBe(true)
    }
    const mintedId = await orgWriteFails(alphaTenantId, (trx) =>
        trx
            .insertInto('organizations')
            .values({
                id: '00000000-0000-4000-8000-000000000018',
                tenant_id: alphaTenantId,
                slug: `minted-${orgStamp}`,
                name: 'Minted',
            })
            .execute(),
    )
    expect(/permission denied/.test(mintedId)).toBe(true)

    // the identity provider's id for a team (0026_org_provider_binding, safeinsights/sssb#438): a request can never
    // bind a team, new or old, nor rebind or unbind one (no grant on the column), and as the owner, who binds, one
    // provider organization stands for at most one team in any tenant, and an empty id is no binding
    const bornBound = await orgWriteFails(alphaTenantId, (trx) =>
        trx
            .insertInto('organizations')
            .values({
                tenant_id: alphaTenantId,
                slug: `alpha-bound-${orgStamp}`,
                name: 'Alpha Bound',
                provider_org_id: `org_proof_${orgStamp}`,
            })
            .execute(),
    )
    expect(/permission denied/.test(bornBound)).toBe(true)
    for (const providerOrgId of [`org_rebound_${orgStamp}`, null]) {
        const rebind = await orgWriteFails(alphaTenantId, (trx) =>
            trx
                .updateTable('organizations')
                .set({ provider_org_id: providerOrgId })
                .where('id', '=', ownOrg!.id)
                .execute(),
        )
        expect(/permission denied/.test(rebind)).toBe(true)
    }
    const sharedProviderOrg = await orgWriteFails(alphaTenantId, async (trx) => {
        await sql`RESET ROLE`.execute(trx)
        for (const n of [1, 2]) {
            await trx
                .insertInto('organizations')
                .values({
                    tenant_id: alphaTenantId,
                    slug: `alpha-twin-${n}-${orgStamp}`,
                    name: 'Alpha Twin',
                    provider_org_id: `org_twin_${orgStamp}`,
                })
                .execute()
        }
    })
    expect(/organizations_provider_org_id_unique/.test(sharedProviderOrg)).toBe(true)
    const emptyBinding = await orgWriteFails(alphaTenantId, async (trx) => {
        await sql`RESET ROLE`.execute(trx)
        return trx
            .insertInto('organizations')
            .values({ tenant_id: alphaTenantId, slug: `alpha-empty-${orgStamp}`, name: 'Empty', provider_org_id: '' })
            .execute()
    })
    expect(/organizations_provider_org_id_check/.test(emptyBinding)).toBe(true)
    // and a bound team of another tenant is refused as well (the grant, before row-level security)
    const foreignBound = await orgWriteFails(alphaTenantId, (trx) =>
        trx
            .insertInto('organizations')
            .values({
                tenant_id: demoTenantId,
                slug: `smuggled-bound-${orgStamp}`,
                name: 'Smuggled',
                provider_org_id: `org_smuggled_${orgStamp}`,
            })
            .execute(),
    )
    expect(/permission denied/.test(foreignBound)).toBe(true)

    // a team's display time zone (0027_org_time_zone, safeinsights/sssb#454): a request sets and clears its own team's,
    // never another tenant's (zero rows, the row untouched), and never with a value that is not a zone name's shape; a
    // new team starts with none (the column is not in the INSERT grant)
    const zoneOf = async (orgId: string) =>
        (await db.selectFrom('organizations').select('time_zone').where('id', '=', orgId).executeTakeFirstOrThrow())
            .time_zone
    for (const zone of ['America/Chicago', null]) {
        const zoned = await runWithTenant(appDb, alphaTenantId, (trx) =>
            trx.updateTable('organizations').set({ time_zone: zone }).where('id', '=', ownOrg!.id).executeTakeFirst(),
        )
        expect(Number(zoned.numUpdatedRows)).toBe(1)
        expect(await zoneOf(ownOrg!.id)).toBe(zone)
    }
    const foreignZone = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx
            .updateTable('organizations')
            .set({ time_zone: 'Asia/Tokyo' })
            .where('id', '=', demoOrgId)
            .executeTakeFirst(),
    )
    expect(Number(foreignZone.numUpdatedRows)).toBe(0)
    expect(await zoneOf(demoOrgId)).toBe(null)
    for (const malformed of ['+05:00', '', 'Not a zone', `Area/${'x'.repeat(64)}`]) {
        const refused = await orgWriteFails(alphaTenantId, (trx) =>
            trx.updateTable('organizations').set({ time_zone: malformed }).where('id', '=', ownOrg!.id).execute(),
        )
        expect(/organizations_time_zone_check/.test(refused)).toBe(true)
    }
    const bornZoned = await orgWriteFails(alphaTenantId, (trx) =>
        trx
            .insertInto('organizations')
            .values({
                tenant_id: alphaTenantId,
                slug: `alpha-zoned-${orgStamp}`,
                name: 'Alpha Zoned',
                // @ts-expect-error -- the column is not insertable (schema.ts), as the grant says; the proof sends it anyway
                time_zone: 'Europe/Paris',
            })
            .execute(),
    )
    expect(/permission denied/.test(bornZoned)).toBe(true)

    // a new team cannot take a slug another tenant's team holds (0018), nor can a team be renamed onto one (0033,
    // safeinsights/sssb#211): the slug is how the identity provider and a person name a team, so it stays one tenant's
    const { slug: demoOrgSlug } = await db
        .selectFrom('organizations')
        .select('slug')
        .where('id', '=', demoOrgId)
        .executeTakeFirstOrThrow()
    const squat = await orgWriteFails(alphaTenantId, (trx) =>
        trx
            .insertInto('organizations')
            .values({ tenant_id: alphaTenantId, slug: demoOrgSlug, name: 'Squat' })
            .execute(),
    )
    expect(/row-level security/.test(squat)).toBe(true)

    // `app_user` may not change a slug at all (the column grants above). Were an app to grant `UPDATE (slug)`, the
    // UPDATE policy would still refuse a slug another tenant holds, and still let a team change to a free one. The grant
    // is the owner's, inside a transaction that always rolls back, so it never outlives the proof.
    const renameUnderSlugGrant = (slug: string) =>
        orgWriteFails(alphaTenantId, async (trx) => {
            await sql`RESET ROLE`.execute(trx)
            await sql`GRANT UPDATE (slug) ON organizations TO app_user`.execute(trx)
            await sql`SET LOCAL ROLE app_user`.execute(trx)
            const moved = await trx
                .updateTable('organizations')
                .set({ slug })
                .where('id', '=', ownOrg!.id)
                .executeTakeFirst()
            if (Number(moved.numUpdatedRows) !== 1) throw new Error('the update reached no row')
        })
    expect(/row-level security/.test(await renameUnderSlugGrant(demoOrgSlug))).toBe(true)
    expect(await renameUnderSlugGrant(`alpha-moved-${orgStamp}`)).toBe('no error')

    // ...and only a CHANGED slug is checked: a team whose slug another tenant also holds (the owner can write one, as
    // every write could before 0018) is still renamed, and still has its time zone set
    const [twin] = await db
        .insertInto('organizations')
        .values({ tenant_id: alphaTenantId, slug: demoOrgSlug, name: 'Owner-made Twin' })
        .returning('id')
        .execute()
    try {
        const twinRenamed = await runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .updateTable('organizations')
                .set({ name: 'Twin Renamed' })
                .where('id', '=', twin!.id)
                .executeTakeFirst(),
        )
        expect(Number(twinRenamed.numUpdatedRows)).toBe(1)
        const twinZoned = await runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .updateTable('organizations')
                .set({ time_zone: 'Europe/Paris' })
                .where('id', '=', twin!.id)
                .executeTakeFirst(),
        )
        expect(Number(twinZoned.numUpdatedRows)).toBe(1)
        // one statement over several teams, the twin among them: each row's slug is checked against its own old one
        const bothRenamed = await runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .updateTable('organizations')
                .set({ name: 'Renamed Together' })
                .where('id', 'in', [ownOrg!.id, twin!.id])
                .executeTakeFirst(),
        )
        expect(Number(bothRenamed.numUpdatedRows)).toBe(2)
        // and a twin that gives its slug up cannot take it back, since another tenant holds it
        const backAgain = await orgWriteFails(alphaTenantId, async (trx) => {
            await sql`RESET ROLE`.execute(trx)
            await sql`GRANT UPDATE (slug) ON organizations TO app_user`.execute(trx)
            await sql`SET LOCAL ROLE app_user`.execute(trx)
            await trx
                .updateTable('organizations')
                .set({ slug: `twin-away-${orgStamp}` })
                .where('id', '=', twin!.id)
                .execute()
            await trx.updateTable('organizations').set({ slug: demoOrgSlug }).where('id', '=', twin!.id).execute()
        })
        expect(/row-level security/.test(backAgain)).toBe(true)
    } finally {
        await db.deleteFrom('organizations').where('id', '=', twin!.id).execute()
    }

    // fail-closed: role set, no tenant context -> no write lands anywhere
    const contextlessInsert = await orgWriteFails(null, (trx) =>
        trx
            .insertInto('organizations')
            .values({ tenant_id: alphaTenantId, slug: `contextless-${orgStamp}`, name: 'Contextless' })
            .execute(),
    )
    expect(/row-level security/.test(contextlessInsert)).toBe(true)
    let contextlessWrites = -1
    const contextless = await orgWriteFails(null, async (trx) => {
        const update = await trx.updateTable('organizations').set({ name: 'Contextless' }).executeTakeFirst()
        const remove = await trx.deleteFrom('organizations').executeTakeFirst()
        contextlessWrites = Number(update.numUpdatedRows) + Number(remove.numDeletedRows)
    })
    expect(contextless).toBe('no error')
    expect(contextlessWrites).toBe(0)

    // TRUNCATE ignores row-level security, so it is not granted
    const truncate = await orgWriteFails(alphaTenantId, (trx) => sql`TRUNCATE organizations`.execute(trx))
    expect(/permission denied/.test(truncate)).toBe(true)

    // the composite key lets a table pin its org to its own tenant: a row naming demo's team under alpha is refused.
    // The probe table is a plain one (a temporary table may not reference a permanent one), created as the owner
    // inside a transaction that always rolls back, so it never outlives the proof.
    const compositeRefused = await orgWriteFails(alphaTenantId, async (trx) => {
        await sql`RESET ROLE`.execute(trx)
        await sql`CREATE TABLE org_pinned_probe (tenant_id uuid, org_id uuid,
                  FOREIGN KEY (tenant_id, org_id) REFERENCES organizations (tenant_id, id))`.execute(trx)
        await sql`INSERT INTO org_pinned_probe VALUES (${alphaTenantId}, ${alphaOrgId})`.execute(trx)
        await sql`INSERT INTO org_pinned_probe VALUES (${alphaTenantId}, ${demoOrgId})`.execute(trx)
        throw new Error("the composite key accepted another tenant's org")
    })
    expect(/foreign key/.test(compositeRefused)).toBe(true)

    // and the request deletes the team it made, which nothing references
    const ownDelete = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.deleteFrom('organizations').where('id', '=', ownOrg!.id).executeTakeFirst(),
    )
    expect(Number(ownDelete.numDeletedRows)).toBe(1)

    // ---- audit_events: tenant-only RLS, org_id NOT NULL, APPEND-ONLY (SELECT/INSERT, no UPDATE/DELETE) ----
    //
    // The compliance-grade product record. Same tenant-only RLS shape as jobs. Two extra guarantees:
    // the audit trail is immutable at the privilege layer (the job_status_changes precedent) — neither
    // an UPDATE nor a DELETE is granted, so a recorded event can never be rewritten or erased.
    // `membership.invited` / `Membership` are FRAMEWORK vocabulary (@sssb/kit/db/audit.ts,
    // @sssb/kit/core/abilities.ts); the app's own verbs are exercised by the app suite.

    // One audit event per tenant, seeded as the privileged migration user (using each tenant's org).
    await db
        .insertInto('audit_events')
        .values([
            {
                tenant_id: alphaTenantId,
                org_id: alphaOrgId,
                actor_user_id: 'proof-user',
                action: 'membership.invited',
                subject_type: 'Membership',
                subject_id: 'membership-alpha',
            },
            {
                tenant_id: demoTenantId,
                org_id: demoOrgId,
                actor_user_id: 'proof-user',
                action: 'membership.invited',
                subject_type: 'Membership',
                subject_id: 'membership-demo',
            },
        ])
        .execute()

    // (a) tenant isolation, both directions, via UNFILTERED selects under RLS.
    const alphaAudit = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.selectFrom('audit_events').selectAll().execute(),
    )
    expect(alphaAudit.filter((r) => r.tenant_id === demoTenantId).length).toBe(0)
    expect(alphaAudit.filter((r) => r.tenant_id === alphaTenantId).length).toBe(1)
    const demoAudit = await runWithTenant(appDb, demoTenantId, (trx) =>
        trx.selectFrom('audit_events').selectAll().execute(),
    )
    expect(demoAudit.filter((r) => r.tenant_id === alphaTenantId).length).toBe(0)
    expect(demoAudit.filter((r) => r.tenant_id === demoTenantId).length).toBe(1)

    // (a) write isolation: INSERT carrying the OTHER tenant's id is rejected by WITH CHECK, even with a
    // valid demo org id — the tenant, not the org, is the RLS boundary.
    let auditWriteRejected = false
    try {
        await runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .insertInto('audit_events')
                .values({
                    tenant_id: demoTenantId,
                    org_id: demoOrgId,
                    actor_user_id: 'proof-user',
                    action: 'membership.invited',
                    subject_type: 'Membership',
                    subject_id: 'smuggled',
                })
                .execute(),
        )
    } catch (error) {
        auditWriteRejected = /row-level security/.test(String(error))
    }
    expect(auditWriteRejected).toBe(true)

    // (a) the credential columns (0014) ride the same grant: app_user, in its own tenant, INSERTs a row
    // naming the credential that acted and reads it back. Table-level grants cover columns added later,
    // so the trail gained columns without gaining a privilege.
    await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx
            .insertInto('audit_events')
            .values({
                tenant_id: alphaTenantId,
                org_id: alphaOrgId,
                actor_user_id: 'proof-user',
                action: 'membership.invited',
                subject_type: 'Membership',
                subject_id: 'membership-by-token',
                credential_kind: 'proof-token',
                credential_id: 'proof-token-1',
            })
            .execute(),
    )
    const byToken = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx
            .selectFrom('audit_events')
            .select(['credential_kind', 'credential_id'])
            .where('subject_id', '=', 'membership-by-token')
            .executeTakeFirstOrThrow(),
    )
    expect(byToken.credential_kind).toBe('proof-token')
    expect(byToken.credential_id).toBe('proof-token-1')

    // (a) so does `detail` (0016): app_user writes a nested jsonb detail in its own tenant and reads back
    // the same object, on both engines. A row that writes none reads NULL.
    await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx
            .insertInto('audit_events')
            .values({
                tenant_id: alphaTenantId,
                org_id: alphaOrgId,
                actor_user_id: 'proof-user',
                action: 'membership.invited',
                subject_type: 'Membership',
                subject_id: 'membership-with-detail',
                detail: jsonb({ refusal: 'revoked', removed: 3, steps: ['a', 'b'], nested: { ok: true } }),
            })
            .execute(),
    )
    const details = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx
            .selectFrom('audit_events')
            .select(['subject_id', 'detail'])
            .where('subject_id', 'in', ['membership-with-detail', 'membership-by-token'])
            .execute(),
    )
    const written = details.find((r) => r.subject_id === 'membership-with-detail')?.detail
    expect(written?.['refusal']).toBe('revoked')
    expect(written?.['removed']).toBe(3)
    expect(Array.isArray(written?.['steps']) && written['steps'].join(',')).toBe('a,b')
    expect((written?.['nested'] as { ok?: unknown } | undefined)?.ok).toBe(true)
    expect(details.find((r) => r.subject_id === 'membership-by-token')?.detail).toBe(null)

    // (b) append-only: as app_user (with tenant context set) an UPDATE FAILS at the privilege layer —
    // the table's only grants are SELECT, INSERT.
    let auditUpdateRejected = false
    try {
        await appDb.transaction().execute(async (trx) => {
            await sql`SET LOCAL ROLE app_user`.execute(trx)
            await sql`SELECT set_config('app.current_tenant', ${alphaTenantId}, true)`.execute(trx)
            await sql`UPDATE audit_events SET action = 'tampered'`.execute(trx)
        })
    } catch (error) {
        auditUpdateRejected = /permission denied/.test(String(error))
    }
    expect(auditUpdateRejected).toBe(true)

    // ...including the detail: once written, app_user can neither correct nor redact it (0016); only the person
    // eraser replaces values in it (0023, proved in ./personal-data-proofs.ts).
    let auditDetailUpdateRejected = false
    try {
        await appDb.transaction().execute(async (trx) => {
            await sql`SET LOCAL ROLE app_user`.execute(trx)
            await sql`SELECT set_config('app.current_tenant', ${alphaTenantId}, true)`.execute(trx)
            await sql`UPDATE audit_events SET detail = NULL WHERE subject_id = 'membership-with-detail'`.execute(trx)
        })
    } catch (error) {
        auditDetailUpdateRejected = /permission denied/.test(String(error))
    }
    expect(auditDetailUpdateRejected).toBe(true)

    // ...and a DELETE fails the same way — audit rows can never be erased.
    let auditDeleteRejected = false
    try {
        await appDb.transaction().execute(async (trx) => {
            await sql`SET LOCAL ROLE app_user`.execute(trx)
            await sql`SELECT set_config('app.current_tenant', ${alphaTenantId}, true)`.execute(trx)
            await sql`DELETE FROM audit_events`.execute(trx)
        })
    } catch (error) {
        auditDeleteRejected = /permission denied/.test(String(error))
    }
    expect(auditDeleteRejected).toBe(true)

    // ---- recordAuditEventIn: the event commits with the mutation it describes, or neither does (safeinsights/sssb#613) ----
    const together = (subjectId: string, fail: boolean) =>
        runWithTenant(appDb, alphaTenantId, async (trx) => {
            await trx.updateTable('organizations').set({ name: subjectId }).where('id', '=', alphaOrgId).execute()
            await recordAuditEventIn(dbPort, trx, {
                orgId: alphaOrgId,
                actorUserId: 'proof-actor',
                action: 'membership.invited',
                subjectType: 'Membership',
                subjectId,
            })
            if (fail) throw rolledBack
        })
    await together('audit-both', false)
    await together('audit-neither', true).catch((error: unknown) => {
        if (error !== rolledBack) throw error
    })
    const recordedTogether = await db
        .selectFrom('audit_events')
        .innerJoin('organizations', 'organizations.id', 'audit_events.org_id')
        .select(['audit_events.subject_id', 'audit_events.tenant_id', 'organizations.name'])
        .where('audit_events.subject_id', 'in', ['audit-both', 'audit-neither'])
        .execute()
    expect(JSON.stringify(recordedTogether)).toBe(
        JSON.stringify([{ subject_id: 'audit-both', tenant_id: alphaTenantId, name: 'audit-both' }]),
    )
    // Outside withTenant there is no tenant to record it in, so no role writes it: not the one that switches, nor the
    // privileged one, which row-level security does not stop.
    for (const handle of [appDb, db]) {
        let refused = 'no error'
        try {
            await handle.transaction().execute((trx) =>
                recordAuditEventIn(dbPort, trx, {
                    orgId: alphaOrgId,
                    actorUserId: 'proof-actor',
                    action: 'membership.invited',
                    subjectType: 'Membership',
                }),
            )
        } catch (error) {
            refused = String(error)
        }
        expect(/tenant_id|row-level security/.test(refused)).toBe(true)
    }

    // ---- job_schedules: tenant-only RLS, full SELECT/INSERT/UPDATE/DELETE grant ----
    //
    // Same tenant-isolation shape as jobs; org_id is an app-level filter, not an RLS anchor. The
    // one extra guarantee proved here is that the scheduler's advance path — a scoped UPDATE of
    // next_run_at — succeeds under RLS (it is how the due-scan marks a schedule fired).
    const [schedOrgAlpha] = await db
        .insertInto('organizations')
        .values({ tenant_id: alphaTenantId, slug: `sched-a-${Date.now()}`, name: 'Sched Org A' })
        .returning('id')
        .execute()
    const [schedOrgDemo] = await db
        .insertInto('organizations')
        .values({ tenant_id: demoTenantId, slug: `sched-d-${Date.now()}`, name: 'Sched Org D' })
        .returning('id')
        .execute()

    const weeklySpec = { type: 'weekly', utcDay: 1, atUtcHour: 13, atUtcMinute: 0 }
    const [alphaSchedule] = await db
        .insertInto('job_schedules')
        .values({
            tenant_id: alphaTenantId,
            org_id: schedOrgAlpha!.id,
            kind: 'digest-email',
            spec: weeklySpec,
            next_run_at: new Date('2026-08-03T13:00:00.000Z'),
            created_by: 'proof',
        })
        .returning('id')
        .execute()
    await db
        .insertInto('job_schedules')
        .values({
            tenant_id: demoTenantId,
            org_id: schedOrgDemo!.id,
            kind: 'digest-email',
            spec: weeklySpec,
            next_run_at: new Date('2026-08-03T13:00:00.000Z'),
            created_by: 'proof',
        })
        .execute()

    // read isolation, both directions, via UNFILTERED selects under RLS
    const alphaScheds = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.selectFrom('job_schedules').selectAll().execute(),
    )
    expect(alphaScheds.filter((r) => r.tenant_id === demoTenantId).length).toBe(0)
    expect(alphaScheds.filter((r) => r.tenant_id === alphaTenantId).length).toBe(1)
    const demoScheds = await runWithTenant(appDb, demoTenantId, (trx) =>
        trx.selectFrom('job_schedules').selectAll().execute(),
    )
    expect(demoScheds.filter((r) => r.tenant_id === alphaTenantId).length).toBe(0)
    expect(demoScheds.filter((r) => r.tenant_id === demoTenantId).length).toBe(1)

    // write isolation: INSERT carrying the other tenant's id is rejected by WITH CHECK
    let scheduleWriteRejected = false
    try {
        await runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .insertInto('job_schedules')
                .values({
                    tenant_id: demoTenantId,
                    org_id: schedOrgDemo!.id,
                    kind: 'digest-email',
                    spec: weeklySpec,
                    next_run_at: new Date('2026-08-03T13:00:00.000Z'),
                    created_by: 'smuggled',
                })
                .execute(),
        )
    } catch (error) {
        scheduleWriteRejected = /row-level security/.test(String(error))
    }
    expect(scheduleWriteRejected).toBe(true)

    // the scheduler's advance path: a scoped UPDATE of next_run_at succeeds under RLS
    await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx
            .updateTable('job_schedules')
            .set({ next_run_at: new Date('2026-08-10T13:00:00.000Z') })
            .where('id', '=', alphaSchedule!.id)
            .execute(),
    )
    const afterAdvance = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx
            .selectFrom('job_schedules')
            .select('next_run_at')
            .where('id', '=', alphaSchedule!.id)
            .executeTakeFirstOrThrow(),
    )
    expect(new Date(afterAdvance.next_run_at).toISOString()).toBe('2026-08-10T13:00:00.000Z')

    // ---- webhook_endpoints + webhook_deliveries: tenant-only RLS ----
    //
    // Same tenant-isolation shape as jobs; org_id is an app-level filter, not an RLS anchor.
    // webhook_endpoints has the full CRUD grant (the org-admin card enables/disables/deletes).
    // webhook_deliveries is SELECT/INSERT/UPDATE — the retry drain UPDATEs status/attempts in place —
    // with NO DELETE grant (a delivery is a durable egress record, the audit_events no-DELETE precedent).
    const [hookOrgAlpha] = await db
        .insertInto('organizations')
        .values({ tenant_id: alphaTenantId, slug: `hook-a-${Date.now()}`, name: 'Hook Org A' })
        .returning('id')
        .execute()
    const [hookOrgDemo] = await db
        .insertInto('organizations')
        .values({ tenant_id: demoTenantId, slug: `hook-d-${Date.now()}`, name: 'Hook Org D' })
        .returning('id')
        .execute()

    const [alphaEndpoint] = await db
        .insertInto('webhook_endpoints')
        .values({
            tenant_id: alphaTenantId,
            org_id: hookOrgAlpha!.id,
            url: 'https://alpha.example.test/hook',
            secret: 'alpha-secret',
            event_kinds: jsonb(['job.status_changed']),
            created_by: 'proof',
        })
        .returning('id')
        .execute()
    await db
        .insertInto('webhook_endpoints')
        .values({
            tenant_id: demoTenantId,
            org_id: hookOrgDemo!.id,
            url: 'https://demo.example.test/hook',
            secret: 'demo-secret',
            event_kinds: jsonb(['job.status_changed']),
            created_by: 'proof',
        })
        .execute()

    // read isolation, both directions, via UNFILTERED selects under RLS
    const alphaEndpoints = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.selectFrom('webhook_endpoints').selectAll().execute(),
    )
    expect(alphaEndpoints.filter((r) => r.tenant_id === demoTenantId).length).toBe(0)
    expect(alphaEndpoints.filter((r) => r.tenant_id === alphaTenantId).length).toBe(1)
    // jsonb event_kinds round-trips as a parsed array (read under RLS)
    expect((alphaEndpoints[0]!.event_kinds as string[])[0]).toBe('job.status_changed')
    const demoEndpoints = await runWithTenant(appDb, demoTenantId, (trx) =>
        trx.selectFrom('webhook_endpoints').selectAll().execute(),
    )
    expect(demoEndpoints.filter((r) => r.tenant_id === alphaTenantId).length).toBe(0)
    expect(demoEndpoints.filter((r) => r.tenant_id === demoTenantId).length).toBe(1)

    // write isolation: INSERT carrying the other tenant's id is rejected by WITH CHECK
    let endpointWriteRejected = false
    try {
        await runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .insertInto('webhook_endpoints')
                .values({
                    tenant_id: demoTenantId,
                    org_id: hookOrgDemo!.id,
                    url: 'https://smuggled.example.test/hook',
                    secret: 'smuggled',
                    event_kinds: jsonb(['job.status_changed']),
                    created_by: 'smuggled',
                })
                .execute(),
        )
    } catch (error) {
        endpointWriteRejected = /row-level security/.test(String(error))
    }
    expect(endpointWriteRejected).toBe(true)

    // endpoints have a DELETE grant (the org-admin card removes them) — a scoped delete succeeds.
    await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.deleteFrom('webhook_endpoints').where('id', '=', alphaEndpoint!.id).execute(),
    )
    // re-seed one for the delivery FK below
    const [alphaEndpoint2] = await db
        .insertInto('webhook_endpoints')
        .values({
            tenant_id: alphaTenantId,
            org_id: hookOrgAlpha!.id,
            url: 'https://alpha.example.test/hook2',
            secret: 'alpha-secret-2',
            event_kinds: jsonb(['job.status_changed']),
            created_by: 'proof',
        })
        .returning('id')
        .execute()

    // one pending delivery per tenant, seeded as the privileged migration user
    const [alphaDelivery] = await db
        .insertInto('webhook_deliveries')
        .values({
            tenant_id: alphaTenantId,
            endpoint_id: alphaEndpoint2!.id,
            event_kind: 'job.status_changed',
            payload: { jobId: 'alpha-job' },
            next_attempt_at: new Date('2026-08-03T13:00:00.000Z'),
        })
        .returning('id')
        .execute()
    const [demoEndpointRow] = await db
        .selectFrom('webhook_endpoints')
        .select('id')
        .where('tenant_id', '=', demoTenantId)
        .execute()
    await db
        .insertInto('webhook_deliveries')
        .values({
            tenant_id: demoTenantId,
            endpoint_id: demoEndpointRow!.id,
            event_kind: 'job.status_changed',
            payload: { jobId: 'demo-job' },
            next_attempt_at: new Date('2026-08-03T13:00:00.000Z'),
        })
        .execute()

    // read isolation, both directions, on deliveries via UNFILTERED selects under RLS
    const alphaDeliveries = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.selectFrom('webhook_deliveries').selectAll().execute(),
    )
    expect(alphaDeliveries.filter((r) => r.tenant_id === demoTenantId).length).toBe(0)
    expect(alphaDeliveries.filter((r) => r.tenant_id === alphaTenantId).length).toBe(1)
    const demoDeliveries = await runWithTenant(appDb, demoTenantId, (trx) =>
        trx.selectFrom('webhook_deliveries').selectAll().execute(),
    )
    expect(demoDeliveries.filter((r) => r.tenant_id === alphaTenantId).length).toBe(0)
    expect(demoDeliveries.filter((r) => r.tenant_id === demoTenantId).length).toBe(1)

    // the drain's advance path: a scoped UPDATE of status/attempt_count/next_attempt_at succeeds under RLS
    await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx
            .updateTable('webhook_deliveries')
            .set({ status: 'delivered', attempt_count: 1, delivered_at: new Date('2026-08-03T13:01:00.000Z') })
            .where('id', '=', alphaDelivery!.id)
            .execute(),
    )
    const afterDeliver = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx
            .selectFrom('webhook_deliveries')
            .select(['status', 'attempt_count'])
            .where('id', '=', alphaDelivery!.id)
            .executeTakeFirstOrThrow(),
    )
    expect(afterDeliver.status === 'delivered' && afterDeliver.attempt_count === 1).toBe(true)

    // endpoint delete cascades: removing an endpoint (a granted, tenant-scoped DELETE) also removes its
    // deliveries via ON DELETE CASCADE — under app_user + FORCE RLS, which is exactly why the app role
    // holds the DELETE grant on webhook_deliveries. After deleting alphaEndpoint2, alphaDelivery is gone.
    await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.deleteFrom('webhook_endpoints').where('id', '=', alphaEndpoint2!.id).execute(),
    )
    const afterCascade = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.selectFrom('webhook_deliveries').select('id').where('id', '=', alphaDelivery!.id).execute(),
    )
    expect(afterCascade.length).toBe(0)

    // ---- notifications + notification_prefs: tenant-only RLS ----
    //
    // Same tenant-isolation shape as jobs; org_id is an app-level filter, not an RLS anchor, and
    // recipient_user_id / user_id are further app-level scopes on top (a user only sees their own rows —
    // enforced at the route, not by RLS). `notifications` is SELECT/INSERT/UPDATE (mark-read UPDATEs
    // read_at in place) with NO DELETE grant; `notification_prefs` has the full CRUD grant (the profile
    // grid upserts and can clear a pref). `org.invited` is a FRAMEWORK kind (@sssb/kit/core/notifications.ts).
    // Reuses hookOrgAlpha / hookOrgDemo from the webhook block.
    await db
        .insertInto('notifications')
        .values([
            {
                tenant_id: alphaTenantId,
                org_id: hookOrgAlpha!.id,
                recipient_user_id: 'user-alpha',
                kind: 'org.invited',
                payload: jsonb({ email: 'ada@example.test', role: 'admin', orgName: 'Hook Org A' }),
            },
            {
                tenant_id: demoTenantId,
                org_id: hookOrgDemo!.id,
                recipient_user_id: 'user-demo',
                kind: 'org.invited',
                payload: jsonb({ email: 'gale@example.test', role: 'member', orgName: 'Hook Org D' }),
            },
        ])
        .execute()

    // read isolation, both directions, via UNFILTERED selects under RLS
    const alphaNotifs = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.selectFrom('notifications').selectAll().execute(),
    )
    expect(alphaNotifs.filter((r) => r.tenant_id === demoTenantId).length).toBe(0)
    expect(alphaNotifs.filter((r) => r.tenant_id === alphaTenantId).length).toBe(1)
    const demoNotifs = await runWithTenant(appDb, demoTenantId, (trx) =>
        trx.selectFrom('notifications').selectAll().execute(),
    )
    expect(demoNotifs.filter((r) => r.tenant_id === alphaTenantId).length).toBe(0)

    // write isolation: INSERT carrying the other tenant's id is rejected by WITH CHECK
    let notifWriteRejected = false
    try {
        await runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .insertInto('notifications')
                .values({
                    tenant_id: demoTenantId,
                    org_id: hookOrgDemo!.id,
                    recipient_user_id: 'smuggled',
                    kind: 'org.invited',
                    payload: jsonb({}),
                })
                .execute(),
        )
    } catch (error) {
        notifWriteRejected = /row-level security/.test(String(error))
    }
    expect(notifWriteRejected).toBe(true)

    // mark-read: a scoped UPDATE of read_at succeeds under RLS (the granted UPDATE path)
    await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx
            .updateTable('notifications')
            .set({ read_at: new Date('2026-08-03T13:05:00.000Z') })
            .where('recipient_user_id', '=', 'user-alpha')
            .execute(),
    )
    const afterRead = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx
            .selectFrom('notifications')
            .select('read_at')
            .where('recipient_user_id', '=', 'user-alpha')
            .executeTakeFirstOrThrow(),
    )
    expect(afterRead.read_at !== null).toBe(true)

    // notification_prefs: seed one opt-out per tenant, prove read + write isolation and the full CRUD grant
    await db
        .insertInto('notification_prefs')
        .values([
            {
                tenant_id: alphaTenantId,
                org_id: hookOrgAlpha!.id,
                user_id: 'user-alpha',
                kind: 'org.invited',
                channel: 'email',
                enabled: false,
            },
            {
                tenant_id: demoTenantId,
                org_id: hookOrgDemo!.id,
                user_id: 'user-demo',
                kind: 'org.invited',
                channel: 'sms',
                enabled: false,
            },
        ])
        .execute()

    const alphaPrefs = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.selectFrom('notification_prefs').selectAll().execute(),
    )
    expect(alphaPrefs.filter((r) => r.tenant_id === demoTenantId).length).toBe(0)
    expect(alphaPrefs.filter((r) => r.tenant_id === alphaTenantId).length).toBe(1)

    // prefs hold a DELETE grant (the grid can clear a pref back to default) — a scoped delete succeeds
    await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.deleteFrom('notification_prefs').where('user_id', '=', 'user-alpha').execute(),
    )
    const afterPrefDelete = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.selectFrom('notification_prefs').select('id').where('user_id', '=', 'user-alpha').execute(),
    )
    expect(afterPrefDelete.length).toBe(0)

    // ---- inbound_emails: tenant-only RLS, NULLable org_id, SELECT/INSERT/UPDATE (no DELETE) ----
    //
    // Same tenant-isolation shape as jobs; org_id is an app-level filter (and NULLable — a message may
    // fail org resolution while its tenant is known). Grant is SELECT/INSERT (intake files 'received')
    // + UPDATE (intake sets the final status) with NO DELETE — a durable record like audit/notifications.
    // The handler slug in the address is deliberately NEUTRAL (`proof`): handlers are registered by the
    // app (src/app-config/inbound-email.ts), and the isolation proved here is indifferent to which one.
    // Reuses hookOrgAlpha / hookOrgDemo from the webhook block.
    await db
        .insertInto('inbound_emails')
        .values([
            {
                tenant_id: alphaTenantId,
                org_id: hookOrgAlpha!.id,
                from_email: 'ada@example.test',
                to_email: 'hook-a+proof@mail.test',
                subject: 'alpha inbound',
                body_text: 'hello',
                status: 'handled',
                handler: 'proof',
            },
            // A NULL-org row: proves the column accepts null and RLS still contains it (the real
            // multi-domain path files an unresolved-org message under the domain's tenant).
            {
                tenant_id: alphaTenantId,
                org_id: null,
                from_email: 'stranger@example.test',
                to_email: 'nope+proof@mail.test',
                subject: 'alpha unresolved',
                body_text: 'orphan',
                status: 'unmatched',
                error: 'org not resolved',
            },
            {
                tenant_id: demoTenantId,
                org_id: hookOrgDemo!.id,
                from_email: 'gale@example.test',
                to_email: 'hook-d+proof@mail.test',
                subject: 'demo inbound',
                body_text: 'hi',
                status: 'received',
            },
        ])
        .execute()

    // read isolation, both directions, via UNFILTERED selects under RLS
    const alphaInbound = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.selectFrom('inbound_emails').selectAll().execute(),
    )
    expect(alphaInbound.filter((r) => r.tenant_id === demoTenantId).length).toBe(0)
    expect(alphaInbound.filter((r) => r.tenant_id === alphaTenantId).length).toBe(2)
    // the null-org row is contained by the SAME tenant scope
    expect(alphaInbound.filter((r) => r.org_id === null).length).toBe(1)
    const demoInbound = await runWithTenant(appDb, demoTenantId, (trx) =>
        trx.selectFrom('inbound_emails').selectAll().execute(),
    )
    expect(demoInbound.filter((r) => r.tenant_id === alphaTenantId).length).toBe(0)

    // write isolation: INSERT carrying the other tenant's id is rejected by WITH CHECK
    let inboundWriteRejected = false
    try {
        await runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .insertInto('inbound_emails')
                .values({
                    tenant_id: demoTenantId,
                    org_id: hookOrgDemo!.id,
                    from_email: 'smuggle@example.test',
                    to_email: 'hook-d+proof@mail.test',
                    subject: 'smuggled',
                    body_text: 'x',
                })
                .execute(),
        )
    } catch (error) {
        inboundWriteRejected = /row-level security/.test(String(error))
    }
    expect(inboundWriteRejected).toBe(true)

    // status update: a scoped UPDATE succeeds under RLS (the granted UPDATE path intake uses)
    await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx
            .updateTable('inbound_emails')
            .set({ status: 'handled', handler: 'proof' })
            .where('to_email', '=', 'nope+proof@mail.test')
            .execute(),
    )
    const afterStatus = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx
            .selectFrom('inbound_emails')
            .select('status')
            .where('to_email', '=', 'nope+proof@mail.test')
            .executeTakeFirstOrThrow(),
    )
    expect(afterStatus.status).toBe('handled')

    // message_key (0032): unique per TENANT. The same message filed in each tenant is two rows, and neither tenant's
    // insert can tell the other holds it; a second delivery in one tenant files nothing (intake's ON CONFLICT path),
    // and rows with no key never collide.
    const fileKeyed = (tenantId: string, orgId: string, messageKey: string | null) =>
        runWithTenant(appDb, tenantId, (trx) =>
            trx
                .insertInto('inbound_emails')
                .values({
                    tenant_id: tenantId,
                    org_id: orgId,
                    from_email: 'ada@example.test',
                    to_email: 'hook+proof@mail.test',
                    subject: 'keyed',
                    body_text: 'x',
                    message_key: messageKey,
                })
                .onConflict((conflict) => conflict.columns(['tenant_id', 'message_key']).doNothing())
                .returning('id')
                .execute(),
        )
    const sharedKey = 'f'.repeat(64)
    expect((await fileKeyed(alphaTenantId, hookOrgAlpha!.id, sharedKey)).length).toBe(1)
    expect((await fileKeyed(demoTenantId, hookOrgDemo!.id, sharedKey)).length).toBe(1)
    expect((await fileKeyed(alphaTenantId, hookOrgAlpha!.id, sharedKey)).length).toBe(0)
    expect((await fileKeyed(alphaTenantId, hookOrgAlpha!.id, null)).length).toBe(1)
    expect((await fileKeyed(alphaTenantId, hookOrgAlpha!.id, null)).length).toBe(1)
    const keyedInDemo = await runWithTenant(appDb, demoTenantId, (trx) =>
        trx.selectFrom('inbound_emails').select('tenant_id').where('message_key', '=', sharedKey).execute(),
    )
    expect(keyedInDemo.length).toBe(1)
    expect(keyedInDemo[0]?.tenant_id).toBe(demoTenantId)

    // handler_started_at (0032): intake claims the run with a compare-and-set just before calling a handler, so of two
    // deliveries claiming at once exactly one wins (`claimInboundRun`). On a real server, as two connections.
    const [unclaimed] = await fileKeyed(alphaTenantId, hookOrgAlpha!.id, 'e'.repeat(64))
    const claims = await Promise.all([
        claimInboundRun(dbPort, alphaTenantId, unclaimed!.id),
        claimInboundRun(dbPort, alphaTenantId, unclaimed!.id),
    ])
    expect(claims.filter((claim) => claim.claimed).length).toBe(1)

    // ---- agreements + agreement_acceptances: TENANT-scoped RLS ----
    //
    // The access-gate worked example. Agreements are TENANT-level, NOT org-scoped (no org_id at all) —
    // so tenant isolation is the whole isolation story here, with the same NULLIF policy as jobs.
    // `agreements` is SELECT/INSERT/UPDATE (the version bump is a granted UPDATE) with NO DELETE grant
    // (durable). `agreement_acceptances` is APPEND-ONLY — SELECT/INSERT only, so an acceptance can never
    // be rewritten or erased (the audit_events precedent); prove the UPDATE and DELETE both fail.

    const [alphaAgreement] = await db
        .insertInto('agreements')
        .values({
            tenant_id: alphaTenantId,
            kind: 'tos',
            version: 1,
            title: 'Alpha ToS',
            body_md: '# Alpha ToS\nBe excellent.',
            gating: 'block-all',
        })
        .returning('id')
        .execute()
    await db
        .insertInto('agreements')
        .values({
            tenant_id: demoTenantId,
            kind: 'privacy',
            version: 1,
            title: 'Demo Privacy',
            body_md: 'We respect your data.',
            gating: 'advisory',
        })
        .execute()

    // (a) tenant isolation, both directions, via UNFILTERED selects under RLS.
    const alphaAgreements = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.selectFrom('agreements').selectAll().execute(),
    )
    expect(alphaAgreements.filter((r) => r.tenant_id === demoTenantId).length).toBe(0)
    expect(alphaAgreements.filter((r) => r.tenant_id === alphaTenantId).length).toBe(1)
    const demoAgreements = await runWithTenant(appDb, demoTenantId, (trx) =>
        trx.selectFrom('agreements').selectAll().execute(),
    )
    expect(demoAgreements.filter((r) => r.tenant_id === alphaTenantId).length).toBe(0)
    expect(demoAgreements.filter((r) => r.tenant_id === demoTenantId).length).toBe(1)

    // (a) write isolation: INSERT carrying the OTHER tenant's id is rejected by WITH CHECK.
    let agreementWriteRejected = false
    try {
        await runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .insertInto('agreements')
                .values({
                    tenant_id: demoTenantId,
                    kind: 'tos',
                    version: 1,
                    title: 'smuggled',
                    body_md: 'smuggled',
                    gating: 'block-all',
                })
                .execute(),
        )
    } catch (error) {
        agreementWriteRejected = /row-level security/.test(String(error))
    }
    expect(agreementWriteRejected).toBe(true)

    // (b) the version bump: a scoped UPDATE of version succeeds under RLS (the granted UPDATE path).
    await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.updateTable('agreements').set({ version: 2 }).where('id', '=', alphaAgreement!.id).execute(),
    )
    const afterBump = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.selectFrom('agreements').select('version').where('id', '=', alphaAgreement!.id).executeTakeFirstOrThrow(),
    )
    expect(Number(afterBump.version)).toBe(2)

    // (c) DELETE denied at the privilege layer — only SELECT, INSERT, UPDATE are granted (durable record).
    let agreementDeleteRejected = false
    try {
        await appDb.transaction().execute(async (trx) => {
            await sql`SET LOCAL ROLE app_user`.execute(trx)
            await sql`SELECT set_config('app.current_tenant', ${alphaTenantId}, true)`.execute(trx)
            await sql`DELETE FROM agreements`.execute(trx)
        })
    } catch (error) {
        agreementDeleteRejected = /permission denied/.test(String(error))
    }
    expect(agreementDeleteRejected).toBe(true)

    // agreement_acceptances — append-only, tenant-scoped. Seed one acceptance per tenant.
    await db
        .insertInto('agreement_acceptances')
        .values({
            tenant_id: alphaTenantId,
            agreement_id: alphaAgreement!.id,
            agreement_version: 1,
            user_id: 'user-alpha',
        })
        .execute()

    // (a) tenant isolation, both directions, via UNFILTERED selects under RLS.
    const alphaAcceptances = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.selectFrom('agreement_acceptances').selectAll().execute(),
    )
    expect(alphaAcceptances.filter((r) => r.tenant_id === demoTenantId).length).toBe(0)
    expect(alphaAcceptances.filter((r) => r.tenant_id === alphaTenantId).length).toBe(1)
    const demoAcceptances = await runWithTenant(appDb, demoTenantId, (trx) =>
        trx.selectFrom('agreement_acceptances').selectAll().execute(),
    )
    expect(demoAcceptances.length).toBe(0)

    // (a) write isolation: INSERT carrying the OTHER tenant's id is rejected by WITH CHECK.
    let acceptanceWriteRejected = false
    try {
        await runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .insertInto('agreement_acceptances')
                .values({
                    tenant_id: demoTenantId,
                    agreement_id: alphaAgreement!.id,
                    agreement_version: 1,
                    user_id: 'smuggled',
                })
                .execute(),
        )
    } catch (error) {
        acceptanceWriteRejected = /row-level security/.test(String(error))
    }
    expect(acceptanceWriteRejected).toBe(true)

    // (b) append-only: as app_user (tenant context set) an UPDATE FAILS at the privilege layer —
    // the table's only grants are SELECT, INSERT.
    let acceptanceUpdateRejected = false
    try {
        await appDb.transaction().execute(async (trx) => {
            await sql`SET LOCAL ROLE app_user`.execute(trx)
            await sql`SELECT set_config('app.current_tenant', ${alphaTenantId}, true)`.execute(trx)
            await sql`UPDATE agreement_acceptances SET agreement_version = 99`.execute(trx)
        })
    } catch (error) {
        acceptanceUpdateRejected = /permission denied/.test(String(error))
    }
    expect(acceptanceUpdateRejected).toBe(true)

    // ...and a DELETE fails the same way — an acceptance can never be erased.
    let acceptanceDeleteRejected = false
    try {
        await appDb.transaction().execute(async (trx) => {
            await sql`SET LOCAL ROLE app_user`.execute(trx)
            await sql`SELECT set_config('app.current_tenant', ${alphaTenantId}, true)`.execute(trx)
            await sql`DELETE FROM agreement_acceptances`.execute(trx)
        })
    } catch (error) {
        acceptanceDeleteRejected = /permission denied/.test(String(error))
    }
    expect(acceptanceDeleteRejected).toBe(true)

    // ---- keyset pagination: a cursor is UNTRUSTED INPUT, and cannot widen a scope ----
    //
    // `keysetPage` (./keyset) is the only framework primitive whose input comes from the CLIENT — a
    // cursor arrives on a query string — so it is the only read path where "does RLS still hold?" is a
    // question about attacker-supplied data rather than about our own code. The proofs below run the
    // REAL primitive (through the port, so it opens its own withTenant transaction, exactly as a route
    // does) and attack it three ways: a cursor minted in the OTHER tenant, a cursor hand-crafted to
    // name a row in the other tenant, and cursors that are simply malformed.
    //
    // The structural claim being checked is that a cursor contributes only a CONJUNCT to an
    // already-scoped query — so it can subtract rows and never add them. These assertions are what
    // stop that from being merely an argument.

    const [pageOrgAlpha] = await db
        .insertInto('organizations')
        .values({ tenant_id: alphaTenantId, slug: `page-a-${Date.now()}`, name: 'Page Org A' })
        .returning('id')
        .execute()
    const [pageOrgDemo] = await db
        .insertInto('organizations')
        .values({ tenant_id: demoTenantId, slug: `page-d-${Date.now()}`, name: 'Page Org D' })
        .returning('id')
        .execute()

    // SEVEN alpha jobs sharing ONE created_at, and four demo ones sharing another. Both adversarial
    // properties of that timestamp are deliberate, and both are the cases that break a hand-rolled
    // pager:
    //
    //   - IDENTICAL across the batch, which is what a real batch looks like (one statement is one
    //     transaction, and now() is transaction-start time). A pager ordering on the timestamp alone
    //     has no defined position inside it: page 2 either repeats the batch or skips the rest of it.
    //   - MICROSECOND-precise, with a non-zero sub-millisecond part. `timestamptz` keeps six digits;
    //     the JS `Date` a driver hands back keeps three. A pager that mints its cursor from that Date
    //     asks for `created_at < …123` while the rows all say `…123456`, and page 2 comes back empty
    //     forever. Written EXPLICITLY rather than left to now(), because pglite's now() happens to be
    //     millisecond-precise while real Postgres's is not — so a proof relying on now() would hold the
    //     fake and the real engine to different standards, which is the one thing this suite exists to
    //     prevent.
    const alphaBatchAt = '2020-03-04T05:06:07.123456Z'
    const demoBatchAt = '2020-03-04T05:06:08.654321Z'
    await db
        .insertInto('jobs')
        .values(
            Array.from({ length: 7 }, (_, index) => ({
                tenant_id: alphaTenantId,
                org_id: pageOrgAlpha!.id,
                kind: 'digest-email',
                payload: { scope: 'page-alpha', index },
                created_at: alphaBatchAt,
            })),
        )
        .execute()
    await db
        .insertInto('jobs')
        .values(
            Array.from({ length: 4 }, (_, index) => ({
                tenant_id: demoTenantId,
                org_id: pageOrgDemo!.id,
                kind: 'digest-email',
                payload: { scope: 'page-demo', index },
                created_at: demoBatchAt,
            })),
        )
        .execute()

    /** One page of an org's jobs, through the real primitive. */
    const readJobPage = (tenantId: string, orgId: string, cursor: string | null, limit: number) => {
        const parsed = parseDbKeysetCursor(cursor)
        // A cursor the pager itself minted must always parse; anything else is the proof's own bug.
        expect(parsed.kind === 'invalid').toBe(false)
        return keysetPage(dbPort, { tenantId, after: parsed.position ?? null, limit }, (trx) =>
            trx.selectFrom('jobs').select(['id', 'tenant_id', 'org_id']).where('org_id', '=', orgId),
        )
    }

    /** Walk every page, the way a "load more" button does, and report everything the reader saw. */
    const walkJobs = async (tenantId: string, orgId: string, limit: number) => {
        const seen: Array<{ id: string; tenant_id: string; org_id: string | null }> = []
        let cursor: string | null = null
        for (let guard = 0; guard < 50; guard++) {
            const page = await readJobPage(tenantId, orgId, cursor, limit)
            seen.push(...page.rows)
            if (page.nextCursor === null) return seen
            cursor = page.nextCursor
        }
        throw new Error('keyset proof: the walk did not terminate')
    }

    // (a) the batch really does share one instant — otherwise the walk below proves nothing hard.
    const alphaPageStamps = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.selectFrom('jobs').select('created_at').where('org_id', '=', pageOrgAlpha!.id).execute(),
    )
    expect(new Set(alphaPageStamps.map((r) => String(r.created_at))).size).toBe(1)

    // (b) a full walk at a page size that cuts THROUGH that batch returns all seven, once each, and
    // nothing belonging to the other tenant.
    const alphaWalk = await walkJobs(alphaTenantId, pageOrgAlpha!.id, 2)
    expect(alphaWalk.length).toBe(7)
    expect(new Set(alphaWalk.map((r) => r.id)).size).toBe(7)
    expect(alphaWalk.filter((r) => r.tenant_id !== alphaTenantId).length).toBe(0)

    // ...and the limit reaches SQL: an explicit page size is honoured exactly, and reports more to come.
    const alphaFirstPage = await readJobPage(alphaTenantId, pageOrgAlpha!.id, null, 3)
    expect(alphaFirstPage.rows.length).toBe(3)
    expect(alphaFirstPage.nextCursor !== null).toBe(true)
    // An absurd request is answered with the whole (small) queue, not with an error — the cap is a
    // clamp, not a rejection. KEYSET_MAX_LIMIT itself is pinned by ../core/keyset.test.ts.
    const alphaHugeLimit = await readJobPage(alphaTenantId, pageOrgAlpha!.id, null, KEYSET_MAX_LIMIT * 1_000)
    expect(alphaHugeLimit.rows.length).toBe(7)
    expect(alphaHugeLimit.nextCursor).toBe(null)

    // (c) THE ATTACK: a cursor minted while paging DEMO's queue, replayed against ALPHA's. It decodes
    // fine — it is a well-formed position — and the demo rows are newer, so it does not even narrow
    // alpha's list. What it cannot do is carry demo's scope with it: the tenant comes from the session
    // that opened withTenant, and the org from the query the pager rebuilds on every page.
    const demoFirstPage = await readJobPage(demoTenantId, pageOrgDemo!.id, null, 2)
    expect(demoFirstPage.nextCursor !== null).toBe(true)
    const smuggledPage = await readJobPage(alphaTenantId, pageOrgAlpha!.id, demoFirstPage.nextCursor, 50)
    expect(smuggledPage.rows.length).toBe(7)
    expect(smuggledPage.rows.filter((r) => r.tenant_id === demoTenantId).length).toBe(0)
    expect(smuggledPage.rows.filter((r) => r.org_id === pageOrgDemo!.id).length).toBe(0)
    expect(smuggledPage.rows.every((r) => r.tenant_id === alphaTenantId)).toBe(true)

    // (d) a cursor HAND-CRAFTED to name a specific row in the other tenant, with a timestamp far enough
    // in the future to select everything the predicate can reach. The id is a real demo job's — this is
    // the sharpest form of the attack, an attacker who has somehow learned another tenant's row id —
    // and the answer is still exactly alpha's own seven rows.
    const demoJobIds = demoFirstPage.rows.map((r) => r.id)
    expect(demoJobIds.length > 0).toBe(true)
    const crafted = encodeKeysetCursor({ at: '2999-01-01T00:00:00.000000Z', id: demoJobIds[0]! })
    const craftedPage = await readJobPage(alphaTenantId, pageOrgAlpha!.id, crafted, 50)
    expect(craftedPage.rows.length).toBe(7)
    expect(craftedPage.rows.every((r) => r.tenant_id === alphaTenantId)).toBe(true)
    expect(craftedPage.rows.some((r) => demoJobIds.includes(r.id))).toBe(false)

    /**
     * Wrap an arbitrary payload in the cursor's envelope the way an ATTACKER would — base64url over
     * raw bytes. Not `encodeKeysetCursor`, which validates its input and rightly refuses to mint a
     * hostile position; that refusal is a property worth keeping, so a proof of what happens when
     * someone bypasses it has to bypass it too.
     */
    const forgeCursor = (payload: string) => btoa(payload).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

    // (e) fail-closed at the boundary: a malformed cursor never becomes a query at all. Note the last
    // case — a cursor the PURE parser would accept, rejected here because its id is not a uuid and so
    // could only ever have been a cast error inside the statement.
    for (const hostile of [
        'not-a-cursor',
        '../../etc/passwd',
        // A WELL-FORMED envelope carrying SQL in the id half. It dies on the id pattern, before
        // anything could bind it (and it would have been a bound parameter even then). Encoded here
        // rather than pasted as a base64 literal: the payload stays readable, and a high-entropy blob
        // in the source is indistinguishable from a committed credential to a secret scanner.
        forgeCursor("2026-01-01T00:00:00Z|' OR 1=1 --"),
        // A plausible SEED id rather than a uuid: well-formed envelope, non-uuid id half.
        encodeKeysetCursor({ at: '2026-01-01T00:00:00.000Z', id: 'seed-row-3' }),
    ]) {
        expect(parseDbKeysetCursor(hostile).kind).toBe('invalid')
    }

    // ---- a team's audit list: `listAuditEvents` and `listAuditActorIds` (0029, safeinsights/sssb#473) ----
    //
    // The list a team's admins page with a cursor from the browser: scoped to one org of one tenant on every page,
    // whatever cursor arrives, with its filters held on every page and a person's own copy of their data never listed.
    // In its own module (./audit-list-proofs.ts).
    await auditListProofs(context)

    // ---- the value types every engine returns: int8, numeric, timestamptz, date, bool, jsonb, arrays, bytea ----
    //
    // Not an isolation proof: one query read on pglite, `pg` and the Data API, whose JavaScript values must agree, so
    // the fake never passes what a deployment breaks. In its own module (./value-type-proofs.ts).
    await valueTypeProofs(context)

    // ---- personal data: `personal_data_requests` and `sssb_erase_person` (0023, safeinsights/sssb#101) ----
    //
    // The request table's isolation, grants and CHECKs, and the framework's SECURITY DEFINER eraser: its definition,
    // its refusals, that it keeps to the tenant set (the same person seeded in both tenants), each per-table effect,
    // idempotence, and that app_user still may not rewrite the append-only tables it writes. In its own module for its
    // size (./personal-data-proofs.ts).
    await personalDataProofs(context)

    // ---- the people directory: `people_directory` (0028, safeinsights/sssb#474) ----
    //
    // Tenant isolation, the recording's upsert as app_user, no DELETE, and the CHECKs. In its own module
    // (./people-directory-proofs.ts); its erasure is proved with the eraser's, above.
    await peopleDirectoryProofs(context)

    // ---- personal API tokens: `personal_tokens` (0039, safeinsights/sssb#108) ----
    //
    // Tenant isolation, the column grant and the stay-revoked trigger, no DELETE, the CHECKs, and the store's own
    // statements as app_user. In its own module (./personal-tokens-proofs.ts); its erasure is proved with the eraser's.
    await personalTokensProofs(context)

    // ---- the command-line login's codes: `cli_login_codes` (0040, safeinsights/sssb#108) ----
    //
    // Tenant isolation, DELETE but no UPDATE, the CHECKs, and the store's approval and once-only take as app_user. In
    // its own module (./cli-login-codes-proofs.ts); its erasure is proved with the eraser's.
    await cliLoginCodesProofs(context)

    // ---- the device login: `device_logins`, `device_login_rates` (0043, safeinsights/sssb#108) ----
    //
    // Tenant isolation, the column grants and the decide-once trigger, the CHECKs, and the store's cap, lookup, decision
    // and poll states as app_user. In its own module (./device-logins-proofs.ts); its erasure is proved with the eraser's.
    await deviceLoginsProofs(context)

    // ---- the replay's progress: `personal_data_replay_scans`, `personal_data_replay_targets` (0034, #401) ----
    //
    // Tenant isolation of both, and the replay's own functions on them as app_user. In its own module
    // (./personal-data-replay-proofs.ts).
    await personalDataReplayProofs(context)

    // ---- the inbound webhook verifiers' replay store: `webhook_replay_claims` (0035, safeinsights/sssb#205) ----
    //
    // Not tenant-scoped and not app_user's: no grant, no read or write from a request transaction. Two stores built
    // apart over one database share their claims. In its own module (./webhook-replay-proofs.ts).
    await webhookReplayProofs(context)

    // ---- audit retention's purge: `sssb_purge_audit_events` (0038, safeinsights/sssb#982) ----
    //
    // The one way a row leaves `audit_events`: a definer function only its owner may call, never app_user, that keeps to
    // the tenant named, the cut-off and its limit, and the tick's run that records its audit rows. In its own module
    // (./audit-retention-proofs.ts).
    await auditRetentionProofs(context)

    // ---- the login sweep: `sssb_sweep_logins` (0045, safeinsights/sssb#1003) ----
    //
    // How the command-line logins' dead rows leave their tables: a definer function only its owner may call, never
    // app_user, that keeps to the tenant named, the grace past an expiry and its limit, and the tick's run. In its own
    // module (./login-sweep-proofs.ts).
    await loginSweepProofs(context)

    // ---- sign-in rows: `sign-in.succeeded` and `sign-in.failed` (0041, safeinsights/sssb#959, #108) ----
    //
    // Once per tenant, team and session, through a partial unique index and an insert that does nothing on a conflict;
    // once per refused token in its window; and the trail still append-only for app_user. In its own module
    // (./sign-ins-proofs.ts).
    await signInsProofs(context)
}
