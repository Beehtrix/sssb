// @vitest-environment node
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '../testing/tmp-dir'

// Team management's handlers (safeinsights/sssb#123) against the simulated world's auth port as an app gets it
// (`simulatedAuth`: the fake under the configured port's tenancy, binding and team checks) and the fake database,
// unmocked: the same throwaway data directory, mocked cookie jar and stubbed translator as ./invite.test.ts, with
// people signed in through the fake's own `devSignIn`. The fixture's `depot` team holds `fixture-lead` (admin), `fixture-hand` (staff) and `fixture-crew`
// (member); `annex` is another team of the same tenant, `wharf` another tenant's.
const tmp = makeTestTmpDir('app-team-handlers-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})
afterEach(() => {
    vi.restoreAllMocks()
})

const cookieStore = new Map<string, { value: string }>()
vi.mock('next/headers', () => ({
    cookies: async () => ({
        get: (name: string) => cookieStore.get(name),
        set: (name: string, value: string) => cookieStore.set(name, { value }),
        delete: (name: string) => cookieStore.delete(name),
    }),
}))
vi.mock('../adapters/index', async () => ({
    isSimulated: true,
    auth: (await import('../adapters/fake/simulated-auth')).simulatedAuth(),
    db: (await import('../adapters/fake/db')).fakeDb,
    email: (await import('../adapters/fake/email')).fakeEmail,
    analytics: (await import('../adapters/fake/analytics')).fakeAnalytics,
}))
vi.mock('next-intl/server', () => ({
    getTranslations: async () => (key: string) => key,
}))

const ORIGIN = 'http://localhost:3000'

async function signInAs(personId: string): Promise<void> {
    const { devSignIn } = await import('../adapters/fake/auth')
    cookieStore.clear()
    await devSignIn(personId)
}

function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Request {
    return new Request(`${ORIGIN}${path}`, {
        method,
        headers: {
            'sec-fetch-site': 'same-origin',
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
            ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
}

const idParams = (id: string) => ({ params: Promise.resolve({ id }) })

async function changeRole(id: string, role: unknown): Promise<Response> {
    const { changeMemberRolePUT } = await import('./team-handlers')
    return changeMemberRolePUT(call('PUT', `/api/org/members/${id}`, { role }), idParams(id))
}

async function remove(id: string): Promise<Response> {
    const { removeMemberDELETE } = await import('./team-handlers')
    return removeMemberDELETE(call('DELETE', `/api/org/members/${id}`), idParams(id))
}

async function invite(email: string, role: string): Promise<Response> {
    const { inviteToTeamPOST } = await import('./team-handlers')
    return inviteToTeamPOST(call('POST', '/api/org/invites', { email, role }))
}

async function revoke(id: string): Promise<Response> {
    const { revokeInviteDELETE } = await import('./team-handlers')
    return revokeInviteDELETE(call('DELETE', `/api/org/invites/${id}`), idParams(id))
}

async function roleIn(orgSlug: string, userId: string) {
    const { fakeAuth } = await import('../adapters/fake/auth')
    return (await fakeAuth.getMember(orgSlug, userId))?.role ?? null
}

async function auditActions(): Promise<{ action: string; subject_id: string | null; detail: unknown }[]> {
    const { fakeDb } = await import('../adapters/fake/db')
    return fakeDb
        .getDb()
        .selectFrom('audit_events')
        .select(['action', 'subject_id', 'detail'])
        .orderBy('at', 'asc')
        .execute()
}

/** Puts a person back in `depot` with their seed role: each test starts from the seed's team. */
async function resetTeam(): Promise<void> {
    const { rmSync } = await import('node:fs')
    const { dataDir } = await import('../adapters/fake/data-dir')
    for (const file of ['team.json', 'invites.json', 'org-names.json']) {
        rmSync(`${dataDir('auth')}/${file}`, { force: true })
    }
}

describe('changeMemberRolePUT', () => {
    test("an admin changes a member's role, and the change is audited with what it was and what it is", async () => {
        await resetTeam()
        await signInAs('fixture-lead')
        const response = await changeRole('fixture-crew', 'guest')
        expect(response.status).toBe(200)
        expect(((await response.json()) as { membership: { role: string } }).membership.role).toBe('guest')
        expect(await roleIn('depot', 'fixture-crew')).toBe('guest')
        expect(await auditActions()).toContainEqual(
            expect.objectContaining({
                action: 'membership.role-changed',
                subject_id: 'fixture-crew',
                detail: { from: 'member', to: 'guest' },
            }),
        )
    })

    test('an admin may make someone an admin', async () => {
        await resetTeam()
        await signInAs('fixture-lead')
        expect((await changeRole('fixture-hand', 'admin')).status).toBe(200)
        expect(await roleIn('depot', 'fixture-hand')).toBe('admin')
    })

    test("staff changes a member's role, but an admin's or to admin is one answer with a missing member's", async () => {
        await resetTeam()
        await signInAs('fixture-hand')
        expect((await changeRole('fixture-crew', 'guest')).status).toBe(200)
        const missing = await changeRole('nobody-here', 'guest')
        const admin = await changeRole('fixture-lead', 'member')
        const toAdmin = await changeRole('fixture-crew', 'admin')
        for (const refused of [admin, toAdmin]) {
            expect(refused.status).toBe(missing.status)
            expect(await refused.json()).toEqual(await missing.clone().json())
        }
        expect(missing.status).toBe(404)
        expect(await roleIn('depot', 'fixture-lead')).toBe('admin')
        expect(await roleIn('depot', 'fixture-crew')).toBe('guest')
    })

    test("oneself, another team's member and another tenant's are each answered as a missing member", async () => {
        await resetTeam()
        await signInAs('fixture-lead')
        for (const id of ['fixture-lead', 'fixture-steward', 'fixture-limited', 'nobody-here']) {
            const response = await changeRole(id, 'member')
            expect(response.status).toBe(404)
            expect(await response.json()).toEqual({ error: 'not found' })
        }
        expect(await roleIn('depot', 'fixture-lead')).toBe('admin')
        expect(await roleIn('wharf', 'fixture-limited')).toBe('restricted')
    })

    test('a member who manages nothing is refused before any member is read: one 403 for every id', async () => {
        await resetTeam()
        await signInAs('fixture-crew')
        const { fakeAuth } = await import('../adapters/fake/auth')
        const read = vi.spyOn(fakeAuth, 'listMembers')
        for (const id of ['fixture-lead', 'nobody-here']) expect((await changeRole(id, 'guest')).status).toBe(403)
        expect(read).not.toHaveBeenCalled()
    })

    test('a body with no role is a 400, and an id that cannot name anyone a 404', async () => {
        await resetTeam()
        await signInAs('fixture-lead')
        expect((await changeRole('fixture-crew', 'superuser')).status).toBe(400)
        // `none` is a fixed org source's placement, never a membership's role.
        expect((await changeRole('fixture-crew', 'none')).status).toBe(400)
        expect((await changeRole('../annex', 'guest')).status).toBe(404)
    })

    test('a recent second factor is asked for where the deployment requires one of the caller', async () => {
        await resetTeam()
        await signInAs('fixture-lead')
        const { auth } = await import('../adapters/index')
        vi.spyOn(auth, 'secondFactorCoversPerson').mockResolvedValue(true)
        const response = await changeRole('fixture-crew', 'guest')
        expect(response.status).toBe(403)
        expect(await response.json()).toMatchObject({ error: 'second-factor-step-up', maxAgeMinutes: 10 })
        expect(await roleIn('depot', 'fixture-crew')).toBe('member')
    })

    test('a change decided against a role the member no longer holds is a 409, and changes nothing', async () => {
        await resetTeam()
        await signInAs('fixture-hand')
        const { fakeAuth } = await import('../adapters/fake/auth')
        // An admin promotes the member between the staff member's read and their write.
        const list = fakeAuth.listMembers.bind(fakeAuth)
        let reads = 0
        vi.spyOn(fakeAuth, 'listMembers').mockImplementation(async (orgSlug) => {
            const members = await list(orgSlug)
            reads += 1
            return reads === 1 ? members : members.map((m) => (m.id === 'fixture-crew' ? { ...m, role: 'admin' } : m))
        })
        const response = await remove('fixture-crew')
        expect(response.status).toBe(409)
        expect(await roleIn('depot', 'fixture-crew')).toBe('member')
    })

    test("the port's last-admin refusal is a 409 the screen can name", async () => {
        await resetTeam()
        await signInAs('fixture-lead')
        const { fakeAuth } = await import('../adapters/fake/auth')
        const { LastAdminError } = await import('../ports/errors')
        vi.spyOn(fakeAuth, 'updateMemberRole').mockRejectedValue(new LastAdminError())
        const response = await changeRole('fixture-hand', 'member')
        expect(response.status).toBe(409)
        expect(await response.json()).toEqual({ error: 'last-admin' })
    })

    test('another method, and a request another site sent, are refused before anything is read', async () => {
        await resetTeam()
        await signInAs('fixture-lead')
        const { changeMemberRolePUT } = await import('./team-handlers')
        const wrong = await changeMemberRolePUT(
            call('POST', '/api/org/members/fixture-crew', { role: 'guest' }),
            idParams('fixture-crew'),
        )
        expect(wrong.status).toBe(405)
        const crossSite = await changeMemberRolePUT(
            call('PUT', '/api/org/members/fixture-crew', { role: 'guest' }, { 'sec-fetch-site': 'cross-site' }),
            idParams('fixture-crew'),
        )
        expect(crossSite.status).toBe(403)
        expect(await roleIn('depot', 'fixture-crew')).toBe('member')
    })
})

describe('removeMemberDELETE', () => {
    test('an admin removes a member from this team alone, audited', async () => {
        await resetTeam()
        await signInAs('fixture-lead')
        expect((await remove('fixture-hand')).status).toBe(204)
        expect(await roleIn('depot', 'fixture-hand')).toBeNull()
        expect(await roleIn('annex', 'fixture-hand')).toBe('member')
        expect(await auditActions()).toContainEqual(
            expect.objectContaining({
                action: 'membership.removed',
                subject_id: 'fixture-hand',
                detail: { role: 'staff' },
            }),
        )
    })

    test("the removed member's personal API tokens in this team are revoked, and theirs in another team kept", async () => {
        await resetTeam()
        const { fakeDb } = await import('../adapters/fake/db')
        const { tenantIdForSlug } = await import('../db/tenant-lookup')
        const { orgIdForSlug } = await import('../db/org-lookup')
        const { issuePersonalToken, listOwnPersonalTokens } = await import('./personal-tokens')
        const harbor = (await tenantIdForSlug(fakeDb, 'harbor'))!
        const depot = (await orgIdForSlug(fakeDb, harbor, 'depot'))!
        const annex = (await orgIdForSlug(fakeDb, harbor, 'annex'))!
        const mint = (orgId: string, label: string) =>
            issuePersonalToken({ tenantId: harbor, orgId, userId: 'fixture-hand', label, expiresAt: null })
        const here = await mint(depot, 'depot cli')
        const there = await mint(annex, 'annex cli')
        await signInAs('fixture-lead')
        expect((await remove('fixture-hand')).status).toBe(204)
        const byId = new Map((await listOwnPersonalTokens(harbor, 'fixture-hand')).map((t) => [t.id, t]))
        expect(byId.get(here.row.id)?.revokedReason).toBe('member-removed')
        expect(byId.get(there.row.id)?.revokedAt).toBeNull()
    })

    test("staff cannot remove an admin, nor anyone themselves, and either is a missing member's answer", async () => {
        await resetTeam()
        await signInAs('fixture-hand')
        for (const id of ['fixture-lead', 'fixture-hand', 'nobody-here']) expect((await remove(id)).status).toBe(404)
        expect(await roleIn('depot', 'fixture-lead')).toBe('admin')
        expect(await roleIn('depot', 'fixture-hand')).toBe('staff')
    })

    test('a member removes no one', async () => {
        await resetTeam()
        await signInAs('fixture-crew')
        expect((await remove('fixture-hand')).status).toBe(403)
    })
})

describe('inviteToTeamPOST and revokeInviteDELETE', () => {
    test('an admin may invite an admin; staff may not, and is told the role is not one it may offer', async () => {
        await resetTeam()
        await signInAs('fixture-lead')
        const admin = await invite('new.admin@example.test', 'admin')
        expect(admin.status).toBe(200)
        expect(((await admin.json()) as { membership: { role: string } }).membership.role).toBe('admin')
        await signInAs('fixture-hand')
        const refused = await invite('another.admin@example.test', 'admin')
        expect(refused.status).toBe(400)
        expect(await refused.json()).toEqual({ error: 'role not assignable' })
        expect((await invite('new.hand@example.test', 'member')).status).toBe(200)
    })

    test('a member invites no one; a duplicate and a malformed address are refused', async () => {
        await resetTeam()
        await signInAs('fixture-crew')
        expect((await invite('someone@example.test', 'member')).status).toBe(403)
        await signInAs('fixture-lead')
        expect((await invite('cy.rigger@example.test', 'member')).status).toBe(409)
        expect((await invite('a@x.test, b@y.test', 'member')).status).toBe(400)
    })

    test("revoking takes the team's own pending invitation away, audited; another team's is a missing one", async () => {
        await resetTeam()
        const { fakeAuth } = await import('../adapters/fake/auth')
        await signInAs('fixture-lead')
        const created = (await (await invite('to.revoke@example.test', 'guest')).json()) as {
            membership: { id: string }
        }
        // An invitation of `annex`, the lead's other team, which is not the session's active one.
        const elsewhere = await fakeAuth.createInvite({
            email: 'annex.only@example.test',
            role: 'member',
            orgSlug: 'annex',
            acceptPageUrl: `${ORIGIN}/en/accept-invite`,
        })
        expect((await revoke(elsewhere.id)).status).toBe(404)
        expect((await fakeAuth.listMembers('annex')).some((m) => m.id === elsewhere.id)).toBe(true)
        expect((await revoke(created.membership.id)).status).toBe(204)
        expect((await fakeAuth.listMembers('depot')).some((m) => m.id === created.membership.id)).toBe(false)
        expect(await auditActions()).toContainEqual(
            expect.objectContaining({
                action: 'membership.invite-revoked',
                subject_id: created.membership.id,
                detail: { role: 'guest' },
            }),
        )
        expect((await revoke(created.membership.id)).status).toBe(404)
    })

    test("staff cannot revoke an invitation that offers admin: a missing invitation's answer", async () => {
        await resetTeam()
        await signInAs('fixture-lead')
        const created = (await (await invite('offered.admin@example.test', 'admin')).json()) as {
            membership: { id: string }
        }
        await signInAs('fixture-hand')
        expect((await revoke(created.membership.id)).status).toBe(404)
    })
})

describe('renameTeamPUT', () => {
    async function rename(name: unknown): Promise<Response> {
        const { renameTeamPUT } = await import('./team-handlers')
        return renameTeamPUT(call('PUT', '/api/org', { name }))
    }

    test('renames the team at the provider and in its row, audited, and the switcher shows the new name', async () => {
        await resetTeam()
        await signInAs('fixture-lead')
        const response = await rename('  Harbor Depot North  ')
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ name: 'Harbor Depot North' })
        const { fakeDb } = await import('../adapters/fake/db')
        const { orgNameForSlugs } = await import('../db/org-lookup')
        expect(await orgNameForSlugs(fakeDb, 'harbor', 'depot')).toBe('Harbor Depot North')
        const { fakeAuth } = await import('../adapters/fake/auth')
        expect((await fakeAuth.listMyOrgs()).find((o) => o.slug === 'depot')?.name).toBe('Harbor Depot North')
        expect(await orgNameForSlugs(fakeDb, 'harbor', 'annex')).toBe('Harbor Annex')
        expect((await auditActions()).some((row) => row.action === 'org.renamed')).toBe(true)
    })

    test('a member may not rename; an empty, multi-line or over-long name is a 400', async () => {
        await resetTeam()
        await signInAs('fixture-crew')
        expect((await rename('Mine Now')).status).toBe(403)
        await signInAs('fixture-lead')
        for (const name of ['   ', 'two\nlines', 'x'.repeat(81), 42]) {
            const response = await rename(name)
            expect(response.status).toBe(400)
            expect(await response.json()).toEqual({ error: 'invalid-name' })
        }
    })
})
