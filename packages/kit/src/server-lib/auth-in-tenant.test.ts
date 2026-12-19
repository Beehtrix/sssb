import { describe, expect, it, vi } from 'vitest'
import type { AuthPort } from '../ports/auth'
import { AuthRequiredError } from '../ports/errors'
import { authInTenant, HANDLER_INVITE_REFUSAL } from './auth-in-tenant'

function port() {
    const auth = {
        listMembers: vi.fn(async () => []),
        getMember: vi.fn(async () => null),
        createInvite: vi.fn(async () => ({})),
        updateMemberRole: vi.fn(async () => null),
        removeMember: vi.fn(async () => false),
        revokeInvite: vi.fn(async () => null),
        updateOrgName: vi.fn(async () => {}),
        getCurrentUser: vi.fn(async () => null),
        self(this: unknown) {
            return this
        },
        // As the fake adapter's: it reads the user through `this`.
        async requireUser(this: AuthPort) {
            return (await this.getCurrentUser()) ?? { id: 'nobody' }
        },
    }
    return auth as typeof auth & AuthPort
}

const HARBOR = { tenantSlug: 'harbor' } as const

describe('authInTenant', () => {
    it("names every org-scoped call's org in the tenant", async () => {
        const auth = port()
        const scoped = authInTenant(auth, HARBOR)
        await scoped.listMembers('depot')
        await scoped.getMember('depot', 'u1')
        await scoped.updateMemberRole({ orgSlug: 'depot', userId: 'u1', role: 'staff', actorUserId: 'u2' })
        await scoped.removeMember({ orgSlug: 'depot', userId: 'u1', actorUserId: 'u2' })
        await scoped.revokeInvite({ orgSlug: 'depot', inviteId: 'i1' })
        await scoped.updateOrgName('depot', 'Depot')
        expect(auth.listMembers).toHaveBeenCalledWith('depot', HARBOR)
        expect(auth.getMember).toHaveBeenCalledWith('depot', 'u1', HARBOR)
        expect(auth.updateMemberRole).toHaveBeenCalledWith(expect.objectContaining({ tenant: HARBOR }))
        expect(auth.removeMember).toHaveBeenCalledWith(expect.objectContaining({ tenant: HARBOR }))
        expect(auth.revokeInvite).toHaveBeenCalledWith(expect.objectContaining({ tenant: HARBOR }))
        expect(auth.updateOrgName).toHaveBeenCalledWith('depot', 'Depot', HARBOR)
    })

    it('refuses to invite, as the identity provider does with no session, and never asks the port', async () => {
        const auth = port()
        const scoped = authInTenant(auth, HARBOR)
        const invite = { email: 'x@example.test', role: 'member', orgSlug: 'depot', acceptPageUrl: 'h' } as const
        await expect(scoped.createInvite(invite)).rejects.toBeInstanceOf(AuthRequiredError)
        await expect(scoped.createInvite(invite)).rejects.toThrow(HANDLER_INVITE_REFUSAL)
        expect(auth.createInvite).not.toHaveBeenCalled()
    })

    it('leaves a tenant the caller names itself as it is', async () => {
        const auth = port()
        const scoped = authInTenant(auth, HARBOR)
        await scoped.listMembers('wharf', { tenantId: 'tenant-lakeside' })
        await scoped.removeMember({
            orgSlug: 'wharf',
            userId: 'u1',
            actorUserId: 'u2',
            tenant: { tenantSlug: 'lakeside' },
        })
        expect(auth.listMembers).toHaveBeenCalledWith('wharf', { tenantId: 'tenant-lakeside' })
        expect(auth.removeMember).toHaveBeenCalledWith(expect.objectContaining({ tenant: { tenantSlug: 'lakeside' } }))
    })

    it("keeps every other method the port's own, bound to it", async () => {
        const auth = port()
        const scoped = authInTenant(auth, HARBOR)
        expect(await scoped.requireUser()).toEqual({ id: 'nobody' })
        expect(auth.getCurrentUser).toHaveBeenCalledOnce()
        expect('refusal' in scoped).toBe(false)
        // Called as the port itself, never as the view.
        expect((scoped as unknown as { self: () => unknown }).self()).toBe(auth)
    })
})
