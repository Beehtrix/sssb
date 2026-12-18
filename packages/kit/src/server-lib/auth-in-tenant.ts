import type { AuthPort, OrgTenant } from '../ports/auth'

/** The org-scoped methods, each given `tenant` where its caller named none. */
function scopedMethods(auth: AuthPort, tenant: OrgTenant): Partial<AuthPort> {
    return {
        listMembers: (orgSlug, named) => auth.listMembers(orgSlug, named ?? tenant),
        getMember: (orgSlug, userId, named) => auth.getMember(orgSlug, userId, named ?? tenant),
        createInvite: (invite) => auth.createInvite({ ...invite, tenant: invite.tenant ?? tenant }),
        updateMemberRole: (change) => auth.updateMemberRole({ ...change, tenant: change.tenant ?? tenant }),
        removeMember: (removal) => auth.removeMember({ ...removal, tenant: removal.tenant ?? tenant }),
        revokeInvite: (revocation) => auth.revokeInvite({ ...revocation, tenant: revocation.tenant ?? tenant }),
        updateOrgName: (orgSlug, name, named) => auth.updateOrgName(orgSlug, name, named ?? tenant),
    }
}

/**
 * The auth port as one tenant's code sees it (safeinsights/sssb#802): every org-scoped call (`listMembers`,
 * `getMember`, `createInvite`, the team-management methods, `updateOrgName`) names its org in `tenant` unless the
 * caller names a tenant itself; everything else is `auth`'s own. What a job handler and an inbound-email handler get as
 * `ctx.auth`, so a handler's `ctx.auth.listMembers(ctx.orgSlug)` reads its own tenant's team even where another tenant
 * holds the same slug, without passing the tenant itself.
 */
export function authInTenant(auth: AuthPort, tenant: OrgTenant): AuthPort {
    const scoped = scopedMethods(auth, tenant)
    return new Proxy(auth, {
        get(target, property) {
            if (Object.hasOwn(scoped, property)) return scoped[property as keyof AuthPort]
            const value: unknown = Reflect.get(target, property, target)
            // The adapters' methods call each other through `this` (the fake's `requireRole`), so each keeps its port.
            return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value
        },
    })
}
