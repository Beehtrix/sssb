import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import type { SeedPerson } from '@sssb/app-config/seed'
import type { AuditEntry } from '../components/simulator/events-app'
import type { PersonalDataPolicy } from '../core/personal-data'
import { FRAMEWORK_EXPORT_COLUMNS, FRAMEWORK_EXPORT_SECTIONS } from '../core/personal-data-copy'
import {
    approveErasure,
    buildDemoArchive,
    buildSelfView,
    type DemoErasedPerson,
    type DemoPersonalDataRequest,
    type PersonalDataSources,
    downloadExport,
    erasureOf,
    holdRecipients,
    isOperator,
    pauseErasure,
    PersonalDataRefused,
    requestErasure,
    requestExport,
} from './personal-data-twin'

/**
 * The twin's rules without the world: who may move a request, what an erasure does to each table, who is told, and
 * what a copy holds. The world-level flows (the clock, the screens' views) are world-personal-data.test.tsx's.
 */

const person = (id: string, orgSlug: string, role: SeedPerson['memberships'][number]['role']): SeedPerson => ({
    id,
    name: `Name ${id}`,
    email: `${id}@example.test`,
    locale: 'en',
    tenantSlug: 'harbor',
    memberships: [{ orgSlug, role }],
    restricted: false,
})

// `steward` is the fixture's operator org.
const opOne = person('op-one', 'steward', 'admin')
const opTwo = person('op-two', 'steward', 'admin')
const admin = person('team-admin', 'depot', 'admin')
const member = person('team-member', 'depot', 'member')
const everyone = [opOne, opTwo, admin, member]

const actorIn = (who: SeedPerson, orgSlug: string) => ({ person: who, orgSlug })
const policy: PersonalDataPolicy = {
    selfErase: 'request',
    holdDays: 3,
    notifyDuringHold: 'team-admins',
    selfExport: true,
}
const NOW = Date.parse('2026-03-01T10:00:00.000Z')
const DAY_MS = 86_400_000

const codeOf = (action: () => unknown): string | undefined => {
    try {
        action()
    } catch (error) {
        return error instanceof PersonalDataRefused ? error.code : 'other'
    }
    return undefined
}

describe('who is an operator', () => {
    it('is a member of the operator org, acting in it', () => {
        expect(isOperator(actorIn(opOne, 'steward'))).toBe(true)
        expect(isOperator(actorIn(admin, 'depot'))).toBe(false)
        // An operator acting in another team is a team member there, not an operator.
        expect(
            isOperator(
                actorIn(
                    { ...opOne, memberships: [...opOne.memberships, { orgSlug: 'depot', role: 'admin' }] },
                    'depot',
                ),
            ),
        ).toBe(false)
        // A role without standing wields nothing.
        expect(isOperator(actorIn(person('nobody', 'steward', 'none'), 'steward'))).toBe(false)
    })
})

describe('an erasure of an operator', () => {
    it('is never paused by the person, nor by another operator unless it is not theirs', () => {
        const started = requestErasure([], {
            actor: actorIn(opOne, 'steward'),
            subject: opTwo,
            by: 'operator',
            nowMs: NOW,
            policy,
        })
        const open = started.requests
        // Nobody pauses an erasure of themselves, an operator included (manageAll would pass the ability check).
        expect(
            codeOf(() =>
                pauseErasure(open, {
                    actor: actorIn(opTwo, 'steward'),
                    requestId: started.request.id,
                    reason: 'other',
                    people: everyone,
                }),
            ),
        ).toBe('forbidden')
        // Another operator may.
        expect(
            pauseErasure(open, {
                actor: actorIn(opOne, 'steward'),
                requestId: started.request.id,
                reason: 'other',
                people: everyone,
            }).request.state,
        ).toBe('paused')
    })

    it('is started by an operator only', () => {
        expect(
            codeOf(() =>
                requestErasure([], {
                    actor: actorIn(admin, 'depot'),
                    subject: member,
                    by: 'operator',
                    nowMs: NOW,
                    policy,
                }),
            ),
        ).toBe('forbidden')
        // A person asks for another person's erasure as themselves: refused.
        expect(
            codeOf(() =>
                requestErasure([], { actor: actorIn(admin, 'depot'), subject: member, by: 'self', nowMs: NOW, policy }),
            ),
        ).toBe('forbidden')
    })

    it("converges on the open one, and an operator's start of a requested one approves it", () => {
        const own = requestErasure([], {
            actor: actorIn(member, 'depot'),
            subject: member,
            by: 'self',
            nowMs: NOW,
            policy,
        })
        expect(own.request.state).toBe('requested')
        const again = requestErasure(own.requests, {
            actor: actorIn(member, 'depot'),
            subject: member,
            by: 'self',
            nowMs: NOW + 1,
            policy,
        })
        expect(again.request.id).toBe(own.request.id)
        expect(again.events).toEqual([])
        const approved = requestErasure(own.requests, {
            actor: actorIn(opOne, 'steward'),
            subject: member,
            by: 'operator',
            nowMs: NOW,
            policy,
        })
        expect(approved.request).toMatchObject({
            id: own.request.id,
            state: 'held',
            holdUntil: new Date(NOW + 3 * DAY_MS).toISOString(),
        })
        // As the service records it: the approval, naming the operator, then the hold (safeinsights/sssb#644).
        expect(approved.events.map((event) => (event.type === 'audit' ? event.verb : event.type))).toEqual([
            'personal-data.erasure-approved',
            'personal-data.erasure-held',
            'hold-notice',
        ])
        expect(approved.events[0]).toMatchObject({ actorId: opOne.id })
        // Approving a held one is the same request again, and says nothing.
        const twice = approveErasure(approved.requests, {
            actor: actorIn(opOne, 'steward'),
            requestId: own.request.id,
            nowMs: NOW,
            policy,
        })
        expect(twice.events).toEqual([])
    })

    it("records the person as the request's pseudonym, never their id", () => {
        const own = requestErasure([], {
            actor: actorIn(member, 'depot'),
            subject: member,
            by: 'self',
            nowMs: NOW,
            policy,
        })
        const audit = own.events.find((event) => event.type === 'audit')
        expect(audit).toMatchObject({ actorId: own.request.pseudonym })
    })
})

describe('what an erasure does to the tables', () => {
    const erased: DemoErasedPerson = {
        personId: 'gone',
        emails: ['gone@example.test'],
        pseudonym: 'erased:11111111-1111-4111-8111-111111111111',
        unlinked: 'erased:22222222-2222-4222-8222-222222222222',
    }
    const erase = erasureOf(erased)
    const entry = (over: Partial<AuditEntry>): AuditEntry => ({
        id: 'a',
        at: '2026-01-01T00:00:00.000Z',
        action: 'x',
        subjectType: 'Thing',
        subjectId: null,
        actorUserId: 'someone',
        ...over,
    })

    it("deletes their directory rows, and clears their address from another account's row, as the function does", () => {
        const sighting = (personId: string, email: string | null) => ({
            personId,
            orgSlug: 'depot',
            name: personId,
            email,
            firstSeenAt: 'first',
            lastSeenAt: 'last',
        })
        expect(
            erase.directory([
                sighting('gone', 'gone@example.test'),
                sighting('earlier-account', 'GONE@example.test'),
                sighting('someone', 'someone@example.test'),
            ]),
        ).toEqual([sighting('earlier-account', null), sighting('someone', 'someone@example.test')])
    })

    it("unlinks them in a webhook delivery's payload, as sssb_jsonb_replace_strings does, and leaves the rest", () => {
        const delivery = (payload: Record<string, unknown>) => ({
            id: 'd',
            endpointId: 'e',
            tenantSlug: 'harbor',
            orgSlug: 'depot',
            eventKind: 'ticket.assigned',
            payload: payload as never,
            status: 'pending',
            attemptCount: 0,
            nextAttemptAtMs: 0,
            lastError: null,
            createdAtMs: 0,
            deliveredAtMs: null,
            signature: null,
            body: null,
        })
        const [named, other] = erase.deliveries([
            delivery({ assignee: 'gone', by: { email: 'Gone@Example.test' }, note: 'gone' }),
            delivery({ assignee: 'someone' }),
        ])
        expect(named!.payload).toEqual({
            assignee: erased.unlinked,
            by: { email: erased.unlinked },
            note: erased.unlinked,
        })
        expect(other!.payload).toEqual({ assignee: 'someone' })
    })

    it("deletes the person's personal API tokens, and no one else's", () => {
        const token = (id: string, personId: string) => ({
            id,
            seq: 1,
            personId,
            orgSlug: 'depot',
            label: id,
            createdAt: 'made',
            expiresAt: null,
            lastUsedAt: null,
            revokedAt: null,
            revokedReason: null,
        })
        const rows = [token('mine', 'gone'), token('theirs', 'someone')]
        expect(erase.tokens(rows).map((row) => row.id)).toEqual(['theirs'])
        expect(erase.tokens(erase.tokens(rows))).toEqual(erase.tokens(rows))
    })

    it('puts the pseudonym where the audit trail names them, in details too, and is idempotent', () => {
        const rows = [
            entry({
                actorUserId: 'gone',
                subjectId: 'gone@example.test',
                detail: { who: 'GONE@example.test', n: 1, nested: { id: 'gone' } },
            }),
            entry({ actorUserId: 'other', subjectId: 'gone-not' }),
        ]
        const once = erase.audit(rows)
        expect(once[0]).toMatchObject({
            actorUserId: erased.pseudonym,
            subjectId: erased.pseudonym,
            detail: { who: erased.pseudonym, n: 1, nested: { id: erased.pseudonym } },
        })
        // Equality, never "contains": a different id that merely starts like theirs is untouched.
        expect(once[1]).toEqual(rows[1])
        expect(erase.audit(once)).toEqual(once)
    })

    it('keeps acceptances under the pseudonym, deletes their own notifications and preferences, and blanks mail they sent', () => {
        const accepted = [
            { agreementId: 'g', userId: 'gone', version: 1, acceptedAt: 'then' },
            { agreementId: 'g', userId: 'other', version: 1, acceptedAt: 'then' },
        ]
        expect(erase.acceptances(accepted)).toEqual([{ ...accepted[0], userId: erased.pseudonym }, accepted[1]])
        expect(erase.acceptances(erase.acceptances(accepted))).toEqual(erase.acceptances(accepted))

        const notifications = [
            {
                id: '1',
                recipientPersonId: 'gone',
                orgSlug: 'depot',
                kind: 'job.completed',
                payload: {},
                readAt: null,
                createdAt: 't',
            },
            {
                id: '2',
                recipientPersonId: 'other',
                orgSlug: 'depot',
                kind: 'personal-data.erasure-held',
                payload: { requestId: 'r', email: 'gone@example.test', holdUntil: '2026-01-01' },
                readAt: null,
                createdAt: 't',
            },
        ] as never
        const left = erase.notifications(notifications, 'running')
        expect(left).toHaveLength(1)
        expect(left[0]?.payload).toMatchObject({ email: erased.unlinked, requestId: 'r' })
        expect(erase.notifPrefs({ 'gone:depot': [], 'other:depot': [] })).toEqual({ 'other:depot': [] })

        const mail = [
            {
                id: 'm',
                toEmail: 'desk@example.test',
                fromEmail: 'Gone@example.test',
                subject: 'secret',
                status: 'handled',
                handler: null,
                error: 'boom',
                createdAt: 't',
                tenantSlug: 'harbor',
                orgSlug: 'depot',
            },
        ]
        expect(erase.inbound(mail)[0]).toMatchObject({ fromEmail: erased.unlinked, subject: '', error: null })
    })

    it('deletes the held notices of the running request, and only replaces the address in those of another', () => {
        const held = (id: string, requestId: string) => ({
            id,
            recipientPersonId: 'other',
            orgSlug: 'depot',
            kind: 'personal-data.erasure-held',
            payload: { requestId, email: 'gone@example.test', holdUntil: '2026-01-01' },
            readAt: null,
            createdAt: 't',
        })
        const rows = [held('a', 'running'), held('b', 'earlier')] as never
        const left = erase.notifications(rows, 'running')
        expect(left.map((row) => row.id)).toEqual(['b'])
        expect(left[0]?.payload).toMatchObject({ requestId: 'earlier', email: erased.unlinked })
        expect(erase.notifications(left, 'running')).toEqual(left)
    })

    it('revokes pending invitations to their address, and unlinks the jobs they started', () => {
        const invites = [
            { id: 'i1', email: 'Gone@Example.test', role: 'member', orgSlug: 'depot' },
            { id: 'i2', email: 'other@example.test', role: 'member', orgSlug: 'depot' },
        ]
        expect(erase.invites(invites).map((invite) => invite.id)).toEqual(['i2'])
        const jobs = [
            { id: 'j', requestedBy: 'gone' },
            { id: 'k', requestedBy: 'other' },
        ] as never
        expect(erase.jobs(jobs).map((job) => job.requestedBy)).toEqual([erased.unlinked, 'other'])
    })

    it('ends the request, forgets the person on it and their other requests, and deletes their copy', () => {
        const base: DemoPersonalDataRequest = {
            id: 'r1',
            kind: 'erase',
            state: 'held',
            tenantSlug: 'harbor',
            subjectPersonId: 'gone',
            subjectEmails: ['gone@example.test'],
            pseudonym: erased.pseudonym,
            unlinked: erased.unlinked,
            requestedBy: 'gone',
            pauseReason: null,
            holdUntil: 'then',
            expiresAt: null,
            orgSlug: 'depot',
            createdAt: 'then',
            archive: null,
        }
        const copy: DemoPersonalDataRequest = {
            ...base,
            id: 'r2',
            kind: 'export',
            state: 'done',
            archive: new Uint8Array([1]),
            pseudonym: null,
            unlinked: null,
        }
        const [done, gone] = erase.requests([base, copy], 'r1')
        expect(done).toMatchObject({
            state: 'done',
            subjectPersonId: null,
            subjectEmails: null,
            unlinked: null,
            requestedBy: erased.pseudonym,
        })
        expect(gone).toMatchObject({ state: 'expired', subjectPersonId: null, archive: null })
        expect(erase.requests([done as DemoPersonalDataRequest, gone as DemoPersonalDataRequest], 'r1')).toEqual([
            done,
            gone,
        ])
    })
})

describe('who is told of a hold', () => {
    const teamMate = person('mate', 'depot', 'staff')
    const people = [...everyone, teamMate]
    const told = (notifyDuringHold: PersonalDataPolicy['notifyDuringHold'], actorId: string | null) =>
        holdRecipients({ policy: { ...policy, notifyDuringHold }, subject: member, actorId, people })
            .map((to) => `${to.recipient.id}@${to.orgSlug}`)
            .sort()

    it("tells the person's team admins and the operators under team-admins, never the person or the actor", () => {
        expect(told('team-admins', null)).toEqual([
            'mate@depot',
            'op-one@steward',
            'op-two@steward',
            'team-admin@depot',
        ])
        expect(told('team-admins', 'op-one')).toEqual(['mate@depot', 'op-two@steward', 'team-admin@depot'])
        expect(told('team-admins', 'team-member')).not.toContain('team-member@depot')
    })

    it('tells the operators alone under operators, and nobody under none', () => {
        expect(told('operators', null)).toEqual(['op-one@steward', 'op-two@steward'])
        expect(told('none', null)).toEqual([])
    })
})

describe('a copy', () => {
    const t = (key: string, values: Record<string, string> = {}) =>
        `${key}${values['date'] ? ` ${values['date']}` : ''}`
    const sources = {
        person: member,
        name: 'Member Person',
        notifications: [],
        notifPrefs: {},
        acceptances: [{ agreementId: 'g', userId: 'team-member', version: 2, acceptedAt: 'then' }],
        agreements: [
            {
                id: 'g',
                tenantSlug: 'harbor',
                kind: 'tos' as const,
                version: 2,
                title: 'Terms',
                bodyMd: '',
                gating: 'advisory' as const,
            },
        ],
        audit: [
            {
                id: 'a',
                at: 'then',
                action: 'x',
                subjectType: 'T',
                subjectId: 's',
                actorUserId: 'team-member',
                orgSlug: 'depot',
            },
        ],
        jobs: [],
        inbound: [],
        tokens: [
            {
                id: 'token-1',
                seq: 1,
                personId: 'team-member',
                orgSlug: 'depot',
                label: 'laptop',
                createdAt: 'made',
                expiresAt: null,
                lastUsedAt: null,
                revokedAt: 'revoked',
                revokedReason: 'owner' as const,
            },
            {
                id: 'token-2',
                seq: 2,
                personId: 'someone-else',
                orgSlug: 'depot',
                label: 'theirs',
                createdAt: 'made',
                expiresAt: null,
                lastUsedAt: null,
                revokedAt: null,
                revokedReason: null,
            },
        ],
        directory: [
            {
                personId: 'team-member',
                orgSlug: 'depot',
                name: 'Member Person',
                email: 'team-member@example.test',
                firstSeenAt: 'first',
                lastSeenAt: 'last',
            },
            {
                personId: 'someone-else',
                orgSlug: 'depot',
                name: 'Someone Else',
                email: null,
                firstSeenAt: 'first',
                lastSeenAt: 'last',
            },
        ],
    }

    it('is a zip of the account, one file per section filed by team, and a README', () => {
        const zip = buildDemoArchive({ sources, locale: 'en', nowMs: NOW, t })
        const files = Object.fromEntries(
            Object.entries(unzipSync(zip)).map(([path, bytes]) => [path, strFromU8(bytes)]),
        )
        expect(Object.keys(files)).toContain('README.html')
        expect(JSON.parse(files['account.json'] ?? '')).toEqual({
            name: 'Member Person',
            emails: ['team-member@example.test'],
        })
        const activity = JSON.parse(files['sections/activity.json'] ?? '') as {
            teams: { team: { slug: string; name: string }; rows: unknown[] }[]
            rows: unknown[]
        }
        expect(activity.teams).toMatchObject([{ team: { slug: 'depot' }, rows: [{ action: 'x' }] }])
        expect(activity.rows).toEqual([])
        // The person's own directory rows, under the server's column names, and no one else's.
        const directory = JSON.parse(files['sections/peopleDirectory.json'] ?? '') as {
            teams: { team: { slug: string }; rows: unknown[] }[]
        }
        expect(directory.teams).toMatchObject([{ team: { slug: 'depot' } }])
        expect(directory.teams[0]!.rows).toEqual([
            {
                org_id: 'depot',
                name: 'Member Person',
                email: 'team-member@example.test',
                first_seen_at: 'first',
                last_seen_at: 'last',
            },
        ])
        // The person's own tokens, in the server's columns: no id, no text, no hash, and no one else's.
        const tokens = JSON.parse(files['sections/personalTokens.json'] ?? '') as {
            teams: { team: { slug: string }; rows: unknown[] }[]
        }
        expect(tokens.teams).toMatchObject([{ team: { slug: 'depot' } }])
        expect(tokens.teams[0]!.rows).toEqual([
            {
                org_id: 'depot',
                label: 'laptop',
                created_at: 'made',
                expires_at: null,
                last_used_at: null,
                revoked_at: 'revoked',
                revoked_reason: 'owner',
            },
        ])
        expect(files['README.html']).toContain('readme.made 2026-03-01')
    })

    it("holds exactly the server's columns in every section, and no other person's data (a payload, a subject id)", () => {
        const full: PersonalDataSources = {
            ...sources,
            notifications: [
                {
                    id: 'n1',
                    recipientPersonId: 'team-member',
                    orgSlug: 'depot',
                    kind: 'org.invited',
                    payload: { email: 'invitee@example.test', role: 'member', orgName: 'Depot' },
                    readAt: null,
                    createdAt: 'then',
                },
            ],
            notifPrefs: { 'team-member:depot': [{ kind: 'org.invited', channel: 'email', enabled: false }] },
            audit: [{ ...sources.audit[0]!, subjectId: 'another-person-id' }],
            jobs: [
                {
                    id: 'j1',
                    kind: 'export',
                    status: 'completed',
                    tenantSlug: 'harbor',
                    orgSlug: 'depot',
                    createdAt: 'made',
                    error: null,
                    timeline: [{ status: 'completed', at: 'ended' }],
                    requestedBy: 'team-member',
                },
            ],
            inbound: [
                {
                    id: 'm1',
                    toEmail: 'harbor.depot+desk@in.example.test',
                    fromEmail: 'team-member@example.test',
                    subject: 'Hi',
                    status: 'processed',
                    handler: 'desk',
                    error: null,
                    createdAt: 'sent',
                    tenantSlug: 'harbor',
                    orgSlug: 'depot',
                },
            ],
        }
        const files = Object.fromEntries(
            Object.entries(unzipSync(buildDemoArchive({ sources: full, locale: 'en', nowMs: NOW, t }))).map(
                ([path, bytes]) => [path, strFromU8(bytes)],
            ),
        )
        const judged: string[] = []
        for (const name of FRAMEWORK_EXPORT_SECTIONS) {
            const file = JSON.parse(files[`sections/${name}.json`] ?? '') as {
                teams: { rows: Record<string, unknown>[] }[]
                rows: Record<string, unknown>[]
            }
            const rows = [...file.teams.flatMap((group) => group.rows), ...file.rows]
            if (rows.length > 0) judged.push(name)
            for (const row of rows) expect(Object.keys(row), name).toEqual([...FRAMEWORK_EXPORT_COLUMNS[name]])
        }
        // Every section the demo keeps rows for was judged; it keeps none for schedules and webhook endpoints.
        expect(judged).toEqual(
            FRAMEWORK_EXPORT_SECTIONS.filter((name) => name !== 'schedules' && name !== 'webhookEndpoints'),
        )
        const copy = Object.values(files).join('\n')
        expect(copy).not.toContain('invitee@example.test')
        expect(copy).not.toContain('another-person-id')
    })

    it("is made for the person alone: an operator's own download never reaches theirs", () => {
        const made = requestExport([], {
            actor: actorIn(opOne, 'steward'),
            subject: member,
            by: 'operator',
            nowMs: NOW,
            policy,
            makeArchive: () => new Uint8Array([1, 2, 3]),
            hasStorage: true,
        })
        expect(made.request).toMatchObject({ state: 'done', expiresAt: new Date(NOW + 7 * DAY_MS).toISOString() })
        expect(made.events.map((event) => event.type)).toEqual(['audit', 'audit', 'export-ready'])
        // The operator, the other operator and a stranger all get what a missing copy gets.
        for (const actor of [actorIn(opOne, 'steward'), actorIn(opTwo, 'steward'), actorIn(admin, 'depot')]) {
            expect(codeOf(() => downloadExport(made.requests, { actor, requestId: made.request.id, nowMs: NOW }))).toBe(
                'not-found',
            )
        }
        expect(
            downloadExport(made.requests, { actor: actorIn(member, 'depot'), requestId: made.request.id, nowMs: NOW })
                .archive,
        ).toEqual(new Uint8Array([1, 2, 3]))
        // And not once it has expired.
        expect(
            codeOf(() =>
                downloadExport(made.requests, {
                    actor: actorIn(member, 'depot'),
                    requestId: made.request.id,
                    nowMs: NOW + 7 * DAY_MS,
                }),
            ),
        ).toBe('conflict')
    })

    it('is refused where the app keeps no storage, as the server answers 501, and never offered (storage `none`)', () => {
        let made = 0
        const makeArchive = () => {
            made += 1
            return new Uint8Array([1])
        }
        for (const [actor, by, subject] of [
            [actorIn(member, 'depot'), 'self', member],
            [actorIn(opOne, 'steward'), 'operator', member],
        ] as const) {
            expect(
                codeOf(() =>
                    requestExport([], { actor, subject, by, nowMs: NOW, policy, makeArchive, hasStorage: false }),
                ),
            ).toBe('unavailable')
        }
        expect(made, 'nothing is made').toBe(0)
        const offers = (hasStorage: boolean) =>
            buildSelfView({ actor: actorIn(member, 'depot'), policy, requests: [], nowMs: NOW, hasStorage }).offers
        expect(offers(false).export).toBe(false)
        expect(offers(true).export).toBe(policy.selfExport)
    })
})
