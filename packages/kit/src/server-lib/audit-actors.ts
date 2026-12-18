import { authorize } from '../authz/authorize'
import { type AuditActors, auditActorsOf } from '../core/audit'
import type { PeopleDirectoryReader } from '../core/people-directory'
import { orgIdForSlug } from '../db/org-lookup'
import { tenantIdForSlug } from '../db/tenant-lookup'
import type { AuthPort, AuthUser } from '../ports/auth'
import type { DbPort } from '../ports/db'
import { loadPeopleNames } from './people-names'

/** What {@link loadAuditActors} takes besides the session: the rows' actors, and how they may be named. */
export interface AuditActorOptions {
    /**
     * The actor ids of the rows on the page (at most 500; `resolveAuditActor` and `listAuditActorIds` give them). With
     * them, people are named through {@link loadPeopleNames}: the team's current members, then the people directory of
     * the team (former members included), then `appPeople`. Without them, from the current member list alone, as in
     * 0.20.0.
     */
    ids?: readonly string[]
    /** The app's own people, asked last (safeinsights/sssb#469). Needs `ids`. */
    appPeople?: PeopleDirectoryReader
    /** Under a fixed org source, after the caller's own authorization (`loadPeopleNames`). Needs `ids`. */
    authorizedByApp?: boolean
}

/**
 * The names for the audit rows of the session's own org (safeinsights/sssb#455, #474, #469), for `describeAuditEvent`
 * and `resolveAuditActor` (`@sssb/kit/core/audit`).
 *
 * It authorizes before it reads: a person who may not read the team's member list (`Membership`, the role `none`
 * included) gets a `ForbiddenError`, so nobody learns a name through the trail that the team's own page would not show
 * them; under a fixed org source, a caller that authorized on a subject of the app's own passes `authorizedByApp`
 * instead ({@link loadPeopleNames}). Only the session's own org: the role the session carries is its role there, and
 * no other. An erased person's pseudonym and a machine are never looked up anywhere, and nothing here asks the identity
 * provider about anyone by id.
 *
 * Call it once per page, with the page's actor ids, and pass rows of the same org: `resolveAuditActor` names nobody
 * from another org's rows.
 */
export async function loadAuditActors(
    deps: { db: DbPort; auth: Pick<AuthPort, 'listMembers'> },
    user: AuthUser,
    options: AuditActorOptions = {},
): Promise<AuditActors> {
    const { ids, ...naming } = options
    if (ids === undefined) {
        if (naming.appPeople !== undefined || naming.authorizedByApp === true) {
            throw new Error(
                'loadAuditActors names people from appPeople or under authorizedByApp only for the ids given',
            )
        }
        authorize(user, user.orgSlug, 'read', { type: 'Membership', orgId: user.orgSlug })
        const tenantId = await tenantIdForSlug(deps.db, user.tenantSlug)
        const orgId = tenantId === null ? null : await orgIdForSlug(deps.db, tenantId, user.orgSlug)
        // A session whose org has no row names nobody, rather than names under an id no row carries.
        if (orgId === null) return auditActorsOf('', [])
        return auditActorsOf(orgId, await deps.auth.listMembers(user.orgSlug, { tenantSlug: user.tenantSlug }))
    }
    const { orgId, people } = await loadPeopleNames(deps, user, ids, {
        ...(naming.appPeople ? { appPeople: naming.appPeople } : {}),
        ...(naming.authorizedByApp === true ? { authorizedByApp: true } : {}),
    })
    return auditActorsOf(
        orgId,
        [...people.values()].map((person) => ({
            id: person.id,
            name: person.name,
            email: person.email ?? '',
            // Named, so a person to `auditActorsOf`: a former member is no invitation.
            status: 'active' as const,
        })),
    )
}
