import { auth, db } from '../adapters/index'
import { canManageOrg, grantableRoles, type Role } from '../core/roles'
import { recordAuditEvent } from '../db/audit'
import { orgNameForSlugs } from '../db/org-lookup'
import { setOrgName } from '../db/org-name'
import type { AuthUser, Membership } from '../ports/auth'
import { NotFoundError } from '../ports/errors'
import { revokeMemberPersonalTokens } from './personal-tokens'

/**
 * Managing a team, AFTER the caller has decided it may happen (safeinsights/sssb#123): change a member's role, remove
 * them, revoke an invitation, rename the team. Each asks the auth port, then records what it did in the audit trail.
 * None authorizes: SSSB's handlers (./team-handlers.ts) read the target, authorize on `Membership` or `Org` with it,
 * and ask for a recent second factor first, and a route of the app's own that calls these keeps those rules itself.
 *
 * Every one acts in the team `orgSlug` names, which a route takes from the session's active org, and `tenantId` and
 * `orgId` are that team's ids, for the audit row.
 */
export interface TeamScope {
    tenantId: string
    orgId: string
    orgSlug: string
}

/**
 * Gives the active member `userId` the role `to` (`from` is the role they held, read by the caller before it authorized,
 * for the audit row). Returns their membership as it now is, or throws `NotFoundError` when they stopped being a member
 * meanwhile. The port refuses the actor's own membership and the role `none` (`ForbiddenError`); SSSB's configured port
 * also refuses the last admin's demotion (`LastAdminError`) and a change when the member no longer holds `from`
 * (`PreconditionFailedError`), each a 409.
 */
export async function changeMemberRole(
    scope: TeamScope,
    input: { actorUserId: string; userId: string; from: Role; to: Role },
): Promise<Membership> {
    const membership = await auth.updateMemberRole({
        orgSlug: scope.orgSlug,
        tenant: { tenantId: scope.tenantId },
        userId: input.userId,
        role: input.to,
        actorUserId: input.actorUserId,
        // Refused (a 409) when the member holds another role by now than the one the caller authorized against.
        expectedRole: input.from,
    })
    if (!membership) throw new NotFoundError()
    await recordAuditEvent(db, {
        tenantId: scope.tenantId,
        orgId: scope.orgId,
        actorUserId: input.actorUserId,
        action: 'membership.role-changed',
        subjectType: 'Membership',
        subjectId: input.userId,
        detail: { from: input.from, to: input.to },
    })
    return membership
}

/**
 * Takes the active member `userId` (holding `role`, for the audit row) out of the team, or throws `NotFoundError` when
 * they were no member of it by then. Their account and their other teams stay. Refused as `changeMemberRole` is: oneself,
 * the last admin, and a member who no longer holds `role`. Their personal API tokens bound to the team are revoked
 * (`member-removed`); a token would no longer verify anyway, since its owner's standing is read on every use.
 */
export async function removeTeamMember(
    scope: TeamScope,
    input: { actorUserId: string; userId: string; role: Role },
): Promise<void> {
    const removed = await auth.removeMember({
        orgSlug: scope.orgSlug,
        tenant: { tenantId: scope.tenantId },
        userId: input.userId,
        actorUserId: input.actorUserId,
        expectedRole: input.role,
    })
    if (!removed) throw new NotFoundError()
    await recordAuditEvent(db, {
        tenantId: scope.tenantId,
        orgId: scope.orgId,
        actorUserId: input.actorUserId,
        action: 'membership.removed',
        subjectType: 'Membership',
        subjectId: input.userId,
        detail: { role: input.role },
    })
    // After the removal, which has happened: a failure here is logged, not answered as a failed removal (a retry would
    // find no member). Their tokens fail the standing check on their next use either way.
    await revokeMemberPersonalTokens({
        tenantId: scope.tenantId,
        orgId: scope.orgId,
        userId: input.userId,
        actorUserId: input.actorUserId,
    }).catch((error: unknown) => {
        console.error(
            `[personal-tokens] revoking a removed member's tokens failed: ${error instanceof Error ? error.name : 'error'}`,
        )
    })
}

/**
 * Revokes the team's pending invitation `inviteId`, or throws `NotFoundError` when there is none by then (accepted, or
 * revoked by somebody else). The invitee's address stays out of the audit row, as it does from `membership.invited`'s.
 */
export async function revokeTeamInvite(
    scope: TeamScope,
    input: { actorUserId: string; inviteId: string },
): Promise<Membership> {
    const revoked = await auth.revokeInvite({
        orgSlug: scope.orgSlug,
        inviteId: input.inviteId,
        tenant: { tenantId: scope.tenantId },
    })
    if (!revoked) throw new NotFoundError()
    await recordAuditEvent(db, {
        tenantId: scope.tenantId,
        orgId: scope.orgId,
        actorUserId: input.actorUserId,
        action: 'membership.invite-revoked',
        subjectType: 'Membership',
        subjectId: revoked.id,
        detail: { role: revoked.role },
    })
    return revoked
}

/**
 * What `OrgScreen` shows of the session's active team, for a team page to hand its glue: the team's name (its row,
 * which a rename updates), its members and pending invitations, the roles the viewer may offer, who the viewer is, and
 * whether they manage it. It reads org-scoped data: the page authorizes first,
 * `authorize(user, user.orgSlug, 'read', { type: 'Membership', orgId: user.orgSlug })`.
 */
export async function teamScreenProps(user: AuthUser): Promise<{
    orgName: string
    members: Membership[]
    roles: Role[]
    viewer: { id: string; role: Role }
    canManage: boolean
}> {
    const [members, name] = await Promise.all([
        auth.listMembers(user.orgSlug, { tenantSlug: user.tenantSlug }),
        orgNameForSlugs(db, user.tenantSlug, user.orgSlug),
    ])
    return {
        orgName: name ?? user.orgSlug,
        members,
        roles: [...grantableRoles(user.role)],
        viewer: { id: user.id, role: user.role },
        canManage: canManageOrg(user.role),
    }
}

/** The longest team name SSSB accepts. */
const TEAM_NAME_MAX_LENGTH = 80

/**
 * A team name as SSSB stores it: trimmed, 1 to {@link TEAM_NAME_MAX_LENGTH} characters, with no control, format or
 * separator character (a line break would break an email's subject); null for anything else.
 */
export function normalTeamName(value: unknown): string | null {
    if (typeof value !== 'string') return null
    const name = value.trim()
    if (name === '' || [...name].length > TEAM_NAME_MAX_LENGTH) return null
    // Control and format characters (bidirectional overrides and zero-width ones among them) and line or paragraph
    // separators: they can reorder or blank what a switcher or an email shows around the name.
    if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)) return null
    return name
}

/**
 * Renames the team: at the identity provider first, where it has organizations (what the switcher shows), then its
 * row (`setOrgName`, what everything without a session reads, audited as `org.renamed`). A failure between the two
 * leaves the provider renamed and the row not, which the same rename repeated puts right. `name` must already be
 * {@link normalTeamName}'s. Throws `NotFoundError` when the tenant has no row for the team.
 */
export async function renameTeam(scope: TeamScope, input: { actorUserId: string; name: string }): Promise<void> {
    await auth.updateOrgName(scope.orgSlug, input.name, { tenantId: scope.tenantId })
    const renamed = await setOrgName(db, {
        tenantId: scope.tenantId,
        orgId: scope.orgId,
        name: input.name,
        actorUserId: input.actorUserId,
    })
    if (!renamed) throw new NotFoundError()
}
