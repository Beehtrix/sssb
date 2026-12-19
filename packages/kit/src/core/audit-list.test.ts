import { describe, expect, it } from 'vitest'
import en from '../i18n/messages/en.json'
import es from '../i18n/messages/es.json'
import { FRAMEWORK_AUDIT_ACTIONS, PERSONAL_COPY_AUDIT_ACTIONS, auditActorsOf } from './audit'
import { encodeKeysetCursor } from './keyset'
import {
    AUDIT_LIST_BACK_MAX,
    type AuditListPosition,
    type AuditListRow,
    FRAMEWORK_AUDIT_GROUPS,
    auditActorWire,
    auditCredentialLabelKey,
    auditGroupLabelKey,
    auditGroupsOf,
    auditHookRows,
    auditListQueryString,
    auditRowExtra,
    auditVerbGroupProblems,
    filterAuditRowsInMemory,
    nextAuditListPosition,
    parseAuditListQuery,
    previousAuditListPosition,
    toAuditListItems,
} from './audit-list'

// The pure half of a team's audit list (safeinsights/sssb#473). Its labels, through next-intl, are
// ../i18n/audit-list.test.ts's; its query in SQL is ../db/audit-list-proofs.ts's.

const PSEUDONYM = 'erased:00000000-0000-4000-8000-000000000099'

/** A cursor to the row at the `n`th second of a day, as a page's `nextCursor` names one. */
const cursorAt = (n: number) =>
    encodeKeysetCursor({
        at: `2026-12-10T09:00:${String(n % 60).padStart(2, '0')}.000000Z`,
        id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    })

describe('the groups', () => {
    it('put every framework verb in exactly one group, but a person’s own copy, which is never listed', () => {
        const grouped = Object.values(FRAMEWORK_AUDIT_GROUPS).flat()
        expect(new Set(grouped).size).toBe(grouped.length)
        const listed = FRAMEWORK_AUDIT_ACTIONS.filter(
            (verb) => !(PERSONAL_COPY_AUDIT_ACTIONS as readonly string[]).includes(verb),
        )
        expect([...grouped].sort()).toEqual([...listed].sort())
    })

    it("put the app's groups first, and take a framework verb an app claims out of SSSB's group", () => {
        const groups = auditGroupsOf({ tickets: ['ticket.created'], people: ['membership.invited'] })
        expect(groups.map((g) => `${g.owner}:${g.id}`)).toEqual([
            'app:tickets',
            'app:people',
            'framework:team',
            'framework:sign-ins',
            'framework:jobs',
            'framework:integrations',
            'framework:personal-data',
        ])
        expect(groups.find((g) => g.id === 'team')?.verbs).not.toContain('membership.invited')
        expect(auditGroupLabelKey(groups[0]!)).toBe('auditGroups.tickets')
        expect(auditGroupLabelKey(groups[2]!)).toBe('auditList.groups.team')
    })

    it('drop a framework group whose verbs the app claimed all of', () => {
        const groups = auditGroupsOf({ work: [...FRAMEWORK_AUDIT_GROUPS.jobs] })
        expect(groups.some((g) => g.id === 'jobs')).toBe(false)
    })

    it('fail a group too large for one filter in the check, and still load the others', () => {
        const big = { big: Array.from({ length: 201 }, (_, index) => `ticket.verb-${index}`) }
        expect(auditVerbGroupProblems(big)).toEqual(['group "big" lists 201 verbs, over the 200 a filter may hold'])
        expect(auditGroupsOf(big)[0]?.verbs).toHaveLength(201)
    })

    it('are SSSB’s alone when the app exports none', () => {
        expect(auditGroupsOf(undefined).every((g) => g.owner === 'framework')).toBe(true)
        expect(auditVerbGroupProblems(undefined)).toEqual([])
    })

    it("refuse an app's groups that are malformed, naming each problem", () => {
        expect(auditVerbGroupProblems(['ticket.created'])).toHaveLength(1)
        expect(
            auditVerbGroupProblems({
                Tickets: ['ticket.created'],
                team: ['ticket.updated'],
                empty: [],
                odd: ['not a verb', 42],
                mine: ['personal-data.export-downloaded'],
                twice: ['ticket.created'],
            }),
        ).toEqual([
            'group "Tickets" is not an id (lower-case letters, digits and hyphens, at most 63)',
            'group "team" is one of SSSB\'s own groups',
            'group "empty" lists no verbs',
            'group "odd" lists "not a verb", which is not an audit verb',
            'group "odd" lists 42, which is not an audit verb',
            'group "mine" lists personal-data.export-downloaded, which the list never shows (a person\'s own copy)',
            'ticket.created is in both group "Tickets" and group "twice"',
        ])
        expect(() => auditGroupsOf({ team: ['ticket.created'] })).toThrow(/one of SSSB's own groups/)
    })
})

describe('the query a page holds in its URL', () => {
    it('reads every field, ignores the rest, and writes it back the same', () => {
        const params = new URLSearchParams('q=%20Ada%20&from=2026-12-01&to=2026-12-06&group=team&actor=user_ada&page=2')
        const parsed = parseAuditListQuery(params)
        expect(parsed).toEqual({
            kind: 'query',
            query: { group: 'team', actor: 'user_ada', from: '2026-12-01', to: '2026-12-06', q: 'Ada' },
            position: {},
        })
        if (parsed.kind !== 'query') throw new Error('unreachable')
        expect(auditListQueryString(parsed.query)).toBe('group=team&actor=user_ada&from=2026-12-01&to=2026-12-06&q=Ada')
        expect(parseAuditListQuery(new URLSearchParams(auditListQueryString(parsed.query)))).toEqual(parsed)
    })

    it('takes a page’s searchParams record, and reads an empty value as an absent one', () => {
        expect(parseAuditListQuery({ group: '', q: '   ', from: '2026-12-01', cursor: '', back: '' })).toEqual({
            kind: 'query',
            query: { from: '2026-12-01' },
            position: {},
        })
        expect(auditListQueryString({})).toBe('')
    })

    it('shows failed sign-ins only for failed=1, which it writes back after the filters and before the page', () => {
        const c1 = cursorAt(1)
        const parsed = parseAuditListQuery(new URLSearchParams(`group=sign-ins&failed=1&cursor=${c1}`))
        expect(parsed).toEqual({
            kind: 'query',
            query: { group: 'sign-ins', failed: true },
            position: { cursor: c1 },
        })
        if (parsed.kind !== 'query') throw new Error('unreachable')
        expect(auditListQueryString(parsed.query, parsed.position)).toBe(`group=sign-ins&failed=1&cursor=${c1}`)
        expect(parseAuditListQuery(new URLSearchParams(auditListQueryString(parsed.query, parsed.position)))).toEqual(
            parsed,
        )
        // Absent, empty or false: not shown, and nothing written.
        expect(parseAuditListQuery({ failed: '' })).toEqual({ kind: 'query', query: {}, position: {} })
        expect(auditListQueryString({ failed: false })).toBe('')
        for (const value of ['0', 'true', 'yes', '11'])
            expect(parseAuditListQuery({ failed: value })).toEqual({ kind: 'invalid', field: 'failed' })
        expect(parseAuditListQuery(new URLSearchParams('failed=1&failed=1'))).toEqual({
            kind: 'invalid',
            field: 'failed',
        })
    })

    it('holds which page it shows: its cursor, and where the pages before it started', () => {
        const [c1, c2, c3] = [1, 2, 3].map(cursorAt)
        const parsed = parseAuditListQuery(new URLSearchParams(`group=team&cursor=${c3}&back=${c1}.${c2}`))
        expect(parsed).toEqual({ kind: 'query', query: { group: 'team' }, position: { cursor: c3, back: [c1, c2] } })
        if (parsed.kind !== 'query') throw new Error('unreachable')
        expect(auditListQueryString(parsed.query, parsed.position)).toBe(`group=team&cursor=${c3}&back=${c1}.${c2}`)
        // The filters alone, for the route and for new filters, which start from the first page.
        expect(auditListQueryString(parsed.query)).toBe('group=team')
        expect(parseAuditListQuery(new URLSearchParams(`cursor=${c1}`))).toMatchObject({ position: { cursor: c1 } })
    })

    it.each([
        ['cursor', 'no cursor', 'cursor=not-a-cursor'],
        ['cursor', 'two cursors', `cursor=${cursorAt(1)}&cursor=${cursorAt(2)}`],
        ['back', 'earlier pages but no cursor', `back=${cursorAt(1)}`],
        ['back', 'an earlier page that is no cursor', `cursor=${cursorAt(2)}&back=nope`],
        ['back', 'an empty earlier page', `cursor=${cursorAt(2)}&back=${cursorAt(1)}..${cursorAt(1)}`],
        [
            'back',
            `more than ${AUDIT_LIST_BACK_MAX} earlier pages`,
            `cursor=${cursorAt(1)}&back=${Array.from({ length: AUDIT_LIST_BACK_MAX + 1 }, (_, i) => cursorAt(i + 2)).join('.')}`,
        ],
    ])('refuses a malformed position (%s: %s)', (field, _case, search) => {
        expect(parseAuditListQuery(new URLSearchParams(search))).toEqual({ kind: 'invalid', field })
    })

    it('walks forward remembering each page, and back to the first, keeping the most recent pages', () => {
        const [c1, c2, c3] = [1, 2, 3].map(cursorAt) as [string, string, string]
        const second = nextAuditListPosition({}, c1)
        expect(second).toEqual({ cursor: c1 })
        const third = nextAuditListPosition(second, c2)
        expect(third).toEqual({ cursor: c2, back: [c1] })
        const fourth = nextAuditListPosition(third, c3)
        expect(fourth).toEqual({ cursor: c3, back: [c1, c2] })
        expect(previousAuditListPosition(fourth)).toEqual(third)
        expect(previousAuditListPosition(third)).toEqual(second)
        expect(previousAuditListPosition(second)).toEqual({})
        expect(previousAuditListPosition({})).toEqual({})
        // Past the bound the oldest are dropped: Previous from the oldest kept returns to the first page.
        let far: AuditListPosition = {}
        for (let index = 1; index <= AUDIT_LIST_BACK_MAX + 5; index++) far = nextAuditListPosition(far, cursorAt(index))
        expect(far.back).toHaveLength(AUDIT_LIST_BACK_MAX)
        expect(parseAuditListQuery(new URLSearchParams(auditListQueryString({}, far)))).toMatchObject({
            kind: 'query',
            position: far,
        })
        let steps = 0
        while (far.cursor !== undefined) {
            far = previousAuditListPosition(far)
            steps += 1
        }
        expect(steps).toBe(AUDIT_LIST_BACK_MAX + 1)
    })

    it("takes one of SSSB's writers as an actor, by its system: id", () => {
        expect(parseAuditListQuery(new URLSearchParams('actor=system%3Ascheduler'))).toEqual({
            kind: 'query',
            query: { actor: 'system:scheduler' },
            position: {},
        })
    })

    it.each([
        ['group', 'group=Team'],
        ['group', 'group=a/b'],
        ['group', 'group=team&group=jobs'],
        ['actor', `actor=${encodeURIComponent(PSEUDONYM)}`],
        ['actor', 'actor=service-key%3Akey-9'],
        ['actor', 'actor=system%3Aa%20writer'],
        ['actor', 'actor=system%3A'],
        ['actor', `actor=${'x'.repeat(257)}`],
        ['from', 'from=2026-02-30'],
        ['from', 'from=1969-12-31'],
        ['to', 'to=9999-01-01'],
        ['to', 'to=2026-12-6'],
        ['to', 'from=2026-12-07&to=2026-12-06'],
        ['q', 'q=a'],
        ['q', `q=${'x'.repeat(101)}`],
        ['q', 'q=ad%00a'],
    ])('refuses a malformed %s (%s)', (field, search) => {
        expect(parseAuditListQuery(new URLSearchParams(search))).toEqual({ kind: 'invalid', field })
    })

    it('counts a search term in code points, not UTF-16 units', () => {
        expect(parseAuditListQuery({ q: '🙂🙂' }).kind).toBe('query')
        expect(parseAuditListQuery({ q: '🙂'.repeat(100) }).kind).toBe('query')
    })
})

const row = (overrides: Partial<AuditListRow>): AuditListRow => ({
    id: 'row-1',
    at: '2026-12-10T09:00:00.000000Z',
    orgId: 'org-a',
    actorUserId: 'user_ada',
    action: 'ticket.created',
    subjectType: 'Ticket',
    subjectId: 'ticket-1',
    detail: null,
    credentialKind: null,
    ...overrides,
})

describe('what reaches a browser', () => {
    it('never carries an actor’s id, or an erased person’s pseudonym', () => {
        const actors = auditActorsOf('org-a', [
            { id: 'user_ada', name: 'Ada', email: 'ada@example.test', status: 'active' },
        ])
        const items = toAuditListItems(
            [
                row({ id: 'a', actorUserId: 'user_ada' }),
                row({ id: 'b', actorUserId: 'user_gone' }),
                row({ id: 'c', actorUserId: PSEUDONYM }),
                row({ id: 'd', actorUserId: 'service-key:key-9' }),
                row({
                    id: 'e',
                    actorUserId: 'system:scheduler',
                    action: 'schedule.fired',
                    detail: { jobKind: 'digest' },
                }),
            ],
            actors,
        )
        expect(items.map((item) => item.actor)).toEqual([
            { kind: 'person', label: 'Ada' },
            { kind: 'person', label: null },
            { kind: 'erased' },
            { kind: 'machine' },
            { kind: 'system', name: 'scheduler' },
        ])
        const wire = JSON.stringify(items)
        for (const id of ['user_ada', 'user_gone', PSEUDONYM, 'key-9']) expect(wire).not.toContain(id)
        expect(items[4]!.which).toBe('digest')
        expect(auditActorWire({ kind: 'erased', pseudonym: PSEUDONYM })).toEqual({ kind: 'erased' })
    })

    it('adds a hook’s answer to its own row only, and nothing but its detail and link', () => {
        const smuggled = { detail: 'to Bo', actor: { kind: 'person', label: 'Ada', id: 'user_ada' }, id: 'x' }
        const items = toAuditListItems([row({ id: 'a' }), row({ id: 'b' })], null, new Map([['a', smuggled]]))
        expect(items[0]).toEqual({
            id: 'a',
            at: '2026-12-10T09:00:00.000000Z',
            action: 'ticket.created',
            which: null,
            actor: { kind: 'person', label: null },
            credentialKind: null,
            detail: 'to Bo',
        })
        expect(items[1]!.detail).toBeUndefined()
    })

    it('carries how each actor came, as recorded, and null where nothing was', () => {
        const items = toAuditListItems(
            [
                row({ id: 'a', credentialKind: 'api-token' }),
                row({ id: 'b', credentialKind: 'session' }),
                row({ id: 'c', credentialKind: null }),
                row({ id: 'd' }),
            ],
            null,
        )
        expect(items.map((item) => item.credentialKind)).toEqual(['api-token', 'session', null, null])
    })

    it("words a badge for every credential but a session's, never with the kind's own text", () => {
        expect(auditCredentialLabelKey('api-token')).toBe('auditList.credential.api-token')
        expect(auditCredentialLabelKey('service-key')).toBe('auditList.credential.service-key')
        expect(auditCredentialLabelKey('inbound-email')).toBe('auditList.credential.inbound-email')
        // An app's own kind, or anything a row was written with, is "another credential".
        expect(auditCredentialLabelKey('fixture-badge')).toBe('auditList.credential.other')
        expect(auditCredentialLabelKey('constructor')).toBe('auditList.credential.other')
        for (const none of ['session', null, undefined]) expect(auditCredentialLabelKey(none)).toBeNull()
        for (const locale of [en, es])
            for (const key of ['api-token', 'service-key', 'inbound-email', 'other'])
                expect(typeof (locale.auditList.credential as Record<string, unknown>)[key], key).toBe('string')
    })

    it('never repeats an erasure token through which thing a framework verb acted on', () => {
        // An admin who typed the person's address as a pause's reason: the erasure rewrote it to the pseudonym.
        const paused = row({
            action: 'personal-data.erasure-paused',
            subjectType: 'PersonalDataRequest',
            detail: { reason: PSEUDONYM },
        })
        expect(toAuditListItems([paused], null)[0]!.which).toBeNull()
    })
})

describe('what a detail hook sees and gives', () => {
    it('withholds a row whose subject or detail holds an erasure token, in a key, any case, at any depth', () => {
        let deep: unknown = 'plain'
        for (let level = 0; level < 12; level++) deep = { next: deep }
        const rows = [
            row({ id: 'kept' }),
            row({ id: 'subject', subjectId: PSEUDONYM }),
            row({ id: 'detail', detail: { to: { who: [PSEUDONYM] } } }),
            row({ id: 'key', detail: { [PSEUDONYM]: true } }),
            row({ id: 'case', detail: { who: PSEUDONYM.toUpperCase() } }),
            // Too deep to read through: withheld, never passed.
            row({ id: 'deep', detail: deep }),
        ]
        expect(auditHookRows(rows).map((r) => r.id)).toEqual(['kept'])
    })

    it('hands a hook its row without the actor', () => {
        const [hooked] = auditHookRows([row({ actorUserId: 'user_ada', detail: { assignee: 'user_bo' } })])
        expect(hooked).toEqual({
            id: 'row-1',
            action: 'ticket.created',
            at: '2026-12-10T09:00:00.000000Z',
            subjectType: 'Ticket',
            subjectId: 'ticket-1',
            detail: { assignee: 'user_bo' },
            credentialKind: null,
        })
        // How the actor came, which is no one's identifier, reaches the hook as it was recorded.
        expect(auditHookRows([row({ credentialKind: 'api-token' })])[0]!.credentialKind).toBe('api-token')
    })

    it('keeps a string detail, cut to 120 code points, and a path on this origin, and drops the rest', () => {
        expect(auditRowExtra({ detail: 'to Bo', href: '/en/tickets/1' })).toEqual({
            detail: 'to Bo',
            href: '/en/tickets/1',
        })
        expect(auditRowExtra({ detail: 'x'.repeat(200) }).detail).toHaveLength(120)
        for (const href of ['javascript:alert(1)', '//evil.example/x', 'https://evil.example/', '/\\evil.example', 42])
            expect(auditRowExtra({ href })).toEqual({})
        expect(auditRowExtra({ detail: 42 })).toEqual({})
        expect(auditRowExtra({ detail: '  ' })).toEqual({})
        expect(auditRowExtra(null)).toEqual({})
        expect(auditRowExtra({ detail: `by ${PSEUDONYM}`, href: `/people/${PSEUDONYM}` })).toEqual({})
        // Percent-encoded, as a hook that encodes its path segments writes it, or in the query; or not decodable.
        expect(auditRowExtra({ href: `/people/${encodeURIComponent(PSEUDONYM)}` })).toEqual({})
        expect(auditRowExtra({ href: `/p?who=${encodeURIComponent(PSEUDONYM)}` })).toEqual({})
        // Nested, as an already-encoded path in a query parameter is.
        const nested = `/t/7?back=${encodeURIComponent(`/people/${encodeURIComponent(PSEUDONYM)}`)}`
        expect(auditRowExtra({ href: nested })).toEqual({})
        // A lone % or a non-UTF-8 escape is a link like any other.
        expect(auditRowExtra({ href: '/search?q=100%' })).toEqual({ href: '/search?q=100%' })
        expect(auditRowExtra({ href: '/p?name=%E9' })).toEqual({ href: '/p?name=%E9' })
    })
})

describe('filterAuditRowsInMemory', () => {
    const rows = [
        row({ id: 'r1', at: '2026-12-01T10:00:00Z', actorUserId: 'user_ada', action: 'ticket.created' }),
        row({
            id: 'r2',
            at: '2026-12-02T10:00:00Z',
            actorUserId: 'user_bo',
            action: 'ticket.updated',
            subjectId: 't-2',
        }),
        row({
            id: 'r3',
            at: '2026-12-02T10:00:00Z',
            actorUserId: 'user_bo',
            action: 'job.submitted',
            subjectType: 'Job',
        }),
        row({ id: 'other', orgId: 'org-b', at: '2026-12-03T10:00:00Z' }),
        row({ id: 'copy', action: 'personal-data.export-downloaded', at: '2026-12-03T10:00:00Z' }),
    ]
    const ids = (filter: Parameters<typeof filterAuditRowsInMemory>[2]) =>
        filterAuditRowsInMemory(rows, { orgId: 'org-a' }, filter).map((r) => r.id)

    it("lists the org's rows newest first, the id breaking a tie, and never a person's own copy", () => {
        expect(ids({})).toEqual(['r3', 'r2', 'r1'])
    })

    it('orders and bounds to the microsecond, as SQL does, not to the millisecond', () => {
        const micro = [
            row({ id: 'a', at: '2026-12-10T09:00:00.123456Z' }),
            row({ id: 'b', at: '2026-12-10T09:00:00.123999Z' }),
        ]
        expect(filterAuditRowsInMemory(micro, { orgId: 'org-a' }, {}).map((r) => r.id)).toEqual(['b', 'a'])
        const bounded = filterAuditRowsInMemory(micro, { orgId: 'org-a' }, { to: '2026-12-10T09:00:00.123500Z' })
        expect(bounded.map((r) => r.id)).toEqual(['a'])
    })

    it('refuses a bound that is not an instant naming its zone, as the query does', () => {
        expect(() => filterAuditRowsInMemory(rows, { orgId: 'org-a' }, { from: '2026-12-02' })).toThrow(
            /not an ISO 8601/,
        )
    })

    it('bounds past year 9999 in UTC as SQL does: after every row', () => {
        expect(ids({ to: '9999-12-31T23:59:59-05:00' })).toEqual(['r3', 'r2', 'r1'])
        expect(ids({ from: '9999-12-31T23:59:59-05:00' })).toEqual([])
    })

    it('holds the server’s meaning of each filter', () => {
        expect(ids({ verbs: ['ticket.created'] })).toEqual(['r1'])
        expect(ids({ verbs: [] })).toEqual([])
        expect(ids({ actorIds: ['user_bo'] })).toEqual(['r3', 'r2'])
        expect(ids({ from: '2026-12-02T10:00:00Z' })).toEqual(['r3', 'r2'])
        expect(ids({ to: '2026-12-02T10:00:00Z' })).toEqual(['r1'])
        expect(ids({ search: { verbs: ['job.submitted'], subjects: [{ type: 'Ticket', id: 't-2' }] } })).toEqual([
            'r3',
            'r2',
        ])
        expect(ids({ search: { subjects: [{ type: 'Job', id: 't-2' }] } })).toEqual([])
        expect(ids({ search: {} })).toEqual([])
        expect(ids({ verbs: ['personal-data.export-downloaded'] })).toEqual([])
    })

    it('leaves failed sign-ins out unless the filter asks, whatever its verbs or search name', () => {
        const signIns = [
            row({ id: 'in', at: '2026-12-04T10:00:00Z', action: 'sign-in.succeeded' }),
            row({ id: 'refused', at: '2026-12-05T10:00:00Z', action: 'sign-in.failed' }),
        ]
        const listed = (filter: Parameters<typeof filterAuditRowsInMemory>[2]) =>
            filterAuditRowsInMemory(signIns, { orgId: 'org-a' }, filter).map((r) => r.id)
        const group = [...FRAMEWORK_AUDIT_GROUPS['sign-ins']]
        expect(listed({})).toEqual(['in'])
        expect(listed({ verbs: group })).toEqual(['in'])
        expect(listed({ verbs: ['sign-in.failed'] })).toEqual([])
        expect(listed({ search: { verbs: ['sign-in.failed'] } })).toEqual([])
        expect(listed({ failedSignIns: false })).toEqual(['in'])
        expect(listed({ failedSignIns: true })).toEqual(['refused', 'in'])
        expect(listed({ failedSignIns: true, verbs: ['sign-in.failed'] })).toEqual(['refused'])
    })
})
