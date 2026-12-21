import { describe, expect, test } from 'vitest'
import {
    type AbilityActor,
    type Credential,
    type MachineActor,
    type MachineCredentialKind,
    type PersonCredentialKind,
    defineAbilitiesFor,
    principalIdOf,
} from './abilities'
import type { Role } from './roles'

// Low-entropy, readable fixture ids only (gitleaks): no hex runs, no UUIDs.
const ORG_A = 'org-a'
const ORG_B = 'org-b'

function machine(kind: MachineCredentialKind = 'service-key', overrides: Partial<MachineActor> = {}): MachineActor {
    return {
        kind: 'machine',
        credential: { kind, id: 'key-1' },
        principalId: `${kind}:wharf`,
        activeOrgId: ORG_A,
        ...overrides,
    }
}

const ACTIONS = [
    'create',
    'read',
    'update',
    'delete',
    'manage',
    'erase',
    'export',
    'approve',
    'pause',
    'resume',
    'cancel',
    'download',
] as const

/**
 * A person actor; a SESSION unless the test says otherwise, since that is what the person rules assume.
 * It takes any fields and CASTS, so a test can also build the shapes the type forbids (a possibly-true
 * `manageAll` with no session credential) and prove the run time refuses them as well.
 */
function actor(overrides: { role: Role; [field: string]: unknown }): AbilityActor {
    return {
        credential: { kind: 'session', id: null },
        userId: 'user-1',
        restricted: false,
        activeOrgId: ORG_A,
        manageAll: false,
        ...overrides,
    } as AbilityActor
}

// The FRAMEWORK base subjects. An app's own subjects and their rules are
// tested through the same defineAbilitiesFor in src/app-config/abilities.test.ts (ADR-0012 seam).
describe('defineAbilitiesFor', () => {
    describe('Job', () => {
        test('a guest (not restricted) may create and read jobs in the active org', () => {
            const ability = defineAbilitiesFor(actor({ role: 'guest' }))
            expect(ability.can('create', { type: 'Job', orgId: ORG_A })).toBe(true)
            expect(ability.can('read', { type: 'Job', orgId: ORG_A })).toBe(true)
        })

        test('a restricted member may read but not create jobs', () => {
            const ability = defineAbilitiesFor(actor({ role: 'restricted', restricted: true }))
            expect(ability.can('read', { type: 'Job', orgId: ORG_A })).toBe(true)
            expect(ability.can('create', { type: 'Job', orgId: ORG_A })).toBe(false)
        })

        test('jobs have no update/delete/manage rule', () => {
            const ability = defineAbilitiesFor(actor({ role: 'admin' }))
            for (const action of ['update', 'delete', 'manage'] as const) {
                expect(ability.can(action, { type: 'Job', orgId: ORG_A })).toBe(false)
            }
        })

        test('no job action reaches another org', () => {
            const ability = defineAbilitiesFor(actor({ role: 'member', activeOrgId: ORG_A }))
            for (const action of ['create', 'read'] as const) {
                expect(ability.can(action, { type: 'Job', orgId: ORG_B })).toBe(false)
            }
        })

        test('a job with no org (null/absent) is never in-scope', () => {
            const ability = defineAbilitiesFor(actor({ role: 'admin' }))
            expect(ability.can('read', { type: 'Job', orgId: null })).toBe(false)
            expect(ability.can('read', { type: 'Job' })).toBe(false)
        })
    })

    describe('Membership', () => {
        test('only org managers (admin, staff) may create/manage memberships in the active org', () => {
            for (const role of ['admin', 'staff'] as const) {
                const ability = defineAbilitiesFor(actor({ role }))
                expect(ability.can('create', { type: 'Membership', orgId: ORG_A })).toBe(true)
                expect(ability.can('manage', { type: 'Membership', orgId: ORG_A })).toBe(true)
            }
            for (const role of ['member', 'guest', 'restricted'] as const) {
                const ability = defineAbilitiesFor(actor({ role }))
                expect(ability.can('create', { type: 'Membership', orgId: ORG_A })).toBe(false)
                expect(ability.can('manage', { type: 'Membership', orgId: ORG_A })).toBe(false)
            }
        })

        test('any member of the org may read memberships', () => {
            const ability = defineAbilitiesFor(actor({ role: 'member' }))
            expect(ability.can('read', { type: 'Membership', orgId: ORG_A })).toBe(true)
        })

        test('a manager cannot manage memberships in an org they are not acting in', () => {
            const ability = defineAbilitiesFor(actor({ role: 'admin', activeOrgId: ORG_A }))
            expect(ability.can('create', { type: 'Membership', orgId: ORG_B })).toBe(false)
        })
    })

    describe('Membership: team management (safeinsights/sssb#123)', () => {
        const target = (memberRole: Role, extra: Record<string, unknown> = {}) => ({
            type: 'Membership' as const,
            orgId: ORG_A,
            ownerId: 'user-2',
            memberRole,
            ...extra,
        })

        test("an admin changes anyone else's role to any role with standing, and removes anyone else", () => {
            const ability = defineAbilitiesFor(actor({ role: 'admin' }))
            for (const from of ['admin', 'staff', 'member', 'guest', 'restricted'] as const) {
                for (const to of ['admin', 'staff', 'member', 'guest', 'restricted'] as const) {
                    expect(ability.can('update', target(from, { grantRole: to }))).toBe(true)
                }
                expect(ability.can('update', target(from, { grantRole: 'none' }))).toBe(false)
                expect(ability.can('delete', target(from))).toBe(true)
            }
        })

        test('staff never acts on an admin, and never grants admin', () => {
            const ability = defineAbilitiesFor(actor({ role: 'staff' }))
            expect(ability.can('update', target('admin', { grantRole: 'member' }))).toBe(false)
            expect(ability.can('delete', target('admin'))).toBe(false)
            expect(ability.can('update', target('member', { grantRole: 'admin' }))).toBe(false)
            expect(ability.can('update', target('member', { grantRole: 'staff' }))).toBe(true)
            expect(ability.can('delete', target('guest'))).toBe(true)
        })

        test('nobody changes or removes themselves, admin included', () => {
            const ability = defineAbilitiesFor(actor({ role: 'admin', userId: 'user-1' }))
            expect(ability.can('update', target('admin', { ownerId: 'user-1', grantRole: 'member' }))).toBe(false)
            expect(ability.can('delete', target('admin', { ownerId: 'user-1' }))).toBe(false)
        })

        test('a member, guest or restricted person manages no one', () => {
            for (const role of ['member', 'guest', 'restricted'] as const) {
                const ability = defineAbilitiesFor(actor({ role }))
                expect(ability.can('update', target('guest', { grantRole: 'guest' }))).toBe(false)
                expect(ability.can('delete', target('guest'))).toBe(false)
            }
        })

        test('a change or removal that does not say whose, which rank, or what role is denied', () => {
            const ability = defineAbilitiesFor(actor({ role: 'admin' }))
            expect(ability.can('update', { type: 'Membership', orgId: ORG_A })).toBe(false)
            expect(ability.can('delete', { type: 'Membership', orgId: ORG_A })).toBe(false)
            expect(ability.can('update', target('member'))).toBe(false)
            expect(ability.can('update', { ...target('member', { grantRole: 'guest' }), ownerId: '' })).toBe(false)
            expect(ability.can('delete', { type: 'Membership', orgId: ORG_A, ownerId: 'user-2' })).toBe(false)
            expect(ability.can('delete', target('superuser' as Role))).toBe(false)
        })

        test('no change reaches another org', () => {
            const ability = defineAbilitiesFor(actor({ role: 'admin', activeOrgId: ORG_A }))
            expect(ability.can('update', target('member', { orgId: ORG_B, grantRole: 'guest' }))).toBe(false)
            expect(ability.can('delete', target('member', { orgId: ORG_B }))).toBe(false)
        })

        test('an invitation offers only a role the inviter may grant; one that names none is judged as before', () => {
            const admin = defineAbilitiesFor(actor({ role: 'admin' }))
            const staff = defineAbilitiesFor(actor({ role: 'staff' }))
            expect(admin.can('create', { type: 'Membership', orgId: ORG_A, grantRole: 'admin' })).toBe(true)
            expect(staff.can('create', { type: 'Membership', orgId: ORG_A, grantRole: 'admin' })).toBe(false)
            expect(staff.can('create', { type: 'Membership', orgId: ORG_A, grantRole: 'member' })).toBe(true)
            expect(admin.can('create', { type: 'Membership', orgId: ORG_A, grantRole: 'none' })).toBe(false)
            expect(staff.can('create', { type: 'Membership', orgId: ORG_A })).toBe(true)
        })

        test('a token or an email changes no membership, as for every administrative subject', () => {
            const ability = defineAbilitiesFor(
                actor({ role: 'admin', credential: { kind: 'inbound-email', id: 'mail-1' } }),
            )
            expect(ability.can('update', target('member', { grantRole: 'guest' }))).toBe(false)
            expect(ability.can('delete', target('member'))).toBe(false)
        })
    })

    describe('Org', () => {
        test('managers may update/manage the active org; non-managers may only read', () => {
            const manager = defineAbilitiesFor(actor({ role: 'staff' }))
            expect(manager.can('update', { type: 'Org', orgId: ORG_A })).toBe(true)
            expect(manager.can('manage', { type: 'Org', orgId: ORG_A })).toBe(true)

            const plain = defineAbilitiesFor(actor({ role: 'member' }))
            expect(plain.can('read', { type: 'Org', orgId: ORG_A })).toBe(true)
            expect(plain.can('update', { type: 'Org', orgId: ORG_A })).toBe(false)
            expect(plain.can('manage', { type: 'Org', orgId: ORG_A })).toBe(false)
        })
    })

    describe('User', () => {
        test('a user may update only themselves', () => {
            const ability = defineAbilitiesFor(actor({ role: 'member', userId: 'user-1' }))
            expect(ability.can('update', { type: 'User', ownerId: 'user-1' })).toBe(true)
            expect(ability.can('update', { type: 'User', ownerId: 'user-2' })).toBe(false)
        })

        test('self-update is independent of org (no orgId needed)', () => {
            const ability = defineAbilitiesFor(actor({ role: 'restricted', restricted: true, userId: 'user-1' }))
            expect(ability.can('update', { type: 'User', ownerId: 'user-1' })).toBe(true)
        })
    })

    describe('User: erase and export (safeinsights/sssb#101)', () => {
        // The fixture's policy: `selfErase: 'request'`, `selfExport: true` (abilities-personal-data-policy.test.ts
        // varies it).
        test('a person may erase themselves and ask for a copy of their own data, never anyone else', () => {
            const ability = defineAbilitiesFor(actor({ role: 'member', userId: 'user-1' }))
            for (const action of ['erase', 'export'] as const) {
                expect(ability.can(action, { type: 'User', ownerId: 'user-1' }), action).toBe(true)
                expect(ability.can(action, { type: 'User', ownerId: 'user-2' }), action).toBe(false)
                expect(ability.can(action, { type: 'User' }), `${action}, no owner`).toBe(false)
            }
        })

        test('no role erases another person: a team admin cannot, an operator (manageAll) can', () => {
            for (const role of ['admin', 'staff'] as const) {
                const ability = defineAbilitiesFor(actor({ role, userId: 'user-1' }))
                expect(ability.can('erase', { type: 'User', ownerId: 'user-2', orgId: ORG_A }), role).toBe(false)
                expect(ability.can('export', { type: 'User', ownerId: 'user-2', orgId: ORG_A }), role).toBe(false)
            }
            const operator = defineAbilitiesFor(actor({ role: 'admin', manageAll: true }))
            expect(operator.can('erase', { type: 'User', ownerId: 'user-2' })).toBe(true)
            expect(operator.can('export', { type: 'User', ownerId: 'user-2' })).toBe(true)
        })

        test('the other actions on a person stay denied', () => {
            const ability = defineAbilitiesFor(actor({ role: 'admin', userId: 'user-1' }))
            for (const action of [
                'create',
                'read',
                'delete',
                'manage',
                'approve',
                'pause',
                'resume',
                'cancel',
            ] as const) {
                expect(ability.can(action, { type: 'User', ownerId: 'user-1' }), action).toBe(false)
            }
        })
    })

    describe('PersonalDataRequest (safeinsights/sssb#101)', () => {
        const request = (
            requestState: string,
            overrides: { orgId?: string; ownerId?: string; requestedBy?: string | null } = {},
        ) =>
            ({
                type: 'PersonalDataRequest',
                orgId: ORG_A,
                ownerId: 'user-9',
                requestedBy: 'user-9',
                requestState,
                ...overrides,
            }) as const
        const STATES = ['requested', 'held', 'paused', 'running', 'settling', 'done', 'cancelled', 'blocked', 'expired']

        test('a team admin may pause a held request in their own org, and do nothing else', () => {
            for (const role of ['admin', 'staff'] as const) {
                const ability = defineAbilitiesFor(actor({ role }))
                for (const state of STATES) {
                    expect(ability.can('pause', request(state)), `${role} pause ${state}`).toBe(state === 'held')
                }
                expect(ability.can('pause', request('held', { orgId: ORG_B })), `${role}, other org`).toBe(false)
                expect(ability.can('pause', { type: 'PersonalDataRequest', requestState: 'held' }), 'no org').toBe(
                    false,
                )
                for (const action of ACTIONS.filter((action) => action !== 'pause')) {
                    expect(ability.can(action, request('held')), `${role} ${action}`).toBe(false)
                }
            }
        })

        test('a team admin may not pause an erasure of themselves, whoever started it', () => {
            for (const role of ['admin', 'staff'] as const) {
                const ability = defineAbilitiesFor(actor({ role, userId: 'user-9' }))
                expect(ability.can('pause', request('held')), `${role}, self-started`).toBe(false)
                expect(ability.can('pause', request('held', { requestedBy: 'user-op' })), `${role}, operator`).toBe(
                    false,
                )
            }
        })

        test('a member who is not an org manager may not pause', () => {
            for (const role of ['member', 'guest', 'restricted'] as const) {
                expect(defineAbilitiesFor(actor({ role })).can('pause', request('held')), role).toBe(false)
            }
        })

        test('the person may cancel their own request while it is requested or held, and nothing else', () => {
            const ability = defineAbilitiesFor(actor({ role: 'member', userId: 'user-9' }))
            for (const state of STATES) {
                expect(ability.can('cancel', request(state)), `cancel ${state}`).toBe(
                    state === 'requested' || state === 'held',
                )
            }
            // Wherever they act from: the request is theirs, not the team's.
            expect(ability.can('cancel', request('held', { orgId: ORG_B }))).toBe(true)
            expect(ability.can('cancel', request('held', { ownerId: 'user-1' }))).toBe(false)
            for (const action of ['approve', 'pause', 'resume', 'read', 'update', 'delete', 'manage'] as const) {
                expect(ability.can(action, request('held')), action).toBe(false)
            }
        })

        test('the person may not cancel an erasure an operator started: the operators cancel that one', () => {
            const ability = defineAbilitiesFor(actor({ role: 'member', userId: 'user-9' }))
            for (const state of ['requested', 'held']) {
                expect(ability.can('cancel', request(state, { requestedBy: 'user-op' })), state).toBe(false)
                expect(ability.can('cancel', request(state, { requestedBy: null })), `${state}, unsaid`).toBe(false)
            }
            const withoutStarter = {
                type: 'PersonalDataRequest',
                orgId: ORG_A,
                ownerId: 'user-9',
                requestState: 'held',
            } as const
            expect(ability.can('cancel', withoutStarter), 'absent').toBe(false)
            const operator = defineAbilitiesFor(actor({ role: 'admin', manageAll: true, activeOrgId: ORG_B }))
            expect(operator.can('cancel', request('held', { requestedBy: 'user-op' }))).toBe(true)
        })

        test('only the person a copy is about may download it: never an operator, a team admin or anyone else', () => {
            // The state is the service's to judge (`downloadExport`): the rule is about who.
            const person = defineAbilitiesFor(actor({ role: 'member', userId: 'user-9' }))
            for (const state of STATES) expect(person.can('download', request(state)), state).toBe(true)
            expect(person.can('download', request('done', { ownerId: 'user-1' })), "another's").toBe(false)
            expect(person.can('download', { type: 'PersonalDataRequest', requestState: 'done' }), 'no owner').toBe(
                false,
            )
            // Standing is not asked: a fixed org source's `none` still owns their copy.
            const placed = defineAbilitiesFor(actor({ role: 'none', userId: 'user-9' }))
            expect(placed.can('download', request('done')), 'no standing').toBe(true)
            // The operators may ask for anyone's copy (`export` on the User) and do anything else to a request, but never
            // download one that is not their own, in any org: the rule is decided before manageAll.
            const operator = defineAbilitiesFor(actor({ role: 'admin', manageAll: true, activeOrgId: ORG_B }))
            expect(operator.can('export', { type: 'User', ownerId: 'user-9' })).toBe(true)
            for (const state of STATES)
                expect(operator.can('download', request(state)), `operator ${state}`).toBe(false)
            expect(operator.can('download', request('done', { orgId: ORG_B })), 'operator, own org').toBe(false)
            expect(operator.can('download', request('done', { ownerId: 'user-1' })), 'their own').toBe(true)
            for (const role of ['admin', 'staff'] as const) {
                expect(defineAbilitiesFor(actor({ role })).can('download', request('done')), role).toBe(false)
            }
        })

        test('the operators (manageAll) may approve, pause, resume and cancel in any state', () => {
            const operator = defineAbilitiesFor(actor({ role: 'admin', manageAll: true, activeOrgId: ORG_B }))
            for (const action of ['approve', 'pause', 'resume', 'cancel'] as const) {
                for (const state of STATES) {
                    expect(operator.can(action, request(state)), `${action} ${state}`).toBe(true)
                }
            }
        })
    })

    describe('AgreementAcceptance (self-only)', () => {
        test('a user may create/read only their OWN acceptance, even when restricted', () => {
            const ability = defineAbilitiesFor(actor({ role: 'restricted', restricted: true, userId: 'user-1' }))
            expect(ability.can('create', { type: 'AgreementAcceptance', ownerId: 'user-1' })).toBe(true)
            expect(ability.can('read', { type: 'AgreementAcceptance', ownerId: 'user-1' })).toBe(true)
        })

        test('a user may not accept on behalf of someone else', () => {
            const ability = defineAbilitiesFor(actor({ role: 'admin', userId: 'user-1' }))
            expect(ability.can('create', { type: 'AgreementAcceptance', ownerId: 'user-2' })).toBe(false)
        })

        test('update/delete/manage are denied (acceptances are append-only, accept-for-self only)', () => {
            const ability = defineAbilitiesFor(actor({ role: 'admin', userId: 'user-1' }))
            for (const action of ['update', 'delete', 'manage'] as const) {
                expect(ability.can(action, { type: 'AgreementAcceptance', ownerId: 'user-1' })).toBe(false)
            }
        })
    })

    describe('WebhookEndpoint (org-admin only)', () => {
        test('only org managers may read, create, update or delete an endpoint (safeinsights/sssb#1115)', () => {
            for (const role of ['admin', 'staff'] as const) {
                const manager = defineAbilitiesFor(actor({ role }))
                for (const action of ['read', 'create', 'update', 'delete'] as const) {
                    expect(manager.can(action, { type: 'WebhookEndpoint', orgId: ORG_A }), `${role} ${action}`).toBe(
                        true,
                    )
                    expect(manager.can(action, { type: 'WebhookEndpoint', orgId: 'org-other' }), action).toBe(false)
                }
            }
            // A plain member reads no endpoint: its URL may carry the receiver's credential.
            const plain = defineAbilitiesFor(actor({ role: 'member' }))
            for (const action of ['read', 'create', 'update', 'delete'] as const) {
                expect(plain.can(action, { type: 'WebhookEndpoint', orgId: ORG_A }), action).toBe(false)
            }
        })
    })

    describe('system-managed subjects have no per-actor rule', () => {
        test('JobSchedule / WebhookDelivery / InboundEmail are denied every action', () => {
            const ability = defineAbilitiesFor(actor({ role: 'admin' }))
            for (const type of ['JobSchedule', 'WebhookDelivery', 'InboundEmail'] as const) {
                for (const action of ['create', 'read', 'update', 'delete', 'manage'] as const) {
                    expect(ability.can(action, { type, orgId: ORG_A })).toBe(false)
                }
            }
        })
    })

    describe('manageAll (reserved staff-org superpower)', () => {
        test('short-circuits every rule to allow', () => {
            const god = defineAbilitiesFor(actor({ role: 'restricted', restricted: true, manageAll: true }))
            expect(god.can('create', { type: 'Job', orgId: ORG_B })).toBe(true)
            expect(god.can('manage', { type: 'Membership', orgId: ORG_B })).toBe(true)
            expect(god.can('update', { type: 'User', ownerId: 'user-2' })).toBe(true)
        })

        test('is off by default so it changes nothing this slice', () => {
            const ability = defineAbilitiesFor(actor({ role: 'restricted', restricted: true }))
            expect(ability.can('create', { type: 'Job', orgId: ORG_A })).toBe(false)
        })
    })

    test('cannot is the negation of can', () => {
        const ability = defineAbilitiesFor(actor({ role: 'restricted', restricted: true }))
        expect(ability.cannot('create', { type: 'Job', orgId: ORG_A })).toBe(true)
        expect(ability.cannot('read', { type: 'Job', orgId: ORG_A })).toBe(false)
    })

    test('a value that is not a well-formed person is denied everything, rather than judged as one', () => {
        // A machine that lost its `kind` (a cast, a value rehydrated from storage): judged as a person it
        // had no role and an undefined `restricted`, and `!restricted` let it update dockets and create jobs.
        const lostKind = {
            credential: { kind: 'service-key', id: 'key-1' },
            principalId: 'service-key:wharf',
            activeOrgId: ORG_A,
        } as unknown as AbilityActor
        const asLost = defineAbilitiesFor(lostKind)
        expect(asLost.can('update', { type: 'Docket', orgId: ORG_A })).toBe(false)
        expect(asLost.can('create', { type: 'Job', orgId: ORG_A })).toBe(false)
        // ...and so is a person with a role the ladder does not have, or a `restricted` that is not a boolean.
        // `0` and not a truthy string: a truthy `restricted` is refused by `!restricted` anyway, so only a
        // FALSY non-boolean shows the shape check itself is what refuses it.
        for (const malformed of [actor({ role: 'owner' as Role }), actor({ role: 'member', restricted: 0 })]) {
            expect(defineAbilitiesFor(malformed).can('create', { type: 'Job', orgId: ORG_A })).toBe(false)
        }
        expect(defineAbilitiesFor(actor({ role: 'member' })).can('create', { type: 'Job', orgId: ORG_A })).toBe(true)
    })

    test('an actor whose fields live on a prototype is judged by those fields, not by an empty copy of it', () => {
        // A restricted admin, three ways. The plain object is refused authoring; the same person as a
        // class with getters, or built with Object.create, must be refused too. A spread copies own
        // enumerable fields only, so judging `{ ...actor }` saw neither `restricted` nor `userId`.
        const fields = {
            credential: { kind: 'session', id: null },
            userId: 'user-1',
            role: 'admin',
            restricted: true,
            activeOrgId: ORG_A,
            manageAll: false,
        } as const
        class Getters {
            get credential() {
                return fields.credential
            }
            get userId() {
                return fields.userId
            }
            get role() {
                return fields.role
            }
            get restricted() {
                return fields.restricted
            }
            get activeOrgId() {
                return fields.activeOrgId
            }
            get manageAll() {
                return fields.manageAll
            }
        }
        const shapes: [string, AbilityActor][] = [
            ['plain', { ...fields }],
            ['class with getters', new Getters()],
            ['Object.create', Object.create(fields) as AbilityActor],
        ]
        for (const [name, shape] of shapes) {
            const ability = defineAbilitiesFor(shape)
            expect(ability.can('create', { type: 'Job', orgId: ORG_A }), `${name}: create Job`).toBe(false)
            expect(ability.can('create', { type: 'Docket', orgId: ORG_A }), `${name}: create Docket`).toBe(false)
            // Self-only, with no ownerId: an undefined owner must not equal an unread userId.
            expect(ability.can('update', { type: 'User' }), `${name}: update User, no owner`).toBe(false)
            // ...and each is still the person it is: reading its own team's jobs is allowed.
            expect(ability.can('read', { type: 'Job', orgId: ORG_A }), `${name}: read Job`).toBe(true)
        }
    })

    // A PERSON who came through a credential other than a session (an inbound email, a personal token):
    // the same rules as a session, except that the staff superpower is a session's alone, and
    // administration takes a session unless the app widens it.
    describe('a person with a non-session credential', () => {
        const badge = { kind: 'fixture-badge', id: 'badge-1' } as const

        test('is judged by the same person rules as a session', () => {
            const ability = defineAbilitiesFor(actor({ role: 'member', credential: badge }))
            expect(ability.can('create', { type: 'Job', orgId: ORG_A })).toBe(true)
            expect(ability.can('create', { type: 'Membership', orgId: ORG_A })).toBe(false)
            expect(ability.can('read', { type: 'Notification', ownerId: 'user-1' })).toBe(true)
        })

        test('acting on oneself (User) takes a session: an erasure cannot be undone, and a copy is all of it', () => {
            const self = { type: 'User', ownerId: 'user-1' } as const
            const as = (credential?: Credential<PersonCredentialKind>) =>
                defineAbilitiesFor(actor({ role: 'member', credential }))
            for (const action of ['update', 'erase', 'export'] as const) {
                expect(as({ kind: 'session', id: null }).can(action, self), `session ${action}`).toBe(true)
                expect(as(badge).can(action, self), `badge ${action}`).toBe(false)
                expect(as({ kind: 'inbound-email', id: 'email-1' }).can(action, self), `email ${action}`).toBe(false)
                expect(as(undefined).can(action, self), `unstated ${action}`).toBe(false)
            }
        })

        test("a personal-data request's actions take a session too", () => {
            const held = {
                type: 'PersonalDataRequest',
                orgId: ORG_A,
                ownerId: 'user-1',
                requestedBy: 'user-1',
                requestState: 'held',
            } as const
            // Their own to cancel; a team member's to pause (nobody pauses their own).
            const teammates = { ...held, ownerId: 'user-2', requestedBy: 'user-2' } as const
            const viaBadge = defineAbilitiesFor(actor({ role: 'admin', credential: badge }))
            expect(viaBadge.can('pause', teammates)).toBe(false)
            expect(viaBadge.can('cancel', held)).toBe(false)
            const viaSession = defineAbilitiesFor(actor({ role: 'admin' }))
            expect(viaSession.can('pause', teammates)).toBe(true)
            expect(viaSession.can('cancel', held)).toBe(true)
            // A copy of their data: through a session, never a token or an email, widened or not.
            const done = { ...held, requestState: 'done' } as const
            expect(viaSession.can('download', done)).toBe(true)
            expect(viaBadge.can('download', done)).toBe(false)
            expect(
                defineAbilitiesFor(actor({ role: 'admin', credential: { kind: 'inbound-email', id: 'e' } })).can(
                    'download',
                    done,
                ),
            ).toBe(false)
            expect(defineAbilitiesFor(actor({ role: 'admin', credential: undefined })).can('download', done)).toBe(
                false,
            )
        })

        test("never wields manageAll, whatever the actor says: it is a STATED session's power, enforced here", () => {
            for (const credential of [badge, { kind: 'inbound-email', id: 'email-1' }] as const) {
                const ability = defineAbilitiesFor(actor({ role: 'admin', manageAll: true, credential }))
                expect(ability.can('manage', { type: 'Membership', orgId: ORG_B }), credential.kind).toBe(false)
                expect(ability.can('update', { type: 'User', ownerId: 'user-2' }), credential.kind).toBe(false)
            }
            // A literal that states NO credential is not read as a session either.
            const unstated = defineAbilitiesFor(actor({ role: 'admin', manageAll: true, credential: undefined }))
            expect(unstated.can('manage', { type: 'Membership', orgId: ORG_B })).toBe(false)
            // The control: the same actor stating a session credential does wield it.
            const session = defineAbilitiesFor(
                actor({ role: 'admin', manageAll: true, credential: { kind: 'session', id: null } }),
            )
            expect(session.can('manage', { type: 'Membership', orgId: ORG_B })).toBe(true)
        })

        test('administration takes a session, except where the app widened it to this kind', () => {
            // Fixture: `nonSessionAdministration = { WebhookEndpoint: ['fixture-badge'] }`.
            const admin = (credential?: Credential<PersonCredentialKind>) =>
                defineAbilitiesFor(actor({ role: 'admin', credential }))
            const session = admin({ kind: 'session', id: null })
            const viaBadge = admin(badge)
            const viaEmail = admin({ kind: 'inbound-email', id: 'email-1' })
            const unstated = admin(undefined)
            for (const [type, action] of [
                ['Membership', 'create'],
                ['Membership', 'manage'],
                ['Org', 'update'],
                ['WebhookEndpoint', 'create'],
            ] as const) {
                expect(session.can(action, { type, orgId: ORG_A }), `session ${action} ${type}`).toBe(true)
                expect(viaEmail.can(action, { type, orgId: ORG_A }), `email ${action} ${type}`).toBe(false)
                expect(unstated.can(action, { type, orgId: ORG_A }), `unstated ${action} ${type}`).toBe(false)
                // The widened subject passes for the badge, and only that one.
                expect(viaBadge.can(action, { type, orgId: ORG_A }), `badge ${action} ${type}`).toBe(
                    type === 'WebhookEndpoint',
                )
            }
            // Widening reaches the subject's OWN rule, it does not replace it: a badge-holding member is
            // still no org manager.
            expect(
                defineAbilitiesFor(actor({ role: 'member', credential: badge })).can('create', {
                    type: 'WebhookEndpoint',
                    orgId: ORG_A,
                }),
            ).toBe(false)
            // Reads are not administration.
            expect(viaEmail.can('read', { type: 'Membership', orgId: ORG_A })).toBe(true)
        })

        test('accepting terms takes a session: a legal act a person makes in a browser', () => {
            const own = { type: 'AgreementAcceptance', ownerId: 'user-1' } as const
            const as = (credential?: Credential<PersonCredentialKind>) =>
                defineAbilitiesFor(actor({ role: 'member', credential }))
            expect(as({ kind: 'session', id: null }).can('create', own)).toBe(true)
            expect(as(badge).can('create', own)).toBe(false)
            expect(as({ kind: 'inbound-email', id: 'email-1' }).can('create', own)).toBe(false)
            expect(as(undefined).can('create', own)).toBe(false)
            // Reading one's own acceptance is not the act.
            expect(as(badge).can('read', own)).toBe(true)
        })

        test("the app's rules see the credential kind, which is where narrowing by kind lives", () => {
            // The fixture's Docket rule: delete takes a session; a badge may file and edit, not remove.
            const viaBadge = defineAbilitiesFor(actor({ role: 'member', credential: badge }))
            const viaSession = defineAbilitiesFor(actor({ role: 'member', credential: { kind: 'session', id: null } }))
            expect(viaBadge.can('create', { type: 'Docket', orgId: ORG_A })).toBe(true)
            expect(viaBadge.can('delete', { type: 'Docket', orgId: ORG_A })).toBe(false)
            expect(viaSession.can('delete', { type: 'Docket', orgId: ORG_A })).toBe(true)
        })
    })

    // MACHINE actors: judged by a separate, deny-by-default table — the framework's for base subjects,
    // the seam's appMachineAbilityRules for the app's own. Under the fixture seam that grants exactly
    // one thing: a `fixture-intake` machine may create a Docket in its own org.
    describe('machine actors', () => {
        test("a service-key machine may read and update (report status on) its own org's jobs, nothing more", () => {
            const ability = defineAbilitiesFor(machine())
            expect(ability.can('read', { type: 'Job', orgId: ORG_A })).toBe(true)
            expect(ability.can('update', { type: 'Job', orgId: ORG_A })).toBe(true)
            for (const action of ['create', 'delete', 'manage'] as const) {
                expect(ability.can(action, { type: 'Job', orgId: ORG_A }), action).toBe(false)
            }
        })

        test("a service-key machine reaches no other org's job, and no org-less one", () => {
            const ability = defineAbilitiesFor(machine())
            expect(ability.can('update', { type: 'Job', orgId: ORG_B })).toBe(false)
            expect(ability.can('read', { type: 'Job', orgId: ORG_B })).toBe(false)
            expect(ability.can('update', { type: 'Job', orgId: null })).toBe(false)
        })

        test("the job grant is SSSB's service keys' alone: an app's machine gets no job power", () => {
            const ability = defineAbilitiesFor(machine('fixture-intake'))
            for (const action of ACTIONS) {
                expect(ability.can(action, { type: 'Job', orgId: ORG_A }), action).toBe(false)
            }
        })

        test('every other base subject is denied every action, even in its own org', () => {
            const types = [
                'Membership',
                'Org',
                'User',
                'JobSchedule',
                'WebhookEndpoint',
                'WebhookDelivery',
                'InboundEmail',
                'Notification',
                'NotificationPref',
                'AgreementAcceptance',
                'PersonalDataRequest',
            ] as const
            for (const kind of ['service-key', 'fixture-intake'] as const) {
                const ability = defineAbilitiesFor(machine(kind))
                for (const type of types) {
                    for (const action of ACTIONS) {
                        expect(ability.can(action, { type, orgId: ORG_A }), `${kind} ${action} ${type}`).toBe(false)
                    }
                }
            }
        })

        test('a machine has no self: a self-only subject owned by its own principal id is still denied', () => {
            const robot = machine()
            const ability = defineAbilitiesFor(robot)
            for (const type of [
                'User',
                'Notification',
                'NotificationPref',
                'AgreementAcceptance',
                'PersonalDataRequest',
            ] as const) {
                for (const action of ACTIONS) {
                    expect(ability.can(action, { type, ownerId: robot.principalId }), `${action} ${type}`).toBe(false)
                }
            }
        })

        test('the staff superpower cannot be smuggled onto a machine', () => {
            // A MachineActor has no manageAll field, so only a cast can put one there; the machine table
            // never reads it. The same grant on a PERSON allows everything (the manageAll suite above).
            const smuggled = { ...machine(), manageAll: true, role: 'admin' } as MachineActor
            const ability = defineAbilitiesFor(smuggled)
            expect(ability.can('manage', { type: 'Membership', orgId: ORG_B })).toBe(false)
            expect(ability.can('create', { type: 'Job', orgId: ORG_A })).toBe(false)
        })

        test("app subjects go to the seam's machine rules, never to the person rules", () => {
            // The fixture's PERSON rule lets any non-restricted member update or delete a docket; its
            // MACHINE rule lets only a `fixture-intake` machine create one. So each answer below shows
            // which table was asked.
            const intake = defineAbilitiesFor(machine('fixture-intake'))
            expect(intake.can('create', { type: 'Docket', orgId: ORG_A })).toBe(true)
            expect(intake.can('create', { type: 'Docket', orgId: ORG_B })).toBe(false)
            for (const action of ['read', 'update', 'delete', 'manage'] as const) {
                expect(intake.can(action, { type: 'Docket', orgId: ORG_A }), action).toBe(false)
            }
            const serviceKey = defineAbilitiesFor(machine())
            expect(serviceKey.can('create', { type: 'Docket', orgId: ORG_A })).toBe(false)
        })

        test('cannot is the negation of can for a machine too', () => {
            const ability = defineAbilitiesFor(machine())
            expect(ability.cannot('update', { type: 'Job', orgId: ORG_A })).toBe(false)
            expect(ability.cannot('create', { type: 'Job', orgId: ORG_A })).toBe(true)
        })
    })

    test('principalIdOf records a person by user id and a machine by its kind-qualified id', () => {
        expect(principalIdOf(actor({ role: 'member', userId: 'user-1' }))).toBe('user-1')
        expect(principalIdOf(machine('fixture-intake', { principalId: 'fixture-intake:crane' }))).toBe(
            'fixture-intake:crane',
        )
    })
})

// A team's audit trail, read as a list (safeinsights/sssb#473): its admins and staff, and operators through the staff
// org; never a member, a person without standing, another org's admin, or a machine; and nothing but a read.
describe('AuditEvent', () => {
    const trail = { type: 'AuditEvent' as const, orgId: ORG_A }

    test('its admins and staff may read the trail of their own org', () => {
        for (const role of ['admin', 'staff'] as const) {
            expect(defineAbilitiesFor(actor({ role })).can('read', trail)).toBe(true)
            expect(defineAbilitiesFor(actor({ role })).can('read', { ...trail, orgId: ORG_B })).toBe(false)
        }
    })

    test('a member, a guest, a restricted person and a person without standing may not', () => {
        for (const role of ['member', 'guest', 'restricted', 'none'] as const)
            expect(defineAbilitiesFor(actor({ role, restricted: role === 'restricted' })).can('read', trail)).toBe(
                false,
            )
    })

    test('an operator may, through the staff org', () => {
        expect(defineAbilitiesFor(actor({ role: 'member', manageAll: true })).can('read', trail)).toBe(true)
    })

    test('no one may do anything else to it, and no machine may read it', () => {
        for (const action of ACTIONS.filter((a) => a !== 'read'))
            expect(defineAbilitiesFor(actor({ role: 'admin' })).can(action, trail)).toBe(false)
        for (const kind of ['service-key', 'fixture-intake'] as const)
            expect(defineAbilitiesFor(machine(kind)).can('read', trail)).toBe(false)
    })
})

describe('PersonalToken', () => {
    const own = { type: 'PersonalToken' as const, ownerId: 'user-1', orgId: ORG_A }

    test('its owner, through a session, may mint, list and revoke their own, and do nothing else with it', () => {
        for (const role of ['admin', 'member', 'restricted', 'none'] as const) {
            const ability = defineAbilitiesFor(actor({ role, restricted: role === 'restricted' || role === 'none' }))
            for (const action of ['create', 'read', 'delete'] as const) expect(ability.can(action, own)).toBe(true)
            for (const action of ['update', 'manage', 'erase'] as const) expect(ability.can(action, own)).toBe(false)
        }
    })

    test("nobody acts on another person's token, nor on one naming no owner", () => {
        const ability = defineAbilitiesFor(actor({ role: 'admin' }))
        for (const action of ['create', 'read', 'delete'] as const) {
            expect(ability.can(action, { ...own, ownerId: 'user-2' })).toBe(false)
            expect(ability.can(action, { ...own, ownerId: '' })).toBe(false)
            expect(ability.can(action, { type: 'PersonalToken', orgId: ORG_A })).toBe(false)
        }
    })

    test("an operator's manageAll reaches no one else's token: it is decided before the superpower", () => {
        const operator = defineAbilitiesFor(actor({ role: 'admin', manageAll: true }))
        expect(operator.can('manage', { type: 'Org', orgId: ORG_B })).toBe(true)
        for (const action of ['create', 'read', 'delete'] as const) {
            expect(operator.can(action, { ...own, ownerId: 'user-2' })).toBe(false)
        }
    })

    test("a token or an email never mints, lists or revokes its own person's tokens (safeinsights/sssb#1011)", () => {
        for (const kind of ['api-token', 'inbound-email', 'fixture-badge'] as const) {
            const ability = defineAbilitiesFor(actor({ role: 'admin', credential: { kind, id: 'c-1' } }))
            for (const action of ['create', 'read', 'delete'] as const) expect(ability.can(action, own)).toBe(false)
            // The token presenting itself included.
            expect(ability.can('delete', { ...own, id: 'c-1' } as typeof own)).toBe(false)
        }
        // An actor that states no credential is no session either.
        for (const action of ['create', 'read', 'delete'] as const) {
            expect(defineAbilitiesFor(actor({ role: 'admin', credential: undefined })).can(action, own)).toBe(false)
        }
    })

    test('a machine may do nothing with one', () => {
        for (const action of ['create', 'read', 'delete'] as const) {
            expect(defineAbilitiesFor(machine()).can(action, own)).toBe(false)
        }
    })
})
