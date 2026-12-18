import { publicOrigin } from '../adapters/edge-headers'
import { auth, db } from '../adapters/index'
import { authorize } from '../authz/authorize'
import { hasStanding, isRole, type Role } from '../core/roles'
import { orgIdForSlug, orgNameForSlugs } from '../db/org-lookup'
import { tenantIdForSlug } from '../db/tenant-lookup'
import type { AuthUser, Membership } from '../ports/auth'
import { ForbiddenError, NotFoundError } from '../ports/errors'
import { sendOrgInvite } from './invite'
import { readJsonObject, refuseOtherMethod, withPortErrors } from './route-respond'
import { requireRecentSecondFactor } from './second-factor'
import {
    changeMemberRole,
    normalTeamName,
    removeTeamMember,
    renameTeam,
    revokeTeamInvite,
    type TeamScope,
} from './team'

/**
 * Team management's route handlers, shipped in the kit so an app mounts each with one line (safeinsights/sssb#123), as
 * it mounts the personal-data ones:
 *
 *     // src/app/api/org/members/[id]/route.ts
 *     export { changeMemberRolePUT as PUT, removeMemberDELETE as DELETE } from '@sssb/kit/server-lib/team-handlers'
 *
 * | handler               | mount at                          | does                                              |
 * | --------------------- | --------------------------------- | ------------------------------------------------- |
 * | `inviteToTeamPOST`    | `src/app/api/org/invites`         | invite `{ email, role }`; an admin may offer admin |
 * | `revokeInviteDELETE`  | `src/app/api/org/invites/[id]`    | revoke a pending invitation                       |
 * | `changeMemberRolePUT` | `src/app/api/org/members/[id]`    | give a member `{ role }`                          |
 * | `removeMemberDELETE`  | `src/app/api/org/members/[id]`    | take a member out of the team                     |
 * | `renameTeamPUT`       | `src/app/api/org`                 | rename the team `{ name }`                        |
 *
 * Each acts in the session's ACTIVE team, never one the request names, and is judged by the authorization scan here, in
 * the kit's source, by the rules it judges a route by: it opens with `withPortErrors(request, …)` (the cross-site guard),
 * refuses another method (405), resolves the caller with `auth.requireUser()`, and calls `authorize(...)` on its own
 * path. Who may do what is the `Membership` and `Org` rules' (`@sssb/kit/core/abilities`): a team's managers (admin,
 * staff); staff never acts on an admin or grants admin; nobody acts on themselves.
 *
 * A handler that acts on one member or invitation first refuses everyone who manages no team (403, before the target is
 * read), then reads the target from the active team's member list and authorizes against it: a target that does not
 * exist, is another team's, is the caller, outranks them, or (for a change) would get a role they may not grant is one
 * answer, 404, so no id can be probed. Changing a role and removing a member, like an invitation, ask for a recent second
 * factor (ten minutes) where the deployment requires one of the caller: a role outlives the session. The auth port then
 * refuses, as a 409, a change that would leave the team without an admin (`last-admin`), and one decided against a role
 * the member no longer holds (`conflict`: an admin promoted them meanwhile).
 */

/** How recent a second factor, in minutes, granting or taking a role asks of the caller, as an invitation always has. */
const TEAM_STEP_UP_MINUTES = 10

/** The `[id]` segment of the routes that act on one member or invitation. */
type IdParams = { params: Promise<{ id: string }> }

/**
 * The id segment, when it can name a member or an invitation (an identity provider's id: Clerk's `user_…` and
 * `orginv_…`, the simulated world's uuids and person ids); anything else is a 404, as a missing one is.
 */
async function idParam(context: IdParams): Promise<string> {
    const { id } = await context.params
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new NotFoundError()
    return id
}

/** The session's active team, with its tenant's and its own ids, or a 404 for a person in no team. */
async function activeTeam(user: AuthUser): Promise<TeamScope> {
    const tenantId = await tenantIdForSlug(db, user.tenantSlug)
    const orgId = tenantId && user.orgSlug !== '' ? await orgIdForSlug(db, tenantId, user.orgSlug) : null
    if (!tenantId || !orgId) throw new NotFoundError()
    return { tenantId, orgId, orgSlug: user.orgSlug }
}

/** A refused authorization after the target was read is answered as a missing target (one answer, no probing). */
function asMissing(error: unknown): unknown {
    return error instanceof ForbiddenError ? new NotFoundError() : error
}

/**
 * A body's `role`, when it is a role a membership can hold (never `none`, a fixed org source's placement), or null;
 * whether the caller may grant it is the ability rule's.
 */
function roleOf(body: Record<string, unknown>): Role | null {
    const role = body['role']
    return typeof role === 'string' && isRole(role) && hasStanding(role) ? role : null
}

/**
 * The active team's active member `id` as its member list shows them, or `NotFoundError`. The list, not `getMember`:
 * a member with no standing to act (a banned account, or under a single tenancy one claiming another tenant) is still
 * the team's to remove or change, and the list is what the screen shows. The configured port checks the binding.
 */
async function activeMember(scope: TeamScope, id: string): Promise<Membership> {
    const member = (await auth.listMembers(scope.orgSlug, { tenantId: scope.tenantId })).find(
        (m) => m.status === 'active' && m.id === id,
    )
    if (!member) throw new NotFoundError()
    return member
}

/** Asks for a recent second factor where the deployment requires one of the caller. */
async function stepUp(user: AuthUser): Promise<void> {
    if (await auth.secondFactorCoversPerson?.())
        requireRecentSecondFactor(user, { maxAgeMinutes: TEAM_STEP_UP_MINUTES })
}

/**
 * Invites `{ email, role }` into the active team (mount as `POST` at `src/app/api/org/invites/route.ts`): an admin may
 * offer any role but `none`, admin included; staff the assignable ones. 400 for an address that is not one address or a
 * role the caller may not offer (`role not assignable`); 409 `duplicate` when the address is already a member or invited.
 * The invitation is mailed, audited and told to the team's other admins (`sendOrgInvite`).
 */
export async function inviteToTeamPOST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'POST')
        if (wrong) return wrong
        const user = await auth.requireUser()
        const scope = await activeTeam(user)
        authorize(user, scope.orgId, 'create', { type: 'Membership', orgId: scope.orgId })
        const body = await readJsonObject(request)
        const role = roleOf(body)
        // The role the caller may grant: a refusal here is the body's mistake, said as one.
        if (!role) return Response.json({ error: 'role not assignable' }, { status: 400 })
        try {
            authorize(user, scope.orgId, 'create', { type: 'Membership', orgId: scope.orgId, grantRole: role })
        } catch (error) {
            if (error instanceof ForbiddenError) return Response.json({ error: 'role not assignable' }, { status: 400 })
            throw error
        }
        // ONE address: no whitespace, comma or semicolon and exactly one @, because a mail vendor's `to` takes a list;
        // and no <, >, " or parentheses, which a vendor reads as a display name around another address.
        const email = typeof body['email'] === 'string' ? body['email'].trim() : ''
        if (!/^[^\s@,;<>"()]+@[^\s@,;<>"()]+\.[^\s@,;<>"()]+$/.test(email)) {
            return Response.json({ error: 'invalid email' }, { status: 400 })
        }
        // One row per address: a second invitation, or one to a member, would make two people of one inbox.
        const members = await auth.listMembers(scope.orgSlug, { tenantId: scope.tenantId })
        if (members.some((member) => member.email.toLowerCase() === email.toLowerCase())) {
            return Response.json({ error: 'duplicate' }, { status: 409 })
        }
        await stepUp(user)
        const membership = await sendOrgInvite({
            inviter: user,
            tenantSlug: user.tenantSlug,
            tenantId: scope.tenantId,
            orgId: scope.orgId,
            orgSlug: scope.orgSlug,
            orgName: (await orgNameForSlugs(db, user.tenantSlug, scope.orgSlug)) ?? scope.orgSlug,
            email,
            role,
            members,
            baseUrl: publicOrigin(request),
        })
        return Response.json({ membership })
    })
}

/**
 * Revokes the active team's pending invitation `[id]` (mount as `DELETE` at `src/app/api/org/invites/[id]/route.ts`).
 * 204 when revoked; 404 for an invitation the team does not have pending, and for one the caller may not revoke (staff,
 * an invitation offering admin). Takes access away, so it asks for no second factor.
 */
export async function revokeInviteDELETE(request: Request, context: IdParams): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'DELETE')
        if (wrong) return wrong
        const user = await auth.requireUser()
        const id = await idParam(context)
        const scope = await activeTeam(user)
        authorize(user, scope.orgId, 'manage', { type: 'Membership', orgId: scope.orgId })
        const invite = (await auth.listMembers(scope.orgSlug, { tenantId: scope.tenantId })).find(
            (m) => m.status === 'invited' && m.id === id,
        )
        if (!invite) throw new NotFoundError()
        try {
            authorize(user, scope.orgId, 'delete', {
                type: 'Membership',
                orgId: scope.orgId,
                ownerId: invite.id,
                memberRole: invite.role,
            })
        } catch (error) {
            throw asMissing(error)
        }
        await revokeTeamInvite(scope, { actorUserId: user.id, inviteId: invite.id })
        return new Response(null, { status: 204 })
    })
}

/**
 * Gives the active team's member `[id]` the role `{ role }` (mount as `PUT` at `src/app/api/org/members/[id]/route.ts`)
 * and answers `{ membership }`. 400 `invalid-role` for a body whose `role` is no role a membership holds (`none`
 * included); 404 for no such member, oneself, a member the caller may not act on (staff: an admin) and a role they may
 * not grant (staff: admin); 409 `last-admin`, or `conflict` when the member's role changed since it was read.
 */
export async function changeMemberRolePUT(request: Request, context: IdParams): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'PUT')
        if (wrong) return wrong
        const user = await auth.requireUser()
        const id = await idParam(context)
        const scope = await activeTeam(user)
        authorize(user, scope.orgId, 'manage', { type: 'Membership', orgId: scope.orgId })
        const role = roleOf(await readJsonObject(request))
        if (!role) return Response.json({ error: 'invalid-role' }, { status: 400 })
        const member = await activeMember(scope, id)
        try {
            authorize(user, scope.orgId, 'update', {
                type: 'Membership',
                orgId: scope.orgId,
                ownerId: id,
                memberRole: member.role,
                grantRole: role,
            })
        } catch (error) {
            throw asMissing(error)
        }
        await stepUp(user)
        const membership = await changeMemberRole(scope, {
            actorUserId: user.id,
            userId: id,
            from: member.role,
            to: role,
        })
        return Response.json({ membership })
    })
}

/**
 * Takes the active team's member `[id]` out of it (mount as `DELETE` at `src/app/api/org/members/[id]/route.ts`): 204.
 * 404 for no such member, oneself and a member the caller may not act on (staff: an admin); 409 `last-admin`, or
 * `conflict` when the member's role changed since it was read. Their
 * account and other teams stay, and every credential of theirs loses its standing here at once.
 */
export async function removeMemberDELETE(request: Request, context: IdParams): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'DELETE')
        if (wrong) return wrong
        const user = await auth.requireUser()
        const id = await idParam(context)
        const scope = await activeTeam(user)
        authorize(user, scope.orgId, 'manage', { type: 'Membership', orgId: scope.orgId })
        const member = await activeMember(scope, id)
        try {
            authorize(user, scope.orgId, 'delete', {
                type: 'Membership',
                orgId: scope.orgId,
                ownerId: id,
                memberRole: member.role,
            })
        } catch (error) {
            throw asMissing(error)
        }
        await stepUp(user)
        await removeTeamMember(scope, { actorUserId: user.id, userId: id, role: member.role })
        return new Response(null, { status: 204 })
    })
}

/**
 * Renames the active team to `{ name }` (mount as `PUT` at `src/app/api/org/route.ts`): at the identity provider and in
 * its row (`renameTeam`), and answers `{ name }` as stored. 400 `invalid-name` for an empty or over-long name, or one
 * holding a control, format or separator character (`normalTeamName`). The team's managers (admin, staff) may (`Org`
 * update); under a fixed org source no one but an operator, so an app there renames
 * through a route of its own that authorizes its own people.
 */
export async function renameTeamPUT(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'PUT')
        if (wrong) return wrong
        const user = await auth.requireUser()
        const scope = await activeTeam(user)
        authorize(user, scope.orgId, 'update', { type: 'Org', orgId: scope.orgId })
        const name = normalTeamName((await readJsonObject(request))['name'])
        if (name === null) return Response.json({ error: 'invalid-name' }, { status: 400 })
        await renameTeam(scope, { actorUserId: user.id, name })
        return Response.json({ name })
    })
}
