import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { findOrg, people, type SeedPerson } from '@sssb/app-config/seed'
import { jwtVerify } from 'jose'
import { cookies } from 'next/headers'
import { DEFAULT_LOCALE, isLocale, type Locale } from '../../core/locale'
import { simulatedProviderOrgId } from '../../core/org-binding'
import { canonicalPersonTimeZone } from '../../core/time-zone'
import { isRestricted, isRole, type Role } from '../../core/roles'
import type {
    AuthPort,
    AuthSession,
    AuthUser,
    CreatedInvite,
    InviteInput,
    InviteRevocation,
    MemberRemoval,
    MemberRoleChange,
    Membership,
    MemberStanding,
    OrgRef,
    ProfileUpdate,
} from '../../ports/auth'
import { AuthRequiredError, ForbiddenError } from '../../ports/errors'
import { authSettings } from '../auth-tenancy'
import {
    accountMethods,
    refuseTeamChange,
    type ProviderAccountRecord,
    type ProviderAccounts,
    type ProviderIdentitySource,
} from '../configured-auth'
import type { SessionSecondFactor } from '../../core/second-factor'
import type { SecondFactorProof } from '../../ports/second-factor'
import { writeJsonAtomic, writeJsonAtomicSync } from './atomic-write'
import { reserveDemoWorldRoom } from './world-budget'
import { forgetActiveOrg, forgetPerson, updatePersonState, writeViewpointCookie } from './simulator'
import { dataDir } from './data-dir'
import {
    checkProof,
    forgetSecondFactor,
    type ProofRefusal,
    secondFactorStateFor,
    signInChallengeFor,
} from './second-factor-store'
import {
    nowSeconds,
    resolveMembership,
    SESSION_COOKIE,
    SESSION_ISSUER,
    sessionSecret,
    type SimulatedSession,
    startSession,
    writeSession,
} from './session'

interface ProfileOverride {
    name?: string
    locale?: Locale
    /** The person's display time zone (an IANA name or `browser`); absent when they have set none. */
    timeZone?: string
}

function overridesFile(): string {
    return path.join(dataDir('auth'), 'profile-overrides.json')
}

function readOverrides(): Record<string, ProfileOverride> {
    const file = overridesFile()
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, ProfileOverride>) : {}
}

export interface StoredInvite {
    id: string
    email: string
    role: Role
    orgSlug: string
    invitedAt: string
}

function invitesFile(): string {
    return path.join(dataDir('auth'), 'invites.json')
}

export function readInvites(): StoredInvite[] {
    const file = invitesFile()
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as StoredInvite[]) : []
}

/** Simulated-mode-only lookup used by the Simulator APIs and the accept-invite page (NOT part of AuthPort). */
export function findInvite(id: string): StoredInvite | undefined {
    return readInvites().find((invite) => invite.id === id)
}

function peopleFile(): string {
    return path.join(dataDir('auth'), 'people.json')
}

/**
 * Overlay of people created by acceptInvite (simulated-mode-only, NOT part of AuthPort): every seed
 * person is static, but an accepted invite needs somewhere durable to live across restarts, so
 * this is the same read-a-JSON-array-or-default-empty pattern as invites.json.
 */
function listDynamicPeople(): SeedPerson[] {
    const file = peopleFile()
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as SeedPerson[]) : []
}

/**
 * What personal-data requests have done to the simulated world's accounts (ADR-0016), as an overlay, since a seed
 * person is static: `deleted`, the accounts an erasure deleted (`AUTH_ACCOUNT_ERASURE=delete`), gone from every list
 * and every session; `leftOrgs`, the orgs an erasure removed a kept account from. Under `auth/`, so a world reset wipes
 * it with the rest of the world's people; a Snapshot neither saves nor restores it, as a database's backup leaves the
 * identity provider (`RESTORE_KEPT_AUTH_FILES`, ./simulator-admin.ts).
 */
interface ErasureOverlay {
    deleted: string[]
    leftOrgs: Record<string, string[]>
}

function erasureFile(): string {
    return path.join(dataDir('auth'), 'erasure.json')
}

function readErasure(): ErasureOverlay {
    const file = erasureFile()
    if (!existsSync(file)) return { deleted: [], leftOrgs: {} }
    const stored = JSON.parse(readFileSync(file, 'utf8')) as Partial<ErasureOverlay>
    return { deleted: stored.deleted ?? [], leftOrgs: stored.leftOrgs ?? {} }
}

/**
 * What team management has done to the simulated world's memberships (safeinsights/sssb#123), as an overlay, since a
 * seed person is static: `roles`, a member's role in an org as an admin changed it; `removed`, the orgs a member was
 * taken out of; `added`, the orgs an existing account joined by accepting an invitation. Under `auth/` with the people, so a world reset wipes it, and kept over a Snapshot's restore, as the
 * identity provider's own record would be (`RESTORE_KEPT_AUTH_FILES`, ./simulator-admin.ts). Read on every lookup, as
 * the provider is asked afresh, so a change reaches the member's next request.
 */
interface TeamOverlay {
    roles: Record<string, Record<string, Role>>
    removed: Record<string, string[]>
    /**
     * Memberships an existing account gained by accepting an invitation (the account kept, as Clerk adds a membership
     * to the account that holds the invited address rather than making another).
     */
    added: Record<string, { orgSlug: string; role: Role }[]>
}

function teamFile(): string {
    return path.join(dataDir('auth'), 'team.json')
}

function readTeam(): TeamOverlay {
    const file = teamFile()
    if (!existsSync(file)) return { roles: {}, removed: {}, added: {} }
    const stored = JSON.parse(readFileSync(file, 'utf8')) as Partial<TeamOverlay>
    return { roles: stored.roles ?? {}, removed: stored.removed ?? {}, added: stored.added ?? {} }
}

/** The simulated provider's org names as a rename left them (`updateOrgName`), over the seed's. Kept as `team.json` is. */
function orgNamesFile(): string {
    return path.join(dataDir('auth'), 'org-names.json')
}

function readOrgNames(): Record<string, string> {
    const file = orgNamesFile()
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>) : {}
}

/** A person's memberships as the overlays leave them: an erasure's and team management's removals, and changed roles. */
function overlaidMemberships(
    person: SeedPerson,
    left: readonly string[] | undefined,
    team: TeamOverlay,
): SeedPerson['memberships'] {
    const removed = team.removed[person.id] ?? []
    const roles = team.roles[person.id] ?? {}
    const own = person.memberships.map((m) => m.orgSlug)
    return [...person.memberships, ...(team.added[person.id] ?? []).filter((m) => !own.includes(m.orgSlug))]
        .filter((m) => !left?.includes(m.orgSlug) && !removed.includes(m.orgSlug))
        .map((m) => (roles[m.orgSlug] ? { ...m, role: roles[m.orgSlug]! } : m))
}

/** Seed + dynamic people as one list — the sign-in picker, Simulator People, and every person
 *  lookup below all need "everyone who can sign in", not just the static seed. A deleted account is in no list, and an
 *  account an erasure removed from an org has no membership of it. */
export function listAllPeople(): SeedPerson[] {
    const { deleted, leftOrgs } = readErasure()
    const team = readTeam()
    return [...people, ...listDynamicPeople()]
        .filter((person) => !deleted.includes(person.id))
        .map((person) => ({ ...person, memberships: overlaidMemberships(person, leftOrgs[person.id], team) }))
}

function findPerson(id: string | undefined): SeedPerson | undefined {
    return id ? listAllPeople().find((p) => p.id === id) : undefined
}

/** A person's locale if the app serves it, else the default: a seed may name one the app does not register. */
function servedLocale(locale: Locale): Locale {
    return isLocale(locale) ? locale : DEFAULT_LOCALE
}

/**
 * Simulated-mode-only locale lookup (NOT part of AuthPort) — the notification fan-out's `resolveLocale`
 * enrichment, and the job context's (`JobContext.resolveLocale`, which the simulated runner fills, so the
 * digest email follows it too), so a recipient's email/SMS render in their language. Honours a
 * profile-override locale first, then the person's seed locale, either one the app does not serve read as the
 * default; undefined for an unknown id (callers then fall back to the app default). Real mode has no analog (Clerk
 * memberships carry no locale), so this stays fake-only and behind those optional dependencies.
 */
export function personLocale(userId: string): Locale | undefined {
    const person = findPerson(userId)
    if (!person) return undefined
    return servedLocale(readOverrides()[person.id]?.locale ?? person.locale)
}

/**
 * Simulated-mode-only time zone lookup (NOT part of AuthPort), beside {@link personLocale}: the person's own display
 * zone as their profile set it (an IANA name, or `browser`), for the notification fan-out's `resolveTimeZone`, so the
 * days their email and SMS name are shown in it (safeinsights/sssb#460). Undefined for an unknown id or a person who
 * set none, whose team's zone, then the deployment's, applies.
 */
export function personTimeZone(userId: string): string | undefined {
    const person = findPerson(userId)
    if (!person) return undefined
    return readOverrides()[person.id]?.timeZone
}

/**
 * A person with no membership (a seed person, or one in the dynamic-people overlay, whose `memberships` is empty)
 * signs in as the real adapter reads such an account (../real/auth.ts): the role `none`, in no org (''), which the
 * ability layer refuses as an org id, so they have no org-scoped ability (safeinsights/sssb#332).
 */
function toUser(
    person: SeedPerson,
    activeOrgSlug: string,
    secondFactorAt?: number,
    session?: SimulatedSession,
): AuthUser {
    const override = readOverrides()[person.id] ?? {}
    const membership = resolveMembership(person, activeOrgSlug)
    const role: Role = membership?.role ?? 'none'
    return {
        id: person.id,
        name: override.name ?? person.name,
        email: person.email,
        emailVerified: seededEmailVerified(person),
        secondFactor: secondFactorStateFor(person.id),
        ...sessionSecondFactorAt(secondFactorAt),
        role,
        locale: servedLocale(override.locale ?? person.locale),
        ...(override.timeZone === undefined ? {} : { timeZone: override.timeZone }),
        // Ambient site: a person's tenant is fixed, never the active org's business.
        tenantSlug: person.tenantSlug,
        orgSlug: membership?.orgSlug ?? '',
        ...providerOrgIdFor(membership?.orgSlug),
        restricted: isRestricted(person.restricted, role),
        ...authSessionOf(session),
    }
}

/** `AuthUser.session` for a cookie's session, as a spread: nothing for a cookie written before sessions had ids. */
function authSessionOf(session: SimulatedSession | undefined): { session?: AuthSession } {
    if (session === undefined) return {}
    return { session: { id: session.id, startedAt: new Date(session.startedAt * 1000).toISOString() } }
}

/**
 * The simulated identity provider's id for a seeded org (`simulatedProviderOrgId`), as `{ providerOrgId }` to spread,
 * or nothing for no org or one the seed does not hold: what the seed binds the org's row to, so the configured port
 * checks the binding here as it does over Clerk (../configured-auth.ts, safeinsights/sssb#438).
 */
function providerOrgIdFor(orgSlug: string | undefined): { providerOrgId?: string } {
    return orgSlug && findOrg(orgSlug) ? { providerOrgId: simulatedProviderOrgId(orgSlug) } : {}
}

/**
 * Whether the seed makes the person's address verified: left out, it is; otherwise only `true` is, so a seed written in
 * JS that holds `null` or `'false'` is unverified, as Clerk's adapter reads an unknown value.
 */
function seededEmailVerified(person: SeedPerson): boolean {
    return person.emailVerified === undefined ? true : person.emailVerified === true
}

/** The orgs a person belongs to, each with its per-org role — drives the OrgSwitcher. */
function orgsForPerson(person: SeedPerson): OrgRef[] {
    return person.memberships.flatMap((m) => {
        const org = findOrg(m.orgSlug)
        const name = readOrgNames()[m.orgSlug] ?? org?.name
        return org && name ? [{ slug: org.slug, name, role: m.role, ...providerOrgIdFor(org.slug) }] : []
    })
}

/**
 * `AuthUser.sessionSecondFactor` for a session whose `sf` claim says it passed a second factor at `secondFactorAt`
 * (epoch seconds), as a spread: whole minutes since, or nothing for a session that passed none. A claim from the
 * future (a clock moved back) reads as now.
 */
function sessionSecondFactorAt(secondFactorAt: number | undefined): { sessionSecondFactor?: SessionSecondFactor } {
    if (secondFactorAt === undefined) return {}
    return { sessionSecondFactor: { ageMinutes: Math.max(0, Math.floor((nowSeconds() - secondFactorAt) / 60)) } }
}

async function readSession(): Promise<{
    person: SeedPerson
    orgSlug: string
    secondFactorAt?: number
    firstFactorAt?: number
    session?: SimulatedSession
} | null> {
    const jar = await cookies()
    const token = jar.get(SESSION_COOKIE)?.value
    if (!token) return null
    try {
        const { payload } = await jwtVerify(token, sessionSecret(), { issuer: SESSION_ISSUER })
        const person = findPerson(payload.sub)
        if (!person) return null
        const claimed = typeof payload['org'] === 'string' ? payload['org'] : undefined
        // A stale/foreign org claim must not stick — fall back to the first membership.
        const orgSlug = resolveMembership(person, claimed ?? '')?.orgSlug ?? ''
        // When this session passed a second factor (written by ./session.ts `writeSession`); anything else is none.
        const sf = payload['sf']
        const secondFactorAt = typeof sf === 'number' && Number.isInteger(sf) && sf > 0 ? sf : undefined
        // When it last proved the person's password (`ff`, the reverification window's); anything else is none.
        const ff = payload['ff']
        const firstFactorAt = typeof ff === 'number' && Number.isInteger(ff) && ff > 0 ? ff : undefined
        // Which session (./session.ts `writeSession`); a cookie written before sessions had ids names none.
        const sid = payload['sid']
        const sst = payload['sst']
        const session =
            typeof sid === 'string' && sid !== '' && typeof sst === 'number' && Number.isInteger(sst) && sst > 0
                ? { id: sid, startedAt: sst }
                : undefined
        return {
            person,
            orgSlug,
            ...(secondFactorAt === undefined ? {} : { secondFactorAt }),
            ...(firstFactorAt === undefined ? {} : { firstFactorAt }),
            ...(session === undefined ? {} : { session }),
        }
    } catch {
        return null
    }
}

/**
 * Records that the session of `personId` passed a second factor just now (its `sf` claim): the step-up's twin of Clerk
 * updating the session's `fva` once a verification completes (`../../server-lib/simulated-second-factor.ts`, the
 * `verify` route, after the store has taken the person's code). The same session, its person and org: nothing when the
 * browser holds no session, or one of somebody else. INTERNAL, as the session module is.
 */
export async function markSessionSecondFactorPassed(personId: string): Promise<boolean> {
    const session = await readSession()
    if (!session || session.person.id !== personId) return false
    await writeSession(personId, session.orgSlug, nowSeconds(), session.session ?? null, session.firstFactorAt)
    return true
}

/**
 * Records that the session of `personId` proved the person's password just now (its `ff` claim): the reverification
 * step's twin of Clerk updating the first factor's half of `fva` (`../../server-lib/simulated-second-factor.ts`, a
 * set-up past the window). It is no second factor: `sf` is kept as it was. The same session, its person and org; nothing
 * when the browser holds no session, or one of somebody else. INTERNAL, as the session module is.
 */
export async function markSessionPasswordPassed(personId: string): Promise<boolean> {
    const session = await readSession()
    if (!session || session.person.id !== personId) return false
    await writeSession(personId, session.orgSlug, session.secondFactorAt, session.session ?? null, nowSeconds())
    return true
}

/**
 * When the session of `personId` last proved the person's first factor, in epoch milliseconds: the later of its
 * sign-in (`sst`) and a password (`ff`); undefined when the browser holds no such session, or one that names neither.
 * What the reverification window of a person with no second factor is measured from, as Clerk measures it from the
 * first factor's half of `fva` (`../../core/simulated-identity.ts`): a code given before a removal does not count.
 */
export async function sessionFirstFactorCheckMs(personId: string): Promise<number | undefined> {
    const session = await readSession()
    if (!session || session.person.id !== personId) return undefined
    const checks = [session.session?.startedAt, session.firstFactorAt].filter((at): at is number => at !== undefined)
    return checks.length === 0 ? undefined : Math.max(...checks) * 1000
}

/** How a simulated sign-in ended (`devSignIn`). */
export type DevSignInResult =
    | { status: 'complete' }
    /** The person has a second factor: sign in again with a code from one of `factors`. No session was written. */
    | { status: 'needs-second-factor'; factors: ('authenticator' | 'backup')[] }
    /** The code was not taken (`ProofRefusal`, the port's words). No session was written. */
    | { status: 'refused'; reason: ProofRefusal }

/**
 * Simulated-mode-only sign-in, used by an app's `/api/auth/dev-signin` route (NOT part of AuthPort): the fake
 * identity provider's twin of signing in, the second step included. Whether a second factor is asked is decided by
 * the fake's own store (`signInChallengeFor`), never by anything a caller says: a person who has set up an
 * authenticator gets a session only with a `proof` the store takes (an authenticator code, used once, or an unused
 * backup code, then spent), and without one the answer is `needs-second-factor` with the factors to choose from, and
 * no session. A caller that passes no proof for such a person (an app route written before the second step) is
 * REFUSED that way, never let through. A proof given for a person with no second factor is not looked at. The
 * Simulator's `second-factor/*` routes (../../server-lib/simulated-second-factor.ts) set one up, and ./world-sign-in.ts
 * is the Simulator's own "become this person", which asks for nothing.
 *
 * On success it restores the person's remembered active org (Simulator continuity) when it's still one they belong
 * to, else their first membership, and points the Simulator panel's viewpoint at them.
 */
export async function devSignIn(personId: string, proof?: SecondFactorProof): Promise<DevSignInResult> {
    const person = findPerson(personId)
    if (!person) throw new ForbiddenError(`unknown person: ${personId}`)
    const challenge = signInChallengeFor(person.id)
    if (challenge) {
        if (proof === undefined) return { status: 'needs-second-factor', factors: challenge.factors }
        const checked = await checkProof(person.id, proof)
        if (!checked.ok) return { status: 'refused', reason: checked.reason }
    }
    // The session has passed a second factor only when one was asked for and given.
    await startSession(person, { secondFactorPassed: challenge !== null })
    return { status: 'complete' }
}

/** How accepting an invitation ended (`acceptInvite`). */
export type AcceptInviteResult =
    /**
     * The person is signed in: `id` is theirs, and `tenantSlug` the tenant of the team they joined, whose agreements the
     * accept page showed; null for an account of another tenant, which acts in its own and joined no team it can act in.
     */
    | { status: 'complete'; id: string; tenantSlug: string | null }
    /**
     * The invited address is an existing account's, `personId`, and it has a second factor: accept again with a code
     * from one of `factors`. Nothing changed: no membership, no session, and the invitation is still pending. The id is
     * the simulated world's, which its people picker shows anyone: the accept page hands it to the demo fill, which types
     * that person's code.
     */
    | { status: 'needs-second-factor'; factors: ('authenticator' | 'backup')[]; personId: string }
    /** The code was not taken (`ProofRefusal`, the port's words). Nothing changed. */
    | { status: 'refused'; reason: ProofRefusal }

/**
 * Simulated-mode-only surface used by /api/auth/accept-invite (NOT part of AuthPort — same doc-comment
 * convention as devSignIn). The real analog is Clerk's client-side ticket flow
 * (packages/kit/src/adapters/real/accept-invite-form.tsx), which isn't expressible as a server port method:
 * there's no session yet to call it against.
 *
 * - **An address no account holds:** the invitation becomes a new person, appended to the people.json overlay, in the
 *   team's tenant, signed in (a ticket sign-up, which has no second step).
 * - **An address an account holds**, in any tenant (Clerk keeps one account per address per instance): that account
 *   gains the membership, as Clerk adds it to the account rather than making another. It is a sign-in as that
 *   account, so the fake's own second-step rule applies, as `devSignIn`'s does and as the real ticket form handles a
 *   second step Clerk asks for (safeinsights/sssb#194; whether a ticket sign-in asks is cutover row `auth-dev`'s): an account with a second factor gets `needs-second-factor` without a `proof`, and is
 *   signed in, and joined, only once the store takes one. The account keeps its own tenant: an account of another
 *   tenant joins a team its tenant claim does not name, and so, under a multi tenancy, acts in no team of the
 *   invitation's tenant, as a Clerk account that claims another tenant does (safeinsights/sssb#1064). The invitation
 *   is used up all the same; the account is signed in to its own team, and the answer's `tenantSlug` is null, so no
 *   agreement of the inviting tenant is recorded for it.
 *
 * Either way the invitation is used up only on `complete`, and the Simulator viewpoint cookie follows the person.
 */
export async function acceptInvite(
    inviteId: string,
    profile: { name: string; locale?: string },
    proof?: SecondFactorProof,
): Promise<AcceptInviteResult> {
    const invite = findInvite(inviteId)
    if (!invite) throw new ForbiddenError(`unknown invite: ${inviteId}`)
    if (typeof profile.name !== 'string') throw new ForbiddenError('invalid name')
    const name = profile.name.trim()
    if (!name) throw new ForbiddenError('name is required')
    // The same bound updateProfile keeps, so a person cannot get a name at sign-up that they could not set later.
    if (!isProfileName(name)) throw new ForbiddenError('invalid name')

    // The tenant of the team the invitation is to: the clickwrap the accept page showed is that tenant's.
    const tenantSlug = findOrg(invite.orgSlug)?.tenantSlug ?? ''
    // One account per address, whatever its tenant: two accounts of one address would share an inbox and confuse a
    // personal-data request by address. A world written before that held one per tenant: the team's own comes first.
    const holders = listAllPeople().filter((p) => p.email.toLowerCase() === invite.email.toLowerCase())
    const existing = holders.find((p) => p.tenantSlug === tenantSlug) ?? holders[0]
    if (existing) {
        const challenge = signInChallengeFor(existing.id)
        if (challenge) {
            if (proof === undefined)
                return { status: 'needs-second-factor', factors: challenge.factors, personId: existing.id }
            const checked = await checkProof(existing.id, proof)
            if (!checked.ok) return { status: 'refused', reason: checked.reason }
        }
        const team = readTeam()
        team.removed[existing.id] = (team.removed[existing.id] ?? []).filter((slug) => slug !== invite.orgSlug)
        if (team.roles[existing.id]) delete team.roles[existing.id]![invite.orgSlug]
        team.added[existing.id] = [
            ...(team.added[existing.id] ?? []).filter((m) => m.orgSlug !== invite.orgSlug),
            { orgSlug: invite.orgSlug, role: invite.role },
        ]
        // A membership of their own record (one they were removed from) comes back with the role the invitation offers.
        const own = [...people, ...listDynamicPeople()].find((p) => p.id === existing.id)
        if (own?.memberships.some((m) => m.orgSlug === invite.orgSlug)) {
            team.roles[existing.id] = { ...(team.roles[existing.id] ?? {}), [invite.orgSlug]: invite.role }
        }
        writeJsonAtomicSync(teamFile(), team)
        await writeJsonAtomic(
            invitesFile(),
            readInvites().filter((i) => i.id !== inviteId),
        )
        // The session has passed a second factor only when one was asked for and given, as `devSignIn`'s. An account of
        // another tenant is signed in where it acts, its own team, not in the team it cannot act in.
        if (existing.tenantSlug !== tenantSlug) {
            await startSession(existing, { secondFactorPassed: challenge !== null })
            return { status: 'complete', id: existing.id, tenantSlug: null }
        }
        await writeSession(existing.id, invite.orgSlug, challenge ? nowSeconds() : undefined)
        await writeViewpointCookie(`person:${existing.id}`)
        return { status: 'complete', id: existing.id, tenantSlug }
    }

    const person: SeedPerson = {
        id: `person-invited-${inviteId.slice(0, 8)}`,
        name,
        email: invite.email,
        // The new person starts life in the language they accepted the invite in.
        locale: isLocale(profile.locale) ? profile.locale : DEFAULT_LOCALE,
        // Ambient site is the tenant that owns the org they were invited into.
        tenantSlug,
        memberships: [{ orgSlug: invite.orgSlug, role: invite.role }],
        // The role says it (`isRestricted` reads it), as a Clerk invitation writes only the role: a person-level flag here
        // would keep a promoted member restricted in every team, which no deployment does.
        restricted: false,
    }
    await writeJsonAtomic(peopleFile(), [...listDynamicPeople(), person])
    await writeJsonAtomic(
        invitesFile(),
        readInvites().filter((i) => i.id !== inviteId),
    )
    await writeSession(person.id, invite.orgSlug)
    await writeViewpointCookie(`person:${person.id}`)
    return { status: 'complete', id: person.id, tenantSlug: person.tenantSlug }
}

export const fakeAuth: AuthPort = {
    async getCurrentUser(): Promise<AuthUser | null> {
        const session = await readSession()
        return session ? toUser(session.person, session.orgSlug, session.secondFactorAt, session.session) : null
    },

    async requireUser(): Promise<AuthUser> {
        const user = await this.getCurrentUser()
        if (!user) throw new AuthRequiredError()
        return user
    },

    async requireRole(...roles: Role[]): Promise<AuthUser> {
        const user = await this.requireUser()
        if (!roles.includes(user.role)) throw new ForbiddenError(`requires one of: ${roles.join(', ')}`)
        return user
    },

    signInPath(returnTo?: string): string {
        return returnTo ? `/signin?returnTo=${encodeURIComponent(returnTo)}` : '/signin'
    },

    async signOut(): Promise<void> {
        const jar = await cookies()
        jar.delete(SESSION_COOKIE)
    },

    async updateProfile(update: ProfileUpdate): Promise<AuthUser> {
        const session = await readSession()
        if (!session) throw new AuthRequiredError()
        // Refused as the real adapter refuses (./../real/auth.ts), before anything is stored: a name that is not a
        // non-blank string of at most 256 characters, a locale this app does not ship. Only the two known fields are
        // stored, so a body with anything else in it cannot reach every page that renders this person. A display time
        // zone that is neither an IANA name nor `browser` is refused too; null clears it.
        if (update.name !== undefined && !isProfileName(update.name)) throw new ForbiddenError('invalid name')
        if (update.locale !== undefined && !isLocale(update.locale)) throw new ForbiddenError('unknown locale')
        const timeZone =
            update.timeZone === undefined
                ? undefined
                : // '' is `ProfileScreen`'s "none of my own" (`TIME_ZONE_UNSET`): it clears, as null does.
                  update.timeZone === null || update.timeZone === ''
                  ? null
                  : canonicalPersonTimeZone(update.timeZone)
        if (update.timeZone !== undefined && timeZone === undefined) throw new ForbiddenError('unknown time zone')
        const overrides = readOverrides()
        const { timeZone: previousTimeZone, ...rest } = overrides[session.person.id] ?? {}
        // null clears the person's zone; absent keeps the one they had.
        const keptTimeZone = timeZone === null ? undefined : (timeZone ?? previousTimeZone)
        overrides[session.person.id] = {
            ...rest,
            ...(update.name === undefined ? {} : { name: update.name }),
            ...(update.locale === undefined ? {} : { locale: update.locale }),
            ...(keptTimeZone === undefined ? {} : { timeZone: keptTimeZone }),
        }
        await writeJsonAtomic(overridesFile(), overrides)
        return toUser(session.person, session.orgSlug, session.secondFactorAt, session.session)
    },

    async listMembers(orgSlug: string): Promise<Membership[]> {
        const members: Membership[] = listAllPeople()
            .filter((p) => p.memberships.some((m) => m.orgSlug === orgSlug))
            .map((p) => {
                const user = toUser(p, orgSlug)
                return { id: p.id, name: user.name, email: p.email, role: user.role, status: 'active' as const }
            })
        const invited: Membership[] = readInvites()
            .filter((i) => i.orgSlug === orgSlug)
            .map((i) => ({ id: i.id, name: null, email: i.email, role: i.role, status: 'invited' as const }))
        return [...members, ...invited]
    },

    async getMember(orgSlug: string, userId: string): Promise<MemberStanding | null> {
        // Read afresh from the world on every call (seed + accepted invites): nothing is cached, so a
        // person who leaves the org is a non-member on the very next call.
        const person = findPerson(userId)
        const membership = person?.memberships.find((m) => m.orgSlug === orgSlug)
        if (!person || !membership) return null
        return {
            role: membership.role,
            restricted: isRestricted(person.restricted, membership.role),
            name: readOverrides()[person.id]?.name ?? person.name,
            email: person.email,
            emailVerified: seededEmailVerified(person),
            ...providerOrgIdFor(orgSlug),
        }
    },

    async createInvite(invite: InviteInput): Promise<CreatedInvite> {
        if (!isRole(invite.role)) throw new ForbiddenError('unknown role')
        const stored: StoredInvite = {
            id: crypto.randomUUID(),
            email: invite.email,
            role: invite.role,
            orgSlug: invite.orgSlug,
            invitedAt: new Date().toISOString(),
        }
        // A hosted demo's world has a size bound (./world-budget.ts): a full one takes no invitation.
        reserveDemoWorldRoom(Buffer.byteLength(JSON.stringify(stored)), 0)
        await writeJsonAtomic(invitesFile(), [...readInvites(), stored])
        // The accept page finds the invitation by its id (`findInvite`).
        const acceptUrl = new URL(invite.acceptPageUrl)
        acceptUrl.searchParams.set('invite', stored.id)
        return {
            id: stored.id,
            name: null,
            email: stored.email,
            role: stored.role,
            status: 'invited',
            acceptUrl: acceptUrl.toString(),
        }
    },

    async updateMemberRole(change: MemberRoleChange): Promise<Membership | null> {
        refuseTeamChange(change)
        const person = findPerson(change.userId)
        if (!person?.memberships.some((m) => m.orgSlug === change.orgSlug)) return null
        // Read and written with no await between, as `revokeInvites` is: two changes at once must not lose either.
        const team = readTeam()
        team.roles[change.userId] = { ...(team.roles[change.userId] ?? {}), [change.orgSlug]: change.role }
        writeJsonAtomicSync(teamFile(), team)
        const user = toUser(findPerson(change.userId)!, change.orgSlug)
        return { id: person.id, name: user.name, email: person.email, role: user.role, status: 'active' }
    },

    async removeMember(removal: MemberRemoval): Promise<boolean> {
        refuseTeamChange(removal)
        const person = findPerson(removal.userId)
        if (!person?.memberships.some((m) => m.orgSlug === removal.orgSlug)) return false
        const team = readTeam()
        team.removed[removal.userId] = [...new Set([...(team.removed[removal.userId] ?? []), removal.orgSlug])]
        // A later invitation and acceptance is a new membership: it starts from the role it offers, not this one.
        if (team.roles[removal.userId]) delete team.roles[removal.userId]![removal.orgSlug]
        writeJsonAtomicSync(teamFile(), team)
        forgetActiveOrg(`person:${removal.userId}`, [removal.orgSlug])
        return true
    },

    async revokeInvite(revocation: InviteRevocation): Promise<Membership | null> {
        const all = readInvites()
        const invite = all.find((i) => i.id === revocation.inviteId && i.orgSlug === revocation.orgSlug)
        if (!invite) return null
        writeJsonAtomicSync(
            invitesFile(),
            all.filter((i) => i !== invite),
        )
        return { id: invite.id, name: null, email: invite.email, role: invite.role, status: 'invited' }
    },

    async updateOrgName(orgSlug: string, name: string): Promise<void> {
        // An org the seed does not hold has no provider organization in the simulated world: nothing to rename.
        if (!findOrg(orgSlug)) return
        writeJsonAtomicSync(orgNamesFile(), { ...readOrgNames(), [orgSlug]: name })
    },

    async listMyOrgs(): Promise<OrgRef[]> {
        const session = await readSession()
        if (!session) return []
        return orgsForPerson(session.person)
    },

    async setActiveOrg(orgSlug: string): Promise<void> {
        const session = await readSession()
        if (!session) throw new AuthRequiredError()
        if (!session.person.memberships.some((m) => m.orgSlug === orgSlug)) {
            throw new ForbiddenError(`no membership in org: ${orgSlug}`)
        }
        // The same session in another org: what it has passed, it keeps.
        await writeSession(
            session.person.id,
            orgSlug,
            session.secondFactorAt,
            session.session ?? null,
            session.firstFactorAt,
        )
        updatePersonState(`person:${session.person.id}`, { activeOrgSlug: orgSlug })
    },

    findAccount: (tenantSlug, lookup) => fakeAccountMethods().findAccount(tenantSlug, lookup),
    revokeInvites: (email, orgSlugs) => fakeAccountMethods().revokeInvites(email, orgSlugs),
    removeFromOrgs: (tenantSlug, userId, orgSlugs) => fakeAccountMethods().removeFromOrgs(tenantSlug, userId, orgSlugs),
    memberOrgs: (tenantSlug, userId, orgSlugs) => fakeAccountMethods().memberOrgs(tenantSlug, userId, orgSlugs),
    async deleteAccount(tenantSlug, userId, orgSlugs) {
        const deletion = await fakeAccountMethods().deleteAccount(tenantSlug, userId, orgSlugs)
        // A run that stopped after the tombstone (written first, so no sign-in falls between) and before the rest was
        // removed answers `absent` the next time, since the account is gone: finish it then. Only for an account an
        // erasure deleted, never one that is merely another tenant's.
        if (deletion === 'absent' && readErasure().deleted.includes(userId)) await forgetDeletedAccount(userId)
        return deletion
    },
}

/**
 * The simulated world's accounts as a personal-data request reaches them (../configured-auth.ts `accountMethods`, which
 * confines each call to its tenant): a deleted seed person is tombstoned in the erasure overlay, a dynamic one is
 * removed from `people.json` too, and an org an erasure removes a kept person from is recorded there.
 */
const fakeAccounts: ProviderAccounts = {
    async byId(userId) {
        const person = findPerson(userId)
        return person ? accountRecord(person) : null
    },
    async byEmail(email) {
        return listAllPeople()
            .filter((person) => person.email.toLowerCase() === email)
            .map(accountRecord)
    },
    async revokeInvites(email, orgSlugs) {
        const all = readInvites()
        const kept = all.filter(
            (invite) => !(orgSlugs.includes(invite.orgSlug) && invite.email.toLowerCase() === email),
        )
        // Read and written with no await between: the erasure's run revokes a few addresses at once, and two calls
        // interleaved on the one file would each write back the invitation the other revoked.
        if (kept.length !== all.length) writeJsonAtomicSync(invitesFile(), kept)
        return all.length - kept.length
    },
    async removeFromOrgs(userId, orgSlugs) {
        const person = findPerson(userId)
        if (!person) return 0
        const leaving = person.memberships.map((m) => m.orgSlug).filter((slug) => orgSlugs.includes(slug))
        if (leaving.length === 0) return 0
        const overlay = readErasure()
        overlay.leftOrgs[userId] = [...new Set([...(overlay.leftOrgs[userId] ?? []), ...leaving])]
        await writeJsonAtomic(erasureFile(), overlay)
        return leaving.length
    },
    async orgsOf(userId) {
        return findPerson(userId)?.memberships.map((m) => m.orgSlug) ?? []
    },
    async clearAppData(userId, orgSlugs) {
        // What SSSB writes to a Clerk account for this app is the remembered active org; the simulated world keeps
        // it in the Simulator's state.
        forgetActiveOrg(`person:${userId}`, orgSlugs)
    },
    async deleteAccount(userId) {
        if (!findPerson(userId)) return 'absent'
        const overlay = readErasure()
        overlay.deleted = [...new Set([...overlay.deleted, userId])]
        delete overlay.leftOrgs[userId]
        await writeJsonAtomic(erasureFile(), overlay)
        await forgetDeletedAccount(userId)
        return 'deleted'
    },
}

/**
 * What deleting an account removes after its tombstone, each step a no-op when already done: an invitee's record, the
 * profile edits, the Simulator's state of the person, and their second factor, which goes with the account as the
 * provider's own record of it would. Run again by `fakeAuth.deleteAccount` for an account already tombstoned, so a run
 * that stopped part-way finishes on the next.
 */
async function forgetDeletedAccount(userId: string): Promise<void> {
    const dynamic = listDynamicPeople()
    if (dynamic.some((person) => person.id === userId)) {
        await writeJsonAtomic(
            peopleFile(),
            dynamic.filter((person) => person.id !== userId),
        )
    }
    const overrides = readOverrides()
    if (overrides[userId]) {
        delete overrides[userId]
        await writeJsonAtomic(overridesFile(), overrides)
    }
    forgetPerson(`person:${userId}`)
    await forgetSecondFactor(userId)
}

function accountRecord(person: SeedPerson): ProviderAccountRecord {
    return {
        id: person.id,
        name: readOverrides()[person.id]?.name ?? person.name,
        // Verified addresses only, as Clerk's adapter keeps them (../real/auth.ts `accountRecord`): a person the seed
        // marks unverified is found by id, never by an address nobody proved, and carries none into a request.
        emails: seededEmailVerified(person) ? [person.email] : [],
        // An empty claim is no claim, as Clerk's adapter reads it.
        tenantClaim: person.tenantSlug || undefined,
    }
}

/** The personal-data methods, as the environment's auth settings confine them (read per call, as the settings are). */
const fakeAccountMethods = () => accountMethods(fakeAccounts, authSettings())

/**
 * The simulated world's people as the auth settings see them (../configured-auth.ts): who is signed in and whether an
 * account exists, with no org or role in it. A person's seeded tenant is their tenant claim, so a world run in single
 * tenancy must seed its people in the configured tenant, as a deployment's accounts must not claim another.
 */
export const fakeIdentitySource: ProviderIdentitySource = {
    accounts: fakeAccounts,
    async current() {
        const session = await readSession()
        if (!session) return null
        const user = toUser(session.person, session.orgSlug, session.secondFactorAt, session.session)
        return {
            id: user.id,
            name: user.name,
            email: user.email,
            emailVerified: user.emailVerified,
            ...(user.secondFactor ? { secondFactor: user.secondFactor } : {}),
            ...(user.sessionSecondFactor ? { sessionSecondFactor: user.sessionSecondFactor } : {}),
            locale: user.locale,
            ...(user.timeZone === undefined ? {} : { timeZone: user.timeZone }),
            // An empty claim is no claim, as Clerk's adapter reads it.
            tenantClaim: session.person.tenantSlug || undefined,
            ...(user.session ? { session: user.session } : {}),
        }
    },
    async orgId(orgSlug) {
        return providerOrgIdFor(orgSlug).providerOrgId ?? null
    },
    async account(userId) {
        const person = findPerson(userId)
        if (!person) return null
        const name = readOverrides()[person.id]?.name ?? person.name
        return {
            tenantClaim: person.tenantSlug || undefined,
            name,
            email: person.email,
            emailVerified: seededEmailVerified(person),
        }
    },
}

/** A display name the auth port accepts: a string with something in it, at most 256 characters (SSSB's limit). */
function isProfileName(name: unknown): name is string {
    return typeof name === 'string' && name.trim() !== '' && name.length <= 256
}
