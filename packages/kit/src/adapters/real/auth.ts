import { isClerkAPIResponseError } from '@clerk/nextjs/errors'
import { auth, clerkClient, currentUser } from '@clerk/nextjs/server'
import { cache } from 'react'
import { DEFAULT_LOCALE, isLocale, type Locale } from '../../core/locale'
import { canonicalPersonTimeZone } from '../../core/time-zone'
import { isRestricted, isRole, type Role } from '../../core/roles'
import {
    secondFactorState,
    sessionSecondFactorFrom,
    type SecondFactorState,
    type SessionSecondFactor,
} from '../../core/second-factor'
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
import { assertClerkKeylessClosed } from './clerk-keyless'
import { checkClerkReverificationOnce } from './clerk-reverification'

/**
 * Clerk headless adapter (ADR-0003). Clerk organizations ARE our orgs
 * (product copy: "teams"); our org slug === Clerk org slug (no mapping layer). The tenant (site) is
 * ambient and lives in the user's publicMetadata, under the deployment's key (`tenantSlug` unless
 * AUTH_TENANT_METADATA_KEY says otherwise) — one Clerk instance per tenant in prod, so
 * every org a user sees belongs to their tenant. The ACTIVE org rides in unsafeMetadata.currentOrgSlug,
 * and the request-time role comes from that org membership's publicMetadata.role (role is per-org).
 * These are the default auth settings (multi tenancy, the provider's organizations); a single tenancy or a fixed
 * org source (../auth-tenancy.ts) wraps this adapter with ../configured-auth.ts, which reads Clerk's accounts
 * through `clerkIdentitySource` below.
 *
 * AUTHORED — CUTOVER (`auth-dev`): typechecked against @clerk/nextjs, never run against a real
 * Clerk instance. The auth port's contract suite (../auth-port-contract.test.ts) holds it to the same table as the fake,
 * over an in-memory Clerk that does what Clerk documents; check those answers against the dev instance at cutover.
 *
 * What a request costs (safeinsights/sssb#200): reading the session (`auth()`) is local, since Clerk's middleware
 * verified the token; the person's account (`currentUser()`) and their memberships
 * (`users.getOrganizationMembershipList`, a page per 100 orgs) are Backend API calls. Each is read at most once per
 * server render (`requestReads`), however many layouts, pages and components ask, so reading the signed-in person
 * costs a render at most two calls (more only for a person in over 100 orgs) and `listMyOrgs` adds none. Every other
 * call (a team's members, another person's account or standing, an invitation) is made each time it is asked. Nothing
 * outlives the request: a role change, a removal from an org or a ban shows on the next one (a banned account is read
 * as no one, though its session token still verifies until it lapses). A route handler is not a render, and reads on
 * each call.
 */

interface AppPublicMetadata {
    role?: string
    locale?: string
    /** The person's display time zone, an IANA name or `browser` (safeinsights/sssb#454); kept beside `locale`. */
    timeZone?: string
    restricted?: boolean
}

/**
 * The tenant a user's public metadata claims, under the deployment's key (`AUTH_TENANT_METADATA_KEY`, default
 * `tenantSlug`: ../auth-tenancy.ts): the string it holds; `undefined` when it holds none (absent, null or empty); or
 * `null` when it holds something else, which a single tenancy refuses and a multi tenancy reads as no tenant. Whether an
 * invitation may still write one is another question (`invitedTenants`, which reads a key that is present but empty as
 * a claim, and `claimMarkKey`).
 */
function tenantClaim(metadata: unknown): string | null | undefined {
    const key = authSettings().tenantMetadataKey
    // Its own property only: a key such as `toString` names something every object inherits.
    const value =
        metadata !== null && typeof metadata === 'object' && Object.hasOwn(metadata, key)
            ? (metadata as Record<string, unknown>)[key]
            : undefined
    if (value === undefined || value === null || value === '') return undefined
    return typeof value === 'string' ? value : null
}

/**
 * The team's tenant as an invitation carries it: the configured port names it by slug under a multi tenancy
 * (../configured-auth.ts `createInvite`), and nothing otherwise.
 */
function invitedTenantOf(tenant: InviteInput['tenant']): Record<string, string> {
    return tenant && 'tenantSlug' in tenant && tenant.tenantSlug !== ''
        ? { [INVITED_TENANT_KEY]: tenant.tenantSlug }
        : {}
}

/** The person's display time zone from their public metadata; absent when it holds none, or nothing valid. */
function timeZoneFrom(metadata: unknown): { timeZone?: string } {
    const timeZone = canonicalPersonTimeZone((metadata as AppPublicMetadata | null | undefined)?.timeZone)
    return timeZone === undefined ? {} : { timeZone }
}

function localeFrom(metadata: unknown): Locale {
    const locale = (metadata as AppPublicMetadata | null | undefined)?.locale
    return isLocale(locale) ? locale : DEFAULT_LOCALE
}

/**
 * The role a membership or invitation records, or `none` when it records none, or one this app does not know (an
 * operator's `Restricted` or `viewer` typed in Clerk's dashboard, a member added through Clerk's own UI with no
 * `publicMetadata.role`, a role an app has since dropped). `none` is the one role without standing
 * (../../core/roles.ts `hasStanding`): no org-scoped ability, no manage-all. It is not the role an operator meant,
 * so it is the one that fails closed; `guest` would have given such a member standing and the Job create it carries
 * (safeinsights/sssb#332). The same answer everywhere, so the switcher and the member list never show a role the
 * session does not have.
 */
function roleFrom(metadata: unknown): Role {
    const role = (metadata as AppPublicMetadata | null | undefined)?.role
    return typeof role === 'string' && isRole(role) ? role : 'none'
}

/**
 * Whether Clerk has verified the account's PRIMARY address, and only that: the status of the address `email` names,
 * `verified` exactly. Fail-closed on every other reading: no primary address, a missing or unexpected verification object, a
 * status that is `unverified`, `expired`, `failed` or one this adapter has not heard of. A verified secondary address
 * does not count: the person's `email` is the primary one, and a grant by address is a grant to that address.
 */
function primaryEmailVerified(user: {
    primaryEmailAddress?: { verification?: { status?: string | null } | null } | null
}): boolean {
    return user.primaryEmailAddress?.verification?.status === 'verified'
}

/** The session's second factor (`AuthUser.sessionSecondFactor`) from Clerk's factor-verification age, as a spread. */
function sessionSecondFactorOf(factorVerificationAge: unknown): { sessionSecondFactor?: SessionSecondFactor } {
    const passed = sessionSecondFactorFrom(factorVerificationAge)
    return passed ? { sessionSecondFactor: passed } : {}
}

/**
 * The second factors Clerk says the account has, fail-closed: an authenticator only when `totpEnabled` is exactly
 * `true`, a phone only when a number on the account has `reservedForSecondFactor` exactly `true`, backup codes only
 * when `backupCodeEnabled` is exactly `true`. Anything else (null, undefined, a string, no phone list) is not a factor.
 * Backup codes count for nothing without a factor, which `secondFactorState` sees to.
 */
function secondFactorOf(user: {
    totpEnabled?: unknown
    backupCodeEnabled?: unknown
    phoneNumbers?: readonly { reservedForSecondFactor?: unknown }[] | null
}): SecondFactorState {
    return secondFactorState({
        authenticator: user.totpEnabled === true,
        phone: Array.isArray(user.phoneNumbers) && user.phoneNumbers.some((n) => n?.reservedForSecondFactor === true),
        backupCodes: user.backupCodeEnabled === true,
    })
}

/** The accept page as a path (with any query), for Clerk to resolve against the instance's own domain. */
function acceptPagePath(acceptPageUrl: string): string {
    const url = new URL(acceptPageUrl)
    return `${url.pathname}${url.search}`
}

/** Clerk's list calls answer a page at a time; this is the page size the adapter asks for. */
const PAGE_SIZE = 100

/** The most pages `allPages` reads before it gives up: 100,000 rows at PAGE_SIZE, far past any team or person. */
const MAX_PAGES = 1_000

/**
 * Every row of a Clerk list, read a page at a time. A list read as one page would silently drop whoever is past it: a
 * team's 101st member from its notifications, or a person's 101st org from their switcher. It stops on an empty page
 * or once it holds `totalCount` rows, never on a page shorter than asked for, since a server may serve fewer rows per
 * page than the limit; and it throws rather than loop without end on a list that never reaches its count.
 */
async function allPages<T>(
    page: (params: { limit: number; offset: number }) => Promise<{ data: T[]; totalCount: number }>,
): Promise<T[]> {
    const rows: T[] = []
    for (let read = 0; read < MAX_PAGES; read += 1) {
        const { data, totalCount } = await page({ limit: PAGE_SIZE, offset: rows.length })
        rows.push(...data)
        if (data.length === 0 || rows.length >= totalCount) return rows
    }
    throw new Error(`a Clerk list ran past ${MAX_PAGES} pages without reaching its count`)
}

/** A display name the auth port accepts: a string with something in it, at most 256 characters (SSSB's limit). */
function isProfileName(name: unknown): name is string {
    return typeof name === 'string' && name.trim() !== '' && name.length <= 256
}

/**
 * The session Clerk's middleware verified, read only once ./clerk-keyless.ts has said that Clerk's keyless fallback,
 * which would let a forged header stand in for the middleware, cannot be reached. Every other read of the person
 * (`currentUser()`) follows one of these.
 */
async function sessionAuth() {
    assertClerkKeylessClosed()
    return auth()
}

/**
 * Clerk's Backend API client, on the same condition: `clerkClient()` decrypts the request data too, and builds its
 * client from what it finds there (the API's URL included), so a forged header could send the secret key, and the
 * question, to a server of the caller's choosing.
 */
async function guardedClient() {
    assertClerkKeylessClosed()
    return clerkClient()
}

type ClerkUser = Awaited<ReturnType<typeof currentUser>>
type UserMembership = Awaited<
    ReturnType<Awaited<ReturnType<typeof clerkClient>>['users']['getOrganizationMembershipList']>
>['data'][number]

/** One request's reads from Clerk about one person: each a promise, so callers that ask at once share one call. */
interface PersonReads {
    user?: Promise<ClerkUser>
    memberships?: Promise<UserMembership[]>
}

/**
 * The reads of the request being rendered, by user id. React's `cache` gives each server render its own map and
 * shares it across the render's layouts, pages and components; outside a render (a route handler, a job, a script)
 * every call gets a new one, so nothing is shared and nothing can outlive a request.
 */
const requestReads = cache((): Map<string, PersonReads> => new Map())

function readsFor(userId: string): PersonReads {
    const reads = requestReads()
    let mine = reads.get(userId)
    if (!mine) {
        mine = {}
        reads.set(userId, mine)
    }
    return mine
}

/** `load`'s answer, read once per request; a failed read is forgotten, so a later call in the request tries again. */
function once<K extends keyof PersonReads>(
    userId: string,
    key: K,
    load: () => NonNullable<PersonReads[K]>,
): NonNullable<PersonReads[K]> {
    const reads = readsFor(userId)
    const pending = reads[key]
    if (pending) return pending as NonNullable<PersonReads[K]>
    const loaded = load()
    reads[key] = loaded
    loaded.catch(() => {
        if (reads[key] === loaded) delete reads[key]
    })
    return loaded
}

/** The signed-in person's Clerk account, once per request. */
function signedInAccount(userId: string): Promise<ClerkUser> {
    return once(userId, 'user', () => currentUser())
}

/**
 * `AuthUser.session`, as a spread: the session token's `sid`, read locally with the rest of `auth()`, never a call to
 * Clerk. Its start is left out: the token does not carry it, and reading the session from Clerk on every request to
 * learn it would cost a call the audit row does not need.
 */
function sessionOf(sessionId: string | null | undefined): { session?: AuthSession } {
    return typeof sessionId === 'string' && sessionId !== '' ? { session: { id: sessionId } } : {}
}

/** Every org membership of the signed-in person, once per request. */
function myMemberships(userId: string): Promise<UserMembership[]> {
    return once(userId, 'memberships', async () => {
        const client = await guardedClient()
        return allPages((page) => client.users.getOrganizationMembershipList({ userId, ...page }))
    })
}

/** After a write to the person's account, so the request's next read sees it. */
function forgetReads(userId: string): void {
    requestReads().delete(userId)
}

/**
 * The membership metadata key an invitation carries its team's tenant under (`createInvite`), apart from the tenant
 * claim's key: Clerk stores an organization invitation's public metadata on the membership it makes, and should it ever
 * merge it onto the account instead, an invitation from one tenant must not overwrite a claim to another.
 */
const INVITED_TENANT_KEY = 'invitedTenantSlug'

/**
 * The private metadata key that says SSSB once wrote the account's tenant claim, under the deployment's claim key, from
 * an invitation (`writeTenantClaim`, safeinsights/sssb#1064); its value is when. The invitation's tenant stays on the
 * membership for as long as the membership does, so without the mark a claim an operator took away (Clerk's merge
 * deletes a key set to `null`) would be written back on the person's next request. With it an invitation is a one-time
 * bootstrap: a marked account is never claimed from an invitation again. A claim the account already held beside an
 * invited membership (written by hand) is marked when the person is next signed in (`markHeldClaim`). So for a marked
 * account an operator revokes the claim by writing `''` under the key, removing the key, or removing the membership, and
 * only one who also removes this mark lets an invitation claim the account again. For an account not signed in since it
 * accepted the invitation, only `''` or removing the membership holds. Keyed by the claim key, so a deployment sharing
 * the instance under another key still claims for its own.
 */
function claimMarkKey(tenantKey: string): string {
    return `sssbTenantClaimedAt:${tenantKey}`
}

/** Whether `value` is an object that holds `key` as its own property (`toString` is every object's, never a claim). */
function holdsKey(value: unknown, key: string): boolean {
    return value !== null && typeof value === 'object' && Object.hasOwn(value, key)
}

/** The tenant a membership's invitation named (`createInvite`), or undefined for one no invitation of SSSB's made. */
function invitedTenantNamed(membership: UserMembership): string | undefined {
    const named = (membership.publicMetadata as Record<string, unknown> | null | undefined)?.[INVITED_TENANT_KEY]
    return typeof named === 'string' && named !== '' ? named : undefined
}

/**
 * Marks a claim the account holds without the mark (`claimMarkKey`), beside a membership an invitation made: one an
 * operator or a script wrote, which `writeTenantClaim` never saw. Without it, removing that claim's key would be undone
 * once, from the invitation, before `writeTenantClaim` marked the account. Any claim counts, an empty one included.
 * Written at most once per account, since the mark is then present, and only where an invitation could claim it; a
 * failed write is tried again on the next request and never fails this one.
 */
async function markHeldClaim(
    userId: string,
    user: NonNullable<ClerkUser>,
    memberships: UserMembership[],
): Promise<void> {
    const markKey = claimMarkKey(authSettings().tenantMetadataKey)
    if (!holdsKey(user.publicMetadata, authSettings().tenantMetadataKey) || holdsKey(user.privateMetadata, markKey))
        return
    if (!memberships.some((m) => invitedTenantNamed(m) !== undefined)) return
    try {
        const client = await guardedClient()
        await client.users.updateUserMetadata(userId, { privateMetadata: { [markKey]: new Date().toISOString() } })
        // So the request's next read sees the mark, and does not write it again.
        forgetReads(userId)
    } catch (error) {
        console.error(`[auth] could not mark the tenant claim of ${userId} as held`, error)
    }
}

/** The accounts `invitedTenants` has said were invited again after their claim was removed, so each is said once. */
const reinvitedAccounts = new Set<string>()
const REINVITED_ACCOUNTS_REMEMBERED = 1000

/** How long a slug's org id is remembered, and how many are: see {@link rememberedOrganizationId}. */
const ORG_ID_REMEMBERED_MS = 10_000
const ORG_IDS_REMEMBERED = 500
const recentOrgIds = new Map<string, { id: string; until: number }>()

/** The id of the org that holds `slug` now, asked of Clerk. */
async function organizationIdForSlug(slug: string): Promise<string> {
    const client = await guardedClient()
    const org = await client.organizations.getOrganization({ slug })
    return org.id
}

/**
 * The id of the org that holds `slug`, asked of Clerk at most once in ten seconds per slug: for the configured port's
 * binding check (`clerkIdentitySource.orgId`) and the calls it checks, a team's member list and an invitation, so the
 * org acted on is the org that was checked and the check costs no second call; and for `getMember`, which reports the
 * id it read the membership in, so a stale one can only be refused. Only a found org is remembered, the oldest forgotten
 * first, and one a later call finds gone is forgotten at once ({@link forgetOrganizationId}). The personal-data
 * operations ask Clerk afresh ({@link organizationIdForSlug}), so they agree with the person's own org list; the
 * configured port's binding check before them reads the remembered id, so for them the org acted on is looked up after
 * the one checked (safeinsights/sssb#839).
 */
async function rememberedOrganizationId(slug: string): Promise<string> {
    const now = Date.now()
    const recent = recentOrgIds.get(slug)
    if (recent && recent.until > now) return recent.id
    const id = await organizationIdForSlug(slug)
    recentOrgIds.delete(slug)
    if (recentOrgIds.size >= ORG_IDS_REMEMBERED) recentOrgIds.delete(recentOrgIds.keys().next().value!)
    recentOrgIds.set(slug, { id, until: now + ORG_ID_REMEMBERED_MS })
    return id
}

/** After Clerk answered 404 for a remembered org: it is gone, so the slug is asked afresh next time. */
function forgetOrganizationId(slug: string): void {
    recentOrgIds.delete(slug)
}

const isNotFound = (error: unknown): boolean => isClerkAPIResponseError(error) && error.status === 404

/**
 * The org's id, or null when Clerk has no org by that slug: the personal-data methods skip it, and `listMembers`
 * answers no members for it, whoever calls. `remembered` reads it through {@link rememberedOrganizationId}.
 */
async function organizationIdOrNull(slug: string, remembered = false): Promise<string | null> {
    try {
        return await (remembered ? rememberedOrganizationId(slug) : organizationIdForSlug(slug))
    } catch (error) {
        if (isNotFound(error)) return null
        throw error
    }
}

function accountRecord(user: NonNullable<ClerkUser>): ProviderAccountRecord {
    return {
        id: user.id,
        name: user.fullName ?? null,
        // Verified addresses only: Clerk lets a signed-in person add an address to their own account before proving it,
        // and an address they do not own must not bring another person's invitations or mail into their request.
        emails: user.emailAddresses
            .filter((address) => address.verification?.status === 'verified')
            .map((address) => address.emailAddress),
        tenantClaim: tenantClaim(user.publicMetadata),
    }
}

/** An org membership as the port lists it. */
function activeMembership(m: {
    id: string
    publicMetadata: unknown
    publicUserData?:
        { userId: string; firstName: string | null; lastName: string | null; identifier: string } | null | undefined
}): Membership {
    const data = m.publicUserData
    return {
        // The USER id, never the membership resource id: Membership.id must share
        // AuthUser.id's namespace (notify exclusion, notification recipients, assignee ids
        // all compare the two) — the fake adapter's person ids already do.
        id: data?.userId ?? m.id,
        name: data ? `${data.firstName ?? ''} ${data.lastName ?? ''}`.trim() || null : null,
        email: data?.identifier ?? '',
        role: roleFrom(m.publicMetadata),
        status: 'active',
    }
}

/** A pending org invitation as the port lists it. */
function invitedMembership(i: { id: string; emailAddress: string; publicMetadata: unknown }): Membership {
    return { id: i.id, name: null, email: i.emailAddress, role: roleFrom(i.publicMetadata), status: 'invited' }
}

/**
 * Runs `act` on the org holding `slug` (its remembered id), or answers `absent` when Clerk has no such org, or answers
 * 404 to a call `act` makes: a remembered org deleted since is then forgotten, so it is asked afresh next time. For
 * team management, where a 404 means the thing acted on is gone (the org, or the membership or invitation in it).
 */
async function inOrg<T>(slug: string, absent: T, act: (organizationId: string) => Promise<T>): Promise<T> {
    const organizationId = await organizationIdOrNull(slug, true)
    if (!organizationId) return absent
    try {
        return await act(organizationId)
    } catch (error) {
        if (!isNotFound(error)) throw error
        forgetOrganizationId(slug)
        return absent
    }
}

/**
 * Whether `userId` is an active member of the org, asked as `getMember` asks: the org's memberships filtered to the user,
 * then matched on the user, so an ignored filter can never make the call act on somebody else.
 */
async function isActiveMember(organizationId: string, userId: string): Promise<boolean> {
    const client = await guardedClient()
    const memberships = await client.organizations.getOrganizationMembershipList({ organizationId, userId: [userId] })
    return memberships.data.some((m) => m.publicUserData?.userId === userId)
}

/**
 * Clerk's accounts as a personal-data request reaches them (ADR-0016), with no tenant in them: ../configured-auth.ts
 * `accountMethods` confines each call to its tenant. AUTHORED — CUTOVER (`auth-erasure`): typechecked against
 * @clerk/nextjs and run against Clerk faked, never against a real instance.
 */
export const clerkAccounts: ProviderAccounts = {
    async byId(userId) {
        const client = await guardedClient()
        try {
            // A banned account is found too: it still has data to erase.
            return accountRecord(await client.users.getUser(userId))
        } catch (error) {
            if (isClerkAPIResponseError(error) && error.status === 404) return null
            throw error
        }
    },

    async byEmail(email) {
        const client = await guardedClient()
        // Clerk filters on any of an account's addresses. Read every page: an address is meant to be on one account,
        // but `accountMethods` refuses to choose between two, and can only if it sees both.
        const users = await allPages((page) => client.users.getUserList({ emailAddress: [email], ...page }))
        return users.map(accountRecord)
    },

    async revokeInvites(email, orgSlugs) {
        const client = await guardedClient()
        let revoked = 0
        for (const slug of orgSlugs) {
            const organizationId = await organizationIdOrNull(slug)
            if (!organizationId) continue
            // Every page: an org with more pending invitations than one page holds would otherwise be revoked in part,
            // silently, leaving invitations the person could still accept.
            const pending = await allPages((page) =>
                client.organizations.getOrganizationInvitationList({ organizationId, status: ['pending'], ...page }),
            )
            for (const invitation of pending) {
                if (invitation.emailAddress.toLowerCase() !== email) continue
                try {
                    await client.organizations.revokeOrganizationInvitation({
                        organizationId,
                        invitationId: invitation.id,
                    })
                    revoked += 1
                } catch (error) {
                    // Gone meanwhile (a second run of the same request): nothing left to revoke.
                    if (!(isClerkAPIResponseError(error) && error.status === 404)) throw error
                }
            }
        }
        return revoked
    },

    async removeFromOrgs(userId, orgSlugs) {
        const client = await guardedClient()
        let removed = 0
        for (const slug of orgSlugs) {
            const organizationId = await organizationIdOrNull(slug)
            if (!organizationId) continue
            const memberships = await client.organizations.getOrganizationMembershipList({
                organizationId,
                userId: [userId],
            })
            // Matched on the user, as getMember does: an ignored filter must never remove somebody else.
            if (!memberships.data.some((m) => m.publicUserData?.userId === userId)) continue
            try {
                await client.organizations.deleteOrganizationMembership({ organizationId, userId })
                removed += 1
            } catch (error) {
                // Removed meanwhile (a second run of the same request): nothing left to do.
                if (!(isClerkAPIResponseError(error) && error.status === 404)) throw error
            }
        }
        return removed
    },

    async orgsOf(userId) {
        const client = await guardedClient()
        const memberships = await allPages((page) => client.users.getOrganizationMembershipList({ userId, ...page }))
        return memberships.map((m) => m.organization.slug ?? m.organization.id)
    },

    async clearAppData(userId, orgSlugs) {
        // Of what SSSB writes to a Clerk account, only the remembered active team (`setActiveOrg`) is this app's, and it
        // is cleared only when it names one of this tenant's teams, since another SSSB app on the instance writes the
        // same key. The name, locale and display time zone the person sets through `updateProfile` are the account's own on an instance
        // other products may share, so they stay.
        const client = await guardedClient()
        try {
            const user = await client.users.getUser(userId)
            const remembered = (user.unsafeMetadata as { currentOrgSlug?: unknown } | null)?.currentOrgSlug
            if (typeof remembered !== 'string' || !orgSlugs.includes(remembered)) return
            await client.users.updateUserMetadata(userId, { unsafeMetadata: { currentOrgSlug: null } })
        } catch (error) {
            if (!(isClerkAPIResponseError(error) && error.status === 404)) throw error
        }
    },

    async deleteAccount(userId) {
        const client = await guardedClient()
        try {
            await client.users.deleteUser(userId)
            return 'deleted'
        } catch (error) {
            if (isClerkAPIResponseError(error) && error.status === 404) return 'absent'
            throw error
        }
    },
}

/** The personal-data methods, as the deployment's auth settings confine them (read per call, as the settings are). */
const clerkAccountMethods = () => accountMethods(clerkAccounts, authSettings())

export const realAuth: AuthPort = {
    async getCurrentUser(): Promise<AuthUser | null> {
        // Once per process, in the background: logs an error when the instance has reverification off.
        checkClerkReverificationOnce()
        const { userId, sessionId, factorVerificationAge } = await sessionAuth()
        if (!userId) return null
        // Both reads at once, each shared with the rest of the request.
        const [user, memberships] = await Promise.all([signedInAccount(userId), myMemberships(userId)])
        // A banned account is signed out from the next request on: banning ends its sessions, but a session token
        // already issued verifies until it lapses.
        if (!user || user.banned) return null
        await markHeldClaim(userId, user, memberships)
        const metadata = (user.publicMetadata ?? {}) as AppPublicMetadata
        const locale = localeFrom(metadata)

        // Resolve the active org membership: the remembered currentOrgSlug if still a membership,
        // else the first one. Role comes from that membership (per-org), not the user object.
        const currentOrgSlug = (user.unsafeMetadata as { currentOrgSlug?: string })?.currentOrgSlug
        const active =
            memberships.find((m) => (m.organization.slug ?? m.organization.id) === currentOrgSlug) ?? memberships[0]

        // No active membership (removed from their last team, or an account on a Clerk instance another product shares)
        // is no standing anywhere: the role `none`, and an `orgSlug` of '' that names no org. Not the first org of the
        // tenant, nor a home org: that would place them in a team they never joined. '' is the port's "no org", which
        // the ability layer refuses as an org id (../../core/abilities.ts `inActiveOrg`), so `canInActiveOrg` and every
        // org-anchored `authorize` deny them (safeinsights/sssb#332).
        const role = active ? roleFrom(active.publicMetadata) : 'none'
        return {
            id: userId,
            name: user.fullName ?? user.primaryEmailAddress?.emailAddress ?? userId,
            email: user.primaryEmailAddress?.emailAddress ?? '',
            emailVerified: primaryEmailVerified(user),
            secondFactor: secondFactorOf(user),
            // Whether THIS session passed a second factor: the session token's `fva`, read locally, never what the
            // account has set up. Its `-1` (none in this session) and anything malformed leave it out.
            ...sessionSecondFactorOf(factorVerificationAge),
            role,
            locale,
            ...timeZoneFrom(metadata),
            // Ambient site claim — never the active org's business. An invitee's is written by the configured port
            // (../configured-auth.ts `claimInvitedTenant`, through `invitedTenants` and `writeTenantClaim` below).
            tenantSlug: tenantClaim(user.publicMetadata) ?? '',
            orgSlug: active ? (active.organization.slug ?? active.organization.id) : '',
            // The org's own id, read with its slug from the one membership: the configured port gives the person
            // standing only where an org row is bound to this id (../configured-auth.ts, safeinsights/sssb#438).
            ...(active ? { providerOrgId: active.organization.id } : {}),
            restricted: isRestricted(metadata.restricted, role),
            ...sessionOf(sessionId),
        }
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
        // Server-side revocation only: the browser keeps its short-lived session token until it lapses, so a page that must
        // show the person signed out at once also signs out through Clerk's client (./account-refused-form.tsx does).
        const { sessionId } = await sessionAuth()
        if (!sessionId) return
        const client = await guardedClient()
        await client.sessions.revokeSession(sessionId)
    },

    async updateProfile(update: ProfileUpdate): Promise<AuthUser> {
        const { userId } = await sessionAuth()
        if (!userId) throw new AuthRequiredError()
        // Same guards the fake adapter enforces, and as early: before any write, so a refused update changes nothing.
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
        const client = await guardedClient()
        // Forgotten even when a write fails part way: the first may have landed.
        try {
            if (update.name !== undefined) {
                const [firstName = '', ...rest] = update.name.split(' ')
                await client.users.updateUser(userId, { firstName, lastName: rest.join(' ') })
            }
            if (update.locale !== undefined) {
                await client.users.updateUserMetadata(userId, { publicMetadata: { locale: update.locale } })
            }
            if (timeZone !== undefined) {
                // Clerk merges public metadata, and a null removes the key: the person's zone is then unset.
                await client.users.updateUserMetadata(userId, { publicMetadata: { timeZone } })
            }
        } finally {
            forgetReads(userId)
        }
        const user = await this.getCurrentUser()
        if (!user) throw new AuthRequiredError()
        return user
    },

    async getMember(orgSlug: string, userId: string): Promise<MemberStanding | null> {
        // The two facts getCurrentUser reads, for a user who is not the caller: the role from the org
        // membership, and `restricted` from the user's metadata and that role (isRestricted). The
        // membership is looked up on the ORG, filtered to this user, so a person in many orgs is never cut
        // off by a page size. No such org, or no membership, means no standing: null, as the port says,
        // never a 404 thrown through to the caller.
        const client = await guardedClient()
        let memberships
        let organizationId: string
        try {
            organizationId = await rememberedOrganizationId(orgSlug)
            memberships = await client.organizations.getOrganizationMembershipList({ organizationId, userId: [userId] })
        } catch (error) {
            if (isNotFound(error)) {
                forgetOrganizationId(orgSlug)
                return null
            }
            throw error
        }
        // Matched on the user, not taken as the first row: if the filter were ever ignored, the first row
        // would be someone else's membership, and their role.
        const membership = memberships.data.find((m) => m.publicUserData?.userId === userId)
        if (!membership) return null
        const user = await client.users.getUser(userId)
        // A BANNED user has no standing: banning ends their sessions, but their memberships survive it,
        // so without this check their tokens and their email would keep the role. `locked` is
        // deliberately NOT checked: anyone can lock an account by failing its sign-ins, and treating that
        // as "no standing" would hand an attacker a way to kill a victim's tokens.
        if (user.banned) return null
        const metadata = (user.publicMetadata ?? {}) as AppPublicMetadata
        const role = roleFrom(membership.publicMetadata)
        return {
            role,
            restricted: isRestricted(metadata.restricted, role),
            name: user.fullName ?? null,
            email: user.primaryEmailAddress?.emailAddress ?? '',
            emailVerified: primaryEmailVerified(user),
            // The org whose membership was read, for the configured port's binding check.
            providerOrgId: organizationId,
            // When the membership began: a person removed and added again has a new one (safeinsights/sssb#1009).
            ...(typeof membership.createdAt === 'number' && Number.isFinite(membership.createdAt)
                ? { memberSince: new Date(membership.createdAt).toISOString() }
                : {}),
        }
    },

    async listMembers(orgSlug: string): Promise<Membership[]> {
        const client = await guardedClient()
        // A team Clerk has no org for has no members, as an unknown org has none in the fake adapter: a tenant org
        // without its Clerk org must not fail whoever lists the tenant's teams (a personal-data erasure's hold notices).
        const organizationId = await organizationIdOrNull(orgSlug, true)
        if (!organizationId) return []
        let members, invitations
        try {
            ;[members, invitations] = await Promise.all([
                allPages((page) => client.organizations.getOrganizationMembershipList({ organizationId, ...page })),
                allPages((page) =>
                    client.organizations.getOrganizationInvitationList({
                        organizationId,
                        status: ['pending'],
                        ...page,
                    }),
                ),
            ])
        } catch (error) {
            // A remembered org deleted since: no members, as an org Clerk does not have.
            if (!isNotFound(error)) throw error
            forgetOrganizationId(orgSlug)
            return []
        }
        return [...members.map(activeMembership), ...invitations.map(invitedMembership)]
    },

    /**
     * Clerk's organization invitation. `redirectUrl` sends the invitee to the app's accept page, which reads the
     * `__clerk_ticket` and `__clerk_status` Clerk adds to the URL (./accept-invite-form.tsx); the invitation's own
     * `url` is the link to mail, which Clerk documents as "The URL that the user can use to accept the invitation" and
     * types as nullable. Clerk can also deliver the invitation email itself; which of the two an invitee gets is the
     * `auth-dev` cutover row's to settle.
     *
     * The page goes to Clerk as a PATH, which Clerk's `redirectUrl` accepts ("The full URL or path"), never as the
     * absolute URL it arrives as, so the link Clerk mails is right whatever origin the caller built it on. Callers
     * build it on `publicOrigin` (../edge-headers.ts); before that existed, on `request.url`, whose host behind
     * `SssbApp` is the server's own (`localhost`), not the app's (safeinsights/sssb#131).
     */
    async createInvite(invite: InviteInput): Promise<CreatedInvite> {
        const { userId } = await sessionAuth()
        if (!userId) throw new AuthRequiredError()
        const client = await guardedClient()
        const organizationId = await rememberedOrganizationId(invite.orgSlug)
        const created = await client.organizations
            .createOrganizationInvitation({
                organizationId,
                emailAddress: invite.email,
                inviterUserId: userId,
                role: 'org:member',
                // Clerk stores it on the membership the invitee gets: the role, and the team's tenant, from which their
                // tenant claim is written when they first sign in (`invitedTenants`, safeinsights/sssb#1064).
                publicMetadata: { ...invitedTenantOf(invite.tenant), role: invite.role },
                redirectUrl: acceptPagePath(invite.acceptPageUrl),
            })
            .catch((error: unknown) => {
                // A remembered org deleted since: asked afresh next time.
                if (isNotFound(error)) forgetOrganizationId(invite.orgSlug)
                throw error
            })
        return {
            id: created.id,
            name: null,
            email: created.emailAddress,
            role: invite.role,
            status: 'invited',
            acceptUrl: created.url,
        }
    },

    /**
     * The role is the membership's `publicMetadata.role`, where `createInvite` writes it and every read takes it from
     * (`roleFrom`); Clerk merges the update into the membership's metadata. Clerk's own organization role is left alone
     * (`org:member` for an invitee, `org:admin` for whoever created the organization): SSSB reads none of it, though Clerk's
     * own API may let an `org:admin` act on the organization, which the cutover row says to check. AUTHORED — CUTOVER
     * (`auth-team`).
     */
    async updateMemberRole(change: MemberRoleChange): Promise<Membership | null> {
        refuseTeamChange(change)
        const client = await guardedClient()
        return inOrg(change.orgSlug, null, async (organizationId) => {
            if (!(await isActiveMember(organizationId, change.userId))) return null
            const updated = await client.organizations.updateOrganizationMembershipMetadata({
                organizationId,
                userId: change.userId,
                publicMetadata: { role: change.role },
            })
            return activeMembership(updated)
        })
    },

    /** Clerk's membership deletion; the account and its other organizations stay. AUTHORED — CUTOVER (`auth-team`). */
    async removeMember(removal: MemberRemoval): Promise<boolean> {
        refuseTeamChange(removal)
        const client = await guardedClient()
        return inOrg(removal.orgSlug, false, async (organizationId) => {
            if (!(await isActiveMember(organizationId, removal.userId))) return false
            await client.organizations.deleteOrganizationMembership({ organizationId, userId: removal.userId })
            return true
        })
    },

    /**
     * The invitation is read in the org first, and revoked only when Clerk says it belongs to that org and is pending:
     * the id comes from a request, and must never reach another org's invitation. AUTHORED — CUTOVER (`auth-team`).
     */
    async revokeInvite(revocation: InviteRevocation): Promise<Membership | null> {
        const client = await guardedClient()
        return inOrg(revocation.orgSlug, null, async (organizationId) => {
            const invitation = await client.organizations.getOrganizationInvitation({
                organizationId,
                invitationId: revocation.inviteId,
            })
            if (invitation.organizationId !== organizationId || invitation.status !== 'pending') return null
            await client.organizations.revokeOrganizationInvitation({ organizationId, invitationId: invitation.id })
            return invitedMembership(invitation)
        })
    },

    /** Clerk's organization name, which the switcher shows (`listMyOrgs`). AUTHORED — CUTOVER (`auth-team`). */
    async updateOrgName(orgSlug: string, name: string): Promise<void> {
        const client = await guardedClient()
        await inOrg(orgSlug, undefined, async (organizationId) => {
            await client.organizations.updateOrganization(organizationId, { name })
        })
    },

    async listMyOrgs(): Promise<OrgRef[]> {
        const { userId } = await sessionAuth()
        if (!userId) return []
        const memberships = await myMemberships(userId)
        return memberships.map((m) => ({
            slug: m.organization.slug ?? m.organization.id,
            name: m.organization.name,
            role: roleFrom(m.publicMetadata),
            providerOrgId: m.organization.id,
        }))
    },

    async setActiveOrg(orgSlug: string): Promise<void> {
        const { userId } = await sessionAuth()
        if (!userId) throw new AuthRequiredError()
        const mine = await this.listMyOrgs()
        if (!mine.some((o) => o.slug === orgSlug)) throw new ForbiddenError(`no membership in org: ${orgSlug}`)
        const client = await guardedClient()
        try {
            await client.users.updateUserMetadata(userId, { unsafeMetadata: { currentOrgSlug: orgSlug } })
        } finally {
            forgetReads(userId)
        }
    },

    findAccount: (tenantSlug, lookup) => clerkAccountMethods().findAccount(tenantSlug, lookup),
    revokeInvites: (email, orgSlugs) => clerkAccountMethods().revokeInvites(email, orgSlugs),
    removeFromOrgs: (tenantSlug, userId, orgSlugs) =>
        clerkAccountMethods().removeFromOrgs(tenantSlug, userId, orgSlugs),
    memberOrgs: (tenantSlug, userId, orgSlugs) => clerkAccountMethods().memberOrgs(tenantSlug, userId, orgSlugs),
    deleteAccount: (tenantSlug, userId, orgSlugs) => clerkAccountMethods().deleteAccount(tenantSlug, userId, orgSlugs),
}

/**
 * Clerk's accounts as the auth settings see them (../configured-auth.ts): who is signed in and whether an account may
 * still act, with no organization or role in it, so a fixed org source makes no membership call per request. A banned
 * account may not act, as `getMember` says above; a locked one may, for the reason given there.
 */
export const clerkIdentitySource: ProviderIdentitySource = {
    accounts: clerkAccounts,
    async current() {
        checkClerkReverificationOnce()
        const { userId, sessionId, factorVerificationAge } = await sessionAuth()
        if (!userId) return null
        const user = await signedInAccount(userId)
        if (!user || user.banned) return null
        return {
            id: userId,
            name: user.fullName ?? user.primaryEmailAddress?.emailAddress ?? userId,
            email: user.primaryEmailAddress?.emailAddress ?? '',
            emailVerified: primaryEmailVerified(user),
            secondFactor: secondFactorOf(user),
            ...sessionSecondFactorOf(factorVerificationAge),
            locale: localeFrom(user.publicMetadata),
            ...timeZoneFrom(user.publicMetadata),
            tenantClaim: tenantClaim(user.publicMetadata),
            ...sessionOf(sessionId),
        }
    },
    orgId: (orgSlug) => organizationIdOrNull(orgSlug, true),
    async invitedTenants(userId) {
        // The signed-in account and its memberships: in a server render the ones `getCurrentUser` read, and in a route
        // handler read again (../configured-auth.ts remembers an account with no tenant to write for a minute).
        const [user, memberships] = await Promise.all([signedInAccount(userId), myMemberships(userId)])
        if (!user || user.banned) return []
        // Anything under the key, an empty value included, is a claim: an operator who blanked one meant it.
        const key = authSettings().tenantMetadataKey
        if (holdsKey(user.publicMetadata, key)) return []
        const invited = memberships.flatMap((m) => {
            const named = invitedTenantNamed(m)
            return named === undefined
                ? []
                : [
                      {
                          orgSlug: m.organization.slug ?? m.organization.id,
                          providerOrgId: m.organization.id,
                          tenantSlug: named,
                      },
                  ]
        })
        // A claim an invitation or an operator gave, and an operator then removed, stays removed (`claimMarkKey`). An
        // account invited again after that acts in no team until an operator writes its claim: said once, by id.
        if (holdsKey(user.privateMetadata, claimMarkKey(key))) {
            if (invited.length > 0 && !reinvitedAccounts.has(userId)) {
                if (reinvitedAccounts.size >= REINVITED_ACCOUNTS_REMEMBERED) reinvitedAccounts.clear()
                reinvitedAccounts.add(userId)
                console.warn(
                    `[auth] ${userId} holds no tenant claim and was invited into a team, but its claim was given once ` +
                        `already (private metadata ${claimMarkKey(key)}), so no invitation writes it again: write its ` +
                        'claim, or remove that key to let the invitation claim it; until then it acts in no team',
                )
            }
            return []
        }
        return invited
    },
    async writeTenantClaim(userId, tenantSlug) {
        const client = await guardedClient()
        const key = authSettings().tenantMetadataKey
        try {
            // The claim and its mark in one call: no claim is written without the mark that keeps it written once.
            await client.users.updateUserMetadata(userId, {
                publicMetadata: { [key]: tenantSlug },
                privateMetadata: { [claimMarkKey(key)]: new Date().toISOString() },
            })
        } finally {
            forgetReads(userId)
        }
    },
    async account(userId) {
        const client = await guardedClient()
        let user
        try {
            user = await client.users.getUser(userId)
        } catch (error) {
            if (isClerkAPIResponseError(error) && error.status === 404) return null
            throw error
        }
        if (user.banned) return null
        return {
            tenantClaim: tenantClaim(user.publicMetadata),
            name: user.fullName ?? null,
            email: user.primaryEmailAddress?.emailAddress ?? '',
            emailVerified: primaryEmailVerified(user),
        }
    },
}
