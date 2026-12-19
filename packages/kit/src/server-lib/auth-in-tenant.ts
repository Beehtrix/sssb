import type { AuthPort, OrgTenant } from '../ports/auth'
import { AuthRequiredError } from '../ports/errors'

/**
 * Why a handler's `createInvite` is refused: the identity provider invites only from a person's session (Clerk's
 * adapter reads the inviter from it, and refuses without one), and a job or an inbound message has none. Refused in
 * every mode, so a handler that invites fails in `pnpm dev` as it would deployed.
 */
export const HANDLER_INVITE_REFUSAL =
    'a job or inbound-email handler cannot invite: the identity provider invites only from a signed-in person, so ' +
    "invite from a route the person calls (the kit's inviteToTeamPOST)"

/** The org-scoped methods, each given `tenant` where its caller named none. */
function scopedMethods(auth: AuthPort, tenant: OrgTenant): Partial<AuthPort> {
    return {
        listMembers: (orgSlug, named) => auth.listMembers(orgSlug, named ?? tenant),
        getMember: (orgSlug, userId, named) => auth.getMember(orgSlug, userId, named ?? tenant),
        createInvite: () => {
            const refused = new AuthRequiredError()
            refused.message = HANDLER_INVITE_REFUSAL
            return Promise.reject(refused)
        },
        updateMemberRole: (change) => auth.updateMemberRole({ ...change, tenant: change.tenant ?? tenant }),
        removeMember: (removal) => auth.removeMember({ ...removal, tenant: removal.tenant ?? tenant }),
        revokeInvite: (revocation) => auth.revokeInvite({ ...revocation, tenant: revocation.tenant ?? tenant }),
        updateOrgName: (orgSlug, name, named) => auth.updateOrgName(orgSlug, name, named ?? tenant),
    }
}

/**
 * The auth port as one tenant's code sees it (safeinsights/sssb#802): every org-scoped call (`listMembers`,
 * `getMember`, the team-management methods, `updateOrgName`) names its org in `tenant` unless the caller names a
 * tenant itself; everything else is `auth`'s own, but `createInvite`, which is refused (`HANDLER_INVITE_REFUSAL`). What a job handler and an inbound-email handler get as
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
