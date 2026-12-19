import { sql, type Kysely } from 'kysely'
import type { ProofExpectation, RlsDefinerExceptions, RlsPolicyExceptions } from './rls-proofs'
import type { DB } from './schema'

/**
 * The COVERAGE half of the tenant-isolation proof (ADR-0004): not "do these tables isolate", but
 * "is everything the app can reach actually protected at all".
 *
 * WHY THIS EXISTS. `SECURITY.md` promises that every tenant-scoped table is protected by row-level
 * security. Nothing used to enforce the word "every" — the proof suite was a hand-written list of
 * tables somebody remembered to extend, and a table left off it was invisible. That was demonstrated,
 * not theorised: a tenant-scoped table added exactly the way `/sssb:new-entity` instructs, minus its
 * six-line RLS block, passed typecheck, lint, knip and the whole unit suite while permitting a
 * cross-tenant SELECT *and* a cross-tenant INSERT through the sanctioned `db.withTenant()` API.
 *
 * WHY IT ASKS ABOUT REACHABILITY RATHER THAN ABOUT `tenant_id`. The first version of this file asked
 * "does the table have a column named `tenant_id`", and an adversarial round then walked through four
 * doors that question does not cover: a table keyed on `org_id` instead (an org belongs to exactly one
 * tenant, so it is tenant-scoped in fact and the convention says nothing about it in SQL), a table in
 * a schema other than `public`, and a VIEW or MATERIALIZED VIEW over a protected table. Each one
 * leaked, in the adopted artifact, with the gate green. A naming convention is not a mechanism —
 * which was the whole lesson of the round that created this file, applied to the file itself.
 *
 * So the question is now the one that actually matters: **can `app_user` reach this relation?** That
 * is the role every request runs as, it needs no convention to be true, and a relation the app cannot
 * reach cannot leak through the app. Everything reachable must either be protected or be named as a
 * deliberate exemption below.
 *
 * REACHABILITY MEANS INHERITED REACHABILITY, and getting that wrong was the same mistake a third
 * time. The first version of this predicate matched a grant made to `PUBLIC` or written DIRECTLY to
 * `app_user` — which is itself a convention, one level down. Postgres privileges pass through role
 * MEMBERSHIP, so `GRANT SELECT ON t TO reporter; GRANT reporter TO app_user;` leaves `aclexplode`
 * reporting the grantee as `reporter`, the relation invisible here, and a cross-tenant read available
 * through `db.withTenant()` — demonstrated, with this check green. `pg_has_role` asks the transitive
 * question instead. The `grantee = 0` arm stays beside it: that is `PUBLIC`, which `pg_has_role`
 * does not cover.
 *
 * `FORCE` is checked because it cannot be caught behaviourally: every behavioural proof runs through
 * `runWithTenant`, which does `SET LOCAL ROLE app_user`, and `app_user` is not the table owner — so
 * `FORCE` makes no difference on that path. It protects the OWNER connection, which is what
 * the SssbApp construct (packages/cdk) actually deploys, and measured on real Postgres with a non-superuser
 * owner a table without it hands that connection every tenant's rows while a table with it hands over none.
 *
 * A POLICY IS JUDGED BY ITS PREDICATE, NOT BY A WORD IN IT. A permissive policy's expressions must each be the
 * tenant predicate every SSSB table uses, `tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid`,
 * or an AND of which it is one conjunct (an AND can only narrow). This check used to ask only whether the expression
 * mentioned the setting, and `USING (current_setting('app.current_tenant', true) IS NOT NULL)` passed while it let one
 * tenant rename another's team (safeinsights/sssb#212). A policy that isolates some other way is named, with its
 * reason, in the app's `rlsPolicyExceptions` (`RlsPolicyExceptions`, ./rls-proofs.ts), and is then held only to
 * reading the setting; its proof is the app's.
 *
 * A TENANT TABLE GRANTS ROWS, NOTHING ELSE. `app_user` may hold SELECT, INSERT, UPDATE and DELETE on a reachable
 * relation, which row-level security narrows, and no other table privilege: TRUNCATE ignores row-level security and
 * empties every tenant's rows (shown on pglite with a `GRANT ALL`, this check green: safeinsights/sssb#343), TRIGGER
 * attaches code to every tenant's writes, REFERENCES lets a foreign key probe whether another tenant's row exists,
 * and MAINTAIN (Postgres 17 and later) lets it LOCK the table against every tenant.
 *
 * A PARTITION GRANTED DIRECTLY IS A TABLE OF ITS OWN. A query through a partitioned table applies the parent's
 * policies; a query naming one of its partitions applies the partition's, and with `GRANT SELECT ON p, p1` tenant A
 * read tenant B's row through `p1`. So a partition `app_user` can reach is held to everything a table is, and one
 * it reaches only through its parent is not reachable here at all.
 *
 * A SECURITY DEFINER FUNCTION IS A DOOR PAST ALL OF THE ABOVE. It runs as its owner, so it reaches what the owner
 * reaches: a superuser owner skips row-level security altogether, and any owner may TRUNCATE what it owns. EXECUTE goes
 * to PUBLIC by default, so a migration that defines one and revokes nothing hands it to every `withTenant` transaction
 * (shown on pglite, this check green: a definer `SELECT` returned another tenant's row, a definer `TRUNCATE` emptied
 * every tenant's: safeinsights/sssb#538). An invoker function whose own settings say `SET role` is the same door. So
 * every such function or procedure `app_user` can reach fails, whether it may EXECUTE it or Postgres calls it without
 * asking (`exposedDefiners` lists the ways), but for three kinds: SSSB's own (`FRAMEWORK_DEFINERS`, proved by SSSB's
 * proofs), one the app names, with its reason, in `rlsDefinerExceptions` (`RlsDefinerExceptions`, ./rls-proofs.ts),
 * whose proof is the app's, and an eraser `createPersonEraser` writes, by its name and arguments, which the runner then
 * holds to a `provePersonEraser` in the same run (`erasersToProve`). Any other SECURITY INVOKER function runs as
 * `app_user`, so everything above already holds it; it is not read.
 *
 * It runs inside `runRlsProofs`, so it runs on BOTH engines — pglite in the unit suite and real
 * Postgres in `pnpm test:contract` — against whatever the registered migrations actually created.
 */

/**
 * Relations `app_user` can reach that deliberately have NO row-level security, each with the reason.
 * Schema-qualified, so a table in another schema can never be exempted by a bare name.
 *
 * These are INFRA tables read while resolving who is calling — before any tenant context exists — so
 * `app_user` holds a cross-tenant `SELECT` on them that no policy narrows.
 *
 * An exempt relation is SELECT-only unless its entry declares `writes`. A declared write is held to
 * row-level security that holds rows to the tenant predicate, as a tenant table's is, though not to FORCE
 * (`provenWrite` below says why), so the exemption stays one of READING across tenants. TRUNCATE is not declarable, because it
 * ignores row-level security altogether.
 *
 * Adding a name here, or a write to a name, removes something from the guarantee `SECURITY.md` makes, so
 * it is a security decision and belongs in that file too — which `EXPECTED_EXEMPTIONS` below makes a
 * two-file edit rather than something that can be slipped in. A stale entry is a hazard rather than dead
 * weight: it would silently exempt a FUTURE relation reusing the name, so an entry naming nothing fails,
 * and so does a declared write `app_user` does not hold.
 */
const RLS_EXEMPT: Record<string, Exemption> = {
    'public.tenants': {
        reason: 'the tenant registry itself, read to resolve a tenant before any tenant context exists',
    },
    'public.organizations': {
        reason:
            'read to resolve a caller org before a tenant context exists; holds a team slug, display name, ' +
            "the identity provider's id for the team and its display time zone only",
        // A request creates, renames and deletes its own tenant's teams (0018_organizations_write), and sets a team's
        // display time zone (0027_org_time_zone).
        writes: ['INSERT', 'UPDATE', 'DELETE'],
    },
    'public.service_keys': {
        reason: "read to verify a service token before a tenant context exists; holds PUBLIC key material, and for a key whose tokens may carry no audience an operator's note of why, so its boundary is cryptographic",
    },
}

/**
 * The exemption list, pinned, each name with the writes it declares. Changing `RLS_EXEMPT` without
 * changing this fails, and the assertion message says to update `SECURITY.md` in the same commit —
 * because that file enumerates these three to the public and was already caught once promising more
 * than the code delivered.
 */
const EXPECTED_EXEMPTIONS = ['public.organizations (DELETE, INSERT, UPDATE)', 'public.service_keys', 'public.tenants']

/** The privileges an exempt relation may declare, and the policy command (`pg_policy.polcmd`) each runs under. */
const WRITE_COMMANDS = { INSERT: 'a', UPDATE: 'w', DELETE: 'd' } as const
type ExemptWrite = keyof typeof WRITE_COMMANDS

interface Exemption {
    /** Why `app_user` may read it across tenants. */
    reason: string
    /** The writes `app_user` may hold on it, each held to tenant-scoped row-level security. Absent: SELECT only. */
    writes?: readonly ExemptWrite[]
}

function pinnedName(name: string, exemption: Exemption): string {
    const writes = [...(exemption.writes ?? [])].sort()
    return writes.length === 0 ? name : `${name} (${writes.join(', ')})`
}

/**
 * Framework tables the framework's own migrations always create. Used as a SHAPE floor rather than a
 * count floor: an earlier version asserted only "more rows than exemptions", and a deliberately
 * broken catalog query that happened to retain the exemption names sailed past it while a shipped
 * table had no RLS at all. A count is not a shape.
 */
const MUST_APPEAR = [
    'public.agreements',
    'public.audit_events',
    'public.jobs',
    'public.job_schedules',
    'public.notifications',
    'public.organizations',
    'public.people_directory',
    'public.personal_tokens',
    'public.cli_login_codes',
    'public.device_logins',
    'public.device_login_rates',
    'public.personal_token_restore_guard',
    'public.personal_data_replay_scans',
    'public.personal_data_replay_targets',
    'public.personal_data_requests',
    'public.service_keys',
    'public.tenants',
    'public.webhook_deliveries',
    'public.webhook_endpoints',
]

/** The transaction-scoped setting `runWithTenant` sets; a policy that ignores it is not isolating. */
const TENANT_SETTING = 'app.current_tenant'

/** The tenant predicate as a migration writes it, for messages. */
const TENANT_PREDICATE = "tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid"

/**
 * {@link TENANT_PREDICATE} as `pg_get_expr` renders it, either way round, and read through a subquery. The plain form
 * renders alike on pglite 18, on Postgres 16 (CI's contract job) and on Postgres 18 (local contract runs), which every
 * shipped policy uses; the subquery form was seen on pglite only. A policy is compared with these exactly.
 */
const RENDERED_TENANT_PREDICATES = new Set([
    "(tenant_id = (NULLIF(current_setting('app.current_tenant'::text, true), ''::text))::uuid)",
    "((NULLIF(current_setting('app.current_tenant'::text, true), ''::text))::uuid = tenant_id)",
    // The same value read once per statement, `tenant_id = (SELECT NULLIF(...)::uuid)`, a common idiom for speed.
    "(tenant_id = ( SELECT (NULLIF(current_setting('app.current_tenant'::text, true), ''::text))::uuid AS \"nullif\"))",
    "(( SELECT (NULLIF(current_setting('app.current_tenant'::text, true), ''::text))::uuid AS \"nullif\") = tenant_id)",
])

/**
 * The relations SSSB's own migrations create. An app's `rlsPolicyExceptions` never excuses a policy on one: a
 * framework table is held to the predicate whatever an app's migration did to its policies.
 */
const FRAMEWORK_RELATIONS = new Set(
    [
        'agreement_acceptances',
        'agreements',
        'audit_events',
        'inbound_emails',
        'job_schedules',
        'job_status_changes',
        'jobs',
        'notification_prefs',
        'notifications',
        'organizations',
        'people_directory',
        'personal_tokens',
        'cli_login_codes',
        'device_logins',
        'device_login_rates',
        'personal_token_restore_guard',
        'personal_data_replay_scans',
        'personal_data_replay_targets',
        'personal_data_requests',
        'service_keys',
        'tenants',
        'webhook_deliveries',
        'webhook_endpoints',
        'webhook_replay_claims',
    ].map((table) => `public.${table}`),
)

/** A person eraser's arguments, as `oidvectortypes` renders them: `(p_user_id, p_emails, p_pseudonym, p_unlinked)`. */
const ERASER_ARGUMENTS = 'text, text[], text, text'

/**
 * SSSB's own SECURITY DEFINER functions that `app_user` may execute, by signature (`schema.name(argument types)`), each
 * with its reason. Each must be present, which is also this half's shape floor: a catalog query that stopped seeing
 * functions would pass every one below.
 */
const FRAMEWORK_DEFINERS: Record<string, string> = {
    [`public.sssb_erase_person(${ERASER_ARGUMENTS})`]:
        "erases a person from SSSB's append-only tables for a running erase request of the tenant (migration 0023), " +
        'proved by frameworkRlsProofs (./personal-data-proofs.ts)',
}

/** The name `createPersonEraser` gives an eraser (`personEraserName`, ./person-eraser.ts), whose table follows. */
const GENERATED_ERASER = /^sssb_erase_from_[a-z_][a-z0-9_]*$/

interface DefinerRow {
    /** `schema.name(argument types)`, each name as `quote_ident` writes it. */
    signature: string
    schema_name: string
    function_name: string
    arguments: string
    /** `pg_proc.prokind`: f function, p procedure. */
    kind: string
    /** `app_user` may call it: PUBLIC's EXECUTE, its own, a role's it belongs to (inheriting or not), or ownership. */
    executable: boolean
    /** Where Postgres calls it without checking the caller's EXECUTE (an aggregate's step, say); null for nowhere. */
    called_by: string | null
    /** SECURITY DEFINER; when false, an invoker function whose config switches role (`SET role`, `session_authorization`). */
    definer: boolean
}

/** The table privileges a reachable relation may grant `app_user`, each one row-level security narrows. */
const ROW_PRIVILEGES = new Set(['SELECT', 'INSERT', 'UPDATE', 'DELETE'])

/** Why each table privilege beyond {@link ROW_PRIVILEGES} is refused, for messages. */
const BEYOND_ROWS: Record<string, string> = {
    TRUNCATE: "TRUNCATE ignores row-level security and empties every tenant's rows",
    TRIGGER: "TRIGGER attaches code that runs on every tenant's writes",
    REFERENCES: "REFERENCES lets a foreign key probe whether another tenant's row exists",
    MAINTAIN: 'MAINTAIN can LOCK the table against every tenant',
}

/** Relation kinds that can carry RLS. Anything else reachable must be exempted explicitly. */
const CAN_CARRY_RLS = new Set(['r', 'p'])

const KIND_NAMES: Record<string, string> = {
    r: 'table',
    p: 'partitioned table',
    v: 'view',
    m: 'materialized view',
    f: 'foreign table',
    S: 'sequence',
}

interface RelationRow {
    schema_name: string
    table_name: string
    kind: string
    enabled: boolean
    forced: boolean
    is_partition: boolean
    /**
     * `app_user` is a member of its OWNER (the owner itself, or a role it belongs to at any depth). Counted whatever
     * the membership's options; with INHERIT or SET it may act as the owner: ENABLE-only RLS does not hold it, and the
     * owner may TRUNCATE, ALTER (DISABLE ROW LEVEL SECURITY included) and DROP the relation, whatever its ACL says.
     */
    app_user_owns: boolean
    /** `app_user` is a member of the owner of its SCHEMA, who may drop it, and replace it, whoever owns it. */
    app_user_owns_schema: boolean
    /** It has a `tenant_id` column of type `uuid` itself, not a domain or another type that may carry its own `=`. */
    tenant_uuid: boolean
}

interface PolicyRow {
    schema_name: string
    table_name: string
    policy_name: string
    permissive: boolean
    /** `pg_policy.polcmd`: r SELECT, a INSERT, w UPDATE, d DELETE, * ALL. */
    command: string
    using_src: string | null
    check_src: string | null
}

interface PrivilegeRow {
    schema_name: string
    table_name: string
    kind: string
    privilege_type: string
    scope: string
}

/**
 * Fails if anything `app_user` can reach is unprotected, if an exemption is stale or unexpected, if
 * the catalog query has stopped seeing the schema, if an exempt relation has grown a write grant
 * at table OR column level that its entry does not declare, if a declared write is not held or not
 * confined to the request's tenant by row-level security, if `app_user` holds a privilege beyond a
 * row's anywhere, if a policy exception is stale, if `app_user` can reach a function that runs as another role and is
 * not SSSB's, a generated eraser or a named exception (`exposedDefiners`), or if a definer exception is stale.
 *
 * Returns the generated person erasers it let through on their name alone (`erasersToProve`, function names): the
 * caller holds each to a `provePersonEraser` in the same run (`unprovedErasers`), as `runRlsProofs` does.
 */
export async function proveRlsCoverage(
    db: Kysely<DB>,
    expect: (actual: unknown) => ProofExpectation,
    /**
     * `policyExceptions`: the app's `rlsPolicyExceptions` (`policyExceptionsOf`); `definerExceptions`: its
     * `rlsDefinerExceptions` (`definerExceptionsOf`); each checked already.
     */
    {
        policyExceptions = {},
        definerExceptions = {},
    }: { policyExceptions?: RlsPolicyExceptions; definerExceptions?: RlsDefinerExceptions } = {},
): Promise<{ erasersToProve: readonly string[] }> {
    // Every relation on which app_user — or PUBLIC, which app_user is a member of — holds any
    // privilege, at table or column level. Column ACLs are included because a column-level grant is
    // invisible to has_table_privilege, and one was demonstrated to allow UPDATEing every row of the
    // tenant registry while the previous version of this check reported nothing.
    const reachable = sql`
        SELECT c.oid
        FROM pg_class c
        CROSS JOIN LATERAL aclexplode(c.relacl) a
        WHERE a.grantee = 0 OR pg_has_role('app_user', a.grantee, 'MEMBER')
        UNION
        SELECT c.oid
        FROM pg_class c
        JOIN pg_attribute att ON att.attrelid = c.oid AND att.attacl IS NOT NULL
        CROSS JOIN LATERAL aclexplode(att.attacl) a
        WHERE a.grantee = 0 OR pg_has_role('app_user', a.grantee, 'MEMBER')
        UNION
        SELECT c.oid FROM pg_class c WHERE pg_has_role('app_user', c.relowner, 'MEMBER')
    `

    const { rows } = await sql<RelationRow>`
        WITH reachable AS (${reachable})
        SELECT n.nspname                                                          AS schema_name,
               c.relname                                                          AS table_name,
               c.relkind::text                                                    AS kind,
               c.relrowsecurity                                                   AS enabled,
               c.relforcerowsecurity                                              AS forced,
               c.relispartition                                                   AS is_partition,
               pg_has_role('app_user', c.relowner, 'MEMBER')                      AS app_user_owns,
               pg_has_role('app_user', n.nspowner, 'MEMBER')                      AS app_user_owns_schema,
               EXISTS (SELECT FROM pg_attribute att
                       WHERE att.attrelid = c.oid AND att.attname = 'tenant_id' AND NOT att.attisdropped
                         AND att.atttypid = 'uuid'::regtype)                      AS tenant_uuid
        FROM reachable r
        JOIN pg_class c ON c.oid = r.oid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname <> 'information_schema' AND NOT starts_with(n.nspname, 'pg_')
        ORDER BY n.nspname, c.relname
    `.execute(db)

    // Policies one row each. They used to be read as one string per table, and since PERMISSIVE policies
    // are OR-ed, one isolating policy hid a `USING (true)` beside it: the table leaked with the gate green.
    const { rows: policyRows } = await sql<PolicyRow>`
        SELECT n.nspname                                AS schema_name,
               c.relname                                AS table_name,
               p.polname                                AS policy_name,
               p.polpermissive                          AS permissive,
               p.polcmd::text                           AS command,
               pg_get_expr(p.polqual, p.polrelid)       AS using_src,
               pg_get_expr(p.polwithcheck, p.polrelid)  AS check_src
        FROM pg_policy p
        JOIN pg_class c ON c.oid = p.polrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        ORDER BY n.nspname, c.relname, p.polname
    `.execute(db)
    const policiesOf = new Map<string, PolicyRow[]>()
    for (const policy of policyRows) {
        const key = `${policy.schema_name}.${policy.table_name}`
        policiesOf.set(key, [...(policiesOf.get(key) ?? []), policy])
    }

    const failures: string[] = []
    const name = (row: RelationRow) => `${row.schema_name}.${row.table_name}`
    const judge = predicateJudge(policyExceptions)
    const present = new Set(rows.map(name))

    // A catalog query that stopped seeing the schema would make every check below vacuously true —
    // the "gate that has only ever passed" failure mode, which this file exists to refuse.
    for (const required of MUST_APPEAR) {
        if (!present.has(required)) {
            failures.push(`the catalog query did not find \`${required}\`; it is not seeing the schema`)
        }
    }

    const exemptions = Object.entries(RLS_EXEMPT)
        .map(([exempt, exemption]) => pinnedName(exempt, exemption))
        .sort()
    if (exemptions.join(',') !== [...EXPECTED_EXEMPTIONS].sort().join(',')) {
        failures.push(
            `RLS_EXEMPT changed to [${exemptions.join(', ')}] — update EXPECTED_EXEMPTIONS and SECURITY.md's ` +
                `list of deliberately exempt tables, and the writes each may hold, in the same commit`,
        )
    }
    for (const exempt of Object.keys(RLS_EXEMPT)) {
        if (!present.has(exempt)) {
            failures.push(`RLS_EXEMPT names \`${exempt}\`, which app_user cannot reach here — stale exemption`)
        }
    }

    const ownedSchemas = new Set<string>()
    for (const row of rows) {
        const key = name(row)
        if (row.app_user_owns_schema && !ownedSchemas.has(row.schema_name)) {
            ownedSchemas.add(row.schema_name)
            failures.push(
                `app_user is a member of the owner of the schema ${row.schema_name}, so it may drop and replace ` +
                    `${key} and everything beside it; let a role app_user is not a member of own the schema`,
            )
        }
        // Ownership is beyond every grant and every policy that is not forced: the owner may DISABLE ROW LEVEL SECURITY.
        // An exempt relation's owner is the privileged seeding path; app_user is never it either. Ownership is the one
        // line for such a relation, since no policy, grant or kind makes it safe: its kind, its policies and the
        // privileges its owner's ACL entry lists are not reported, and an index is left to its table's line.
        if (row.app_user_owns) {
            if (row.kind === 'i' || row.kind === 'I') continue
            failures.push(
                `app_user is a member of the owner of ${key}, so it may act as the owner (TRUNCATE, ALTER ... DISABLE ` +
                    `ROW LEVEL SECURITY, DROP); let a role app_user is not a member of own it`,
            )
            continue
        }
        if (RLS_EXEMPT[key] !== undefined) continue

        // A partition is here only when app_user holds a grant on the partition ITSELF: a query through the parent
        // needs none, and applies the parent's policies. A query naming the partition applies the partition's own, so
        // it is held to everything a table is (safeinsights/sssb#212). An earlier version skipped partitions, to spare
        // a protected partitioned table a red gate whose only documented way out was an exemption; the way out now is
        // to revoke the partition's grant.
        const partition = row.is_partition
            ? ' (a partition app_user can query directly, past its parent; revoke its grant, or give it its own)'
            : ''

        if (!CAN_CARRY_RLS.has(row.kind)) {
            const kind = KIND_NAMES[row.kind] ?? row.kind
            failures.push(
                `${key} is a ${kind} reachable by app_user; it cannot carry RLS, so it must be listed in ` +
                    `RLS_EXEMPT with a reason (a view over a protected table bypasses that table's policy ` +
                    `whenever the view's owner is not itself subject to RLS)`,
            )
            continue
        }

        const policies = policiesOf.get(key) ?? []
        if (!row.enabled) failures.push(`${key} is reachable by app_user but has no ROW LEVEL SECURITY${partition}`)
        else if (!row.forced) failures.push(`${key} has RLS but not FORCE ROW LEVEL SECURITY${partition}`)
        else if (policies.length === 0) failures.push(`${key} has RLS enabled but no policy${partition}`)
        else {
            // Coverage used to accept any policy at all, so `USING (true)` — a policy that exists and
            // isolates nothing — passed. Reading the expression is what distinguishes a policy from a
            // policy that does something. Each PERMISSIVE policy is read on its own (they are OR-ed, so
            // one tenant-blind policy opens the table whatever the others say), and each expression it
            // has on its own: a USING that isolates beside a `WITH CHECK (true)` still lets a write land
            // in another tenant. A missing expression is fine (an INSERT policy has no USING; an absent
            // WITH CHECK falls back to USING). RESTRICTIVE policies are AND-ed on top and can only narrow
            // access, so they are not read here (a table with only restrictive policies shows app_user nothing).
            for (const policy of policies) {
                if (!policy.permissive) continue
                const blind = judge(
                    row,
                    policy,
                    [policy.using_src, policy.check_src].filter((expression) => expression !== null),
                )
                if (blind.length > 0) {
                    failures.push(
                        `${key} has a permissive policy \`${policy.policy_name}\` that does not hold rows to the tenant ` +
                            `predicate (\`${TENANT_PREDICATE}\`, alone or ANDed with more), so it does not isolate ` +
                            `tenants (permissive policies are OR-ed)${partition}: ${blind.join(' / ')}`,
                    )
                }
            }
        }
    }

    // Makes SECURITY.md's "the grants are SELECT-only, but for the writes declared" a proof rather than a
    // promise — including the column-level forms that has_table_privilege does not report — and holds every other
    // relation to the privileges row-level security narrows. A relation app_user's role owns is reported once, above.
    const { rows: privileges } = await sql<PrivilegeRow>`
        SELECT n.nspname AS schema_name, c.relname AS table_name, c.relkind::text AS kind,
               a.privilege_type AS privilege_type, 'table' AS scope
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        CROSS JOIN LATERAL aclexplode(c.relacl) a
        WHERE (a.grantee = 0 OR pg_has_role('app_user', a.grantee, 'MEMBER'))
          AND a.privilege_type <> 'SELECT'
          AND n.nspname <> 'information_schema' AND NOT starts_with(n.nspname, 'pg_')
        UNION ALL
        SELECT n.nspname, c.relname, c.relkind::text, a.privilege_type, 'column'
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_attribute att ON att.attrelid = c.oid AND att.attacl IS NOT NULL
        CROSS JOIN LATERAL aclexplode(att.attacl) a
        WHERE (a.grantee = 0 OR pg_has_role('app_user', a.grantee, 'MEMBER'))
          AND a.privilege_type <> 'SELECT'
          AND n.nspname <> 'information_schema' AND NOT starts_with(n.nspname, 'pg_')
    `.execute(db)

    const held = new Set<string>()
    const owned = new Set(rows.filter((row) => row.app_user_owns).map(name))
    for (const privilege of privileges) {
        const key = `${privilege.schema_name}.${privilege.table_name}`
        const exemption = RLS_EXEMPT[key]
        if (exemption === undefined) {
            // Only a table carries row-level security; any other kind app_user reaches already fails above.
            if (ROW_PRIVILEGES.has(privilege.privilege_type) || !CAN_CARRY_RLS.has(privilege.kind)) continue
            if (owned.has(key)) continue
            const why = BEYOND_ROWS[privilege.privilege_type] ?? 'row-level security does not narrow it'
            failures.push(
                `app_user holds ${privilege.privilege_type} (${privilege.scope}-level) on ${key}: ${why}. Grant ` +
                    `app_user no more than SELECT, INSERT, UPDATE and DELETE (never GRANT ALL)`,
            )
            continue
        }
        held.add(`${key} ${privilege.privilege_type}`)
        if (declares(exemption, privilege.privilege_type) || owned.has(key)) continue
        failures.push(
            `app_user holds ${privilege.privilege_type} (${privilege.scope}-level) on the exempt relation ${key}, ` +
                `which SECURITY.md promises is SELECT-only unless RLS_EXEMPT declares the write`,
        )
    }

    // A declared write is the one thing an exempt relation may hold beyond SELECT, so it is proved here
    // rather than trusted: held (a declaration app_user no longer needs is a stale hole), and scoped to the
    // tenant by row-level security.
    for (const [key, exemption] of Object.entries(RLS_EXEMPT)) {
        const relation = rows.find((row) => name(row) === key)
        if (relation === undefined) continue // reported above as a stale exemption
        for (const write of exemption.writes ?? []) {
            if (!Object.hasOwn(WRITE_COMMANDS, write)) {
                failures.push(`RLS_EXEMPT declares ${write} on ${key}; only INSERT, UPDATE and DELETE can be declared`)
                continue
            }
            if (!held.has(`${key} ${write}`)) {
                failures.push(
                    `RLS_EXEMPT declares ${write} on ${key}, which app_user does not hold — stale declaration`,
                )
                continue
            }
            failures.push(...provenWrite(key, relation, write, policiesOf.get(key) ?? [], judge))
        }
    }

    failures.push(...judge.stale())
    const definers = await exposedDefiners(db, definerExceptions)
    failures.push(...definers.failures)
    expect(failures.join('\n')).toBe('')
    return { erasersToProve: definers.erasersToProve }
}

/**
 * The functions and procedures that run as another role (SECURITY DEFINER, or an invoker one whose settings carry
 * `SET role` or `session_authorization`) that `app_user` can reach, judged: SSSB's own pass (and must be there), an
 * app's named exception passes, a generated eraser passes pending its proof, and anything else fails. Every schema but
 * `information_schema` and the `pg_` ones is read, as relations are. Any other SECURITY INVOKER function is not read:
 * it runs as `app_user`, whose grants and policies hold it.
 *
 * `app_user` reaches one in two ways. It may EXECUTE it: through PUBLIC (the default for a new function), directly, or
 * through a role it is a member of, read from the ACL with `pg_has_role(..., 'MEMBER')` as relations are, so a
 * membership granted WITH INHERIT FALSE, which `SET ROLE` still opens, counts. Or Postgres calls it on `app_user`'s
 * behalf without checking EXECUTE: an aggregate's support functions are checked against the AGGREGATE's owner, so a
 * revoked definer step function under an aggregate anyone may call still runs as its owner (shown on pglite: a
 * tenant's `SELECT` of the aggregate read every tenant's rows). An operator family's support functions, and the
 * functions of its member operators, which an exclusion constraint calls (each shown on pglite), and type, range and
 * operator estimator support and a function's planner support, are read the same way. A cast, a column default, a
 * CHECK constraint, a policy, an index expression, a view and an operator named in a query check the caller's EXECUTE
 * (each refused on pglite once revoked). A trigger fires whoever may EXECUTE its function, and so does an event
 * trigger (each shown on pglite, the event trigger by `app_user`'s `CREATE TEMP TABLE`): a definer one passes once its
 * EXECUTE is revoked, its body fixed by the migration that attached it.
 *
 * What the catalog cannot show is a function whose BODY switches role (`SET LOCAL ROLE`, `set_config('role', ...)`).
 * Under `withTenant` any statement can do that, since Postgres checks a switch against the session user, the
 * privileged connection (shown on pglite: `RESET ROLE` after `SET LOCAL ROLE app_user` gave the session's role back), so
 * such a body is the app's own code choosing to leave `app_user`, as a route's statement could, and not something this
 * check reads.
 */
async function exposedDefiners(
    db: Kysely<DB>,
    exceptions: RlsDefinerExceptions,
): Promise<{ failures: string[]; erasersToProve: string[] }> {
    const { rows } = await sql<DefinerRow>`
        WITH called_unchecked(oid, route) AS (
            SELECT f.oid, 'the support of the aggregate ' || a.aggfnoid::regprocedure::text
            FROM pg_catalog.pg_aggregate a
            CROSS JOIN LATERAL unnest(ARRAY[a.aggtransfn, a.aggfinalfn, a.aggcombinefn, a.aggserialfn,
                                            a.aggdeserialfn, a.aggmtransfn, a.aggminvtransfn, a.aggmfinalfn]::oid[]) AS f(oid)
            UNION ALL
            SELECT f.oid, 'the support of the type ' || t.oid::regtype::text
            FROM pg_catalog.pg_type t
            CROSS JOIN LATERAL unnest(ARRAY[t.typinput, t.typoutput, t.typreceive, t.typsend, t.typmodin,
                                            t.typmodout, t.typanalyze, t.typsubscript]::oid[]) AS f(oid)
            UNION ALL
            SELECT f.oid, 'the support of the range type ' || r.rngtypid::regtype::text
            FROM pg_catalog.pg_range r
            CROSS JOIN LATERAL unnest(ARRAY[r.rngcanonical, r.rngsubdiff]::oid[]) AS f(oid)
            UNION ALL
            SELECT f.oid, 'the estimator of the operator ' || o.oid::regoperator::text
            FROM pg_catalog.pg_operator o
            CROSS JOIN LATERAL unnest(ARRAY[o.oprrest, o.oprjoin]::oid[]) AS f(oid)
            UNION ALL
            SELECT s.prosupport::oid, 'the planner support of ' || s.oid::regprocedure::text
            FROM pg_catalog.pg_proc s
            UNION ALL
            SELECT ap.amproc::oid, 'the support of the operator family ' || f.opfname::text
            FROM pg_catalog.pg_amproc ap
            JOIN pg_catalog.pg_opfamily f ON f.oid = ap.amprocfamily
            UNION ALL
            SELECT o.oprcode::oid, 'the operator ' || o.oid::regoperator::text || ' of the operator family ' || f.opfname::text
            FROM pg_catalog.pg_amop am
            JOIN pg_catalog.pg_operator o ON o.oid = am.amopopr
            JOIN pg_catalog.pg_opfamily f ON f.oid = am.amopfamily
        ),
        definers AS (
            SELECT p.oid, n.nspname, p.proname, p.prokind, p.prosecdef AS definer,
                   EXISTS (SELECT FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) e
                           WHERE e.privilege_type = 'EXECUTE'
                             AND (e.grantee = 0 OR pg_catalog.pg_has_role('app_user', e.grantee, 'MEMBER')))
                     OR pg_catalog.pg_has_role('app_user', p.proowner, 'MEMBER')
                     OR pg_catalog.has_function_privilege('app_user', p.oid, 'EXECUTE')                 AS executable,
                   (SELECT min(c.route) FROM called_unchecked c WHERE c.oid = p.oid)                    AS called_by
            FROM pg_catalog.pg_proc p
            JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
            -- A function's own SET role (or session_authorization) switches to that role as it runs, whatever
            -- SECURITY says: Postgres checks the switch against the SESSION user, the privileged connection under
            -- withTenant, so it is allowed. Such a function is as much a door as a definer one.
            WHERE (p.prosecdef
                   OR EXISTS (SELECT FROM unnest(p.proconfig) AS setting(value)
                              WHERE starts_with(lower(setting.value), 'role=')
                                 OR starts_with(lower(setting.value), 'session_authorization=')))
              AND n.nspname <> 'information_schema' AND NOT starts_with(n.nspname, 'pg_')
        )
        SELECT pg_catalog.quote_ident(d.nspname) || '.' || pg_catalog.quote_ident(d.proname)
                   || '(' || pg_catalog.oidvectortypes(p.proargtypes) || ')'                           AS signature,
               d.nspname                                                                                AS schema_name,
               d.proname                                                                                AS function_name,
               pg_catalog.oidvectortypes(p.proargtypes)                                                 AS arguments,
               d.prokind::text                                                                          AS kind,
               d.executable                                                                             AS executable,
               d.called_by                                                                              AS called_by,
               d.definer                                                                                AS definer
        FROM definers d
        JOIN pg_catalog.pg_proc p ON p.oid = d.oid
        WHERE d.executable OR d.called_by IS NOT NULL
        ORDER BY 1
    `.execute(db)

    const failures: string[] = []
    const erasersToProve: string[] = []
    const used = new Set<string>()
    const seen = new Set(rows.filter((row) => row.executable).map((row) => row.signature))
    for (const required of Object.keys(FRAMEWORK_DEFINERS)) {
        if (!seen.has(required)) {
            failures.push(
                `the definer query did not find \`${required}\`, which app_user executes; it is not seeing functions`,
            )
        }
    }
    for (const row of rows) {
        if (Object.hasOwn(FRAMEWORK_DEFINERS, row.signature) && row.called_by === null) continue
        // An app's named exception comes first, so an eraser it proves its own way (or cannot prove with
        // `provePersonEraser`) still has a way through.
        if (Object.hasOwn(exceptions, row.signature)) {
            used.add(row.signature)
            continue
        }
        if (
            row.called_by === null &&
            row.schema_name === 'public' &&
            row.kind === 'f' &&
            row.definer &&
            GENERATED_ERASER.test(row.function_name) &&
            row.arguments === ERASER_ARGUMENTS
        ) {
            erasersToProve.push(row.function_name)
            continue
        }
        const what = row.kind === 'p' ? 'procedure' : 'function'
        const kind = row.definer
            ? `SECURITY DEFINER ${what}`
            : `${what} whose settings switch its role (SET role or session_authorization)`
        const owner = row.definer ? 'its owner' : 'that role'
        const passed = ` so it runs as ${owner}, past row-level security and the grants app_user holds.`
        const instead = row.definer ? 'make it SECURITY INVOKER' : 'drop that setting'
        if (row.called_by !== null) {
            failures.push(
                `${row.signature} is a ${kind} that Postgres calls as ${row.called_by} without ` +
                    `checking the caller's EXECUTE,${passed} Revoking its EXECUTE does not close that: ` +
                    `${instead}, or ${DEFINER_EXCEPTIONS_HOME}, with its reason, and prove it in appRlsProofs`,
            )
            continue
        }
        failures.push(
            `${row.signature} is a ${kind} app_user may execute (EXECUTE goes to PUBLIC unless ` +
                `revoked),${passed} REVOKE EXECUTE ON ${what.toUpperCase()} ${row.signature} FROM PUBLIC (and from ` +
                `app_user, and any role it belongs to; a trigger still fires), ${instead}, or ` +
                `${DEFINER_EXCEPTIONS_HOME}, with its reason, and prove it in appRlsProofs`,
        )
    }
    for (const signature of Object.keys(exceptions)) {
        if (used.has(signature)) continue
        failures.push(
            `rlsDefinerExceptions names ${signature}, which excuses nothing here: no function of that signature that ` +
                "runs as another role is one app_user can reach, or it is SSSB's own, which SSSB's proofs prove — stale exception",
        )
    }
    return { failures, erasersToProve }
}

/**
 * The key under which `provePersonEraser` records, on the proof context, each eraser it proved; `Symbol.for` so that a
 * spread of the context, or a second copy of this module, records into the same set.
 */
const PROVED_ERASERS: unique symbol = Symbol.for('@sssb/kit/db/rls-coverage:proved-person-erasers')

/** A proof context that records the person erasers proved through it. */
export type RecordingProofContext<T extends object> = T & { readonly [PROVED_ERASERS]: Set<string> }

/** `context`, with a fresh record of the person erasers proved through it. */
export function recordingProvedErasers<T extends object>(context: T): RecordingProofContext<T> {
    return { ...context, [PROVED_ERASERS]: new Set<string>() }
}

/** Records that `name`, a generated person eraser, was proved through `context`. A context that records nothing is left as it is. */
export function noteProvedEraser(context: object, name: string): void {
    ;(context as { [PROVED_ERASERS]?: Set<string> })[PROVED_ERASERS]?.add(name)
}

/** The erasers coverage let through that no `provePersonEraser` proved through `context`, as failure lines. */
export function unprovedErasers(context: RecordingProofContext<object>, erasersToProve: readonly string[]): string[] {
    return erasersToProve
        .filter((name) => !context[PROVED_ERASERS].has(name))
        .map(
            (name) =>
                `public.${name}(${ERASER_ARGUMENTS}) is a SECURITY DEFINER function app_user may execute, named as ` +
                '`createPersonEraser` names one, and no `provePersonEraser` (`@sssb/kit/db/person-eraser-proofs`) ' +
                'proved it in appRlsProofs: prove it there with the spec its migration wrote, handing it the context ' +
                'appRlsProofs was given (or a spread of it: a context built field by field records nothing), name it ' +
                `in rlsDefinerExceptions with its reason and your own proof, or revoke its EXECUTE`,
        )
}

function declares(exemption: Exemption, privilege: string): boolean {
    return (exemption.writes as readonly string[] | undefined)?.includes(privilege) ?? false
}

/**
 * Why a declared write on an exempt relation is NOT confined to the request's tenant, as failure lines; none
 * when it is. The relation must have row-level security ENABLED (an exempt relation is not held to FORCE: its
 * owner is the privileged path that seeds rows with no tenant context, and `withTenant` writes as `app_user`), an
 * owner whose privileges `app_user` does not hold (they skip every policy that is not forced), and some
 * PERMISSIVE policy must admit the command, or the grant reaches nothing. Every permissive policy that
 * applies to the command (its own, or ALL) is then read the way the tenant tables' policies are, but only in
 * the expressions that command evaluates: an INSERT its WITH CHECK, an UPDATE both, a DELETE its USING, an
 * absent WITH CHECK falling back to USING. An absent expression the command evaluates admits every row. A
 * SELECT policy is the exemption itself and is not read; RESTRICTIVE policies only narrow.
 */
function provenWrite(
    key: string,
    relation: RelationRow,
    write: ExemptWrite,
    policies: PolicyRow[],
    judge: PredicateJudge,
): string[] {
    if (!relation.enabled) {
        return [`RLS_EXEMPT declares ${write} on ${key}, which has no ROW LEVEL SECURITY to confine it to a tenant`]
    }
    // Without FORCE the owner skips every policy, and so does any role with the owner's privileges: a member of the
    // owning role. A tenant table's FORCE holds such a role; an exempt one's ENABLE does not.
    if (relation.app_user_owns && !relation.forced) {
        return [
            `RLS_EXEMPT declares ${write} on ${key}, whose owner's privileges app_user holds, so no policy applies to it`,
        ]
    }
    const command = WRITE_COMMANDS[write]
    const applying = policies.filter(
        (policy) => policy.permissive && (policy.command === command || policy.command === '*'),
    )
    if (applying.length === 0) {
        return [
            `RLS_EXEMPT declares ${write} on ${key}, but no permissive policy admits ${write}: the grant reaches nothing`,
        ]
    }
    const failures: string[] = []
    for (const policy of applying) {
        const check = policy.check_src ?? policy.using_src
        const evaluated =
            write === 'INSERT' ? [check] : write === 'UPDATE' ? [policy.using_src, check] : [policy.using_src]
        const blind = judge(relation, policy, evaluated)
        if (blind.length > 0) {
            failures.push(
                `${key} declares ${write}, and its permissive policy \`${policy.policy_name}\` admits ${write} ` +
                    `without holding rows to the tenant predicate (\`${TENANT_PREDICATE}\`, alone or ANDed with ` +
                    `more), so the write is not confined to a tenant: ${blind.join(' / ')}`,
            )
        }
    }
    return failures
}

/** Judges a policy's expressions: {@link predicateJudge}. */
interface PredicateJudge {
    (relation: RelationRow, policy: PolicyRow, expressions: readonly (string | null)[]): string[]
    /** One failure line for each exception no policy needed: it names nothing, or a policy that isolates already. */
    stale(): string[]
}

/**
 * Judges each expression a policy's command evaluates, returning the ones that do not isolate, rendered (an absent
 * one admits every row). An expression isolates when it holds rows to the tenant predicate ({@link isolatesTenant}),
 * or, for a policy the app names in `rlsPolicyExceptions`, when it reads the tenant setting at all. An exception
 * counts as used only where it excused something, so one that never does is reported by `stale()`.
 */
function predicateJudge(exceptions: RlsPolicyExceptions): PredicateJudge {
    const used = new Set<string>()
    const judge = (relation: RelationRow, policy: PolicyRow, expressions: readonly (string | null)[]): string[] => {
        const key = `${relation.schema_name}.${relation.table_name}`
        const excepted =
            !FRAMEWORK_RELATIONS.has(key) &&
            Object.hasOwn(exceptions, key) &&
            Object.hasOwn(exceptions[key]!, policy.policy_name)
        const blind: string[] = []
        for (const expression of expressions) {
            if (expression === null) {
                blind.push('(no expression: every row)')
            } else if (!relation.tenant_uuid || !isolatesTenant(expression)) {
                if (excepted && expression.includes(TENANT_SETTING)) used.add(`${key} ${policy.policy_name}`)
                else blind.push(expression)
            }
        }
        return blind
    }
    judge.stale = () =>
        Object.entries(exceptions).flatMap(([key, policies]) =>
            Object.keys(policies)
                .filter((policy) => !used.has(`${key} ${policy}`))
                .map(
                    (policy) =>
                        `rlsPolicyExceptions names the policy \`${policy}\` on ${key}, which excuses nothing here: ` +
                        'no such permissive policy on a relation app_user reaches, it holds rows to the tenant ' +
                        "predicate already, or the relation is SSSB's own, whose policies no app excuses — stale exception",
                ),
        )
    return judge
}

/**
 * Whether a policy expression, as `pg_get_expr` renders it, holds every row it admits to the request's tenant: it is
 * the tenant predicate, or an AND (at any depth of ANDs) of which the predicate is one conjunct. An OR, a NOT, a
 * comparison of the predicate with something, or the predicate inside a subquery or a function, is not.
 */
export function isolatesTenant(expression: string): boolean {
    if (RENDERED_TENANT_PREDICATES.has(expression)) return true
    const parts = conjuncts(expression)
    return parts.length > 1 && parts.some(isolatesTenant)
}

/**
 * The top-level conjuncts of `((a) AND (b) AND (c))`, as `pg_get_expr` renders an AND (every operand parenthesised,
 * the whole wrapped once): `['(a)', '(b)', '(c)']`. Anything that is not one parenthesised AND gives a single part.
 * Quoted literals and identifiers are skipped whole, so an `AND` or a parenthesis inside one is not read.
 */
function conjuncts(expression: string): string[] {
    if (!expression.startsWith('(') || !expression.endsWith(')')) return [expression]
    const inner = expression.slice(1, -1)
    const parts: string[] = []
    let depth = 0
    let start = 0
    for (let at = 0; at < inner.length; at += 1) {
        const char = inner[at]!
        if (char === "'" || char === '"') {
            // A backslash escapes only inside an E'' literal; elsewhere a doubled quote is the escape.
            const backslashes = char === "'" && /(^|[^A-Za-z0-9_])[Ee]$/.test(inner.slice(0, at))
            at += 1
            while (at < inner.length) {
                if (backslashes && inner[at] === '\\') at += 2
                else if (inner[at] === char && inner[at + 1] === char) at += 2
                else if (inner[at] === char) break
                else at += 1
            }
            continue
        }
        if (char === '(') depth += 1
        else if (char === ')') {
            depth -= 1
            // The outer parentheses close before the end: `(a) OR (b)` is not one wrapped expression.
            if (depth < 0) return [expression]
        } else if (depth === 0 && inner.startsWith(' AND ', at)) {
            parts.push(inner.slice(start, at))
            start = at + ' AND '.length
            at = start - 1
        }
    }
    if (depth !== 0) return [expression]
    parts.push(inner.slice(start))
    return parts
}

/** Where an app names its policy exceptions, as every message says it. */
const POLICY_EXCEPTIONS_HOME =
    'export `rlsPolicyExceptions` (`RlsPolicyExceptions` from `@sssb/kit/db/rls-proofs`) from ' +
    '`src/app-config/db/rls-proofs.ts`'

/**
 * The policy exceptions an app's `@sssb/app-config/db/rls-proofs` module names: its `rlsPolicyExceptions`, checked, or
 * none when it exports none. Read with `in` on the module namespace, because the seam need not declare it (as
 * `appRolesOf` reads `appRoles`). Each entry is a schema-qualified relation, then a policy name, then a reason.
 */
export function policyExceptionsOf(seam: object): RlsPolicyExceptions {
    if (!('rlsPolicyExceptions' in seam)) return {}
    const raw = seam.rlsPolicyExceptions
    const isRecord = (value: unknown): value is Record<string, unknown> =>
        typeof value === 'object' && value !== null && !Array.isArray(value)
    if (!isRecord(raw)) throw new Error(`rlsPolicyExceptions must be an object (${POLICY_EXCEPTIONS_HOME})`)
    const checked: Record<string, Record<string, string>> = {}
    for (const [relation, policies] of Object.entries(raw)) {
        if (!/^[^.\s]+\.[^.\s]+$/.test(relation)) {
            throw new Error(
                `rlsPolicyExceptions: ${JSON.stringify(relation)} is not a schema-qualified relation ("public.notes")`,
            )
        }
        if (!isRecord(policies) || Object.keys(policies).length === 0) {
            throw new Error(`rlsPolicyExceptions: ${relation} must map each policy it excepts to the reason`)
        }
        checked[relation] = {}
        for (const [policy, reason] of Object.entries(policies)) {
            if (typeof reason !== 'string' || reason.trim() === '') {
                throw new Error(`rlsPolicyExceptions: the policy ${policy} on ${relation} needs its reason`)
            }
            checked[relation][policy] = reason
        }
    }
    return checked
}

/** Where an app names its definer exceptions, as every message says it. */
const DEFINER_EXCEPTIONS_HOME =
    'name it in `rlsDefinerExceptions` (`RlsDefinerExceptions` from `@sssb/kit/db/rls-proofs`), exported from ' +
    '`src/app-config/db/rls-proofs.ts`'

/**
 * Whether `signature` is shaped `schema.name(argument types)`: a dot before the first parenthesis, which is not the first
 * character, and a closing one last. Each name may be quoted (`"Odd Name"`), as the failure line prints it, so the
 * check is no stricter than that; a key that names nothing fails later as stale.
 */
function isDefinerSignature(signature: string): boolean {
    const open = signature.indexOf('(')
    return open > 0 && signature.endsWith(')') && signature.slice(0, open).includes('.')
}

/**
 * The definer exceptions an app's `@sssb/app-config/db/rls-proofs` module names: its `rlsDefinerExceptions`, checked,
 * or none when it exports none (read as `policyExceptionsOf` reads its sibling). Each entry is a function's signature,
 * `public.audit_digest(uuid, integer)`, then the reason.
 */
export function definerExceptionsOf(seam: object): RlsDefinerExceptions {
    if (!('rlsDefinerExceptions' in seam)) return {}
    const raw = seam.rlsDefinerExceptions
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        throw new Error(`rlsDefinerExceptions must be an object (${DEFINER_EXCEPTIONS_HOME})`)
    }
    const checked: Record<string, string> = {}
    for (const [signature, reason] of Object.entries(raw)) {
        if (!isDefinerSignature(signature)) {
            throw new Error(
                `rlsDefinerExceptions: ${JSON.stringify(signature)} is not a schema-qualified function with its ` +
                    'argument types ("public.audit_digest(uuid, integer)")',
            )
        }
        if (typeof reason !== 'string' || reason.trim() === '') {
            throw new Error(`rlsDefinerExceptions: ${signature} needs its reason`)
        }
        checked[signature] = reason
    }
    return checked
}
