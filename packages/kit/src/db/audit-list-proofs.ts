import { randomUUID } from 'node:crypto'
import { encodeKeysetCursor } from '../core/keyset'
import {
    auditActorActsIn,
    listAuditActorIds,
    listAuditEvents,
    type AuditEventFilter,
    type AuditEventRow,
} from './audit-list'
import type { AbilityActor } from '../core/abilities'
import type { DbPort } from '../ports/db'
import { auditListScope, type AuditListScope } from './audit-list-scope'
import { parseDbKeysetCursor } from './keyset'
import type { RlsProofSuite } from './rls-proofs'

/**
 * The framework's AUDIT-LIST proofs (safeinsights/sssb#473, migration 0029), a section of the framework's half of the
 * isolation proofs: `frameworkRlsProofs` (./rls-proofs.ts) runs it, so it runs wherever that does, on pglite and on
 * real Postgres through both drivers, and as a non-superuser owner.
 *
 * `listAuditEvents` is the list a team's admins page through with a cursor from the browser, so its proofs attack it as
 * the keyset proofs attack the pager: two orgs in one tenant and one in the other, a cursor minted in another org and
 * one crafted to name another tenant's row, and a batch of rows sharing one microsecond-precise instant. They also pin
 * what the list adds: each filter held on every page of a walk, a search's lists joined by OR, a filter that resolved
 * to nothing admitting nothing, a person's own copy of their data never listed, whatever the filter asks, and a failed
 * sign-in listed only when the filter asks for them (`failedSignIns`).
 */
export const auditListProofs: RlsProofSuite = async (context) => {
    const { db, dbPort, expect, alphaTenantId, demoTenantId } = context
    const stamp = `${Date.now()}-${randomUUID().slice(0, 8)}`
    const org = async (tenantId: string, name: string) => {
        const [row] = await db
            .insertInto('organizations')
            .values({ tenant_id: tenantId, slug: `audit-list-${name}-${stamp}`, name: `Audit List ${name}` })
            .returning('id')
            .execute()
        return row!.id
    }
    const alphaOrg = await org(alphaTenantId, 'a')
    const alphaOtherOrg = await org(alphaTenantId, 'b')
    const demoOrg = await org(demoTenantId, 'd')

    // A batch of seven rows sharing ONE microsecond-precise instant (what one transaction writes), then later rows: the
    // shapes that break a pager ordering on the instant alone, or minting its cursor from a millisecond Date.
    const batchAt = '2021-05-06T07:08:09.123456Z'
    const laterAt = '2021-05-06T07:08:10.654321Z'
    const latestAt = '2021-05-06T07:08:11.000001Z'
    const erased = `erased:${randomUUID()}`
    const row = (orgId: string, tenantId: string, at: string, actor: string, action: string, subject: string) => ({
        tenant_id: tenantId,
        org_id: orgId,
        at,
        actor_user_id: actor,
        action,
        subject_type: action.startsWith('job.') ? 'Job' : 'Membership',
        subject_id: subject,
    })
    await db
        .insertInto('audit_events')
        .values([
            ...Array.from({ length: 7 }, (_, index) =>
                row(alphaOrg, alphaTenantId, batchAt, 'person-a', 'membership.invited', `member-${index}`),
            ),
            // Submitted with a personal API token: the row says how its actor came.
            {
                ...row(alphaOrg, alphaTenantId, laterAt, 'person-b', 'job.submitted', 'job-1'),
                credential_kind: 'api-token',
                credential_id: `token-${stamp}`,
            },
            row(alphaOrg, alphaTenantId, laterAt, 'person-b', 'job.submitted', 'job-2'),
            // A refused personal API token: recorded in the org, listed only when the filter asks for failed sign-ins.
            {
                ...row(alphaOrg, alphaTenantId, laterAt, 'person-b', 'sign-in.failed', `token-${stamp}`),
                subject_type: 'PersonalToken',
                credential_kind: 'api-token',
                credential_id: `token-${stamp}`,
            },
            row(alphaOrg, alphaTenantId, latestAt, erased, 'membership.invited', 'member-erased'),
            row(alphaOrg, alphaTenantId, latestAt, 'system:scheduler', 'schedule.fired', 'schedule-1'),
            // A person's own copy of their data: recorded in the org, never listed.
            row(alphaOrg, alphaTenantId, latestAt, 'person-c', 'personal-data.export-downloaded', 'request-1'),
            ...Array.from({ length: 3 }, (_, index) =>
                row(alphaOtherOrg, alphaTenantId, latestAt, 'person-x', 'job.submitted', `other-${index}`),
            ),
            ...Array.from({ length: 4 }, (_, index) =>
                row(demoOrg, demoTenantId, latestAt, 'person-d', 'job.submitted', `demo-${index}`),
            ),
        ])
        .execute()

    /** A scope as the list's authorization mints one: the proofs judge the query, not who may run it. */
    const reader = (tenantId: string, orgId: string) => {
        const actor: AbilityActor = {
            kind: 'person',
            credential: { kind: 'session', id: null },
            userId: 'proof-admin',
            role: 'admin',
            restricted: false,
            activeOrgId: orgId,
            manageAll: false,
        }
        return auditListScope({ tenantId, orgId, orgSlug: `audit-list-${stamp}`, actor })
    }
    const alpha = reader(alphaTenantId, alphaOrg)
    const alphaOther = reader(alphaTenantId, alphaOtherOrg)

    /** One page, through the real query and a cursor parsed the way a route parses one. */
    const readPage = (scope: AuditListScope, filter: AuditEventFilter, cursor: string | null, limit: number) => {
        const parsed = parseDbKeysetCursor(cursor)
        expect(parsed.kind === 'invalid').toBe(false)
        return listAuditEvents(dbPort, scope, filter, { after: parsed.position ?? null, limit })
    }
    /** Every page, as a "load more" button walks them. */
    const walk = async (scope: AuditListScope, filter: AuditEventFilter, limit: number) => {
        const seen: AuditEventRow[] = []
        let cursor: string | null = null
        for (let guard = 0; guard < 50; guard++) {
            const page = await readPage(scope, filter, cursor, limit)
            seen.push(...page.rows)
            if (page.nextCursor === null) return seen
            cursor = page.nextCursor
        }
        throw new Error('audit list proof: the walk did not terminate')
    }
    const subjects = (rows: AuditEventRow[]) =>
        rows
            .map((r) => r.subjectId)
            .sort()
            .join(',')

    // (a) the whole trail, at a page size that cuts through the batch: every listed row once, newest first, only the
    // org's own, never the person's copy of their data, and no failed sign-in the filter did not ask for.
    const all = await walk(alpha, {}, 2)
    expect(all.length).toBe(11)
    expect(new Set(all.map((r) => r.id)).size).toBe(11)
    expect(all.every((r) => r.orgId === alphaOrg)).toBe(true)
    expect(all.some((r) => r.action === 'personal-data.export-downloaded')).toBe(false)
    expect(all.some((r) => r.action === 'sign-in.failed')).toBe(false)
    expect(all.map((r) => r.at).join() === [...all.map((r) => r.at)].sort().reverse().join()).toBe(true)
    // The instant keeps its microseconds, as Postgres renders it, on every driver.
    expect(all.filter((r) => r.at === '2021-05-06T07:08:09.123456Z').length).toBe(7)
    // Each row carries how its actor came (`credential_kind`), and null where its writer recorded none.
    expect(all.find((r) => r.subjectId === 'job-1')?.credentialKind).toBe('api-token')
    expect(all.filter((r) => r.subjectId !== 'job-1').every((r) => r.credentialKind === null)).toBe(true)

    // (b) each filter holds on every page of a walk.
    const byActor = await walk(alpha, { actorIds: ['person-a'] }, 3)
    expect(byActor.length).toBe(7)
    expect(byActor.every((r) => r.actorUserId === 'person-a')).toBe(true)
    const byVerb = await walk(alpha, { verbs: ['job.submitted'] }, 1)
    expect(subjects(byVerb)).toBe('job-1,job-2')
    // `from` is inclusive and `to` exclusive: a window from the later instant to the latest holds the later rows alone.
    expect(subjects(await walk(alpha, { from: laterAt, to: latestAt }, 2))).toBe('job-1,job-2')
    expect((await walk(alpha, { to: batchAt }, 5)).length).toBe(0)
    expect((await walk(alpha, { from: latestAt }, 5)).length).toBe(2)
    // Failed sign-ins: listed only with `failedSignIns`, on every page and beside every other filter; never otherwise,
    // not even when a verb or a search names them.
    const withFailed = await walk(alpha, { failedSignIns: true }, 2)
    expect(withFailed.length).toBe(12)
    expect(
        withFailed
            .filter((r) => r.action === 'sign-in.failed')
            .map((r) => r.subjectId)
            .join(),
    ).toBe(`token-${stamp}`)
    expect(subjects(await walk(alpha, { failedSignIns: true, verbs: ['sign-in.failed'] }, 1))).toBe(`token-${stamp}`)
    expect((await walk(alpha, { verbs: ['sign-in.failed'] }, 1)).length).toBe(0)
    expect(subjects(await walk(alpha, { failedSignIns: true, actorIds: ['person-b'] }, 1))).toBe(
        `job-1,job-2,token-${stamp}`,
    )
    expect((await walk(alpha, { search: { verbs: ['sign-in.failed'] } }, 1)).length).toBe(0)
    expect(subjects(await walk(alpha, { failedSignIns: true, search: { verbs: ['sign-in.failed'] } }, 1))).toBe(
        `token-${stamp}`,
    )
    // ...and never another org's: the filter widens the verbs, not the scope.
    expect((await walk(alphaOther, { failedSignIns: true }, 5)).every((r) => r.orgId === alphaOtherOrg)).toBe(true)
    // Asking for the person's copy by name still lists nothing.
    expect((await walk(alpha, { verbs: ['personal-data.export-downloaded'] }, 5)).length).toBe(0)
    expect((await walk(alpha, { actorIds: ['person-c'] }, 5)).length).toBe(0)

    // (c) a search's lists are joined by OR, a subject matches on its type AND its id, and a filter or a search that
    // resolved to nothing admits nothing (it never reads as "no filter").
    expect(subjects(await walk(alpha, { search: { verbs: ['schedule.fired'], actorIds: ['person-b'] } }, 2))).toBe(
        'job-1,job-2,schedule-1',
    )
    expect(subjects(await walk(alpha, { search: { subjects: [{ type: 'Membership', id: 'member-3' }] } }, 2))).toBe(
        'member-3',
    )
    expect((await walk(alpha, { search: { subjects: [{ type: 'Job', id: 'member-3' }] } }, 2)).length).toBe(0)
    expect((await walk(alpha, { search: {} }, 2)).length).toBe(0)
    expect((await walk(alpha, { verbs: [] }, 2)).length).toBe(0)
    expect((await walk(alpha, { actorIds: [] }, 2)).length).toBe(0)
    // A search combines with the filters around it by AND.
    expect(
        subjects(await walk(alpha, { verbs: ['job.submitted'], search: { actorIds: ['person-b', 'person-a'] } }, 2)),
    ).toBe('job-1,job-2')
    // A search's OR stays inside the org and the exclusion: it is one parenthesised conjunct, so a search naming
    // another org's actor, another tenant's, or the person's own copy (by actor, verb or subject) finds nothing here,
    // on every page, the cursor's conjunct included (a page of one row puts it after the OR group).
    for (const search of [
        { actorIds: ['person-x'] },
        { actorIds: ['person-d'] },
        { actorIds: ['person-c'] },
        { verbs: ['personal-data.export-downloaded'] },
        { subjects: [{ type: 'Membership', id: 'request-1' }] },
        { subjects: [{ type: 'Job', id: 'other-0' }] },
    ]) {
        expect((await walk(alpha, { search }, 1)).length).toBe(0)
    }
    expect(subjects(await walk(alpha, { search: { verbs: ['job.submitted'], actorIds: ['person-x'] } }, 1))).toBe(
        'job-1,job-2',
    )

    // (d) THE ATTACKS. A cursor minted while walking another org of the same tenant, replayed against this one, and a
    // cursor crafted to name another tenant's row with an instant past everything: each reads this org's rows only.
    const otherFirst = await readPage(alphaOther, {}, null, 1)
    expect(otherFirst.nextCursor !== null).toBe(true)
    const smuggled = await readPage(alpha, {}, otherFirst.nextCursor, 50)
    // Not vacuous: the batch and the later rows all sort below the smuggled position.
    expect(smuggled.rows.length >= 9).toBe(true)
    expect(smuggled.rows.every((r) => r.orgId === alphaOrg)).toBe(true)
    const [demoRow] = await db.selectFrom('audit_events').select('id').where('org_id', '=', demoOrg).limit(1).execute()
    const crafted = encodeKeysetCursor({ at: '2999-01-01T00:00:00.000000Z', id: demoRow!.id })
    const craftedPage = await readPage(alpha, {}, crafted, 50)
    expect(craftedPage.rows.length).toBe(11)
    expect(craftedPage.rows.every((r) => r.orgId === alphaOrg)).toBe(true)
    // A scope naming another tenant's org reads nothing: the tenant is RLS's, whatever the org says.
    const crossed = reader(alphaTenantId, demoOrg)
    expect((await readPage(crossed, {}, null, 50)).rows.length).toBe(0)
    expect((await listAuditActorIds(dbPort, crossed)).length).toBe(0)
    const crossedBack = reader(demoTenantId, alphaOrg)
    expect((await readPage(crossedBack, {}, null, 50)).rows.length).toBe(0)
    expect((await listAuditActorIds(dbPort, crossedBack)).length).toBe(0)
    // ...and without RLS at all: a port whose transactions run on the privileged connection, which skips row-level
    // security as a superuser pool role would. Each query names the scope's tenant itself, so a scope crossing tenants
    // still reads nothing, while the control (the scope's own tenant) reads its rows.
    const unpoliced: DbPort = { ...dbPort, withTenant: (_tenantId, fn) => db.transaction().execute(fn) }
    /** Whether each of the three queries finds anything in `scope` through that port: a page, actors, `actor` acting. */
    const unpolicedSees = async (scope: AuditListScope, actor: string) => [
        (await listAuditEvents(unpoliced, scope, {}, { after: null, limit: 50 })).rows.length > 0,
        (await listAuditActorIds(unpoliced, scope)).length > 0,
        await auditActorActsIn(unpoliced, scope, actor),
    ]
    expect((await unpolicedSees(alpha, 'person-a')).join()).toBe('true,true,true')
    // Another tenant's org, its own actor asked about: what the org conjunct alone would find.
    expect((await unpolicedSees(crossed, 'person-d')).join()).toBe('false,false,false')
    expect((await unpolicedSees(crossedBack, 'person-a')).join()).toBe('false,false,false')

    // (e) the actor candidates: the org's people and SSSB's writers, most recently active first (the id breaking a
    // tie), never another `:` id (the erased person's pseudonym), never someone whose only rows are their own copy,
    // never another org's.
    expect((await listAuditActorIds(dbPort, alpha)).join()).toBe('system:scheduler,person-b,person-a')
    expect((await listAuditActorIds(dbPort, alpha, 1)).join()).toBe('system:scheduler')
    expect((await listAuditActorIds(dbPort, alphaOther)).join()).toBe('person-x')

    // (f) whether one actor acted in the org, as the actor filter asks on every page: only in the scope's own org, never
    // for a `:` id but a writer's, never for someone whose only rows are their own copy, never across the tenant.
    expect(await auditActorActsIn(dbPort, alpha, 'person-a')).toBe(true)
    expect(await auditActorActsIn(dbPort, alpha, 'person-x')).toBe(false)
    expect(await auditActorActsIn(dbPort, alpha, 'person-c')).toBe(false)
    expect(await auditActorActsIn(dbPort, alpha, erased)).toBe(false)
    expect(await auditActorActsIn(dbPort, alpha, 'system:scheduler')).toBe(true)
    expect(await auditActorActsIn(dbPort, alphaOther, 'system:scheduler')).toBe(false)
    expect(await auditActorActsIn(dbPort, crossed, 'person-d')).toBe(false)
}
