import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { AuditDetail } from './audit'
import { jsonb } from './jsonb'
import { openRunningErasure, proveEraserDefinition, proveEraserRefusals } from './person-eraser-proofs'
import {
    erasePersonRows,
    getPersonalDataRequest,
    listDuePersonalDataRequests,
    openPersonalDataRequest,
    transitionPersonalDataRequest,
} from './personal-data'
import type { RlsProofContext, RlsProofSuite } from './rls-proofs'
import { runWithTenant } from './with-tenant'

/**
 * The framework's PERSONAL-DATA proofs (safeinsights/sssb#101, migration 0023), a section of the framework's half of
 * the isolation proofs: `frameworkRlsProofs` (./rls-proofs.ts) runs it last, so it runs wherever that does, on pglite
 * and on real Postgres through both drivers, and as a non-superuser owner. In a module of its own for its size.
 *
 * Two parts: the `personal_data_requests` table (isolation, its grants, its CHECKs, the open index and the helpers of
 * ./personal-data.ts over it), and `sssb_erase_person`: its definition, its refusals, that it is confined to the
 * tenant set (the SAME person is seeded in both tenants), each per-table effect, that it is idempotent, and that
 * `app_user` still may not UPDATE or DELETE the append-only tables it writes.
 */
export const personalDataProofs: RlsProofSuite = async (context) => {
    await proveRequestTable(context)
    await proveErasePerson(context)
}

/** `'x'` inside `depth` nested arrays, as JSON text. */
const nested = (depth: number) => JSON.stringify(Array.from({ length: depth }).reduce<unknown>((inner) => [inner], 'x'))

/** What the call threw, as text; `''` when it did not throw. */
async function thrown(work: () => Promise<unknown>): Promise<string> {
    try {
        await work()
        return ''
    } catch (error) {
        return String(error instanceof Error ? error.message : error)
    }
}

async function proveRequestTable({ db, appDb, dbPort, expect, alphaTenantId, demoTenantId }: RlsProofContext) {
    const subject = `proof-requester-${randomUUID().slice(0, 8)}`
    const [alphaRow] = await db
        .insertInto('personal_data_requests')
        .values({
            tenant_id: alphaTenantId,
            kind: 'erase',
            subject_user_id: subject,
            subject_emails: ['a@example.test'],
            requested_by: subject,
        })
        .returning('id')
        .execute()
    // The SAME person, open, in the other tenant: the open index is per tenant.
    await db
        .insertInto('personal_data_requests')
        .values({ tenant_id: demoTenantId, kind: 'erase', subject_user_id: subject, requested_by: subject })
        .execute()

    // read isolation, both directions, via UNFILTERED selects under RLS
    const alphaRows = await runWithTenant(appDb, alphaTenantId, (trx) =>
        trx.selectFrom('personal_data_requests').selectAll().execute(),
    )
    expect(alphaRows.filter((r) => r.tenant_id !== alphaTenantId).length).toBe(0)
    expect(alphaRows.some((r) => r.id === alphaRow!.id)).toBe(true)
    // text[] round-trips as an array on every transport
    expect(JSON.stringify(alphaRows.find((r) => r.id === alphaRow!.id)?.subject_emails)).toBe('["a@example.test"]')
    const demoRows = await runWithTenant(appDb, demoTenantId, (trx) =>
        trx.selectFrom('personal_data_requests').selectAll().execute(),
    )
    expect(demoRows.filter((r) => r.tenant_id !== demoTenantId).length).toBe(0)
    expect(demoRows.length >= 1).toBe(true)

    // fail-closed: role set, no tenant context -> zero rows
    const noContext = await appDb.transaction().execute(async (trx) => {
        await sql`SET LOCAL ROLE app_user`.execute(trx)
        return trx.selectFrom('personal_data_requests').selectAll().execute()
    })
    expect(noContext.length).toBe(0)

    // write isolation: an INSERT carrying the other tenant's id is rejected by WITH CHECK
    const smuggled = await thrown(() =>
        runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .insertInto('personal_data_requests')
                .values({ tenant_id: demoTenantId, kind: 'export', subject_user_id: 'x', requested_by: 'x' })
                .execute(),
        ),
    )
    expect(/row-level security/.test(smuggled)).toBe(true)

    // no DELETE grant: a request is the record that an erasure happened
    const deleted = await thrown(() =>
        appDb.transaction().execute(async (trx) => {
            await sql`SET LOCAL ROLE app_user`.execute(trx)
            await sql`SELECT set_config('app.current_tenant', ${alphaTenantId}, true)`.execute(trx)
            await sql`DELETE FROM personal_data_requests`.execute(trx)
        }),
    )
    expect(/permission denied/.test(deleted)).toBe(true)

    // the CHECKs: a kind, a state, codes that cannot carry free text, and an account outcome that is one of four (0025)
    for (const [label, values] of [
        ['kind', { kind: 'forget' }],
        ['state', { state: 'gone' }],
        ['pause_reason', { pause_reason: 'Handing over: ask Alex at alex@example.test' }],
        ['last_error', { last_error: 'x'.repeat(65) }],
        ['attempts', { attempts: -1 }],
        ['account_outcome', { account_outcome: 'deleted for alex@example.test' }],
    ] as const) {
        const refused = await thrown(() =>
            runWithTenant(appDb, alphaTenantId, (trx) =>
                trx
                    .insertInto('personal_data_requests')
                    .values({ tenant_id: alphaTenantId, kind: 'export', requested_by: 'x', ...values })
                    .execute(),
            ),
        )
        expect(`${label} check: ${/check constraint/.test(refused)}`).toBe(`${label} check: true`)
    }
    // ...and each account outcome an erasure's first pass may leave is admitted, `unknown` included (0025)
    for (const outcome of ['deleted', 'kept', 'absent', 'unknown']) {
        const admitted = await thrown(() =>
            runWithTenant(appDb, alphaTenantId, (trx) =>
                trx
                    .insertInto('personal_data_requests')
                    .values({ tenant_id: alphaTenantId, kind: 'export', requested_by: 'x', account_outcome: outcome })
                    .execute(),
            ),
        )
        expect(`account_outcome ${outcome}: ${admitted}`).toBe(`account_outcome ${outcome}: `)
    }

    // the open index: a second OPEN erase for the same person in the same tenant is refused...
    const duplicate = await thrown(() =>
        runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .insertInto('personal_data_requests')
                .values({ tenant_id: alphaTenantId, kind: 'erase', subject_user_id: subject, requested_by: 'x' })
                .execute(),
        ),
    )
    expect(/personal_data_requests_open_idx/.test(duplicate)).toBe(true)

    // ...and the helpers converge on it instead.
    const converged = await openPersonalDataRequest(dbPort, alphaTenantId, {
        kind: 'erase',
        subjectUserId: subject,
        subjectEmails: ['b@example.test'],
        requestedBy: 'operator-1',
    })
    expect(converged.created).toBe(false)
    expect(converged.request.id).toBe(alphaRow!.id)
    expect(JSON.stringify(converged.request.subjectEmails)).toBe('["a@example.test"]')

    // An export for the same person is a different kind: it opens, and a second open converges on it.
    const exportOpened = await openPersonalDataRequest(dbPort, alphaTenantId, {
        kind: 'export',
        subjectUserId: subject,
        subjectEmails: ['A@Example.Test', 'b@example.test'],
        requestedBy: subject,
        state: 'running',
        nextRunAt: new Date('2020-01-01T00:00:00.000Z'),
        // An export never erases: even holding a pseudonym, it keeps who asked when done.
        pseudonym: `erased:${randomUUID()}`,
    })
    expect(exportOpened.created).toBe(true)
    expect(JSON.stringify(exportOpened.request.subjectEmails)).toBe('["A@Example.Test","b@example.test"]')
    const exportAgain = await openPersonalDataRequest(dbPort, alphaTenantId, {
        kind: 'export',
        subjectUserId: subject,
        subjectEmails: [],
        requestedBy: 'operator-2',
    })
    expect(exportAgain.created).toBe(false)
    expect(exportAgain.request.id).toBe(exportOpened.request.id)

    // the due list: the running export is due, and only in its own tenant
    const due = await listDuePersonalDataRequests(dbPort, alphaTenantId, { states: ['running'] })
    expect(due.some((r) => r.id === exportOpened.request.id)).toBe(true)
    const dueElsewhere = await listDuePersonalDataRequests(dbPort, demoTenantId, { states: ['running'] })
    expect(dueElsewhere.some((r) => r.id === exportOpened.request.id)).toBe(false)

    // a guarded move: from the wrong state it moves nothing; from the right one it moves, once
    const wrong = await transitionPersonalDataRequest(dbPort, alphaTenantId, alphaRow!.id, {
        from: 'held',
        to: 'paused',
    })
    expect(wrong).toBe(null)
    const held = await transitionPersonalDataRequest(dbPort, alphaTenantId, alphaRow!.id, {
        from: ['requested'],
        to: 'held',
        fields: { holdUntil: new Date('2030-01-01T00:00:00.000Z') },
    })
    expect(held?.state).toBe('held')
    expect(held?.holdUntil).toBe('2030-01-01T00:00:00.000Z')
    // step 3's progress (0025): app_user writes it and clears it on a move, a text[] that round-trips on every transport
    const progressed = await transitionPersonalDataRequest(dbPort, alphaTenantId, alphaRow!.id, {
        from: 'held',
        to: 'held',
        fields: { step3Done: ['depot a@example.test', 'steward a@example.test'] },
    })
    expect(JSON.stringify(progressed?.step3Done)).toBe('["depot a@example.test","steward a@example.test"]')
    const unprogressed = await transitionPersonalDataRequest(dbPort, alphaTenantId, alphaRow!.id, {
        from: 'held',
        to: 'held',
        fields: { step3Done: null },
    })
    expect(unprogressed?.step3Done).toBe(null)
    const again = await transitionPersonalDataRequest(dbPort, alphaTenantId, alphaRow!.id, {
        from: 'requested',
        to: 'held',
    })
    expect(again).toBe(null)
    // nor can a move reach another tenant's row
    const crossed = await transitionPersonalDataRequest(dbPort, demoTenantId, alphaRow!.id, {
        from: 'held',
        to: 'paused',
    })
    expect(crossed).toBe(null)
    expect((await getPersonalDataRequest(dbPort, demoTenantId, alphaRow!.id)) === null).toBe(true)

    // into `done`: the person is nulled, the instant is set, and the open index no longer holds them
    const donePseudonym = `erased:${randomUUID()}`
    const done = await transitionPersonalDataRequest(dbPort, alphaTenantId, alphaRow!.id, {
        from: 'held',
        to: 'done',
        fields: { pseudonym: donePseudonym, unlinked: `erased:${randomUUID()}` },
    })
    expect(done?.subjectUserId).toBe(null)
    expect(done?.subjectEmails).toBe(null)
    expect(done?.completedAt !== null).toBe(true)
    // ...and nothing on it names the person: the unlinked token is gone, and their own request names the pseudonym
    expect(done?.unlinked).toBe(null)
    expect(done?.requestedBy).toBe(donePseudonym)
    expect(done?.pseudonym).toBe(donePseudonym)
    // two requests can never share a replacement, nor one request use one twice
    const shared = await thrown(() =>
        runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .insertInto('personal_data_requests')
                .values({ tenant_id: alphaTenantId, kind: 'erase', requested_by: 'x', pseudonym: donePseudonym })
                .execute(),
        ),
    )
    expect(/personal_data_requests_pseudonym_idx/.test(shared)).toBe(true)
    const twin = `erased:${randomUUID()}`
    const same = await thrown(() =>
        runWithTenant(appDb, alphaTenantId, (trx) =>
            trx
                .insertInto('personal_data_requests')
                .values({ tenant_id: alphaTenantId, kind: 'erase', requested_by: 'x', pseudonym: twin, unlinked: twin })
                .execute(),
        ),
    )
    expect(/personal_data_requests_replacements_check/.test(same)).toBe(true)
    const reopened = await openPersonalDataRequest(dbPort, alphaTenantId, {
        kind: 'erase',
        subjectUserId: subject,
        subjectEmails: [],
        requestedBy: subject,
    })
    expect(reopened.created).toBe(true)

    // An export keeps its subject while done (only they may download the copy) and once expired (an erasure of the
    // person must still find copies that may remain), and forgets them only where its final cleanup says so; any
    // finished request loses its unlinked token.
    const exportDone = await transitionPersonalDataRequest(dbPort, alphaTenantId, exportOpened.request.id, {
        from: 'running',
        to: 'done',
    })
    expect(exportDone?.subjectUserId).toBe(subject)
    expect(exportDone?.requestedBy).toBe(subject)
    const exportExpired = await transitionPersonalDataRequest(dbPort, alphaTenantId, exportOpened.request.id, {
        from: 'done',
        to: 'expired',
    })
    expect(exportExpired?.subjectUserId).toBe(subject)
    expect(exportExpired?.completedAt).toBe(exportDone?.completedAt)
    const exportForgotten = await transitionPersonalDataRequest(dbPort, alphaTenantId, exportOpened.request.id, {
        from: 'expired',
        to: 'expired',
        forgetSubject: true,
    })
    expect(JSON.stringify([exportForgotten?.subjectUserId, exportForgotten?.subjectEmails])).toBe('[null,null]')
    expect(exportForgotten?.completedAt).toBe(exportDone?.completedAt)
    const cancelled = await transitionPersonalDataRequest(dbPort, alphaTenantId, reopened.request.id, {
        from: 'requested',
        to: 'cancelled',
        fields: { pseudonym: `erased:${randomUUID()}`, unlinked: `erased:${randomUUID()}` },
    })
    expect(cancelled?.unlinked).toBe(null)
    expect(cancelled?.subjectUserId).toBe(subject)
}

async function proveErasePerson(context: RlsProofContext) {
    const { db, appDb, dbPort, expect, alphaTenantId, demoTenantId, alphaOrgId, demoOrgId } = context
    await proveEraserDefinition(context, 'sssb_erase_person')

    const tag = randomUUID().slice(0, 8)
    // The person: one id, two addresses, seeded in BOTH tenants. Another person beside them in each.
    const person = {
        id: `proof-erasee-${tag}`,
        email: `Erasee.${tag}@Example.Test`,
        second: `erasee2.${tag}@example.test`,
    }
    const other = { id: `proof-keeper-${tag}`, email: `keeper.${tag}@example.test` }
    /** The hash a sign-in's row holds of its session (16 hex digits), fresh each run: 0041 holds one row per session. */
    const sessionHash = randomBytes(8).toString('hex')

    /** Every framework row that names the person (and some that name the other), in one tenant. */
    const seed = async (tenantId: string, orgId: string) => {
        const notif = (recipient: string, payload: unknown) => ({
            tenant_id: tenantId,
            org_id: orgId,
            recipient_user_id: recipient,
            kind: 'org.invited',
            payload: jsonb(payload),
        })
        const [own] = await db
            .insertInto('notifications')
            .values(notif(person.id, { org: 'x' }))
            .returning('id')
            .execute()
        const [naming] = await db
            .insertInto('notifications')
            .values(
                notif(other.id, {
                    invitedEmail: person.email.toLowerCase(),
                    nested: { by: person.id, list: [person.second.toUpperCase(), 7] },
                    text: `hello ${person.email}`,
                }),
            )
            .returning('id')
            .execute()
        const [plain] = await db
            .insertInto('notifications')
            .values(notif(other.id, { invitedEmail: other.email, by: other.id }))
            .returning('id')
            .execute()
        const pref = (userId: string) => ({
            tenant_id: tenantId,
            org_id: orgId,
            user_id: userId,
            kind: 'org.invited',
            channel: 'email',
            enabled: false,
        })
        const [ownPref] = await db.insertInto('notification_prefs').values(pref(person.id)).returning('id').execute()
        await db.insertInto('notification_prefs').values(pref(other.id)).execute()
        const [agreement] = await db
            .insertInto('agreements')
            .values({ tenant_id: tenantId, kind: 'tos', title: 'ToS', body_md: 'Be kind.', gating: 'advisory' })
            .returning('id')
            .execute()
        const accept = (userId: string, metadata: unknown) => ({
            tenant_id: tenantId,
            agreement_id: agreement!.id,
            agreement_version: 1,
            user_id: userId,
            metadata: jsonb(metadata),
        })
        const [acceptance] = await db
            .insertInto('agreement_acceptances')
            .values(accept(person.id, { ua: 'proof', email: person.email }))
            .returning('id')
            .execute()
        // Another person's acceptance whose capture context names them.
        const [witnessed] = await db
            .insertInto('agreement_acceptances')
            .values(accept(other.id, { witness: person.id }))
            .returning('id')
            .execute()
        const audit = (actor: string, subjectId: string | null, detail: AuditDetail | null) => ({
            tenant_id: tenantId,
            org_id: orgId,
            actor_user_id: actor,
            action: 'membership.invited',
            subject_type: 'Membership',
            subject_id: subjectId,
            detail: detail === null ? null : jsonb(detail),
        })
        const [byThem] = await db
            .insertInto('audit_events')
            .values(audit(person.id, 'm-1', null))
            .returning('id')
            .execute()
        const [aboutThem] = await db
            .insertInto('audit_events')
            .values(audit(other.id, person.id, null))
            .returning('id')
            .execute()
        const [byAddress] = await db
            .insertInto('audit_events')
            .values(audit(other.id, person.email.toUpperCase(), null))
            .returning('id')
            .execute()
        const [inDetail] = await db
            .insertInto('audit_events')
            .values(
                audit(other.id, 'm-2', {
                    reason: 'invited',
                    invitee: { email: person.email.toUpperCase(), id: person.id },
                    list: ['x', person.id, 3, true, null],
                    [person.id]: 'a key is never touched',
                    note: `contains ${person.id} inside`,
                }),
            )
            .returning('id')
            .execute()
        // An actor recorded by address.
        const [actorByAddress] = await db
            .insertInto('audit_events')
            .values(audit(person.second, 'm-4', null))
            .returning('id')
            .execute()
        // Another person's event whose detail holds the person's id only INSIDE a longer string: untouched.
        const [nearMiss] = await db
            .insertInto('audit_events')
            .values(audit(other.id, 'm-3', { note: `${person.id}-suffix`, who: other.id }))
            .returning('id')
            .execute()
        const [job] = await db
            .insertInto('jobs')
            .values({
                tenant_id: tenantId,
                org_id: orgId,
                kind: 'digest-email',
                payload: jsonb({ n: 1, to: person.second }),
                requested_by: person.id,
            })
            .returning('id')
            .execute()
        const [schedule] = await db
            .insertInto('job_schedules')
            .values({
                tenant_id: tenantId,
                org_id: orgId,
                kind: 'digest-email',
                spec: jsonb({ type: 'weekly', utcDay: 1, atUtcHour: 13, atUtcMinute: 0 }),
                next_run_at: new Date('2026-08-03T13:00:00.000Z'),
                created_by: person.id,
            })
            .returning('id')
            .execute()
        const [endpoint] = await db
            .insertInto('webhook_endpoints')
            .values({
                tenant_id: tenantId,
                org_id: orgId,
                url: 'https://hooks.example.test/x',
                secret: 'proof-secret',
                event_kinds: jsonb(['job.status_changed']),
                created_by: person.id,
            })
            .returning('id')
            .execute()
        const [delivery] = await db
            .insertInto('webhook_deliveries')
            .values({
                tenant_id: tenantId,
                endpoint_id: endpoint!.id,
                event_kind: 'job.status_changed',
                payload: jsonb({ by: person.id }),
                next_attempt_at: new Date('2026-08-03T13:00:00.000Z'),
            })
            .returning('id')
            .execute()
        const mail = (from: string, to = 'support@example.test') => ({
            tenant_id: tenantId,
            org_id: orgId,
            from_email: from,
            to_email: to,
            subject: 'About my data',
            body_text: 'Words of theirs',
            body_html: '<p>Words of theirs</p>',
            error: 'refused by the handler',
        })
        const [sent] = await db.insertInto('inbound_emails').values(mail(person.email)).returning('id').execute()
        const [sentSecond] = await db
            .insertInto('inbound_emails')
            .values(mail(person.second.toUpperCase()))
            .returning('id')
            .execute()
        await db.insertInto('inbound_emails').values(mail(other.email)).execute()
        // Mail someone else sent TO them: their address unlinked, the sender's words kept.
        const [toThem] = await db
            .insertInto('inbound_emails')
            .values(mail(other.email, person.email.toUpperCase()))
            .returning('id')
            .execute()
        // Their earlier requests: a cancelled export that still names them, and a done one they asked for themselves.
        const [cancelledExport] = await db
            .insertInto('personal_data_requests')
            .values({
                tenant_id: tenantId,
                kind: 'export',
                state: 'cancelled',
                subject_user_id: person.id,
                subject_emails: [person.email],
                requested_by: 'proof-operator',
            })
            .returning('id')
            .execute()
        const [doneExport] = await db
            .insertInto('personal_data_requests')
            .values({ tenant_id: tenantId, kind: 'export', state: 'done', requested_by: person.id })
            .returning('id')
            .execute()
        // An erase of theirs that ran and was then cancelled: it still holds its replacements.
        const [cancelledErase] = await db
            .insertInto('personal_data_requests')
            .values({
                tenant_id: tenantId,
                kind: 'erase',
                state: 'cancelled',
                subject_user_id: person.id,
                subject_emails: [person.second],
                pseudonym: `erased:${randomUUID()}`,
                unlinked: `erased:${randomUUID()}`,
                requested_by: 'proof-operator',
            })
            .returning('id')
            .execute()
        // Documents nested past the walk's bound, at every place the eraser walks one, none naming the person: the
        // walk must never visit them. Someone else's rows, which only the filter may admit (each statement's WHERE),
        // and rows of the person's matched by another column, whose document the SET must leave alone.
        const deep = () => JSON.parse(nested(40)) as unknown
        await db.insertInto('notifications').values(notif(other.id, deep())).execute()
        await db.insertInto('agreement_acceptances').values(accept(other.id, deep())).execute()
        const [deepMetadata] = await db
            .insertInto('agreement_acceptances')
            .values(accept(person.id, deep()))
            .returning('id')
            .execute()
        await db
            .insertInto('audit_events')
            .values(audit(other.id, 'm-6', { deep: deep() as AuditDetail }))
            .execute()
        const [deepDetail] = await db
            .insertInto('audit_events')
            .values(audit(person.id, 'm-5', { deep: deep() as AuditDetail }))
            .returning('id')
            .execute()
        const deepJob = (requestedBy: string | null) => ({
            tenant_id: tenantId,
            org_id: orgId,
            kind: 'digest-email',
            payload: jsonb(deep()),
            requested_by: requestedBy,
        })
        await db.insertInto('jobs').values(deepJob(null)).execute()
        const [deepPayload] = await db.insertInto('jobs').values(deepJob(person.id)).returning('id').execute()
        await db
            .insertInto('webhook_deliveries')
            .values({
                tenant_id: tenantId,
                endpoint_id: endpoint!.id,
                event_kind: 'job.status_changed',
                payload: jsonb(deep()),
                next_attempt_at: new Date('2026-08-03T13:00:00.000Z'),
            })
            .execute()
        // Their directory rows (0028), in this team and in another under a binding that is no longer the team's: both
        // deleted. The other person's row beside theirs: kept. An earlier account's row holding their second address,
        // in another case: the address cleared, the row kept.
        const [elsewhereOrg] = await db
            .insertInto('organizations')
            .values({ tenant_id: tenantId, slug: `erasee-elsewhere-${tag}-${tenantId.slice(0, 8)}`, name: 'Left' })
            .returning('id')
            .execute()
        const directoryRow = (userId: string, email: string, org = orgId, binding: string | null = null) => ({
            tenant_id: tenantId,
            org_id: org,
            user_id: userId,
            provider_org_id: binding,
            name: userId === person.id ? 'Erasee' : 'Keeper',
            email,
        })
        const [ownDirectory] = await db
            .insertInto('people_directory')
            .values(directoryRow(person.id, person.email))
            .returning('id')
            .execute()
        const [staleDirectory] = await db
            .insertInto('people_directory')
            .values(directoryRow(person.id, person.second, elsewhereOrg!.id, `org_stale_${tag}`))
            .returning('id')
            .execute()
        const [otherDirectory] = await db
            .insertInto('people_directory')
            .values(directoryRow(other.id, other.email))
            .returning('id')
            .execute()
        const [earlierDirectory] = await db
            .insertInto('people_directory')
            .values(directoryRow(`proof-earlier-${tag}`, person.second.toUpperCase()))
            .returning('id')
            .execute()
        // Their personal API tokens (0039), one live and one revoked, in this team and the one they left: all deleted. The
        // other person's beside them: kept.
        const tokenRow = (userId: string, label: string, org = orgId) => ({
            tenant_id: tenantId,
            org_id: org,
            user_id: userId,
            label,
            token_hash: createHash('sha256').update(`${tag}-${tenantId}-${userId}-${label}`).digest('hex'),
        })
        const [ownToken] = await db
            .insertInto('personal_tokens')
            .values(tokenRow(person.id, 'laptop'))
            .returning('id')
            .execute()
        const [revokedToken] = await db
            .insertInto('personal_tokens')
            .values({
                ...tokenRow(person.id, 'old', elsewhereOrg!.id),
                revoked_at: new Date('2026-08-01T00:00:00.000Z'),
                revoked_reason: 'owner',
            })
            .returning('id')
            .execute()
        const [otherToken] = await db
            .insertInto('personal_tokens')
            .values(tokenRow(other.id, 'laptop'))
            .returning('id')
            .execute()
        // Their command-line login code (0040): deleted. The other person's: kept.
        const codeRow = (userId: string) => ({
            tenant_id: tenantId,
            org_id: orgId,
            user_id: userId,
            code_hash: createHash('sha256').update(`code-${tag}-${tenantId}-${userId}`).digest('hex'),
            code_challenge: 'A'.repeat(43),
            redirect_uri: 'http://127.0.0.1:53682/callback',
            label: 'cli',
            expires_in_days: null,
            expires_at: new Date(Date.now() + 5 * 60 * 1_000),
        })
        // Their sign-ins on the trail (0041): a session's first request in the team, and a refusal of a token of theirs.
        // Both kept, as evidence, under the pseudonym; neither the session's hash nor the token's id names them.
        const [signedIn] = await db
            .insertInto('audit_events')
            .values({
                tenant_id: tenantId,
                org_id: orgId,
                actor_user_id: person.id,
                action: 'sign-in.succeeded',
                subject_type: 'User',
                subject_id: person.id,
                credential_kind: 'session',
                detail: jsonb({ session: sessionHash, startedAt: '2026-08-01T09:00:00.000Z' }),
            })
            .returning('id')
            .execute()
        const [signInRefused] = await db
            .insertInto('audit_events')
            .values({
                tenant_id: tenantId,
                org_id: orgId,
                actor_user_id: person.id,
                action: 'sign-in.failed',
                subject_type: 'PersonalToken',
                subject_id: revokedToken!.id,
                credential_kind: 'api-token',
                credential_id: revokedToken!.id,
                detail: jsonb({ reason: 'revoked' }),
            })
            .returning('id')
            .execute()
        const [ownCode] = await db.insertInto('cli_login_codes').values(codeRow(person.id)).returning('id').execute()
        const [otherCode] = await db.insertInto('cli_login_codes').values(codeRow(other.id)).returning('id').execute()
        // Their device login, approved and not yet collected (0043): deleted. The other person's: kept.
        const deviceRow = (userId: string) => ({
            tenant_id: tenantId,
            device_code_hash: createHash('sha256').update(`device-${tag}-${tenantId}-${userId}`).digest('hex'),
            user_code_hash: createHash('sha256').update(`user-${tag}-${tenantId}-${userId}`).digest('hex'),
            label: 'cli',
            network_key: null,
            interval_seconds: 5,
            created_at: new Date(),
            expires_at: new Date(Date.now() + 10 * 60 * 1_000),
            approved_at: new Date(),
            org_id: orgId,
            user_id: userId,
            token_label: 'cli',
        })
        const [ownDevice] = await db.insertInto('device_logins').values(deviceRow(person.id)).returning('id').execute()
        const [otherDevice] = await db.insertInto('device_logins').values(deviceRow(other.id)).returning('id').execute()
        // Their device page's lookup window, keyed by a hash of their id as the service writes it: deleted with them.
        const lookupBucket = (userId: string) => `lookup:${createHash('sha256').update(userId, 'utf8').digest('hex')}`
        await db
            .insertInto('device_login_rates')
            .values([
                { tenant_id: tenantId, bucket: lookupBucket(person.id), window_start: new Date(), hits: 3 },
                { tenant_id: tenantId, bucket: lookupBucket(other.id), window_start: new Date(), hits: 1 },
            ])
            .execute()
        return {
            ownDevice: ownDevice!.id,
            otherDevice: otherDevice!.id,
            signedIn: signedIn!.id,
            signInRefused: signInRefused!.id,
            ownCode: ownCode!.id,
            otherCode: otherCode!.id,
            ownToken: ownToken!.id,
            revokedToken: revokedToken!.id,
            otherToken: otherToken!.id,
            ownDirectory: ownDirectory!.id,
            staleDirectory: staleDirectory!.id,
            otherDirectory: otherDirectory!.id,
            earlierDirectory: earlierDirectory!.id,
            own: own!.id,
            ownPref: ownPref!.id,
            naming: naming!.id,
            plain: plain!.id,
            acceptance: acceptance!.id,
            witnessed: witnessed!.id,
            actorByAddress: actorByAddress!.id,
            delivery: delivery!.id,
            toThem: toThem!.id,
            cancelledExport: cancelledExport!.id,
            doneExport: doneExport!.id,
            cancelledErase: cancelledErase!.id,
            deepDetail: deepDetail!.id,
            deepMetadata: deepMetadata!.id,
            deepPayload: deepPayload!.id,
            byThem: byThem!.id,
            aboutThem: aboutThem!.id,
            byAddress: byAddress!.id,
            inDetail: inDetail!.id,
            nearMiss: nearMiss!.id,
            job: job!.id,
            schedule: schedule!.id,
            endpoint: endpoint!.id,
            sent: sent!.id,
            sentSecond: sentSecond!.id,
        }
    }

    const alpha = await seed(alphaTenantId, alphaOrgId)
    await seed(demoTenantId, demoOrgId)

    /** Every row the eraser could touch in a tenant, as the privileged user reads it, by table and id. */
    const TABLES = [
        'notifications',
        'notification_prefs',
        'people_directory',
        'personal_tokens',
        'cli_login_codes',
        'device_logins',
        'agreement_acceptances',
        'audit_events',
        'jobs',
        'job_schedules',
        'webhook_endpoints',
        'inbound_emails',
        'job_status_changes',
        'webhook_deliveries',
        'personal_data_requests',
    ] as const
    const snapshot = async (tenantId: string) => {
        const rows = new Map<string, string>()
        for (const table of TABLES) {
            const found = await sql<Record<string, unknown>>`
                SELECT * FROM ${sql.table(table)} WHERE tenant_id = ${tenantId} ORDER BY id
            `.execute(db)
            for (const row of found.rows) rows.set(`${table}:${String(row['id'])}`, JSON.stringify(row))
        }
        return rows
    }
    const pseudonym = `erased:${randomUUID()}`
    const unlinked = `erased:${randomUUID()}`
    // The first address in another case than it was stored in: addresses match ignoring case.
    const input = { userId: person.id, emails: [person.email.toLowerCase(), person.second], pseudonym, unlinked }
    // The request the eraser runs for, which the person asked for themselves.
    const running = await openRunningErasure(
        db,
        alphaTenantId,
        { ...input, emails: [person.email, person.second] },
        person.id,
    )
    // The notices of THIS erasure's hold, sent to the people `notifyDuringHold` names: deleted, since the request's id
    // in each would join the unlinked token that replaces the address to the request's pseudonym (safeinsights/sssb#101,
    // A-1). A notice of another request is someone else's row naming them, and only has the address replaced: an
    // earlier, cancelled erasure of the person's, and another person's. The same request id in the other tenant is
    // not this request.
    const heldNotice = async (tenantId: string, orgId: string, requestId: string, email: string) => {
        const [row] = await db
            .insertInto('notifications')
            .values({
                tenant_id: tenantId,
                org_id: orgId,
                recipient_user_id: other.id,
                kind: 'personal-data.erasure-held',
                payload: jsonb({ requestId, email, holdUntil: '2026-12-08' }),
            })
            .returning('id')
            .execute()
        return row!.id
    }
    const heldThis = await heldNotice(alphaTenantId, alphaOrgId, running, person.email.toLowerCase())
    const heldEarlier = await heldNotice(alphaTenantId, alphaOrgId, alpha.cancelledErase, person.second)
    await heldNotice(alphaTenantId, alphaOrgId, randomUUID(), other.email)
    await heldNotice(demoTenantId, demoOrgId, running, person.email.toLowerCase())

    const alphaBefore = await snapshot(alphaTenantId)
    const demoBefore = await snapshot(demoTenantId)

    // Not while the request is anything but running or settling: held, the erasure waits.
    await db.updateTable('personal_data_requests').set({ state: 'held' }).where('id', '=', running).execute()
    const whileHeld = await thrown(() => erasePersonRows(dbPort, alphaTenantId, input))
    expect(/no running erase request/.test(whileHeld)).toBe(true)
    await db.updateTable('personal_data_requests').set({ state: 'running' }).where('id', '=', running).execute()
    // Nor from another tenant, where the same person has no running request.
    const elsewhere = await thrown(() => erasePersonRows(dbPort, demoTenantId, input))
    expect(/no running erase request/.test(elsewhere)).toBe(true)

    await proveEraserRefusals(context, 'sssb_erase_person', alphaTenantId, input)
    const afterRefusals = await snapshot(alphaTenantId)
    expect(JSON.stringify([...afterRefusals])).toBe(JSON.stringify([...alphaBefore]))

    // ---- the erasure, as app_user, through the helper the request service calls ----
    const counts = await erasePersonRows(dbPort, alphaTenantId, input)
    expect(JSON.stringify(counts)).toBe(
        JSON.stringify({
            notifications: 2,
            notification_prefs: 1,
            people_directory: 3,
            personal_tokens: 2,
            cli_login_codes: 1,
            device_logins: 1,
            agreement_acceptances: 3,
            audit_events: 8,
            jobs: 2,
            job_schedules: 1,
            webhook_endpoints: 1,
            webhook_deliveries: 1,
            inbound_emails: 3,
            notifications_redacted: 2,
            personal_data_requests: 4,
        }),
    )

    const one = async <T>(query: Promise<T | undefined>): Promise<T> => {
        const row = await query
        expect(row !== undefined).toBe(true)
        return row!
    }
    // their own rows: gone
    const ownLeft = await db.selectFrom('notifications').select('id').where('id', '=', alpha.own).execute()
    expect(ownLeft.length).toBe(0)
    const prefsLeft = await db.selectFrom('notification_prefs').select('id').where('id', '=', alpha.ownPref).execute()
    expect(prefsLeft.length).toBe(0)
    const directoryLeft = await db
        .selectFrom('people_directory')
        .select('id')
        .where('id', 'in', [alpha.ownDirectory, alpha.staleDirectory])
        .execute()
    expect(`their directory rows deleted: ${directoryLeft.length === 0}`).toBe('their directory rows deleted: true')
    const earlierAccount = await one(
        db.selectFrom('people_directory').selectAll().where('id', '=', alpha.earlierDirectory).executeTakeFirst(),
    )
    expect(`${earlierAccount.name} ${String(earlierAccount.email)}`).toBe('Keeper null')
    const tokensLeft = await db
        .selectFrom('personal_tokens')
        .select('id')
        .where('id', 'in', [alpha.ownToken, alpha.revokedToken])
        .execute()
    expect(`their tokens deleted: ${tokensLeft.length === 0}`).toBe('their tokens deleted: true')
    const devicesLeft = await db
        .selectFrom('device_logins')
        .select('user_id')
        .where('id', 'in', [alpha.ownDevice, alpha.otherDevice])
        .execute()
    expect(JSON.stringify(devicesLeft.map((r) => r.user_id))).toBe(JSON.stringify([other.id]))
    const lookupsLeft = await db
        .selectFrom('device_login_rates')
        .select('bucket')
        .where('tenant_id', '=', alphaTenantId)
        .where(
            'bucket',
            'in',
            [person.id, other.id].map((id) => `lookup:${createHash('sha256').update(id, 'utf8').digest('hex')}`),
        )
        .execute()
    expect(JSON.stringify(lookupsLeft.map((r) => r.bucket))).toBe(
        JSON.stringify([`lookup:${createHash('sha256').update(other.id, 'utf8').digest('hex')}`]),
    )
    const codesLeft = await db
        .selectFrom('cli_login_codes')
        .select('user_id')
        .where('id', 'in', [alpha.ownCode, alpha.otherCode])
        .execute()
    expect(JSON.stringify(codesLeft.map((r) => r.user_id))).toBe(JSON.stringify([other.id]))
    const otherToken = await db
        .selectFrom('personal_tokens')
        .select('user_id')
        .where('id', '=', alpha.otherToken)
        .execute()
    expect(otherToken[0]?.user_id).toBe(other.id)
    const otherKept = await db
        .selectFrom('people_directory')
        .select('user_id')
        .where('id', '=', alpha.otherDirectory)
        .execute()
    expect(otherKept[0]?.user_id).toBe(other.id)
    // evidence: kept, under the pseudonym
    const acceptance = await one(
        db.selectFrom('agreement_acceptances').selectAll().where('id', '=', alpha.acceptance).executeTakeFirst(),
    )
    expect(acceptance.user_id).toBe(pseudonym)
    expect(JSON.stringify(acceptance.metadata)).toBe(JSON.stringify({ ua: 'proof', email: pseudonym }))
    const witnessed = await one(
        db.selectFrom('agreement_acceptances').selectAll().where('id', '=', alpha.witnessed).executeTakeFirst(),
    )
    expect(witnessed.user_id).toBe(other.id)
    expect(JSON.stringify(witnessed.metadata)).toBe(JSON.stringify({ witness: pseudonym }))
    const audit = async (id: string) =>
        one(db.selectFrom('audit_events').selectAll().where('id', '=', id).executeTakeFirst())
    expect((await audit(alpha.byThem)).actor_user_id).toBe(pseudonym)
    const aboutThem = await audit(alpha.aboutThem)
    expect(aboutThem.subject_id).toBe(pseudonym)
    expect(aboutThem.actor_user_id).toBe(other.id)
    expect((await audit(alpha.byAddress)).subject_id).toBe(pseudonym)
    expect((await audit(alpha.actorByAddress)).actor_user_id).toBe(pseudonym)
    // their sign-ins: the person replaced by the pseudonym, as actor and (for a session's) as subject; the session's hash,
    // the token's id and the reason kept; nothing of theirs left in either row
    const signedIn = await audit(alpha.signedIn)
    expect(JSON.stringify([signedIn.actor_user_id, signedIn.subject_id, signedIn.credential_kind])).toBe(
        JSON.stringify([pseudonym, pseudonym, 'session']),
    )
    expect(JSON.stringify(signedIn.detail)).toBe(
        JSON.stringify({ session: sessionHash, startedAt: '2026-08-01T09:00:00.000Z' }),
    )
    const signInRefused = await audit(alpha.signInRefused)
    expect(JSON.stringify([signInRefused.actor_user_id, signInRefused.subject_id, signInRefused.credential_id])).toBe(
        JSON.stringify([pseudonym, alpha.revokedToken, alpha.revokedToken]),
    )
    for (const row of [signedIn, signInRefused]) {
        const held = JSON.stringify(row).toLowerCase()
        for (const theirs of [person.id, person.email, person.second]) {
            expect(`${row.action} names them: ${held.includes(theirs.toLowerCase())}`).toBe(
                `${row.action} names them: false`,
            )
        }
    }
    // inside detail: exact string values at any depth, never a key, never a substring, never another type
    expect(JSON.stringify((await audit(alpha.inDetail)).detail)).toBe(
        JSON.stringify({
            list: ['x', pseudonym, 3, true, null],
            note: `contains ${person.id} inside`,
            reason: 'invited',
            invitee: { id: pseudonym, email: pseudonym },
            [person.id]: 'a key is never touched',
        }),
    )
    expect(JSON.stringify((await audit(alpha.nearMiss)).detail)).toBe(
        JSON.stringify({ who: other.id, note: `${person.id}-suffix` }),
    )
    // references: the unlinked token
    const job = await one(db.selectFrom('jobs').selectAll().where('id', '=', alpha.job).executeTakeFirst())
    expect(job.requested_by).toBe(unlinked)
    expect(JSON.stringify(job.payload)).toBe(JSON.stringify({ n: 1, to: unlinked }))
    const delivery = await one(
        db.selectFrom('webhook_deliveries').selectAll().where('id', '=', alpha.delivery).executeTakeFirst(),
    )
    expect(JSON.stringify(delivery.payload)).toBe(JSON.stringify({ by: unlinked }))
    const schedule = await one(
        db.selectFrom('job_schedules').selectAll().where('id', '=', alpha.schedule).executeTakeFirst(),
    )
    expect(schedule.created_by).toBe(unlinked)
    const endpoint = await one(
        db.selectFrom('webhook_endpoints').selectAll().where('id', '=', alpha.endpoint).executeTakeFirst(),
    )
    expect(endpoint.created_by).toBe(unlinked)
    // their mail: address unlinked, words blanked, from either address and in either case
    for (const id of [alpha.sent, alpha.sentSecond]) {
        const mail = await one(db.selectFrom('inbound_emails').selectAll().where('id', '=', id).executeTakeFirst())
        expect(JSON.stringify([mail.from_email, mail.subject, mail.body_text, mail.body_html, mail.error])).toBe(
            JSON.stringify([unlinked, '', '', null, null]),
        )
        expect(mail.to_email).toBe('support@example.test')
    }
    const toThem = await one(
        db.selectFrom('inbound_emails').selectAll().where('id', '=', alpha.toThem).executeTakeFirst(),
    )
    expect(JSON.stringify([toThem.from_email, toThem.to_email, toThem.subject, toThem.body_text])).toBe(
        JSON.stringify([other.email, unlinked, 'About my data', 'Words of theirs']),
    )
    // their requests: the finished one forgets them, the one they asked for names the pseudonym, and the running one
    // keeps its subject until it is done
    const request = (id: string) =>
        one(db.selectFrom('personal_data_requests').selectAll().where('id', '=', id).executeTakeFirst())
    const cancelledExport = await request(alpha.cancelledExport)
    expect(JSON.stringify([cancelledExport.subject_user_id, cancelledExport.subject_emails])).toBe('[null,null]')
    expect((await request(alpha.doneExport)).requested_by).toBe(pseudonym)
    const cancelledErase = await request(alpha.cancelledErase)
    expect(JSON.stringify([cancelledErase.subject_user_id, cancelledErase.unlinked])).toBe('[null,null]')
    expect(cancelledErase.pseudonym === null).toBe(false)
    const deepDetail = await audit(alpha.deepDetail)
    expect(deepDetail.actor_user_id).toBe(pseudonym)
    expect(JSON.stringify(deepDetail.detail)).toBe(JSON.stringify({ deep: JSON.parse(nested(40)) }))
    const deepMetadata = await one(
        db.selectFrom('agreement_acceptances').selectAll().where('id', '=', alpha.deepMetadata).executeTakeFirst(),
    )
    expect(deepMetadata.user_id).toBe(pseudonym)
    expect(JSON.stringify(deepMetadata.metadata)).toBe(nested(40))
    const deepPayload = await one(
        db.selectFrom('jobs').selectAll().where('id', '=', alpha.deepPayload).executeTakeFirst(),
    )
    expect(deepPayload.requested_by).toBe(unlinked)
    expect(JSON.stringify(deepPayload.payload)).toBe(nested(40))
    const runningAfter = await request(running)
    expect(runningAfter.requested_by).toBe(pseudonym)
    expect(runningAfter.subject_user_id).toBe(person.id)
    // other people's notifications: the values naming them unlinked, the rest as it was
    const naming = await one(
        db.selectFrom('notifications').selectAll().where('id', '=', alpha.naming).executeTakeFirst(),
    )
    expect(naming.recipient_user_id).toBe(other.id)
    expect(JSON.stringify(naming.payload)).toBe(
        JSON.stringify({
            text: `hello ${person.email}`,
            nested: { by: unlinked, list: [unlinked, 7] },
            invitedEmail: unlinked,
        }),
    )

    // the notices of this erasure's hold: gone; a notice of an earlier erasure of theirs: the address unlinked
    const heldLeft = await db.selectFrom('notifications').select('id').where('id', '=', heldThis).execute()
    expect(`the hold's own notice deleted: ${heldLeft.length === 0}`).toBe("the hold's own notice deleted: true")
    const earlier = await one(
        db.selectFrom('notifications').selectAll().where('id', '=', heldEarlier).executeTakeFirst(),
    )
    expect(JSON.stringify(earlier.payload)).toBe(
        JSON.stringify({ email: unlinked, holdUntil: '2026-12-08', requestId: alpha.cancelledErase }),
    )

    // Nothing else in the tenant changed: every row not named above is as it was, the other person's above all.
    const changed = new Set([
        `notifications:${heldThis}`,
        `notifications:${heldEarlier}`,
        `notifications:${alpha.own}`,
        `agreement_acceptances:${alpha.witnessed}`,
        `audit_events:${alpha.actorByAddress}`,
        `webhook_deliveries:${alpha.delivery}`,
        `inbound_emails:${alpha.toThem}`,
        `personal_data_requests:${alpha.cancelledExport}`,
        `personal_data_requests:${alpha.doneExport}`,
        `personal_data_requests:${alpha.cancelledErase}`,
        `audit_events:${alpha.deepDetail}`,
        `agreement_acceptances:${alpha.deepMetadata}`,
        `jobs:${alpha.deepPayload}`,
        `personal_data_requests:${running}`,
        `notification_prefs:${alpha.ownPref}`,
        `people_directory:${alpha.ownDirectory}`,
        `people_directory:${alpha.staleDirectory}`,
        `people_directory:${alpha.earlierDirectory}`,
        `personal_tokens:${alpha.ownToken}`,
        `personal_tokens:${alpha.revokedToken}`,
        `cli_login_codes:${alpha.ownCode}`,
        `device_logins:${alpha.ownDevice}`,
        `notifications:${alpha.naming}`,
        `agreement_acceptances:${alpha.acceptance}`,
        `audit_events:${alpha.byThem}`,
        `audit_events:${alpha.signedIn}`,
        `audit_events:${alpha.signInRefused}`,
        `audit_events:${alpha.aboutThem}`,
        `audit_events:${alpha.byAddress}`,
        `audit_events:${alpha.inDetail}`,
        `jobs:${alpha.job}`,
        `job_schedules:${alpha.schedule}`,
        `webhook_endpoints:${alpha.endpoint}`,
        `inbound_emails:${alpha.sent}`,
        `inbound_emails:${alpha.sentSecond}`,
    ])
    const alphaAfter = await snapshot(alphaTenantId)
    for (const [key, json] of alphaBefore) {
        if (changed.has(key)) continue
        expect(`${key} unchanged: ${alphaAfter.get(key) === json}`).toBe(`${key} unchanged: true`)
    }
    expect(alphaAfter.get(`notifications:${alpha.plain}`)).toBe(alphaBefore.get(`notifications:${alpha.plain}`))
    // Nor a person in the other tenant who has the SAME id and addresses: the eraser keeps to the tenant set.
    expect(JSON.stringify([...(await snapshot(demoTenantId))])).toBe(JSON.stringify([...demoBefore]))

    // Idempotent: a second run finds nothing, changes nothing, and says so.
    const second = await erasePersonRows(dbPort, alphaTenantId, input)
    expect(Object.values(second).every((count) => count === 0)).toBe(true)
    expect(JSON.stringify([...(await snapshot(alphaTenantId))])).toBe(JSON.stringify([...alphaAfter]))

    // The walk is bounded: a document nested past 32 levels raises (an erasure that cannot finish says so, where an
    // unbounded walk would exhaust the stack or the statement's time), and one within the bound is walked to the leaf.
    const walk = (doc: string) =>
        sql<{ out: unknown }>`
            SELECT public.sssb_jsonb_replace_strings(${doc}::jsonb, ARRAY['x'], ARRAY[]::text[], 'y') AS out
        `.execute(db)
    const deep = await thrown(() => walk(nested(40)))
    expect(/nested more than 32 levels/.test(deep)).toBe(true)
    const within = await walk(nested(30))
    expect(JSON.stringify(within.rows[0]?.out)).toBe(nested(30).replace('"x"', '"y"'))

    // The append-only tables it writes stay append-only for app_user: the eraser is the one way in.
    for (const statement of [
        sql`UPDATE audit_events SET actor_user_id = 'tampered'`,
        sql`DELETE FROM audit_events`,
        sql`UPDATE agreement_acceptances SET user_id = 'tampered'`,
        sql`DELETE FROM agreement_acceptances`,
        sql`DELETE FROM notifications`,
        sql`DELETE FROM inbound_emails`,
    ]) {
        const refused = await thrown(() =>
            appDb.transaction().execute(async (trx) => {
                await sql`SET LOCAL ROLE app_user`.execute(trx)
                await sql`SELECT set_config('app.current_tenant', ${alphaTenantId}, true)`.execute(trx)
                await statement.execute(trx)
            }),
        )
        expect(/permission denied/.test(refused)).toBe(true)
    }
}
