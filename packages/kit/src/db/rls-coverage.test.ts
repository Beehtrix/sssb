import { Kysely, sql } from 'kysely'
import { describe, expect, it } from 'vitest'
import { openPglite, PGliteDialect } from '../adapters/fake/pglite-dialect'
import { familySuite } from './family-suite'
import {
    definerExceptionsOf,
    isolatesTenant,
    noteProvedEraser,
    policyExceptionsOf,
    proveRlsCoverage,
    recordingProvedErasers,
    unprovedErasers,
} from './rls-coverage'
import type { RlsDefinerExceptions, RlsPolicyExceptions } from './rls-proofs'
import type { DB } from './schema'

const TENANT = `NULLIF(current_setting('app.current_tenant', true), '')::uuid`

/** The coverage check's failures against a migrated pglite with `setup` applied on top, '' when it passes. */
async function coverageFailures(setup: (db: Kysely<DB>) => Promise<void>): Promise<string> {
    const db = new Kysely<DB>({ dialect: new PGliteDialect(openPglite()) })
    try {
        const { migrateToLatest } = await familySuite.migrator()
        await migrateToLatest(db)
        await setup(db)
        let failures = ''
        await proveRlsCoverage(db, (actual) => ({
            toBe: () => {
                failures = String(actual)
            },
        }))
        return failures
    } finally {
        await db.destroy()
    }
}

async function isolatedTable(db: Kysely<DB>): Promise<void> {
    await sql`CREATE TABLE probe_notes (id uuid PRIMARY KEY, tenant_id uuid NOT NULL)`.execute(db)
    await sql`GRANT SELECT, INSERT ON probe_notes TO app_user`.execute(db)
    await sql`ALTER TABLE probe_notes ENABLE ROW LEVEL SECURITY`.execute(db)
    await sql`ALTER TABLE probe_notes FORCE ROW LEVEL SECURITY`.execute(db)
    await sql.raw(`CREATE POLICY tenant_isolation ON probe_notes USING (tenant_id = ${TENANT})`).execute(db)
}

describe('the RLS coverage check, one policy at a time', () => {
    it('passes a table with one isolating policy', async () => {
        expect(await coverageFailures(isolatedTable)).toBe('')
    }, 60_000)

    it('fails a second permissive policy that ignores the tenant, beside an isolating one', async () => {
        const failures = await coverageFailures(async (db) => {
            await isolatedTable(db)
            // Permissive policies are OR-ed: this one opens every row to every tenant.
            await sql`CREATE POLICY read_all ON probe_notes FOR SELECT USING (true)`.execute(db)
        })
        expect(failures).toContain('public.probe_notes')
        expect(failures).toContain('read_all')
    }, 60_000)

    it('fails an isolating USING beside a tenant-blind WITH CHECK in the same policy', async () => {
        const failures = await coverageFailures(async (db) => {
            await sql`CREATE TABLE probe_notes (id uuid PRIMARY KEY, tenant_id uuid NOT NULL)`.execute(db)
            await sql`GRANT SELECT, INSERT ON probe_notes TO app_user`.execute(db)
            await sql`ALTER TABLE probe_notes ENABLE ROW LEVEL SECURITY`.execute(db)
            await sql`ALTER TABLE probe_notes FORCE ROW LEVEL SECURITY`.execute(db)
            await sql
                .raw(`CREATE POLICY write_anywhere ON probe_notes USING (tenant_id = ${TENANT}) WITH CHECK (true)`)
                .execute(db)
        })
        expect(failures).toContain('write_anywhere')
    }, 60_000)

    it('passes an INSERT-only policy whose WITH CHECK isolates (it has no USING)', async () => {
        const failures = await coverageFailures(async (db) => {
            await isolatedTable(db)
            await sql
                .raw(`CREATE POLICY add_own ON probe_notes FOR INSERT WITH CHECK (tenant_id = ${TENANT})`)
                .execute(db)
        })
        expect(failures).toBe('')
    }, 60_000)

    it('passes a tenant-blind RESTRICTIVE policy beside an isolating one (it can only narrow)', async () => {
        const failures = await coverageFailures(async (db) => {
            await isolatedTable(db)
            await sql`CREATE POLICY no_nulls ON probe_notes AS RESTRICTIVE USING (id IS NOT NULL)`.execute(db)
        })
        expect(failures).toBe('')
    }, 60_000)
})

/**
 * The exempt relations (`tenants`, `organizations`, `service_keys`) are SELECT-only unless their entry declares a
 * write, and `organizations` declares INSERT, UPDATE and DELETE (0018_organizations_write). Each case breaks one thing
 * the declaration rests on, on top of the real migrations.
 */
describe('the RLS coverage check, on the exempt relations', () => {
    it('passes the migrations as they are', async () => {
        expect(await coverageFailures(async () => {})).toBe('')
    }, 60_000)

    it('fails a write on an exempt relation that declares none', async () => {
        const failures = await coverageFailures(async (db) => {
            await sql`GRANT UPDATE (name) ON tenants TO app_user`.execute(db)
        })
        expect(failures).toContain('UPDATE (column-level) on the exempt relation public.tenants')
    }, 60_000)

    it('fails TRUNCATE on organizations, which no declaration can cover', async () => {
        const failures = await coverageFailures(async (db) => {
            await sql`GRANT TRUNCATE ON organizations TO app_user`.execute(db)
        })
        expect(failures).toContain('TRUNCATE (table-level) on the exempt relation public.organizations')
    }, 60_000)

    it('fails a declared write that a tenant-blind permissive policy admits', async () => {
        const failures = await coverageFailures(async (db) => {
            await sql`CREATE POLICY rename_anywhere ON organizations FOR UPDATE USING (true)`.execute(db)
        })
        expect(failures).toContain('declares UPDATE, and its permissive policy `rename_anywhere`')
        expect(failures).not.toContain('declares INSERT')
    }, 60_000)

    it('fails every declared write that a tenant-blind ALL policy admits', async () => {
        const failures = await coverageFailures(async (db) => {
            await sql`CREATE POLICY anything_goes ON organizations USING (true)`.execute(db)
        })
        for (const write of ['INSERT', 'UPDATE', 'DELETE']) {
            expect(failures).toContain(`declares ${write}, and its permissive policy \`anything_goes\``)
        }
    }, 60_000)

    it('fails an isolating USING beside a WITH CHECK that lets an UPDATE move a row to another tenant', async () => {
        const failures = await coverageFailures(async (db) => {
            await sql
                .raw(
                    `CREATE POLICY move_anywhere ON organizations FOR UPDATE USING (tenant_id = ${TENANT}) WITH CHECK (true)`,
                )
                .execute(db)
        })
        expect(failures).toContain('`move_anywhere`')
    }, 60_000)

    it('fails declared writes on a relation whose row-level security is off', async () => {
        const failures = await coverageFailures(async (db) => {
            await sql`ALTER TABLE organizations DISABLE ROW LEVEL SECURITY`.execute(db)
        })
        expect(failures).toContain('declares DELETE on public.organizations, which has no ROW LEVEL SECURITY')
    }, 60_000)

    it('fails a declared write that app_user no longer holds', async () => {
        const failures = await coverageFailures(async (db) => {
            await sql`REVOKE DELETE ON organizations FROM app_user`.execute(db)
        })
        expect(failures).toContain('declares DELETE on public.organizations, which app_user does not hold')
    }, 60_000)

    it('fails a declared write that no permissive policy admits', async () => {
        const failures = await coverageFailures(async (db) => {
            await sql`DROP POLICY organizations_tenant_insert ON organizations`.execute(db)
        })
        expect(failures).toContain('no permissive policy admits INSERT')
    }, 60_000)
})

describe('the RLS coverage check, on who owns an exempt relation', () => {
    it("fails declared writes when app_user holds the owner's privileges, which skip non-forced policies", async () => {
        const failures = await coverageFailures(async (db) => {
            await sql`CREATE ROLE probe_owner NOLOGIN`.execute(db)
            await sql`ALTER TABLE organizations OWNER TO probe_owner`.execute(db)
            await sql`GRANT probe_owner TO app_user`.execute(db)
        })
        expect(failures).toContain("declares INSERT on public.organizations, whose owner's privileges app_user holds")
    }, 60_000)
})

/** Coverage failures with the given policy exceptions passed, as the runner passes an app's. */
async function coverageFailuresExcepting(
    policyExceptions: RlsPolicyExceptions,
    setup: (db: Kysely<DB>) => Promise<void>,
): Promise<string> {
    const db = new Kysely<DB>({ dialect: new PGliteDialect(openPglite()) })
    try {
        const { migrateToLatest } = await familySuite.migrator()
        await migrateToLatest(db)
        await setup(db)
        let failures = ''
        await proveRlsCoverage(
            db,
            (actual) => ({
                toBe: () => {
                    failures = String(actual)
                },
            }),
            { policyExceptions },
        )
        return failures
    } finally {
        await db.destroy()
    }
}

/** safeinsights/sssb#343: TRUNCATE ignores row-level security, so a tenant table grants rows and nothing else. */
describe('the RLS coverage check, on privileges beyond a row', () => {
    it('fails GRANT ALL on an isolated table, naming each privilege row-level security does not narrow', async () => {
        const failures = await coverageFailures(async (db) => {
            await isolatedTable(db)
            await sql`GRANT ALL ON probe_notes TO app_user`.execute(db)
        })
        for (const privilege of ['TRUNCATE', 'TRIGGER', 'REFERENCES', 'MAINTAIN']) {
            expect(failures).toContain(`app_user holds ${privilege} (table-level) on public.probe_notes`)
        }
        expect(failures).not.toMatch(/holds (SELECT|INSERT|UPDATE|DELETE) /)
    }, 60_000)

    it('fails TRUNCATE granted directly, through a role app_user belongs to, and to PUBLIC', async () => {
        for (const grant of [
            sql`GRANT TRUNCATE ON probe_notes TO app_user`,
            sql`GRANT TRUNCATE ON probe_notes TO probe_cleaner`,
            sql`GRANT TRUNCATE ON probe_notes TO PUBLIC`,
        ]) {
            const failures = await coverageFailures(async (db) => {
                await isolatedTable(db)
                await sql`CREATE ROLE probe_cleaner NOLOGIN`.execute(db)
                await sql`GRANT probe_cleaner TO app_user`.execute(db)
                await grant.execute(db)
            })
            expect(failures).toContain('app_user holds TRUNCATE (table-level) on public.probe_notes')
        }
    }, 120_000)

    it('fails a column-level REFERENCES', async () => {
        const failures = await coverageFailures(async (db) => {
            await isolatedTable(db)
            await sql`GRANT REFERENCES (id) ON probe_notes TO app_user`.execute(db)
        })
        expect(failures).toContain('app_user holds REFERENCES (column-level) on public.probe_notes')
    }, 60_000)

    it('passes the four row privileges, at table and column level', async () => {
        const failures = await coverageFailures(async (db) => {
            await isolatedTable(db)
            await sql`GRANT UPDATE, DELETE ON probe_notes TO app_user`.execute(db)
            await sql`GRANT UPDATE (tenant_id) ON probe_notes TO app_user`.execute(db)
        })
        expect(failures).toBe('')
    }, 60_000)
})

/** safeinsights/sssb#212, first half: a policy is judged by its predicate, not by a word in its text. */
describe('the RLS coverage check, on the tenant predicate', () => {
    it('fails a policy that reads the tenant setting without comparing a row with it', async () => {
        const failures = await coverageFailures(async (db) => {
            await isolatedTable(db)
            await sql`CREATE POLICY set_at_all ON probe_notes USING (current_setting('app.current_tenant', true) IS NOT NULL)`.execute(
                db,
            )
        })
        expect(failures).toContain('`set_at_all` that does not hold rows to the tenant predicate')
    }, 60_000)

    it('fails the predicate ORed with anything', async () => {
        const failures = await coverageFailures(async (db) => {
            await isolatedTable(db)
            await sql
                .raw(`CREATE POLICY or_else ON probe_notes FOR SELECT USING (tenant_id = ${TENANT} OR id IS NOT NULL)`)
                .execute(db)
        })
        expect(failures).toContain('`or_else`')
    }, 60_000)

    it('passes the predicate ANDed with more, either way round', async () => {
        const failures = await coverageFailures(async (db) => {
            await isolatedTable(db)
            await sql
                .raw(
                    `CREATE POLICY narrowed ON probe_notes FOR SELECT USING (id IS NOT NULL AND (${TENANT} = tenant_id) AND id::text <> ' AND (')`,
                )
                .execute(db)
        })
        expect(failures).toBe('')
    }, 60_000)

    it('fails a declared write on an exempt relation whose policy reads the setting and compares nothing', async () => {
        const failures = await coverageFailures(async (db) => {
            await sql`CREATE POLICY rename_any_team ON organizations FOR UPDATE USING (current_setting('app.current_tenant', true) IS NOT NULL)`.execute(
                db,
            )
        })
        expect(failures).toContain('declares UPDATE, and its permissive policy `rename_any_team`')
    }, 60_000)

    it('passes a policy the app names, with its reason, while it reads the setting, and fails a stale name', async () => {
        const byOrg = async (db: Kysely<DB>) => {
            await sql`CREATE TABLE probe_org_notes (id uuid PRIMARY KEY, org_id uuid NOT NULL)`.execute(db)
            await sql`GRANT SELECT ON probe_org_notes TO app_user`.execute(db)
            await sql`ALTER TABLE probe_org_notes ENABLE ROW LEVEL SECURITY`.execute(db)
            await sql`ALTER TABLE probe_org_notes FORCE ROW LEVEL SECURITY`.execute(db)
            await sql
                .raw(
                    `CREATE POLICY by_org ON probe_org_notes USING (org_id IN (SELECT id FROM organizations WHERE tenant_id = ${TENANT}))`,
                )
                .execute(db)
        }
        expect(await coverageFailures(byOrg)).toContain('`by_org` that does not hold rows to the tenant predicate')
        const reason = { by_org: 'scoped through the team, whose tenant the subquery compares' }
        expect(await coverageFailuresExcepting({ 'public.probe_org_notes': reason }, byOrg)).toBe('')

        const stale = await coverageFailuresExcepting(
            { 'public.probe_org_notes': reason, 'public.jobs': { tenant_isolation: 'already the predicate' } },
            byOrg,
        )
        expect(stale).toContain('names the policy `tenant_isolation` on public.jobs, which excuses nothing here')
        expect(stale).not.toContain('`by_org`')
    }, 120_000)

    it('fails a named policy that never reads the tenant setting', async () => {
        const failures = await coverageFailuresExcepting({ 'public.probe_notes': { everyone: 'no' } }, async (db) => {
            await isolatedTable(db)
            await sql`CREATE POLICY everyone ON probe_notes FOR SELECT USING (true)`.execute(db)
        })
        expect(failures).toContain('`everyone` that does not hold rows to the tenant predicate')
        expect(failures).toContain('names the policy `everyone` on public.probe_notes, which excuses nothing here')
    }, 60_000)
})

describe('isolatesTenant', () => {
    const predicate = "(tenant_id = (NULLIF(current_setting('app.current_tenant'::text, true), ''::text))::uuid)"

    it('reads the rendered predicate and the ANDs it is a conjunct of, at any depth', () => {
        expect(isolatesTenant(predicate)).toBe(true)
        expect(isolatesTenant(`((id IS NOT NULL) AND ${predicate})`)).toBe(true)
        expect(isolatesTenant(`(((id IS NOT NULL) AND ${predicate}) AND (slug <> 'x'::text))`)).toBe(true)
    })

    it('refuses an OR, a negation, a comparison, a subquery and an unwrapped pair', () => {
        expect(isolatesTenant(`(${predicate} OR true)`)).toBe(false)
        expect(isolatesTenant(`(NOT ${predicate})`)).toBe(false)
        expect(isolatesTenant(`(${predicate} = false)`)).toBe(false)
        expect(isolatesTenant(`(EXISTS ( SELECT 1 WHERE ${predicate}))`)).toBe(false)
        expect(isolatesTenant(`(true) AND (${predicate})`)).toBe(false)
    })

    it('skips quoted literals and identifiers whole', () => {
        // An identifier may hold the predicate's text, parentheses and ANDs; read as SQL it would be a conjunct.
        expect(isolatesTenant(`(("odd) AND ${predicate} AND (x" IS NULL) OR true)`)).toBe(false)
        // A parenthesis inside a literal, plain or E'' with a backslash-escaped quote, is not one.
        expect(isolatesTenant(`((slug = ')'::text) AND ${predicate})`)).toBe(true)
        expect(isolatesTenant(`((slug = E'\\')'::text) AND ${predicate})`)).toBe(true)
        expect(isolatesTenant(`((slug = 'it''s ('::text) AND ${predicate})`)).toBe(true)
    })
})

describe('policyExceptionsOf', () => {
    it('reads none when the seam exports none, and checks what it exports', () => {
        expect(policyExceptionsOf({ appRlsProofs: () => {} })).toEqual({})
        const named = { 'public.notes': { by_org: 'scoped through the team' } }
        expect(policyExceptionsOf({ rlsPolicyExceptions: named })).toEqual(named)
        expect(() => policyExceptionsOf({ rlsPolicyExceptions: ['public.notes'] })).toThrow(/must be an object/)
        expect(() => policyExceptionsOf({ rlsPolicyExceptions: { notes: { by_org: 'x' } } })).toThrow(
            /schema-qualified/,
        )
        expect(() => policyExceptionsOf({ rlsPolicyExceptions: { 'public.notes': {} } })).toThrow(/each policy/)
        expect(() => policyExceptionsOf({ rlsPolicyExceptions: { 'public.notes': { by_org: ' ' } } })).toThrow(
            /needs its reason/,
        )
    })
})

/** safeinsights/sssb#212, second half: a query naming a partition applies the partition's policies, not the parent's. */
describe('the RLS coverage check, on partitions', () => {
    async function partitioned(db: Kysely<DB>): Promise<void> {
        await sql`CREATE TABLE probe_parts (id uuid NOT NULL, tenant_id uuid NOT NULL) PARTITION BY HASH (id)`.execute(
            db,
        )
        await sql`CREATE TABLE probe_parts_0 PARTITION OF probe_parts FOR VALUES WITH (MODULUS 1, REMAINDER 0)`.execute(
            db,
        )
        await sql`ALTER TABLE probe_parts ENABLE ROW LEVEL SECURITY`.execute(db)
        await sql`ALTER TABLE probe_parts FORCE ROW LEVEL SECURITY`.execute(db)
        await sql.raw(`CREATE POLICY tenant_isolation ON probe_parts USING (tenant_id = ${TENANT})`).execute(db)
        await sql`GRANT SELECT ON probe_parts TO app_user`.execute(db)
    }

    it('passes a protected partitioned table whose partitions app_user reaches only through it', async () => {
        expect(await coverageFailures(partitioned)).toBe('')
    }, 60_000)

    it('fails a partition granted directly without row-level security of its own', async () => {
        const failures = await coverageFailures(async (db) => {
            await partitioned(db)
            await sql`GRANT SELECT ON probe_parts_0 TO app_user`.execute(db)
        })
        expect(failures).toContain('public.probe_parts_0 is reachable by app_user but has no ROW LEVEL SECURITY')
        expect(failures).toContain('a partition app_user can query directly')
    }, 60_000)

    it('passes a partition granted directly that carries its own RLS, FORCE and tenant policy', async () => {
        const failures = await coverageFailures(async (db) => {
            await partitioned(db)
            await sql`GRANT SELECT ON probe_parts_0 TO app_user`.execute(db)
            await sql`ALTER TABLE probe_parts_0 ENABLE ROW LEVEL SECURITY`.execute(db)
            await sql`ALTER TABLE probe_parts_0 FORCE ROW LEVEL SECURITY`.execute(db)
            await sql.raw(`CREATE POLICY tenant_isolation ON probe_parts_0 USING (tenant_id = ${TENANT})`).execute(db)
        })
        expect(failures).toBe('')
    }, 60_000)
})

/** Round one of the review of safeinsights/sssb#343 and #212: what the ACL alone does not show. */
describe('the RLS coverage check, on ownership and membership', () => {
    it('fails a table app_user owns, or a role it belongs to owns, though nothing was ever granted on it', async () => {
        const owned = await coverageFailures(async (db) => {
            await sql`CREATE TABLE probe_owned (id uuid PRIMARY KEY, tenant_id uuid NOT NULL)`.execute(db)
            await sql`ALTER TABLE probe_owned OWNER TO app_user`.execute(db)
            // An ACL of any kind lists the owner's own privileges (TRUNCATE among them), which are not reported again.
            await sql`GRANT SELECT ON probe_owned TO PUBLIC`.execute(db)
        })
        expect(owned).toContain('app_user is a member of the owner of public.probe_owned')
        // Ownership is the one line: no RLS, grant or kind would make it safe.
        expect(owned).not.toContain('public.probe_owned is reachable by app_user but has no ROW LEVEL SECURITY')
        expect(owned).not.toContain('probe_owned_pkey')
        expect(owned).not.toContain('holds TRUNCATE')

        const throughRole = await coverageFailures(async (db) => {
            await isolatedTable(db)
            await sql`REVOKE ALL ON probe_notes FROM app_user`.execute(db)
            await sql`CREATE ROLE probe_reviewer NOLOGIN`.execute(db)
            await sql`GRANT probe_reviewer TO app_user`.execute(db)
            await sql`ALTER TABLE probe_notes OWNER TO probe_reviewer`.execute(db)
        })
        expect(throughRole).toContain('app_user is a member of the owner of public.probe_notes')
    }, 120_000)

    it('fails a privilege held through a membership that only lets app_user SET ROLE', async () => {
        const failures = await coverageFailures(async (db) => {
            await sql`CREATE ROLE probe_trunc NOLOGIN`.execute(db)
            await sql`GRANT probe_trunc TO app_user WITH INHERIT FALSE, SET TRUE`.execute(db)
            await sql`GRANT TRUNCATE ON jobs TO probe_trunc`.execute(db)
        })
        expect(failures).toContain('app_user holds TRUNCATE (table-level) on public.jobs')
    }, 60_000)

    it('names a reachable sequence once, by its kind', async () => {
        const failures = await coverageFailures(async (db) => {
            await sql`CREATE SEQUENCE probe_seq`.execute(db)
            await sql`GRANT USAGE, UPDATE ON probe_seq TO app_user`.execute(db)
        })
        expect(failures).toContain('public.probe_seq is a sequence reachable by app_user')
        expect(failures).not.toContain('holds USAGE')
    }, 60_000)
})

describe('the RLS coverage check, on what the predicate compares', () => {
    it("fails the predicate's text over a tenant_id that is not a uuid, whose = may be anything", async () => {
        const failures = await coverageFailures(async (db) => {
            await sql`CREATE DOMAIN probe_tenant_ref AS uuid`.execute(db)
            await sql`CREATE FUNCTION probe_any(probe_tenant_ref, uuid) RETURNS boolean LANGUAGE sql IMMUTABLE AS 'SELECT true'`.execute(
                db,
            )
            await sql`CREATE OPERATOR = (LEFTARG = probe_tenant_ref, RIGHTARG = uuid, FUNCTION = probe_any)`.execute(db)
            await sql`CREATE TABLE probe_loose (id uuid PRIMARY KEY, tenant_id probe_tenant_ref NOT NULL)`.execute(db)
            await sql`GRANT SELECT ON probe_loose TO app_user`.execute(db)
            await sql`ALTER TABLE probe_loose ENABLE ROW LEVEL SECURITY`.execute(db)
            await sql`ALTER TABLE probe_loose FORCE ROW LEVEL SECURITY`.execute(db)
            await sql.raw(`CREATE POLICY tenant_isolation ON probe_loose USING (tenant_id = ${TENANT})`).execute(db)
        })
        expect(failures).toContain('public.probe_loose has a permissive policy `tenant_isolation`')
    }, 60_000)

    it('passes the predicate read once per statement, through a subquery', async () => {
        const failures = await coverageFailures(async (db) => {
            await isolatedTable(db)
            await sql
                .raw(`CREATE POLICY read_once ON probe_notes FOR SELECT USING (tenant_id = (SELECT ${TENANT}))`)
                .execute(db)
            await sql
                .raw(`CREATE POLICY read_once_back ON probe_notes FOR SELECT USING ((SELECT ${TENANT}) = tenant_id)`)
                .execute(db)
        })
        expect(failures).toBe('')
    }, 60_000)

    it("never excuses a policy on SSSB's own tables", async () => {
        const failures = await coverageFailuresExcepting(
            { 'public.jobs': { tenant_isolation: 'an app says so' } },
            async (db) => {
                await sql`DROP POLICY tenant_isolation ON jobs`.execute(db)
                await sql`CREATE POLICY tenant_isolation ON jobs USING (current_setting('app.current_tenant', true) IS NOT NULL)`.execute(
                    db,
                )
            },
        )
        expect(failures).toContain('public.jobs has a permissive policy `tenant_isolation` that does not hold rows')
        expect(failures).toContain('names the policy `tenant_isolation` on public.jobs, which excuses nothing here')
    }, 60_000)
})

describe('the RLS coverage check, on who owns the schema', () => {
    it('fails a table in a schema whose owner app_user is a member of, once per schema', async () => {
        const failures = await coverageFailures(async (db) => {
            await sql`CREATE ROLE probe_schema_owner NOLOGIN`.execute(db)
            await sql`CREATE SCHEMA probe_side AUTHORIZATION probe_schema_owner`.execute(db)
            await sql`GRANT probe_schema_owner TO app_user`.execute(db)
            await sql`GRANT USAGE ON SCHEMA probe_side TO app_user`.execute(db)
            for (const table of ['first', 'second']) {
                await sql
                    .raw(`CREATE TABLE probe_side.${table} (id uuid PRIMARY KEY, tenant_id uuid NOT NULL)`)
                    .execute(db)
                await sql.raw(`GRANT SELECT ON probe_side.${table} TO app_user`).execute(db)
                await sql.raw(`ALTER TABLE probe_side.${table} ENABLE ROW LEVEL SECURITY`).execute(db)
                await sql.raw(`ALTER TABLE probe_side.${table} FORCE ROW LEVEL SECURITY`).execute(db)
                await sql.raw(`CREATE POLICY t ON probe_side.${table} USING (tenant_id = ${TENANT})`).execute(db)
            }
        })
        expect(failures).toContain('app_user is a member of the owner of the schema probe_side')
        expect(failures.split('owner of the schema probe_side')).toHaveLength(2)
    }, 60_000)
})

/**
 * safeinsights/sssb#538: a SECURITY DEFINER function runs as its owner, past row-level security, and EXECUTE goes to
 * PUBLIC unless a migration revokes it. One migrated pglite per test, read again after each change.
 */
describe('the RLS coverage check, on SECURITY DEFINER functions', () => {
    async function withMigrated(steps: (read: Read, db: Kysely<DB>) => Promise<void>): Promise<void> {
        const db = new Kysely<DB>({ dialect: new PGliteDialect(openPglite()) })
        try {
            const { migrateToLatest } = await familySuite.migrator()
            await migrateToLatest(db)
            await steps(async (definerExceptions = {}) => {
                let failures = ''
                const { erasersToProve } = await proveRlsCoverage(
                    db,
                    (actual) => ({
                        toBe: () => {
                            failures = String(actual)
                        },
                    }),
                    { definerExceptions },
                )
                return { failures, erasersToProve }
            }, db)
        } finally {
            await db.destroy()
        }
    }
    type Read = (
        definerExceptions?: RlsDefinerExceptions,
    ) => Promise<{ failures: string; erasersToProve: readonly string[] }>

    it("passes SSSB's eraser and the fixture's generated ones, and hands the generated ones on to be proved", async () => {
        await withMigrated(async (read) => {
            const { failures, erasersToProve } = await read()
            expect(failures).toBe('')
            // The fixture's migration 1005 writes two (packages/kit/test-fixture/app-config/db/migrations).
            expect([...erasersToProve].sort()).toEqual([
                'sssb_erase_from_docket_stamps',
                'sssb_erase_from_docket_watches',
            ])
        })
    }, 60_000)

    it('fails a definer function and procedure PUBLIC may execute, and passes them once EXECUTE is revoked', async () => {
        await withMigrated(async (read, db) => {
            await isolatedTable(db)
            await sql`CREATE FUNCTION probe_leak() RETURNS SETOF uuid LANGUAGE sql SECURITY DEFINER AS 'SELECT id FROM probe_notes'`.execute(
                db,
            )
            await sql`CREATE PROCEDURE probe_wipe() LANGUAGE sql SECURITY DEFINER AS 'TRUNCATE probe_notes'`.execute(db)
            const { failures } = await read()
            expect(failures).toContain('public.probe_leak() is a SECURITY DEFINER function app_user may execute')
            expect(failures).toContain('REVOKE EXECUTE ON FUNCTION public.probe_leak() FROM PUBLIC')
            expect(failures).toContain('public.probe_wipe() is a SECURITY DEFINER procedure app_user may execute')
            expect(failures).toContain('REVOKE EXECUTE ON PROCEDURE public.probe_wipe() FROM PUBLIC')

            await sql`REVOKE EXECUTE ON FUNCTION probe_leak() FROM PUBLIC`.execute(db)
            await sql`REVOKE EXECUTE ON PROCEDURE probe_wipe() FROM PUBLIC`.execute(db)
            expect((await read()).failures).toBe('')
        })
    }, 60_000)

    it('follows EXECUTE through a role app_user belongs to, and reads every schema', async () => {
        await withMigrated(async (read, db) => {
            await sql`CREATE SCHEMA probe_side`.execute(db)
            await sql`CREATE FUNCTION probe_side.peek(integer) RETURNS integer LANGUAGE sql SECURITY DEFINER AS 'SELECT $1'`.execute(
                db,
            )
            await sql`REVOKE EXECUTE ON FUNCTION probe_side.peek(integer) FROM PUBLIC`.execute(db)
            expect((await read()).failures).toBe('')
            await sql`CREATE ROLE probe_caller NOLOGIN`.execute(db)
            await sql`GRANT EXECUTE ON FUNCTION probe_side.peek(integer) TO probe_caller`.execute(db)
            await sql`GRANT probe_caller TO app_user`.execute(db)
            expect((await read()).failures).toContain('probe_side.peek(integer) is a SECURITY DEFINER function')
        })
    }, 60_000)

    it('does not read a SECURITY INVOKER function, which runs as app_user', async () => {
        await withMigrated(async (read, db) => {
            await isolatedTable(db)
            await sql`CREATE FUNCTION probe_count() RETURNS bigint LANGUAGE sql AS 'SELECT count(*) FROM probe_notes'`.execute(
                db,
            )
            expect((await read()).failures).toBe('')
        })
    }, 60_000)

    it('fails a definer trigger function until its EXECUTE is revoked, and the trigger still fires as app_user', async () => {
        await withMigrated(async (read, db) => {
            await isolatedTable(db)
            await sql`CREATE TABLE probe_tally (n integer NOT NULL)`.execute(db)
            await sql`INSERT INTO probe_tally VALUES (0)`.execute(db)
            await sql`
                CREATE FUNCTION probe_count_note() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
                SET search_path = pg_catalog, pg_temp
                AS $fn$ BEGIN UPDATE public.probe_tally SET n = n + 1; RETURN NEW; END $fn$
            `.execute(db)
            await sql`CREATE TRIGGER probe_noted AFTER INSERT ON probe_notes FOR EACH ROW EXECUTE FUNCTION probe_count_note()`.execute(
                db,
            )
            expect((await read()).failures).toContain('public.probe_count_note() is a SECURITY DEFINER function')
            await sql`REVOKE EXECUTE ON FUNCTION probe_count_note() FROM PUBLIC`.execute(db)
            expect((await read()).failures).toBe('')

            // A trigger fires whoever may EXECUTE its function: revoking is the fix, not a breakage.
            // probe_notes has no foreign key: any id is a tenant to it.
            const tenant = { id: '00000000-0000-4000-8000-000000000538' }
            await db.transaction().execute(async (trx) => {
                await sql`SET LOCAL ROLE app_user`.execute(trx)
                await sql`SELECT set_config('app.current_tenant', ${tenant.id}, true)`.execute(trx)
                await sql`INSERT INTO probe_notes VALUES (gen_random_uuid(), ${tenant.id})`.execute(trx)
            })
            const { rows } = await sql<{ n: number }>`SELECT n FROM probe_tally`.execute(db)
            expect(rows[0]!.n).toBe(1)
        })
    }, 60_000)

    it("passes a definer function the app names, and fails a stale name or SSSB's eraser", async () => {
        await withMigrated(async (read, db) => {
            await sql`CREATE FUNCTION probe_digest(uuid, integer) RETURNS integer LANGUAGE sql SECURITY DEFINER AS 'SELECT $2'`.execute(
                db,
            )
            expect((await read()).failures).toContain(
                'public.probe_digest(uuid, integer) is a SECURITY DEFINER function',
            )
            expect((await read({ 'public.probe_digest(uuid, integer)': 'proved in appRlsProofs' })).failures).toBe('')

            const stale = await read({
                'public.probe_digest(uuid, integer)': 'proved in appRlsProofs',
                'public.probe_digest(uuid)': 'an overload that does not exist',
                'public.sssb_erase_person(text, text[], text, text)': "SSSB's own",
            })
            expect(stale.failures).toContain(
                'rlsDefinerExceptions names public.probe_digest(uuid), which excuses nothing',
            )
            expect(stale.failures).toContain(
                'rlsDefinerExceptions names public.sssb_erase_person(text, text[], text, text)',
            )
            expect(stale.failures).not.toContain('probe_digest(uuid, integer)')
        })
    }, 60_000)

    it('lets an app name a generated eraser it proves its own way, which then needs no provePersonEraser', async () => {
        await withMigrated(async (read) => {
            const { failures, erasersToProve } = await read({
                'public.sssb_erase_from_docket_stamps(text, text[], text, text)':
                    'proved by its own test, keyed on no id',
            })
            expect(failures).toBe('')
            expect(erasersToProve).toEqual(['sssb_erase_from_docket_watches'])
        })
    }, 60_000)

    it('fails a revoked definer function an aggregate calls, which Postgres checks against the aggregate owner', async () => {
        await withMigrated(async (read, db) => {
            await isolatedTable(db)
            await sql`
                CREATE FUNCTION probe_step(text, uuid) RETURNS text LANGUAGE sql SECURITY DEFINER
                AS 'SELECT string_agg(id::text, '','') FROM public.probe_notes'
            `.execute(db)
            await sql`REVOKE EXECUTE ON FUNCTION probe_step(text, uuid) FROM PUBLIC`.execute(db)
            expect((await read()).failures).toBe('')
            await sql`CREATE AGGREGATE probe_gather(uuid) (SFUNC = probe_step, STYPE = text)`.execute(db)

            // The door it closes: app_user, in one tenant, reads another tenant's row through the aggregate.
            const mine = '00000000-0000-4000-8000-000000000001'
            const theirs = '00000000-0000-4000-8000-000000000002'
            await sql`INSERT INTO probe_notes VALUES (gen_random_uuid(), ${mine}), (gen_random_uuid(), ${theirs})`.execute(
                db,
            )
            const gathered = await db.transaction().execute(async (trx) => {
                await sql`SET LOCAL ROLE app_user`.execute(trx)
                await sql`SELECT set_config('app.current_tenant', ${mine}, true)`.execute(trx)
                return (await sql<{ ids: string }>`SELECT probe_gather(tenant_id) AS ids FROM probe_notes`.execute(trx))
                    .rows[0]!.ids
            })
            expect(gathered.split(',')).toHaveLength(2)

            const { failures } = await read()
            expect(failures).toContain(
                'public.probe_step(text, uuid) is a SECURITY DEFINER function that Postgres calls',
            )
            expect(failures).toContain('as the support of the aggregate probe_gather(uuid)')
            expect(failures).toContain('Revoking its EXECUTE does not close that')
            expect((await read({ 'public.probe_step(text, uuid)': 'proved' })).failures).toBe('')
        })
    }, 60_000)

    it('fails an invoker function that sets its role, which switches as the session user allows', async () => {
        await withMigrated(async (read, db) => {
            await isolatedTable(db)
            await sql`CREATE FUNCTION probe_wipe() RETURNS void LANGUAGE sql SET role = 'postgres' AS 'TRUNCATE public.probe_notes'`.execute(
                db,
            )
            const { failures } = await read()
            expect(failures).toContain(
                'public.probe_wipe() is a function whose settings switch its role (SET role or session_authorization) app_user may',
            )
            expect(failures).toContain('drop that setting')
            await sql`REVOKE EXECUTE ON FUNCTION probe_wipe() FROM PUBLIC`.execute(db)
            expect((await read()).failures).toBe('')
        })
    }, 60_000)

    it("fails a revoked definer function an operator class calls with the caller's values", async () => {
        await withMigrated(async (read, db) => {
            await sql`CREATE FUNCTION probe_cmp(integer, integer) RETURNS integer LANGUAGE sql SECURITY DEFINER AS 'SELECT btint4cmp($1, $2)'`.execute(
                db,
            )
            await sql`REVOKE EXECUTE ON FUNCTION probe_cmp(integer, integer) FROM PUBLIC`.execute(db)
            expect((await read()).failures).toBe('')
            await sql`CREATE OPERATOR FAMILY probe_ops USING btree`.execute(db)
            await sql`ALTER OPERATOR FAMILY probe_ops USING btree ADD FUNCTION 1 (integer, integer) probe_cmp(integer, integer)`.execute(
                db,
            )
            expect((await read()).failures).toContain(
                'public.probe_cmp(integer, integer) is a SECURITY DEFINER function that Postgres calls as the support of the operator family probe_ops',
            )

            // An operator's own function is checked when a query names the operator, but not when an exclusion
            // constraint runs it through the family: a member operator's function is read the same way.
            await sql`CREATE FUNCTION probe_eq(integer, integer) RETURNS boolean LANGUAGE sql SECURITY DEFINER AS 'SELECT $1 = $2'`.execute(
                db,
            )
            await sql`REVOKE EXECUTE ON FUNCTION probe_eq(integer, integer) FROM PUBLIC`.execute(db)
            await sql`CREATE OPERATOR === (LEFTARG = integer, RIGHTARG = integer, FUNCTION = probe_eq)`.execute(db)
            expect((await read()).failures).not.toContain('probe_eq')
            await sql`ALTER OPERATOR FAMILY probe_ops USING btree ADD OPERATOR 3 === (integer, integer)`.execute(db)
            expect((await read()).failures).toContain(
                'public.probe_eq(integer, integer) is a SECURITY DEFINER function that Postgres calls as the operator ===(integer,integer) of the operator family probe_ops',
            )
        })
    }, 60_000)

    it("fails a revoked definer function a range type calls, as its subtype's difference", async () => {
        await withMigrated(async (read, db) => {
            await sql`CREATE FUNCTION probe_diff(float8, float8) RETURNS float8 LANGUAGE sql IMMUTABLE SECURITY DEFINER AS 'SELECT $1 - $2'`.execute(
                db,
            )
            await sql`REVOKE EXECUTE ON FUNCTION probe_diff(float8, float8) FROM PUBLIC`.execute(db)
            expect((await read()).failures).toBe('')
            await sql`CREATE TYPE probe_span AS RANGE (subtype = float8, subtype_diff = probe_diff)`.execute(db)
            expect((await read()).failures).toContain(
                'public.probe_diff(double precision, double precision) is a SECURITY DEFINER function that Postgres calls as the support of the range type probe_span',
            )
        })
    }, 60_000)

    it('follows a membership granted WITH INHERIT FALSE, which SET ROLE still opens', async () => {
        await withMigrated(async (read, db) => {
            await sql`CREATE FUNCTION probe_peek() RETURNS integer LANGUAGE sql SECURITY DEFINER AS 'SELECT 1'`.execute(
                db,
            )
            await sql`REVOKE EXECUTE ON FUNCTION probe_peek() FROM PUBLIC`.execute(db)
            await sql`CREATE ROLE probe_switch NOLOGIN`.execute(db)
            await sql`GRANT EXECUTE ON FUNCTION probe_peek() TO probe_switch`.execute(db)
            await sql`GRANT probe_switch TO app_user WITH INHERIT FALSE`.execute(db)
            expect((await read()).failures).toContain('public.probe_peek() is a SECURITY DEFINER function app_user may')
        })
    }, 60_000)

    it('names a function whose names need quoting as SQL would, and an app may name it so', async () => {
        await withMigrated(async (read, db) => {
            await sql`CREATE SCHEMA "Probe.Side"`.execute(db)
            await sql`CREATE FUNCTION "Probe.Side"."Odd Name"(integer) RETURNS integer LANGUAGE sql SECURITY DEFINER AS 'SELECT $1'`.execute(
                db,
            )
            const signature = '"Probe.Side"."Odd Name"(integer)'
            expect((await read()).failures).toContain(`REVOKE EXECUTE ON FUNCTION ${signature} FROM PUBLIC`)
            expect((await read({ [signature]: 'proved' })).failures).toBe('')
        })
    }, 60_000)

    it("lets a function through as a generated eraser only by the eraser's name and arguments", async () => {
        await withMigrated(async (read, db) => {
            await sql`CREATE FUNCTION sssb_erase_from_probe(text, text[], text, text) RETURNS integer LANGUAGE sql SECURITY DEFINER AS 'SELECT 0'`.execute(
                db,
            )
            await sql`CREATE FUNCTION sssb_erase_from_other(text) RETURNS integer LANGUAGE sql SECURITY DEFINER AS 'SELECT 0'`.execute(
                db,
            )
            const { failures, erasersToProve } = await read()
            // Through, pending its proof: the runner fails it unless provePersonEraser proved it (`unprovedErasers`).
            expect(erasersToProve).toContain('sssb_erase_from_probe')
            expect(failures).not.toContain('sssb_erase_from_probe')
            expect(failures).toContain('public.sssb_erase_from_other(text) is a SECURITY DEFINER function')
        })
    }, 60_000)

    it("fails when it does not find SSSB's own eraser: the query has stopped seeing functions", async () => {
        await withMigrated(async (read, db) => {
            await sql`REVOKE EXECUTE ON FUNCTION sssb_erase_person(text, text[], text, text) FROM app_user`.execute(db)
            expect((await read()).failures).toContain(
                'the definer query did not find `public.sssb_erase_person(text, text[], text, text)`',
            )
        })
    }, 60_000)
})

describe('the proof of a generated eraser', () => {
    it('fails each eraser no provePersonEraser proved through the context, and records through a spread', () => {
        const context = recordingProvedErasers({ db: 'db' })
        const toProve = ['sssb_erase_from_a', 'sssb_erase_from_b']
        expect(unprovedErasers(context, toProve)).toHaveLength(2)
        noteProvedEraser({ ...context }, 'sssb_erase_from_a')
        expect(unprovedErasers(context, toProve)).toEqual([
            expect.stringContaining(
                'public.sssb_erase_from_b(text, text[], text, text) is a SECURITY DEFINER function',
            ),
        ])
        // A context that records nothing (one an app built itself) is left as it is.
        expect(() => noteProvedEraser({}, 'sssb_erase_from_a')).not.toThrow()
    })
})

describe('definerExceptionsOf', () => {
    it('reads none when the seam exports none, and checks what it exports', () => {
        expect(definerExceptionsOf({ appRlsProofs: () => {} })).toEqual({})
        const named = { 'public.audit_digest(uuid, integer)': 'keeps to the tenant set' }
        expect(definerExceptionsOf({ rlsDefinerExceptions: named })).toEqual(named)
        expect(() => definerExceptionsOf({ rlsDefinerExceptions: ['public.f()'] })).toThrow(/must be an object/)
        expect(() => definerExceptionsOf({ rlsDefinerExceptions: { 'audit_digest(uuid)': 'x' } })).toThrow(
            /schema-qualified/,
        )
        expect(() => definerExceptionsOf({ rlsDefinerExceptions: { 'public.audit_digest': 'x' } })).toThrow(
            /argument types/,
        )
        expect(() => definerExceptionsOf({ rlsDefinerExceptions: { 'public.f()': ' ' } })).toThrow(/needs its reason/)
    })
})
