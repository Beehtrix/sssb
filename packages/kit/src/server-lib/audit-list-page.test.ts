import { createTranslator } from 'next-intl'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { auditVerbGroups } from '@sssb/app-config/audit'
import { loadAppMessages } from '@sssb/app-config/messages'
import { docketAuditDetails, docketSubjectSearch } from '../../test-fixture/domain/audit-hooks'
import type { AuditTranslator } from '../core/audit'
import type { AuditListQuery } from '../core/audit-list'
import enFramework from '../i18n/messages/en.json'
import { mergeMessages, type MessageTree } from '../i18n/messages'
import type { AuthPort, AuthUser, Membership } from '../ports/auth'
import { ForbiddenError } from '../ports/errors'
import type { AuditHooksScopedOptions } from '../testing/audit-hooks'
import { makeTestTmpDir } from '../testing/tmp-dir'
import type { AuditDetailResolvers, AuditListRequest, AuditSubjectSearch } from './audit-list'

// A page of a team's audit trail (safeinsights/sssb#473), end to end on the fixture's seed world: harbor's `depot` and
// `annex`, its admin Ada (`fixture-lead`), staff Bo (`fixture-hand`) and member Cy (`fixture-crew`).

const tmp = makeTestTmpDir('app-audit-list-page-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

const PSEUDONYM = 'erased:00000000-0000-4000-8000-000000000077'

function person(id: string, role: AuthUser['role'], orgSlug = 'depot'): AuthUser {
    return {
        id,
        name: id,
        email: `${id}@example.test`,
        emailVerified: true,
        role,
        locale: 'en',
        tenantSlug: 'harbor',
        orgSlug,
        restricted: false,
    }
}
const ADA = person('fixture-lead', 'admin')
const ADA_IN_ANNEX = person('fixture-lead', 'admin', 'annex')

const MEMBERS: Record<string, Membership[]> = {
    depot: [
        { id: 'fixture-lead', name: 'Ada Keeper', email: 'ada.keeper@example.test', role: 'admin', status: 'active' },
        { id: 'fixture-hand', name: 'Bo Deckhand', email: 'bo.deckhand@example.test', role: 'staff', status: 'active' },
        { id: 'fixture-crew', name: 'Cy Rigger', email: 'cy.rigger@example.test', role: 'member', status: 'active' },
    ],
    annex: [
        { id: 'fixture-lead', name: 'Ada Keeper', email: 'ada.keeper@example.test', role: 'admin', status: 'active' },
    ],
}
/** How many times the member list was asked: the identity provider's call, under the provider's organizations. */
const listings = { count: 0 }
const auth: Pick<AuthPort, 'listMembers'> = {
    listMembers: async (slug) => {
        listings.count += 1
        return MEMBERS[slug] ?? []
    },
}

let t: AuditTranslator
let world: { depot: string; annex: string; docket: string; annexDocket: string }

beforeAll(async () => {
    t = createTranslator({
        locale: 'en',
        messages: mergeMessages(enFramework as MessageTree, await loadAppMessages('en')),
    })
    const { fakeDb } = await import('../adapters/fake/db')
    await fakeDb.ready()
    const raw = fakeDb.getDb()
    const tenant = await raw.selectFrom('tenants').select('id').where('slug', '=', 'harbor').executeTakeFirstOrThrow()
    const orgs = await raw
        .selectFrom('organizations')
        .select(['id', 'slug'])
        .where('tenant_id', '=', tenant.id)
        .execute()
    const depot = orgs.find((o) => o.slug === 'depot')!.id
    const annex = orgs.find((o) => o.slug === 'annex')!.id
    const docket = async (orgId: string, label: string) =>
        (
            await raw
                .insertInto('dockets')
                .values({ tenant_id: tenant.id, org_id: orgId, label, body: '', created_by_user_id: 'fixture-lead' })
                .returning('id')
                .executeTakeFirstOrThrow()
        ).id
    const own = await docket(depot, 'Mooring fees overdue')
    const theirs = await docket(annex, 'Mooring rota for the annex')
    const at = (minute: number) => `2026-12-0${minute < 10 ? 1 : 2}T10:${String(minute % 60).padStart(2, '0')}:00.000Z`
    const row = (
        orgId: string,
        minute: number,
        actor: string,
        action: string,
        subjectType: string,
        subject: string | null,
        detail?: object,
    ) => ({
        tenant_id: tenant.id,
        org_id: orgId,
        at: at(minute),
        actor_user_id: actor,
        action,
        subject_type: subjectType,
        subject_id: subject,
        ...(detail ? { detail: JSON.stringify(detail) as never } : {}),
    })
    await raw
        .insertInto('audit_events')
        .values([
            // Someone who acted and whom no source names (they left, and no directory keeps them): shown unnamed.
            row(depot, 0, 'left-the-team', 'membership.invited', 'Membership', 'member-2', { role: 'guest' }),
            row(depot, 1, 'fixture-lead', 'docket.created', 'Docket', own),
            row(depot, 2, 'fixture-hand', 'docket.flagged', 'Docket', own),
            row(depot, 3, PSEUDONYM, 'membership.invited', 'Membership', 'member-1', { role: 'member' }),
            row(depot, 4, 'system:scheduler', 'schedule.fired', 'JobSchedule', 'schedule-1', {
                jobKind: 'digest-email',
            }),
            row(depot, 5, 'service-key:key-1', 'job.submitted', 'Job', 'job-1', { jobKind: 'digest-email' }),
            // A flagged docket of another team, named on this team's trail (as a two-sided row would): no detail.
            row(depot, 6, 'fixture-hand', 'docket.flagged', 'Docket', theirs),
            // A flagged docket an erasure touched: the hook never sees it.
            row(depot, 7, 'fixture-lead', 'docket.flagged', 'Docket', PSEUDONYM),
            // A person's own copy: never listed.
            row(depot, 8, 'fixture-crew', 'personal-data.export-downloaded', 'PersonalDataRequest', 'request-1'),
            row(annex, 9, 'fixture-lead', 'docket.created', 'Docket', theirs),
        ])
        .execute()
    world = { depot, annex, docket: own, annexDocket: theirs }
})

async function page(
    user: AuthUser,
    query: AuditListQuery = {},
    overrides: Partial<AuditListRequest> = {},
    details: AuditDetailResolvers = docketAuditDetails,
    subjectSearch: AuditSubjectSearch = docketSubjectSearch,
) {
    const { fakeDb } = await import('../adapters/fake/db')
    const { loadAuditPage } = await import('./audit-list')
    return loadAuditPage(
        { db: fakeDb, auth },
        user,
        { query, after: null, limit: 50, timeZone: 'UTC', translator: t, locale: 'en', ...overrides },
        { details, subjectSearch },
    )
}

/** Every page of a walk, `limit` rows at a time, as the screen's "load more" walks it. */
async function walk(user: AuthUser, query: AuditListQuery, limit: number) {
    const { parseDbKeysetCursor } = await import('../db/keyset')
    const seen: Array<{ action: string; detail?: string; actor: unknown }> = []
    let after: AuditListRequest['after'] = null
    for (let guard = 0; guard < 20; guard++) {
        const result = await page(user, query, { after, limit })
        seen.push(...result.items)
        if (result.nextCursor === null) return seen
        const parsed = parseDbKeysetCursor(result.nextCursor)
        after = parsed.kind === 'after' ? parsed.position : null
    }
    throw new Error('the walk did not end')
}

describe('loadAuditPage', () => {
    it("lists the team's own trail newest first, named, and never a person's own copy", async () => {
        const result = await page(ADA)
        expect(result.items.map((item) => item.action)).toEqual([
            'docket.flagged',
            'docket.flagged',
            'job.submitted',
            'schedule.fired',
            'membership.invited',
            'docket.flagged',
            'docket.created',
            'membership.invited',
        ])
        expect(result.items.map((item) => item.actor)).toEqual([
            { kind: 'person', label: 'Ada Keeper' },
            { kind: 'person', label: 'Bo Deckhand' },
            { kind: 'machine' },
            { kind: 'system', name: 'scheduler' },
            { kind: 'erased' },
            { kind: 'person', label: 'Bo Deckhand' },
            { kind: 'person', label: 'Ada Keeper' },
            { kind: 'person', label: null },
        ])
        const wire = JSON.stringify(result)
        for (const secret of [PSEUDONYM, 'key-1', 'request-1', 'left-the-team']) expect(wire).not.toContain(secret)
        expect(wire).not.toContain(world.annex)
    })

    it('lists failed sign-ins only when asked, in every group and search, and on every page', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const raw = fakeDb.getDb()
        const tenant = await raw
            .selectFrom('tenants')
            .select('id')
            .where('slug', '=', 'harbor')
            .executeTakeFirstOrThrow()
        const signIn = (minute: number, action: 'sign-in.succeeded' | 'sign-in.failed') => ({
            tenant_id: tenant.id,
            org_id: world.annex,
            at: `2026-12-03T10:0${minute}:00.000Z`,
            actor_user_id: 'fixture-lead',
            action,
            subject_type: action === 'sign-in.failed' ? 'PersonalToken' : 'User',
            subject_id: action === 'sign-in.failed' ? 'token-1' : 'fixture-lead',
            detail: JSON.stringify(
                action === 'sign-in.failed' ? { reason: 'revoked' } : { session: 'a1b2c3d4e5f60718' },
            ) as never,
        })
        const inserted = await raw
            .insertInto('audit_events')
            .values([signIn(1, 'sign-in.succeeded'), signIn(2, 'sign-in.failed'), signIn(3, 'sign-in.failed')])
            .returning('id')
            .execute()
        try {
            const actions = async (query: AuditListQuery, limit = 50) =>
                (await walk(ADA_IN_ANNEX, query, limit)).map((item) => item.action)
            expect(await actions({})).toEqual(['sign-in.succeeded', 'docket.created'])
            expect(await actions({ group: 'sign-ins' })).toEqual(['sign-in.succeeded'])
            expect(await actions({ q: 'personal API token' })).toEqual([])
            expect(await actions({ failed: true })).toEqual([
                'sign-in.failed',
                'sign-in.failed',
                'sign-in.succeeded',
                'docket.created',
            ])
            expect(await actions({ failed: true }, 1)).toEqual(await actions({ failed: true }))
            expect(await actions({ group: 'sign-ins', failed: true })).toEqual([
                'sign-in.failed',
                'sign-in.failed',
                'sign-in.succeeded',
            ])
            const refused = (await page(ADA_IN_ANNEX, { failed: true })).items[0]
            expect(refused?.which).toBe('revoked')
        } finally {
            await raw
                .deleteFrom('audit_events')
                .where(
                    'id',
                    'in',
                    inserted.map((row) => row.id),
                )
                .execute()
        }
    })

    it('asks the member list once for a first page, however many people it names', async () => {
        listings.count = 0
        await page(ADA)
        expect(listings.count).toBe(1)
    })

    it('refuses a hook that asks for names inside its own transaction, rather than wait on it', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { auditHookContext } = await import('./audit-list')
        const context = await auditHookContext({ db: fakeDb, auth }, ADA)
        await expect(context.withTenant(async () => context.personLabels(['fixture-hand']))).rejects.toThrow(
            /outside withTenant/,
        )
        expect(await context.personLabels(['fixture-hand'])).toEqual(new Map([['fixture-hand', 'Bo Deckhand']]))
    })

    it('offers the app’s groups first, and the people and writers who acted, on a walk’s first page only', async () => {
        const first = await page(ADA)
        expect(first.groups[0]).toEqual({ id: 'dockets', owner: 'app' })
        // The group is the seam's: filtering by it lists its verbs only.
        const grouped = await page(ADA, { group: 'dockets' })
        expect(grouped.items.every((item) => auditVerbGroups.dockets.includes(item.action as never))).toBe(true)
        // People first, then SSSB's writers who acted here, labelled as their rows read; never a machine or a pseudonym.
        expect(first.actors).toEqual([
            { id: 'fixture-lead', label: 'Ada Keeper' },
            { id: 'fixture-hand', label: 'Bo Deckhand' },
            { id: 'system:scheduler', label: 'The scheduler' },
        ])
        const later = await page(
            ADA,
            {},
            { after: { at: '2026-12-02T10:00:00.000Z', id: '00000000-0000-4000-8000-000000000001' } },
        )
        expect(later.actors).toBeUndefined()
        // A reader who lands on a later page (a reload, a shared link) asks for them once.
        const landed = await page(
            ADA,
            {},
            {
                after: { at: '2026-12-02T10:00:00.000Z', id: '00000000-0000-4000-8000-000000000001' },
                offerActors: true,
            },
        )
        expect(landed.actors).toEqual(first.actors)
    })

    it('refuses a member, and reads another team only as an admin of it, from their own session there', async () => {
        await expect(page(person('fixture-crew', 'member'))).rejects.toBeInstanceOf(ForbiddenError)
        const annex = await page(ADA_IN_ANNEX)
        expect(annex.items.map((item) => item.action)).toEqual(['docket.created'])
    })

    it('gives a detail and a link for a docket the reader may read, and none for another team’s or an erased subject', async () => {
        const result = await page(ADA, { group: 'dockets' })
        const flagged = result.items.filter((item) => item.action === 'docket.flagged')
        expect(flagged.map((item) => [item.detail, item.href])).toEqual([
            [undefined, undefined],
            [undefined, undefined],
            ['Mooring fees overdue', `/dockets/${world.docket}`],
        ])
    })

    it('shows a page whose hook throws, without that hook’s details', async () => {
        const failing: AuditDetailResolvers = {
            'docket.flagged': async () => {
                throw new Error('the app’s table is down')
            },
        }
        const result = await page(ADA, { group: 'dockets' }, {}, failing)
        expect(result.items).toHaveLength(4)
        expect(result.items.every((item) => item.detail === undefined)).toBe(true)
    })

    it("runs no app hook on SSSB's own verbs, which keep SSSB's which", async () => {
        const meddling: AuditDetailResolvers = {
            'schedule.fired': async (rows) => new Map(rows.map((row) => [row.id, { detail: 'meddled' }])),
        }
        expect(JSON.stringify(await page(ADA, {}, {}, meddling))).not.toContain('meddled')
    })

    it('keeps only what a hook answers for a row it was handed', async () => {
        const stray: AuditDetailResolvers = {
            'docket.flagged': async () => new Map([['not-a-row', { detail: 'stray' }]]),
        }
        const result = await page(ADA, {}, {}, stray)
        expect(JSON.stringify(result)).not.toContain('stray')
    })
})

describe('the filters', () => {
    it('filters by a named person who acted here, and refuses any other id alike', async () => {
        const { AuditListQueryError } = await import('./audit-list')
        const bo = await page(ADA, { actor: 'fixture-hand' })
        expect(bo.items.every((item) => item.actor.kind === 'person' && item.actor.label === 'Bo Deckhand')).toBe(true)
        // Never acted; named, with only their own copy's rows; never anyone; and acted, but named by no source.
        for (const actor of [PSEUDONYM.replace(':', ''), 'fixture-crew', 'someone-else', 'left-the-team']) {
            await expect(page(ADA, { actor })).rejects.toBeInstanceOf(AuditListQueryError)
        }
    })

    it("filters by one of SSSB's writers who acted here, and refuses one who did not, or whom the catalog does not name", async () => {
        const { AuditListQueryError } = await import('./audit-list')
        const scheduler = await page(ADA, { actor: 'system:scheduler' })
        expect(scheduler.items.map((item) => item.action)).toEqual(['schedule.fired'])
        expect(scheduler.items.every((item) => item.actor.kind === 'system')).toBe(true)
        // A writer SSSB names who never acted here, and a writer's shape the catalog does not name.
        for (const actor of ['system:webhooks', 'system:no-such-writer'])
            await expect(page(ADA, { actor })).rejects.toBeInstanceOf(AuditListQueryError)
    })

    it('refuses a group it does not offer, a zone that is no IANA name, and a day the zone skipped', async () => {
        const { AuditListQueryError } = await import('./audit-list')
        await expect(page(ADA, { group: 'nope' })).rejects.toMatchObject({ field: 'group' })
        await expect(page(ADA, {}, { timeZone: '+05:30' })).rejects.toMatchObject({ field: 'tz' })
        await expect(page(ADA, { from: '2011-12-30' }, { timeZone: 'Pacific/Apia' })).rejects.toBeInstanceOf(
            AuditListQueryError,
        )
    })

    it('reads a day range in the reader’s zone', async () => {
        // Every row is at 10:0x UTC on 1 December: the 1st in UTC, the 2nd at UTC+14, the 30th of November at UTC-11.
        const days = async (from: string, to: string, timeZone: string) =>
            (await page(ADA, { from, to }, { timeZone })).items.length
        expect(await days('2026-12-01', '2026-12-01', 'UTC')).toBe(8)
        expect(await days('2026-12-01', '2026-12-01', 'Pacific/Kiritimati')).toBe(0)
        expect(await days('2026-12-02', '2026-12-02', 'Pacific/Kiritimati')).toBe(8)
        expect(await days('2026-11-30', '2026-11-30', 'Pacific/Pago_Pago')).toBe(8)
    })

    it('holds an actor filter and a search on every page of a walk', async () => {
        const bo = await walk(ADA, { actor: 'fixture-hand' }, 1)
        expect(bo).toHaveLength(2)
        expect(bo.every((item) => JSON.stringify(item.actor).includes('Bo Deckhand'))).toBe(true)
        const searched = await walk(ADA, { q: 'deckhand' }, 1)
        expect(searched.map((item) => item.action)).toEqual(['docket.flagged', 'docket.flagged'])
    })
})

describe('search', () => {
    const actions = async (q: string) =>
        (await page(ADA, { q })).items.map((item) => `${item.action}:${item.detail ?? ''}`)

    it('finds rows by a verb’s label, an offered person’s name, a system writer’s label and a subject’s own text', async () => {
        expect(await actions('flagged a')).toEqual([
            'docket.flagged:',
            'docket.flagged:',
            'docket.flagged:Mooring fees overdue',
        ])
        expect((await page(ADA, { q: 'deckhand' })).items.map((item) => item.action)).toEqual([
            'docket.flagged',
            'docket.flagged',
        ])
        expect((await page(ADA, { q: 'scheduler' })).items.map((item) => item.action)).toEqual(['schedule.fired'])
        // The docket's label: the rows naming it, never the other team's docket of a like name.
        expect((await page(ADA, { q: 'mooring' })).items.map((item) => item.action)).toEqual([
            'docket.flagged',
            'docket.created',
        ])
    })

    it('refuses a term of accents alone, which would match everything', async () => {
        await expect(page(ADA, { q: '\u0301\u0301' })).rejects.toMatchObject({ field: 'q' })
    })

    it('goes on without subjects when the app’s search answers no array', async () => {
        const odd = (async () => null) as unknown as AuditSubjectSearch
        expect((await page(ADA, { q: 'flagged a' }, {}, docketAuditDetails, odd)).items).toHaveLength(3)
    })

    it('reads a term as written, never as a pattern', async () => {
        expect(await actions('__')).toEqual([])
        expect(await actions('%%')).toEqual([])
    })

    it('folds accents and letter case, as a reader types', async () => {
        expect((await page(ADA, { q: 'DÉCKHAND' })).items).toHaveLength(2)
    })

    it('goes on without subjects when the app’s search fails', async () => {
        const failing: AuditSubjectSearch = async () => {
            throw new Error('the app’s table is down')
        }
        const result = await page(ADA, { q: 'flagged a' }, {}, docketAuditDetails, failing)
        expect(result.items).toHaveLength(3)
    })

    it('never finds a row by its detail, an id, or an erased person', async () => {
        expect(await actions('digest-email')).toEqual([])
        expect(await actions('member-1')).toEqual([])
        expect(await actions('erased')).toEqual([])
        expect(await actions('service-key')).toEqual([])
    })
})

describe('expectAuditHooksScoped', () => {
    const flagged = (id: string, subjectId: string) => ({
        id,
        action: 'docket.flagged',
        at: '2026-12-01T10:00:00.000Z',
        subjectType: 'Docket',
        subjectId,
        detail: null,
        credentialKind: null,
    })

    async function prove(
        details: AuditDetailResolvers,
        search: AuditSubjectSearch = docketSubjectSearch,
        terms = ['mooring'],
    ) {
        const { fakeDb } = await import('../adapters/fake/db')
        const { expectAuditHooksScoped } = await import('../testing/audit-hooks')
        await expectAuditHooksScoped({
            deps: { db: fakeDb, auth },
            reader: ADA,
            details,
            subjectSearch: search,
            seed: async () => ({
                foreign: {
                    rows: [flagged('foreign-row', world.annexDocket)],
                    subjects: [{ type: 'Docket', id: world.annexDocket }],
                },
                own: { rows: [flagged('own-row', world.docket)], subjects: [{ type: 'Docket', id: world.docket }] },
                terms,
            }),
        })
    }

    it("passes the fixture's hooks, which keep to the reader's team", async () => {
        await prove(docketAuditDetails)
    })

    it('fails a hook that reads another team’s record, and a search that finds one', async () => {
        const careless: AuditDetailResolvers = {
            'docket.flagged': async (rows) => new Map(rows.map((row) => [row.id, { detail: 'any docket at all' }])),
        }
        await expect(prove(careless)).rejects.toThrow(/may not see/)
        await expect(
            prove(docketAuditDetails, async () => [{ type: 'Docket', id: world.annexDocket }]),
        ).rejects.toThrow(/may not see/)
    })

    it('fails a proof that proves nothing: a hook that answers nothing, a term that matches nothing', async () => {
        await expect(prove({ 'docket.flagged': async () => new Map() })).rejects.toThrow(/proved nothing/)
        await expect(prove(docketAuditDetails, docketSubjectSearch, ['no such words'])).rejects.toThrow(
            /proves nothing/,
        )
        await expect(prove(docketAuditDetails, docketSubjectSearch, [])).rejects.toThrow(/unproven/)
    })

    it('fails a hook that keeps to the team by its own filter alone, never asking context.can', async () => {
        const orgOnly: AuditDetailResolvers = {
            'docket.flagged': async (rows, context) => {
                const dockets = await context.withTenant((trx) =>
                    trx
                        .selectFrom('dockets')
                        .select(['id', 'label'])
                        .where('org_id', '=', context.scope.orgId)
                        .execute(),
                )
                const byId = new Map(dockets.map((docket) => [docket.id, docket.label]))
                return new Map(
                    rows.flatMap((row) => {
                        const label = row.subjectId === null ? undefined : byId.get(row.subjectId)
                        return label === undefined ? [] : [[row.id, { detail: label }]]
                    }),
                )
            },
        }
        await expect(prove(orgOnly)).rejects.toThrow(/does not ask context.can/)
    })

    it('fails when handed nothing to prove, and on a detail entry that is not a function', async () => {
        const { fakeDb } = await import('../adapters/fake/db')
        const { expectAuditHooksScoped } = await import('../testing/audit-hooks')
        const seed = async () => ({
            foreign: { rows: [flagged('foreign-row', world.annexDocket)], subjects: [] },
            own: { rows: [flagged('own-row', world.docket)], subjects: [] },
            terms: [],
        })
        const handed = (parts: Pick<AuditHooksScopedOptions, 'details' | 'subjectSearch'>) =>
            expectAuditHooksScoped({ deps: { db: fakeDb, auth }, reader: ADA, seed, ...parts })
        await expect(handed({})).rejects.toThrow(/no detail hook and no subject search: it proves nothing/)
        await expect(handed({ details: {} })).rejects.toThrow(/it proves nothing/)
        // An entry left undefined is no hook (as the list reads it), so it neither fails nor counts.
        const unset = { 'docket.flagged': undefined } as unknown as AuditDetailResolvers
        await expect(handed({ details: unset })).rejects.toThrow(/it proves nothing/)
        const notAHook = { 'docket.flagged': 'a label' } as unknown as AuditDetailResolvers
        await expect(handed({ details: notAHook })).rejects.toThrow(/details\["docket.flagged"\] is not a function/)
        // A function beside it is no excuse.
        await expect(handed({ details: { ...docketAuditDetails, ...notAHook } })).rejects.toThrow(/is not a function/)
    })

    it('fails a hook with no seeded row of its verb', async () => {
        const unproven: AuditDetailResolvers = {
            ...docketAuditDetails,
            'docket.created': docketAuditDetails['docket.flagged']!,
        }
        await expect(prove(unproven)).rejects.toThrow(/no foreign row of docket.created/)
    })
})
