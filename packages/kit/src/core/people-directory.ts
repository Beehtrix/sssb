import type { Role } from './roles'
import type { DbPort } from '../ports/db'

/**
 * The people directory (safeinsights/sssb#474, #469): a name, and a verified address, for the people who acted in a
 * team, recorded from each person's OWN session and never from a listing of the identity provider's users. On an
 * instance several products share, a listing would copy every product's people into the app, and would tell an app's
 * admin whether an address has an account anywhere on it.
 *
 * What fills it is a strategy the deployment chooses (`params.auth.peopleDirectory`): `sign-in`, the default, which
 * records a person from their session as they use the app, or `off`. Whatever fills it, everything that names people
 * reads it through {@link PeopleDirectoryReader}, by id, so a strategy can change without its readers changing.
 */

/** The most ids one lookup takes: a page of rows' actors, never a list of the tenant's people. */
export const PEOPLE_DIRECTORY_MAX_IDS = 500

/** One person as the directory holds them in one team. */
export interface DirectoryEntry {
    /** The identity provider's id of the person. */
    id: string
    /** Their name, or null when their session had none. */
    name: string | null
    /**
     * An address to show in place of a missing name, or null. The people directory's own entries hold the primary
     * address only while the identity provider said it was verified; another reader's hold what that reader holds (the
     * provider's member list, an app's own table).
     */
    email: string | null
}

/** The one team of one tenant a lookup reads. */
export interface DirectoryScope {
    tenantId: string
    orgId: string
    /**
     * The team's binding to the identity provider's organization now (`organizations.provider_org_id`), or null under a
     * fixed org source: a row recorded under another binding is never returned, so a team rebound to another provider
     * organization never shows its new members the people the old one placed there.
     */
    providerOrgId: string | null
}

/**
 * Names for people by id, in one team of one tenant. There is no lookup by address or by name, and no list: a reader
 * asks only about the ids it already holds (the actors on the audit rows it shows), at most
 * {@link PEOPLE_DIRECTORY_MAX_IDS} at a time. An id that holds a `:` (a machine, a `system:` writer, an erased person's
 * pseudonym) is never a person's, and is never found.
 *
 * It authorizes nothing: a caller decides first who may see the team's people.
 */
export interface PeopleDirectoryReader {
    lookup(scope: DirectoryScope, ids: readonly string[]): Promise<ReadonlyMap<string, DirectoryEntry>>
}

/** Who the app's rule is asked about: the person, and the team their session acts in. */
export interface PeopleDirectoryPerson {
    userId: string
    tenantSlug: string
    orgSlug: string
    role: Role
}

/**
 * The app's own rule for whom the directory records under a fixed org source, exported as `peopleDirectoryRecords`
 * from its server-only seam (`src/app-config/server.ts`), its abilities seam (`src/app-config/abilities.ts`), or both:
 * a person either admits is recorded (safeinsights/sssb#558), and so are their sign-ins on the audit trail
 * (`sign-in.succeeded`). A fixed org source places everyone the identity provider signs in in the home org, another
 * product's people included on a shared instance, so the directory records nobody there but those a rule admits: name them by `userId`, from the deployment's parameters or the app's own data read
 * through `ctx.db`, never by address. Only `true` records; anything else, a throw included, records nothing. Under the
 * provider's organizations no rule is asked: a person with standing in a bound team is recorded. The abilities module
 * is bundled for the browser too, so a rule there imports types only; the server-only module may import the
 * deployment's parameters, which is where a rule naming admins the deployment configures belongs.
 */
export type PeopleDirectoryRule = (
    person: PeopleDirectoryPerson,
    ctx: { db: DbPort },
) => boolean | undefined | Promise<boolean | undefined>

/** Whether an entry names the person: a name, or an address to show in its place. */
function names(entry: DirectoryEntry | undefined): entry is DirectoryEntry {
    return entry !== undefined && (Boolean(entry.name?.trim()) || Boolean(entry.email?.trim()))
}

/**
 * One reader over several, asked in order: each is asked only about the ids the ones before it left unnamed (no entry,
 * or one with neither a name nor an address), and an entry for an id nobody asked about is dropped. The deployment's
 * directory first, then an app's own people (safeinsights/sssb#469), say.
 */
export function chainDirectories(...readers: readonly PeopleDirectoryReader[]): PeopleDirectoryReader {
    return {
        async lookup(scope, ids) {
            const found = new Map<string, DirectoryEntry>()
            let left = [...new Set(ids)]
            for (const reader of readers) {
                if (left.length === 0) break
                const asked = new Set(left)
                for (const [id, entry] of await reader.lookup(scope, left)) {
                    // Only what an entry is: a reader that hands back whole rows of its own passes on nothing else.
                    if (asked.has(id) && names(entry)) found.set(id, { id, name: entry.name, email: entry.email })
                }
                left = left.filter((id) => !found.has(id))
            }
            return found
        },
    }
}
