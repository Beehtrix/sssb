import { staffOrgSlug } from '@sssb/app-config/abilities'
import { describe, expect, test, vi } from 'vitest'
import type { AuthUser } from '../ports/auth'
import { ForbiddenError } from '../ports/errors'
import type { ServiceIdentity } from '../service-auth/verify'
import { type AbilityActor, defineAbilitiesFor } from '../core/abilities'
import type { OrgIdentity } from '../db/org-lookup'
import { noteNoOrgForSlug, noteOrgRow, noteTenantRow } from '../db/session-org'
import type { MemberStanding } from '../ports/auth'
import {
    abilityActorFromCredential,
    abilityActorFromService,
    abilityActorFromUser,
    authorize,
    canInActiveOrg,
    machineActor,
} from './authorize'

// This suite covers the authz choke point over FRAMEWORK subjects (Job, Membership) and the staff
// manage-all mechanism. The choke point's enforcement of an APP's own subjects is exercised app-side,
// in each app's src/app-config/authorize.test.ts — the seam that registers them (ADR-0012).
//
// `staffOrgSlug` is IMPORTED from the seam rather than written as a literal, so this file asserts on
// whatever the seam says the operator org is (`steward` under the fixture) and the two cannot drift.

// Low-entropy, readable fixture ids/slugs only (gitleaks): no hex, no UUIDs, no token-like values.
//
// The rows a route's lookups would have read (`tenantIdForSlug`, `orgIdForSlug`), so an org id such as 'org-a' names
// the session's active org exactly when the session's slug is that row's (safeinsights/sssb#377): 'org-a' is
// 'team-a', 'org-b' is 'team-b' and 'org-staff' the operator org, all in 'tenant-a'; 'org-a-elsewhere' is a 'team-a'
// of another tenant.
noteTenantRow({ id: 'tenant-a-row', slug: 'tenant-a' })
noteTenantRow({ id: 'tenant-b-row', slug: 'tenant-b' })
noteOrgRow({ id: 'org-a', tenantId: 'tenant-a-row', slug: 'team-a' })
noteOrgRow({ id: 'org-b', tenantId: 'tenant-a-row', slug: 'team-b' })
noteOrgRow({ id: 'org-staff', tenantId: 'tenant-a-row', slug: staffOrgSlug })
noteOrgRow({ id: 'org-a-elsewhere', tenantId: 'tenant-b-row', slug: 'team-a' })

function user(overrides: Partial<AuthUser> = {}): AuthUser {
    return {
        id: 'user-1',
        name: 'Member One',
        email: 'member.one@example.test',
        emailVerified: true,
        role: 'member',
        locale: 'en',
        tenantSlug: 'tenant-a',
        orgSlug: 'team-a',
        restricted: false,
        ...overrides,
    }
}

describe('abilityActorFromUser', () => {
    test('maps the AuthUser fields; manageAll is false when NOT acting in the staff org', () => {
        // The default fixture's active org is 'team-a', not the staff org, so manageAll stays off.
        const actor = abilityActorFromUser(user({ role: 'admin', restricted: true }), 'org-a')
        expect(actor).toEqual({
            kind: 'person',
            credential: { kind: 'session', id: null },
            userId: 'user-1',
            role: 'admin',
            restricted: true,
            activeOrgId: 'org-a',
            manageAll: false,
        })
    })

    test('manageAll is true when the ACTIVE org is the staff org (activation by wielding)', () => {
        const actor = abilityActorFromUser(user({ role: 'admin', orgSlug: staffOrgSlug }), 'org-staff')
        expect(actor.manageAll).toBe(true)
    })

    test('activation is by ACTIVE org, not rank — even a plain member acting AS the staff org wields it', () => {
        const actor = abilityActorFromUser(user({ role: 'member', orgSlug: staffOrgSlug }), 'org-staff')
        expect(actor.manageAll).toBe(true)
    })

    test('except for a person with no standing (role none), whom a fixed org source may place in the staff org', () => {
        const actor = abilityActorFromUser(user({ role: 'none', restricted: true, orgSlug: staffOrgSlug }), 'org-staff')
        expect(actor.manageAll).toBe(false)
    })
})

describe('staff manage-all', () => {
    // Managing a membership in org-c — a foreign org the actor is not acting in. Only the staff-org
    // superpower (manageAll) can reach it; an ordinary admin cannot (not sameOrg).
    const foreign = { type: 'Membership', orgId: 'org-c' } as const

    test('acting in the staff org authorizes an action the actor would otherwise be denied', () => {
        const olive = user({ orgSlug: staffOrgSlug, role: 'admin' })
        expect(() => authorize(olive, 'org-staff', 'manage', foreign)).not.toThrow()
    })

    test('the SAME actor in a non-staff active org has no such power (activation is by wielding)', () => {
        // Not acting in the staff org → the ordinary sameOrg rule applies → denied (foreign org).
        expect(() => authorize(user({ orgSlug: 'org-a', role: 'admin' }), 'org-a', 'manage', foreign)).toThrow(
            ForbiddenError,
        )
    })

    test('a staff-org actor can do everything IN-APP via canInActiveOrg (manage-all in the active org)', () => {
        const olive = user({ orgSlug: staffOrgSlug, role: 'admin' })
        expect(canInActiveOrg(olive, 'create', 'Job')).toBe(true)
        expect(canInActiveOrg(olive, 'manage', 'Org')).toBe(true)
    })
})

describe('authorize', () => {
    test('returns void (does not throw) when the action is allowed', () => {
        expect(() => authorize(user(), 'org-a', 'create', { type: 'Job', orgId: 'org-a' })).not.toThrow()
    })

    test('throws ForbiddenError when the action is denied', () => {
        const restricted = user({ role: 'restricted', restricted: true })
        expect(() => authorize(restricted, 'org-a', 'create', { type: 'Job', orgId: 'org-a' })).toThrow(ForbiddenError)
    })

    test('the ForbiddenError message names the action and subject', () => {
        const restricted = user({ role: 'restricted', restricted: true })
        expect(() => authorize(restricted, 'org-a', 'create', { type: 'Job', orgId: 'org-a' })).toThrow(
            'cannot create Job',
        )
    })

    test('denies when the subject org differs from the passed active org', () => {
        expect(() => authorize(user(), 'org-a', 'create', { type: 'Job', orgId: 'org-b' })).toThrow(ForbiddenError)
    })

    test('a non-manager cannot create a Membership (the org/invite 403 path)', () => {
        expect(() =>
            authorize(user({ role: 'member' }), 'org-a', 'create', { type: 'Membership', orgId: 'org-a' }),
        ).toThrow(ForbiddenError)
    })

    test('a manager may create a Membership', () => {
        expect(() =>
            authorize(user({ role: 'staff' }), 'org-a', 'create', { type: 'Membership', orgId: 'org-a' }),
        ).not.toThrow()
    })
})

describe("the org is the session's active org (safeinsights/sssb#377)", () => {
    // An admin of team-a, whose role would let them create a Job and manage Memberships in whatever org they are judged.
    const admin = user({ role: 'admin' })

    test("accepts the session's slug and the id of its row in the session's tenant", () => {
        expect(() => authorize(admin, 'team-a', 'create', { type: 'Job', orgId: 'team-a' })).not.toThrow()
        expect(() => authorize(admin, 'org-a', 'create', { type: 'Job', orgId: 'org-a' })).not.toThrow()
        expect(abilityActorFromUser(admin, 'org-a').activeOrgId).toBe('org-a')
    })

    test("refuses another org's id, with its own subject, as a request could name it", () => {
        // The hole: judged with team-a's admin role in org-b, the person would pass org-b's sameOrg rules.
        expect(() => authorize(admin, 'org-b', 'manage', { type: 'Membership', orgId: 'org-b' })).toThrow(
            ForbiddenError,
        )
        expect(() => authorize(admin, 'org-b', 'create', { type: 'Job', orgId: 'org-b' })).toThrow(
            "not the session's active org",
        )
    })

    test("refuses another org's slug", () => {
        expect(() => authorize(admin, 'team-b', 'create', { type: 'Job', orgId: 'team-b' })).toThrow(ForbiddenError)
    })

    test('refuses an id no kit lookup resolved, such as one an app read for itself', () => {
        expect(() => authorize(admin, 'org-unread', 'create', { type: 'Job', orgId: 'org-unread' })).toThrow(
            ForbiddenError,
        )
    })

    test('refuses the id of an org of the same slug in another tenant, and any id for a tenant no lookup read', () => {
        expect(() => authorize(admin, 'org-a-elsewhere', 'read', { type: 'Job', orgId: 'org-a-elsewhere' })).toThrow(
            ForbiddenError,
        )
        const unreadTenant = user({ role: 'admin', tenantSlug: 'tenant-unread' })
        expect(() => authorize(unreadTenant, 'org-a', 'read', { type: 'Job', orgId: 'org-a' })).toThrow(ForbiddenError)
        // Its own slug still names its active org.
        expect(() => authorize(unreadTenant, 'team-a', 'read', { type: 'Job', orgId: 'team-a' })).not.toThrow()
    })

    test('the operator org is reached only by acting in it: a session elsewhere cannot borrow its manage-all', () => {
        const foreign = { type: 'Membership', orgId: 'org-c' } as const
        expect(() => authorize(admin, 'org-staff', 'manage', foreign)).toThrow("not the session's active org")
        expect(() => authorize(admin, staffOrgSlug, 'manage', foreign)).toThrow("not the session's active org")
    })

    test("refuses a slug that is also the id of another org's row (a slug is free text)", () => {
        noteOrgRow({ id: 'team-z', tenantId: 'tenant-a-row', slug: 'team-y' })
        const z = user({ role: 'admin', orgSlug: 'team-z' })
        expect(() => authorize(z, 'team-z', 'manage', { type: 'Membership', orgId: 'team-z' })).toThrow(ForbiddenError)
    })

    // A slug can name another org over time: app_user may delete an org and create another under its slug, and an
    // operator may rename one. The id a slug counts for is the latest a lookup read for it, never an earlier one.
    test("counts only the id the latest lookup of the session's slug read, so a reused slug drops the old org", () => {
        noteTenantRow({ id: 'tenant-r-row', slug: 'tenant-r' })
        noteOrgRow({ id: 'org-old', tenantId: 'tenant-r-row', slug: 'team-r' })
        const r = user({ role: 'admin', tenantSlug: 'tenant-r', orgSlug: 'team-r' })
        expect(() => authorize(r, 'org-old', 'manage', { type: 'Membership', orgId: 'org-old' })).not.toThrow()
        // the old org deleted, and a new one made under its slug: the session's own lookup reads the new row
        noteOrgRow({ id: 'org-new', tenantId: 'tenant-r-row', slug: 'team-r' })
        expect(() => authorize(r, 'org-old', 'manage', { type: 'Membership', orgId: 'org-old' })).toThrow(
            ForbiddenError,
        )
        expect(() => authorize(r, 'org-new', 'manage', { type: 'Membership', orgId: 'org-new' })).not.toThrow()
        // the slug read and found missing: no id counts for it until a lookup reads one again
        noteNoOrgForSlug('tenant-r-row', 'team-r')
        expect(() => authorize(r, 'org-new', 'manage', { type: 'Membership', orgId: 'org-new' })).toThrow(
            ForbiddenError,
        )
    })

    // The refusal's body is the same whatever the cause; the server's log says when the cause is a row this process
    // never read, which is what an app's own query or a lookup cached across requests looks like.
    test("says in the log, once per id, when the org or the session's tenant was never read in this process", () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const said = () => warn.mock.calls.map((call) => String(call[0]))
        try {
            // An org id, shaped as one (a low-entropy one), that no lookup read: named in the log, once.
            const id = '11111111-2222-3333-4444-555555555555'
            const unreadOrg = () => authorize(admin, id, 'read', { type: 'Job', orgId: id })
            expect(unreadOrg).toThrow("not the session's active org")
            expect(unreadOrg).toThrow("not the session's active org")
            expect(said()).toHaveLength(1)
            expect(said()[0]).toContain(`no kit lookup in this process has read the org id ${id}`)
            expect(said()[0]).toContain("'use cache'")

            // Anything else a route hands it may be text a request sent: never written to the log, and said at most
            // once per process however many there are (an earlier test may already have said it).
            const before = said().length
            for (const junk of ['org-never-read', 'forged\nSSSB line', 'x'.repeat(5_000)]) {
                expect(() => authorize(admin, junk, 'read', { type: 'Job', orgId: junk })).toThrow(ForbiddenError)
            }
            expect(said().length - before).toBeLessThanOrEqual(1)
            for (const line of said()) expect(line).not.toMatch(/org-never-read|forged|xxxx/)

            const unreadTenant = user({ role: 'admin', tenantSlug: 'tenant-never-read' })
            expect(() => authorize(unreadTenant, 'org-a', 'read', { type: 'Job', orgId: 'org-a' })).toThrow(
                ForbiddenError,
            )
            expect(said().at(-1)).toContain("the session's tenant (tenant-never-read) has not been read")
            const after = said().length

            // another org's id, which a lookup did read: an ordinary refusal, nothing to explain
            expect(() => authorize(admin, 'org-b', 'read', { type: 'Job', orgId: 'org-b' })).toThrow(ForbiddenError)
            expect(said()).toHaveLength(after)
        } finally {
            warn.mockRestore()
        }
    })

    test("drops an org's old slug once it is read under a new one, so a later org of that slug cannot reach it", () => {
        noteTenantRow({ id: 'tenant-n-row', slug: 'tenant-n' })
        noteOrgRow({ id: 'org-renamed', tenantId: 'tenant-n-row', slug: 'team-old' })
        // renamed, and read under its new slug (by id, as a credential's lookup reads it)
        noteOrgRow({ id: 'org-renamed', tenantId: 'tenant-n-row', slug: 'team-new' })
        // a session in another org that has since taken the old slug, before any lookup has read that slug
        const later = user({ role: 'admin', tenantSlug: 'tenant-n', orgSlug: 'team-old' })
        expect(() => authorize(later, 'org-renamed', 'manage', { type: 'Membership', orgId: 'org-renamed' })).toThrow(
            ForbiddenError,
        )
        const renamed = user({ role: 'admin', tenantSlug: 'tenant-n', orgSlug: 'team-new' })
        expect(() =>
            authorize(renamed, 'org-renamed', 'manage', { type: 'Membership', orgId: 'org-renamed' }),
        ).not.toThrow()
    })

    test('a person without standing may be built in any org, where the org decides nothing', () => {
        // The kit's personal-data routes judge a person in no org in the operator org, where their request is recorded.
        const memberless = user({ role: 'none', restricted: true, orgSlug: '' })
        const placedOnly = user({ role: 'none', restricted: true, orgSlug: 'team-a' })
        for (const person of [memberless, placedOnly]) {
            for (const org of ['org-staff', 'org-b', staffOrgSlug]) {
                const actor = abilityActorFromUser(person, org)
                expect(actor.manageAll).toBe(false)
                const ability = defineAbilitiesFor(actor)
                expect(ability.can('read', { type: 'Membership', orgId: org })).toBe(false)
                expect(ability.can('manage', { type: 'Membership', orgId: 'org-c' })).toBe(false)
                expect(ability.can('read', { type: 'Job', orgId: org })).toBe(false)
                // Their own things stay theirs, in whatever org.
                expect(ability.can('erase', { type: 'User', ownerId: person.id })).toBe(true)
            }
        }
        // Standing is what the check binds: the same person as a member is refused outside their org.
        expect(() => abilityActorFromUser({ ...placedOnly, role: 'member', restricted: false }, 'org-b')).toThrow(
            ForbiddenError,
        )
    })

    test('abilityActorFromUser refuses as authorize does, so an actor built from a session carries only its org', () => {
        expect(() => abilityActorFromUser(admin, 'org-b')).toThrow(ForbiddenError)
    })
})

describe('canInActiveOrg', () => {
    test('true for a member creating a job in their active org (no orgId lookup needed)', () => {
        expect(canInActiveOrg(user({ role: 'member' }), 'create', 'Job')).toBe(true)
    })

    test('false for a restricted member creating a job (parity with authorize deny)', () => {
        expect(canInActiveOrg(user({ role: 'restricted', restricted: true }), 'create', 'Job')).toBe(false)
    })

    test('true for reading a job in the active org regardless of restriction', () => {
        expect(canInActiveOrg(user({ role: 'restricted', restricted: true }), 'read', 'Job')).toBe(true)
    })

    test('managership gates Membership create the same way', () => {
        expect(canInActiveOrg(user({ role: 'admin' }), 'create', 'Membership')).toBe(true)
        expect(canInActiveOrg(user({ role: 'member' }), 'create', 'Membership')).toBe(false)
    })
    // safeinsights/sssb#332: the real adapter reads a signed-in account with no active membership as the role `none`
    // with an `orgSlug` of '', and the anchor is that slug on both sides, so '' must not read as one org. Each role
    // here, `none` or not, is denied: the empty org alone refuses.
    test.each(['none', 'guest', 'member', 'admin'] as const)(
        "false for every org-scoped ability with an empty active org (role %s): '' is no org",
        (role) => {
            const memberless = user({ role, orgSlug: '' })
            for (const type of ['Job', 'Membership', 'Org', 'WebhookEndpoint', 'Docket'] as const) {
                for (const action of ['read', 'create', 'update', 'manage'] as const) {
                    expect(canInActiveOrg(memberless, action, type), `${action} ${type}`).toBe(false)
                }
            }
            expect(() => authorize(memberless, '', 'read', { type: 'Membership', orgId: '' })).toThrow(ForbiddenError)
        },
    )
})

// The NON-SESSION forms. Fixture vocabulary: `wharf` is the counterparty org whose service key calls,
// `fixture-intake` the one machine credential kind the fixture seam grants an app power to (a Docket create).
const wharfKey: ServiceIdentity = {
    kind: 'org-service',
    keyId: 'key-wharf-1',
    tenantId: 'tenant-harbor',
    tenantSlug: 'harbor',
    orgId: 'org-wharf',
    orgSlug: 'wharf',
}

describe('abilityActorFromService', () => {
    test("is a machine acting in the verified key's org, recorded as service-key:<org slug>, naming its key", () => {
        expect(abilityActorFromService(wharfKey)).toEqual({
            kind: 'machine',
            credential: { kind: 'service-key', id: 'key-wharf-1' },
            principalId: 'service-key:wharf',
            activeOrgId: 'org-wharf',
        })
    })
})

describe('abilityActorFromCredential (a person who arrived without a session)', () => {
    // A stand-in for the auth port's getMember over a world the test edits between calls: it counts
    // reads, so the suite can show the standing is read on EVERY call rather than remembered.
    function world(initial: Record<string, MemberStanding>) {
        const members = new Map(Object.entries(initial))
        let reads = 0
        return {
            members,
            reads: () => reads,
            auth: {
                getMember: async (orgSlug: string, userId: string) => {
                    reads += 1
                    return orgSlug === 'depot' ? (members.get(userId) ?? null) : null
                },
            },
        }
    }
    // Test-only: an OrgIdentity is branded so that only orgIdentityForSlug makes one; tests that run
    // without a database cast one here, deliberately.
    const orgIdentity = (id: string, slug: string) => ({ id, slug }) as OrgIdentity
    const depot = orgIdentity('org-depot', 'depot')
    const badge = { kind: 'fixture-badge', id: 'badge-7' } as const

    test('gives no standing to a credential issued before the membership began, past five minutes of skew (#1009)', async () => {
        const since = '2026-12-19T12:00:00.000Z'
        const w = world({ 'fixture-lead': { role: 'admin', restricted: false, memberSince: since } })
        const input = (issuedAt?: string) => ({
            userId: 'fixture-lead',
            org: depot,
            credential: badge,
            ...(issuedAt === undefined ? {} : { issuedAt }),
        })
        expect(await abilityActorFromCredential(w.auth, input('2026-12-19T11:54:59.000Z'))).toBeNull()
        expect(await abilityActorFromCredential(w.auth, input('2026-12-19T11:55:01.000Z'))).not.toBeNull()
        expect(await abilityActorFromCredential(w.auth, input('2026-12-20T00:00:00.000Z'))).not.toBeNull()
        // Either side unsaid, or unreadable: judged by membership alone.
        expect(await abilityActorFromCredential(w.auth, input())).not.toBeNull()
        expect(await abilityActorFromCredential(w.auth, input('not a time'))).not.toBeNull()
        w.members.set('fixture-lead', { role: 'admin', restricted: false })
        expect(await abilityActorFromCredential(w.auth, input('2000-01-01T00:00:00.000Z'))).not.toBeNull()
    })

    test('is the PERSON, with the standing the auth port reports and the credential that proved them', async () => {
        const w = world({ 'fixture-lead': { role: 'admin', restricted: false } })
        const actor = await abilityActorFromCredential(w.auth, {
            userId: 'fixture-lead',
            org: depot,
            credential: badge,
        })
        expect(actor).toEqual({
            kind: 'person',
            credential: badge,
            userId: 'fixture-lead',
            role: 'admin',
            restricted: false,
            activeOrgId: 'org-depot',
            manageAll: false,
        })
    })

    test('a person removed from the org has no actor on the very next call: their credential is dead', async () => {
        const w = world({ 'fixture-lead': { role: 'admin', restricted: false } })
        const input = { userId: 'fixture-lead', org: depot, credential: badge }
        const before = await abilityActorFromCredential(w.auth, input)
        expect(() => authorize(before!, 'create', { type: 'Docket', orgId: 'org-depot' })).not.toThrow()

        w.members.delete('fixture-lead')
        expect(await abilityActorFromCredential(w.auth, input)).toBeNull()
        expect(w.reads()).toBe(2)
    })

    test('a demotion takes effect on the next call (nothing is cached in, or derived from, the credential)', async () => {
        const w = world({ 'fixture-lead': { role: 'admin', restricted: false } })
        const input = { userId: 'fixture-lead', org: depot, credential: badge }
        // Webhook endpoints are the administrative subject the fixture lets a badge manage, so the admin
        // role is what decides here.
        const asAdmin = await abilityActorFromCredential(w.auth, input)
        expect(() => authorize(asAdmin!, 'create', { type: 'WebhookEndpoint', orgId: 'org-depot' })).not.toThrow()

        w.members.set('fixture-lead', { role: 'member', restricted: true })
        const demoted = await abilityActorFromCredential(w.auth, input)
        expect(() => authorize(demoted!, 'create', { type: 'WebhookEndpoint', orgId: 'org-depot' })).toThrow(
            ForbiddenError,
        )
        expect(() => authorize(demoted!, 'create', { type: 'Docket', orgId: 'org-depot' })).toThrow(ForbiddenError)
    })

    test('a member of ANOTHER org is no member here', async () => {
        const w = world({ 'fixture-lead': { role: 'admin', restricted: false } })
        const annex = orgIdentity('org-annex', 'annex')
        expect(
            await abilityActorFromCredential(w.auth, { userId: 'fixture-lead', org: annex, credential: badge }),
        ).toBeNull()
    })

    test('refuses to build from a session credential (a cast, or an app kind named `session`)', async () => {
        const w = world({ 'fixture-lead': { role: 'admin', restricted: false } })
        const session = { kind: 'session', id: 'x' } as unknown as typeof badge
        await expect(
            abilityActorFromCredential(w.auth, { userId: 'fixture-lead', org: depot, credential: session }),
        ).rejects.toThrow(/session/)
        expect(w.reads()).toBe(0)
    })

    test('never wields the staff superpower, even acting in the staff org', async () => {
        const w = world({})
        const steward = orgIdentity('org-steward', staffOrgSlug)
        w.auth.getMember = async () => ({ role: 'admin', restricted: false })
        const actor = await abilityActorFromCredential(w.auth, {
            userId: 'fixture-lead',
            org: steward,
            credential: badge,
        })
        expect(actor?.manageAll).toBe(false)
        expect(() => authorize(actor!, 'manage', { type: 'Membership', orgId: 'org-depot' })).toThrow(ForbiddenError)
    })
})

describe('machineActor', () => {
    test('qualifies the id by its credential kind and names the credential it presented', () => {
        const actor = machineActor({
            kind: 'fixture-intake',
            id: 'crane/7',
            credentialId: 'run-42',
            activeOrgId: 'org-depot',
        })
        expect(actor).toEqual({
            kind: 'machine',
            credential: { kind: 'fixture-intake', id: 'run-42' },
            principalId: 'fixture-intake:crane/7',
            activeOrgId: 'org-depot',
        })
        expect(machineActor({ kind: 'fixture-intake', id: 'crane', activeOrgId: 'org-depot' }).credential.id).toBeNull()
    })

    // The kind is typed to the app's machine kinds, so the bad values below are casts: they stand for an
    // app that REGISTERED a reserved or malformed kind, which the composed union cannot refuse.
    test("refuses SSSB's own kinds, so an app machine cannot pass for a service key, a person or a system writer", () => {
        for (const kind of ['service-key', 'session', 'inbound-email', 'system']) {
            expect(
                () => machineActor({ kind: kind as 'fixture-intake', id: 'x', activeOrgId: 'org-depot' }),
                kind,
            ).toThrow(/reserved/)
        }
    })

    test('refuses a kind that is not a lowercase slug (a `:` would make principal ids ambiguous)', () => {
        for (const kind of ['', 'Fixture', 'fixture:intake', 'fixture intake', '-fixture']) {
            expect(
                () => machineActor({ kind: kind as 'fixture-intake', id: 'x', activeOrgId: 'org-depot' }),
                kind,
            ).toThrow(/lowercase slug/)
        }
    })

    test('refuses an empty id or org (a programming error, never a 403)', () => {
        expect(() => machineActor({ kind: 'fixture-intake', id: '', activeOrgId: 'org-depot' })).toThrow(Error)
        expect(() => machineActor({ kind: 'fixture-intake', id: 'x', activeOrgId: '' })).toThrow(Error)
        expect(() => machineActor({ kind: 'fixture-intake', id: '', activeOrgId: 'org-depot' })).not.toThrow(
            ForbiddenError,
        )
    })
})

/** Whether an authorize call allows (no throw) or denies (ForbiddenError); anything else propagates. */
function allowed(call: () => void): boolean {
    try {
        call()
        return true
    } catch (error) {
        if (error instanceof ForbiddenError) return false
        throw error
    }
}

describe('authorize(actor, action, subject)', () => {
    test("a service caller may report status on its own org's job", () => {
        const actor = abilityActorFromService(wharfKey)
        expect(() => authorize(actor, 'update', { type: 'Job', orgId: 'org-wharf' })).not.toThrow()
    })

    test("a service caller is refused another org's job, with the usual message", () => {
        const actor = abilityActorFromService(wharfKey)
        expect(() => authorize(actor, 'update', { type: 'Job', orgId: 'org-depot' })).toThrow('cannot update Job')
    })

    test('a machine is refused what only people may do, in its own org', () => {
        const actor = abilityActorFromService(wharfKey)
        expect(() => authorize(actor, 'create', { type: 'Membership', orgId: 'org-wharf' })).toThrow(ForbiddenError)
        expect(() => authorize(actor, 'create', { type: 'Job', orgId: 'org-wharf' })).toThrow(ForbiddenError)
    })

    test("an app machine gets exactly what the seam's machine rules grant", () => {
        const intake = machineActor({ kind: 'fixture-intake', id: 'crane', activeOrgId: 'org-depot' })
        expect(() => authorize(intake, 'create', { type: 'Docket', orgId: 'org-depot' })).not.toThrow()
        expect(() => authorize(intake, 'update', { type: 'Docket', orgId: 'org-depot' })).toThrow(ForbiddenError)
        expect(() => authorize(intake, 'update', { type: 'Job', orgId: 'org-depot' })).toThrow(ForbiddenError)
    })

    test('a person holding a non-session credential is judged as their session would be on product subjects', () => {
        // Product subjects only: administration (Membership, Org, WebhookEndpoint) and accepting terms
        // (AgreementAcceptance) take a session, and
        // the staff org is a session's; both are the next cases.
        // The token's owner as abilityActorFromCredential builds them: the badge is the fixture's
        // personal-token shape. Ordinary rules answer exactly as for the same person's session.
        const owner = {
            kind: 'person',
            credential: { kind: 'fixture-badge', id: 'badge-7' },
            userId: 'user-1',
            role: 'member',
            restricted: false,
            activeOrgId: 'org-a',
            manageAll: false,
        } as const
        for (const subject of [
            { type: 'Job', orgId: 'org-a' },
            { type: 'Job', orgId: 'org-b' },
        ] as const) {
            expect(
                allowed(() => authorize(owner, 'create', subject)),
                `${subject.type} in ${subject.orgId}`,
            ).toBe(allowed(() => authorize(user({ role: 'member' }), 'org-a', 'create', subject)))
        }
        expect(allowed(() => authorize(owner, 'create', { type: 'Job', orgId: 'org-a' }))).toBe(true)
        expect(allowed(() => authorize(owner, 'create', { type: 'Membership', orgId: 'org-a' }))).toBe(false)
    })

    test('...and differs from the session acting in the staff org: only the session wields manage-all', () => {
        const foreign = { type: 'Membership', orgId: 'org-c' } as const
        const session = user({ orgSlug: staffOrgSlug, role: 'admin' })
        expect(allowed(() => authorize(session, 'org-staff', 'manage', foreign))).toBe(true)

        // Even an actor that CLAIMS manageAll is denied when its credential is not a session, or unstated.
        // Both shapes are type errors now (a possibly-true manageAll must state a session), so they are
        // cast: the point is that the run time refuses them as well.
        const asSession = abilityActorFromUser(session, 'org-staff')
        const viaBadge = {
            ...asSession,
            credential: { kind: 'fixture-badge', id: 'badge-7' },
        } as unknown as AbilityActor
        const unstated = { ...asSession, credential: undefined } as unknown as AbilityActor
        expect(asSession.manageAll).toBe(true)
        expect(allowed(() => authorize(viaBadge, 'manage', foreign))).toBe(false)
        expect(allowed(() => authorize(unstated, 'manage', foreign))).toBe(false)
    })
})
