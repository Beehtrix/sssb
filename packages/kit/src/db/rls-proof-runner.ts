import * as appProofs from '@sssb/app-config/db/rls-proofs'
import type { Kysely } from 'kysely'
import type { DbPort } from '../ports/db'
import {
    definerExceptionsOf,
    policyExceptionsOf,
    proveRlsCoverage,
    recordingProvedErasers,
    unprovedErasers,
} from './rls-coverage'
import { frameworkRlsProofs, type ProofExpectation } from './rls-proofs'
import type { DB } from './schema'
import { family } from './family'

/**
 * The composition root of THE tenant-isolation proof suite (ADR-0004): framework proofs ∪ app proofs,
 * over one shared set of fixtures, as a single call both engines make.
 *
 * WHY IT LIVES IN THE PACKAGE. The suite has two consumers on opposite sides of the framework/app line —
 * the conformance suite's `rls-pglite` check (packages/kit/src/testing/conformance/db.ts; unit, pglite) and the
 * contract runner's `contract-rls` check (packages/kit/src/testing/contract.ts, `@sssb/kit/testing/contract`; real
 * Postgres; every app's tests/contract file calls it) — and they must run the IDENTICAL assertions or
 * the anti-drift guarantee is gone. A repo-root composition point would force the package's own test to escape its tree with a
 * relative `../../../../` import, which is precisely the wart ADR-0012 recorded and this file closes.
 * So the framework owns the composition and reads the app's half through the seam: `@sssb/app-config/db/
 * rls-proofs` joins the short enumerated list of framework→seam VALUE imports (ability rules,
 * migrations, the job/actor/flag registries, the inbound-email handlers, the seed re-export, the
 * assistant config, identity, the message loader).
 *
 * Deleting the demo app therefore never breaks SSSB's own tenancy proof: `frameworkRlsProofs` names no
 * app table, and an adopter with no tenant tables of its own registers an empty `appRlsProofs`.
 */
export async function runRlsProofs(
    db: Kysely<DB>,
    expect: (actual: unknown) => ProofExpectation,
    /**
     * `appDb`: the connection that switches to `app_user` (see `RlsProofContext.appDb`). Omitted, it is
     * `db`. The contract suite's non-superuser pass passes the database owner here, with a superuser as
     * `db` for the seeding and the negative control.
     */
    { appDb = db }: { appDb?: Kysely<DB> } = {},
): Promise<void> {
    // The shared fixtures, seeded as the privileged migration user: two tenants to isolate against, and
    // one organization inside each. Both halves need a valid org id on the right tenant AND one on the
    // wrong tenant, so their cross-tenant WITH CHECK proofs fail on the tenant boundary rather than on a
    // fabricated foreign key. Slugs carry a timestamp because a contract run may reuse a live database.
    const stamp = Date.now()
    const [alpha] = await db
        .insertInto('tenants')
        .values({ slug: `alpha-${stamp}`, name: 'Alpha Proof' })
        .returning('id')
        .execute()
    const [demo] = await db
        .insertInto('tenants')
        .values({ slug: `demo-${stamp}`, name: 'Demo Proof' })
        .returning('id')
        .execute()
    const [alphaOrg] = await db
        .insertInto('organizations')
        .values({ tenant_id: alpha!.id, slug: `alpha-org-${stamp}`, name: 'Alpha Proof Org' })
        .returning('id')
        .execute()
    const [demoOrg] = await db
        .insertInto('organizations')
        .values({ tenant_id: demo!.id, slug: `demo-org-${stamp}`, name: 'Demo Proof Org' })
        .returning('id')
        .execute()

    // The raw handle wearing the port's face, so both halves can drive REAL product code paths
    // (`keysetPage`, which takes a DbPort and opens `withTenant` itself) rather than a re-implementation
    // of them. Migration/ready are not this suite's business — it is handed an already-migrated engine.
    const dbPort: DbPort = {
        isolation: family.isolation,
        getDb: () => db,
        withTenant: (tenantId, fn) => family.runWithTenant(appDb, tenantId, fn),
        ready: () => Promise.resolve(),
        migrateToLatest: () => Promise.resolve(),
    }

    // Recording: each `provePersonEraser` notes the eraser it proved, which the check after the proofs reads.
    const context = recordingProvedErasers({
        db,
        appDb,
        dbPort,
        expect,
        alphaTenantId: alpha!.id,
        demoTenantId: demo!.id,
        alphaOrgId: alphaOrg!.id,
        demoOrgId: demoOrg!.id,
    })

    // Coverage BEFORE behaviour, and deliberately not part of either half: it asks whether every
    // tenant_id table the registered migrations created is protected at all, which is a question
    // neither half can answer about the other. Reading the catalog rather than a list is what makes
    // an adopter's own new table covered without them registering anything — see ./rls-coverage.
    // The app's named policy and definer exceptions, optional exports beside `appRlsProofs`, are read from the same seam
    // module.
    const { erasersToProve } = await proveRlsCoverage(db, expect, {
        policyExceptions: policyExceptionsOf(appProofs),
        definerExceptions: definerExceptionsOf(appProofs),
    })

    // Sequential, not concurrent: several proofs assert exact row COUNTS under RLS, so the two halves
    // must not be interleaving inserts into the same tenants.
    await frameworkRlsProofs(context)
    await appProofs.appRlsProofs(context)

    // A SECURITY DEFINER function coverage passed for being named as `createPersonEraser` names one is passed on its
    // proof: a hand-written function under that name, or a generated one nobody proved, fails here
    // (safeinsights/sssb#538).
    expect(unprovedErasers(context, erasersToProve).join('\n')).toBe('')
}
