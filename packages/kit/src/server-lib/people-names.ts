import { authSettings } from '../adapters/auth-tenancy'
import { peopleDirectoryOf } from '../adapters/people-directory'
import { authorize } from '../authz/authorize'
import {
    chainDirectories,
    type DirectoryEntry,
    type DirectoryScope,
    PEOPLE_DIRECTORY_MAX_IDS,
    type PeopleDirectoryReader,
} from '../core/people-directory'
import { personIds } from '../core/person-ids'
import { orgBindingsForSlugs } from '../db/org-lookup'
import type { AuthPort, AuthUser } from '../ports/auth'
import type { DbPort } from '../ports/db'

/** What {@link loadPeopleNames} takes besides the people's ids. */
export interface PeopleNamesOptions {
    /**
     * The app's own people (safeinsights/sssb#469): asked, after the deployment's directory, about the ids still unnamed,
     * such as people who acted before the directory existed, or only through a token or an inbound email. The app
     * reads them from its own data, by id, and keeps to the `scope` it is handed (that tenant and that team): it is
     * asked only what the reader may see there, and a person of another team must not be named from it.
     */
    appPeople?: PeopleDirectoryReader
    /**
     * Under a fixed org source only: the caller has authorized the read on a subject of the app's own (its own
     * admins, say), in the route or page that calls this, and SSSB's `Membership` rule is not asked. A fixed org source
     * gives everyone the same role, so that rule cannot tell an app's admins from anyone else: it refuses everyone with
     * `none`, and admits everyone with `restricted`. Under the provider's organizations it throws: there SSSB's rule
     * decides. Authorizing on `Membership` is not that authorization: under a fixed org source with `restricted` it
     * admits every signed-in person, another product's people included. Only `true` counts.
     */
    authorizedByApp?: boolean
}

/** The names of some people in the session's own team: their entries by id, and the team's org id. */
export interface PeopleNames {
    /** The org the names belong to; '' when the session's team has no row, which names nobody. */
    readonly orgId: string
    readonly people: ReadonlyMap<string, DirectoryEntry>
}

/**
 * Names for the people with these ids in the session's own team (safeinsights/sssb#474, #469), for anything that shows
 * a person: an audit row's actor, a member of a list the app keeps. The ids are ones the server read from that team's
 * own records (the actors of the audit rows it shows), never ids a request sends: asked about any id, the directory
 * would tell whoever asks whether that person ever acted in the team. The one caller that asks about a request's id,
 * the audit list's actor filter (`loadAuditPage`), also asks the team's records whether that id acted there, always,
 * and refuses alike unless both answer yes, so the answer says nothing the trail itself would not. By id only, at most
 * {@link PEOPLE_DIRECTORY_MAX_IDS}; there is no lookup by address or name, and nothing lists the team's people. An id
 * holding a `:` (an erased person's pseudonym, a machine, a `system:` writer) is never asked about.
 *
 * Who may ask:
 * - Under the provider's organizations, whoever may read the team's member list (`Membership`), as the team's own page
 *   would show its members. The names come from the current member list, then from the people directory of that team
 *   under its binding now (former members of the team, on the team's own records), then from `appPeople`.
 * - Under a fixed org source, `authorizedByApp: true` after the caller's own authorization: the directory, then
 *   `appPeople`. Without it, as before the directory: everyone with `none` is refused (`ForbiddenError`), and with
 *   `restricted` it names nobody, since the member list is empty and nothing else is read.
 *
 * With `AUTH_PEOPLE_DIRECTORY=off` the directory names nobody, and only the member list and `appPeople` do.
 */
export async function loadPeopleNames(
    deps: { db: DbPort; auth: Pick<AuthPort, 'listMembers'> },
    user: AuthUser,
    ids: readonly string[],
    options: PeopleNamesOptions = {},
): Promise<PeopleNames> {
    if (ids.length > PEOPLE_DIRECTORY_MAX_IDS) {
        throw new Error(`loadPeopleNames takes at most ${PEOPLE_DIRECTORY_MAX_IDS} ids (got ${ids.length})`)
    }
    const settings = authSettings()
    const fixed = settings.orgSource.kind === 'fixed'
    const byApp = options.authorizedByApp === true
    if (byApp) {
        if (!fixed) {
            throw new Error(
                "authorizedByApp is for a fixed org source only: under the provider's organizations SSSB's Membership " +
                    "rule decides who may see a team's people",
            )
        }
    } else {
        authorize(user, user.orgSlug, 'read', { type: 'Membership', orgId: user.orgSlug })
    }

    const wanted = personIds(ids)
    const [row] = (await orgBindingsForSlugs(deps.db, [user.orgSlug], user.tenantSlug)).filter(
        (org) => org.slug === user.orgSlug,
    )
    // A session whose team has no row names nobody, rather than names under an id no row carries.
    if (!row || wanted.length === 0) return { orgId: row?.id ?? '', people: new Map() }

    const readers: PeopleDirectoryReader[] = []
    if (!fixed) readers.push(currentMembers(await deps.auth.listMembers(user.orgSlug, { tenantId: row.tenantId })))
    // Under a fixed org source the directory and the app's people are read only for a caller the app authorized.
    if (!fixed || byApp) {
        // Under the provider's organizations a team is placed only through its binding: an unbound one has no directory.
        const bound = fixed || row.providerOrgId !== null
        if (settings.peopleDirectory !== 'off' && bound) readers.push(peopleDirectoryOf(deps.db))
        if (options.appPeople) readers.push(options.appPeople)
    }
    const scope: DirectoryScope = {
        tenantId: row.tenantId,
        orgId: row.id,
        // A fixed org source records under no binding, whatever the row holds.
        providerOrgId: fixed ? null : row.providerOrgId,
    }
    return { orgId: row.id, people: await chainDirectories(...readers).lookup(scope, wanted) }
}

/** The team's current members as a reader: its active members, never an invitation. */
function currentMembers(members: Awaited<ReturnType<AuthPort['listMembers']>>): PeopleDirectoryReader {
    const byId = new Map<string, DirectoryEntry>()
    for (const member of members) {
        if (member.status !== 'active' || member.id.includes(':')) continue
        byId.set(member.id, { id: member.id, name: member.name, email: member.email || null })
    }
    return {
        lookup: async (_scope, ids) => new Map(ids.flatMap((id) => (byId.has(id) ? [[id, byId.get(id)!]] : []))),
    }
}
