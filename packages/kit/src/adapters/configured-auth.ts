import { bindingHolds } from '../core/org-binding'
import { hasStanding, isRestricted, isRole, type Role } from '../core/roles'
import type { Locale } from '../core/locale'
import {
    hasSecondFactor,
    passedSecondFactor,
    type SecondFactorState,
    type SessionSecondFactor,
} from '../core/second-factor'
import type {
    Account,
    AccountDeletion,
    AccountLookup,
    AuthPort,
    AuthRefusal,
    AuthSession,
    AuthUser,
    CreatedInvite,
    MemberStanding,
    Membership,
    OrgRef,
    OrgTenant,
    PendingPerson,
    SecondFactorPerson,
} from '../ports/auth'
import {
    AmbiguousAccountError,
    AuthRequiredError,
    ForbiddenError,
    LastAdminError,
    PreconditionFailedError,
    SecondFactorRequiredError,
} from '../ports/errors'
import { type AuthSettings, fixedOrgProblem } from './auth-tenancy'
import type { PeopleDirectoryStrategy } from './people-directory'
import type { SignInAudit } from './sign-in-audit'

/** A signed-in person as the identity provider knows them: who they are, and any tenant they claim. */
export interface ProviderIdentity {
    id: string
    name: string
    email: string
    /** `AuthUser.emailVerified`: the primary address is verified by the provider, `false` when unknown. */
    emailVerified: boolean
    /** `AuthUser.secondFactor`: left out when the provider does not say, which reads as no factor. */
    secondFactor?: SecondFactorState
    /** `AuthUser.sessionSecondFactor`: that this session passed a second factor; left out when it has not. */
    sessionSecondFactor?: SessionSecondFactor
    locale: Locale
    /** `AuthUser.timeZone`: the person's display time zone, left out when they have set none. */
    timeZone?: string
    /**
     * The account's tenant claim under the metadata key: the slug it names, `undefined` when it names none (the key is
     * absent, null or empty), or `null` when it holds something that is not a slug at all, which single tenancy
     * refuses.
     */
    tenantClaim: string | null | undefined
    /** `AuthUser.session`: the provider's session the person was read from, left out when it names none. */
    session?: AuthSession
}

/** Another account, as `getMember` needs it: its tenant claim, and how to reach it. */
export type ProviderAccount = Pick<ProviderIdentity, 'tenantClaim' | 'email' | 'emailVerified'> & {
    name: string | null
}

/** An account as the provider holds it, for a personal-data request: its addresses, and the tenant it claims. */
export interface ProviderAccountRecord {
    id: string
    name: string | null
    /**
     * Every VERIFIED address on the account; `accountMethods` lower-cases them. An address a person added without
     * proving it is left out: counted, it would let them pull another person's invitations or inbound mail into their
     * own erasure or export.
     */
    emails: string[]
    /** As `ProviderIdentity.tenantClaim`. */
    tenantClaim: string | null | undefined
}

/**
 * The provider's raw operations behind a personal-data request, with no tenant in them: `accountMethods` below
 * confines each to the tenant it is given, once, for both adapters and every auth setting. A banned account is found
 * (it still has data); `byId` and `deleteAccount` answer an unknown id as absent rather than throwing.
 */
export interface ProviderAccounts {
    byId(userId: string): Promise<ProviderAccountRecord | null>
    /** Every account holding `email` (already lower-cased), case-insensitively. */
    byEmail(email: string): Promise<ProviderAccountRecord[]>
    /** Revoke every pending invitation to `email` (lower-cased) in each org, reading every page; returns the count. */
    revokeInvites(email: string, orgSlugs: readonly string[]): Promise<number>
    /** Remove the account from each org it belongs to; returns the count. */
    removeFromOrgs(userId: string, orgSlugs: readonly string[]): Promise<number>
    /**
     * Every org the account belongs to, wherever it is (not only this tenant's), by slug; Clerk's adapter gives an org
     * without a slug by its id, which matches no slug, so `deleteAccount` counts it as elsewhere.
     */
    orgsOf(userId: string): Promise<string[]>
    /**
     * Remove what SSSB wrote to the account for this app, leaving the account (the `keep` erasure): the remembered team,
     * only when it names one of `orgSlugs`, since another SSSB app on the instance writes the same key.
     */
    clearAppData(userId: string, orgSlugs: readonly string[]): Promise<void>
    deleteAccount(userId: string): Promise<'deleted' | 'absent'>
}

type AccountMethods = Pick<
    AuthPort,
    'findAccount' | 'revokeInvites' | 'removeFromOrgs' | 'memberOrgs' | 'deleteAccount'
>

/** The address a lookup or a revocation names, as the provider matches it: trimmed and lower-cased. */
function normalEmail(email: string): string {
    if (typeof email !== 'string' || email.trim() === '') throw new Error('an address is required')
    return email.trim().toLowerCase()
}

/**
 * The auth port's personal-data methods (ADR-0016) over a provider's raw operations, as the settings place people:
 * the one place where each is confined to its tenant, so the fake, Clerk and every pairing of settings agree.
 *
 * **The tenant.** In a multi tenancy an account belongs to the tenant its claim names, and to no tenant when it names
 * none; in a single tenancy, to the configured tenant when it names that one or none (the guard sessions get). Any
 * other account does not exist for the call: `findAccount` answers null, `removeFromOrgs` 0, `memberOrgs` none,
 * `deleteAccount` `absent`. Without this, an operator of one tenant on a shared multi-tenant instance could erase
 * another tenant's person.
 *
 * **A fixed org source** has no provider orgs or invitations: `revokeInvites` and `removeFromOrgs` answer 0, and
 * `memberOrgs` none.
 *
 * **`removeFromOrgs` and `memberOrgs` are confined by the orgs they are given**, the tenant's own, so they also reach
 * an account that claims no tenant (an invitee whose claim was never written), never one that claims another. The
 * configured port hands `removeFromOrgs` only the tenant's teams bound to the provider's organizations, and keeps only
 * those of `memberOrgs`'s answer (`boundSlugs` in `configuredAuth`, safeinsights/sssb#839).
 *
 * **`accountErasure`.** `delete` deletes the account, unless it belongs to an org outside the tenant's, which deleting it
 * would take from that org too, or (a fixed org source) its claim does not name the tenant, which on a shared instance
 * may be another product's user; `keep` (the default), and those cases, leave it and clear what SSSB wrote to it.
 */
export function accountMethods(accounts: ProviderAccounts, settings: AuthSettings): AccountMethods {
    const fixed = settings.orgSource.kind === 'fixed'
    const inTenant = (tenantSlug: string, claim: string | null | undefined): boolean => {
        if (typeof tenantSlug !== 'string' || tenantSlug === '') return false
        if (settings.tenancy.kind === 'single') {
            return tenantSlug === settings.tenancy.tenantSlug && (claim === undefined || claim === tenantSlug)
        }
        return claim === tenantSlug
    }
    // An unclaimed account is admitted only for a tenant this deployment serves: any tenant in a multi tenancy (the orgs
    // passed are that tenant's), the configured one in a single tenancy.
    const unclaimedOrOurs =
        (tenantSlug: string) =>
        (claim: string | null | undefined): boolean =>
            claim === undefined
                ? settings.tenancy.kind === 'multi' || tenantSlug === settings.tenancy.tenantSlug
                : inTenant(tenantSlug, claim)
    const toAccount = (record: ProviderAccountRecord): Account => ({
        id: record.id,
        name: record.name,
        emails: [...new Set(record.emails.map((email) => email.toLowerCase()))],
    })
    const accountIn = async (
        tenantSlug: string,
        userId: string,
        admit: (claim: string | null | undefined) => boolean = (claim) => inTenant(tenantSlug, claim),
    ): Promise<ProviderAccountRecord | null> => {
        if (typeof userId !== 'string' || userId === '' || typeof tenantSlug !== 'string' || tenantSlug === '') {
            return null
        }
        const record = await accounts.byId(userId)
        return record && record.id === userId && admit(record.tenantClaim) ? record : null
    }

    return {
        async findAccount(tenantSlug: string, lookup: AccountLookup): Promise<Account | null> {
            if ('id' in lookup) {
                const record = await accountIn(tenantSlug, lookup.id)
                return record ? toAccount(record) : null
            }
            const email = normalEmail(lookup.email)
            // Matched again here, never trusted from the provider's filter: a filter that were ever ignored would hand
            // back somebody else.
            const found = (await accounts.byEmail(email)).filter(
                (record) =>
                    record.emails.some((held) => held.toLowerCase() === email) &&
                    inTenant(tenantSlug, record.tenantClaim),
            )
            if (found.length > 1) throw new AmbiguousAccountError()
            return found[0] ? toAccount(found[0]) : null
        },

        async revokeInvites(email: string, orgSlugs: readonly string[]): Promise<number> {
            if (fixed || orgSlugs.length === 0) return 0
            return accounts.revokeInvites(normalEmail(email), orgSlugs)
        },

        async removeFromOrgs(tenantSlug: string, userId: string, orgSlugs: readonly string[]): Promise<number> {
            if (fixed || orgSlugs.length === 0) return 0
            if (!(await accountIn(tenantSlug, userId, unclaimedOrOurs(tenantSlug)))) return 0
            return accounts.removeFromOrgs(userId, orgSlugs)
        },

        async memberOrgs(tenantSlug: string, userId: string, orgSlugs: readonly string[]): Promise<string[]> {
            if (fixed || orgSlugs.length === 0) return []
            if (!(await accountIn(tenantSlug, userId, unclaimedOrOurs(tenantSlug)))) return []
            const theirs = new Set(await accounts.orgsOf(userId))
            return [...new Set(orgSlugs)].filter((slug) => theirs.has(slug))
        },

        async deleteAccount(tenantSlug: string, userId: string, orgSlugs: readonly string[]): Promise<AccountDeletion> {
            const record = await accountIn(tenantSlug, userId)
            if (!record) return 'absent'
            // Under a fixed org source the tenant's orgs are not the provider's, so none of the account's provider orgs
            // is ours: any membership there is another product's, and nothing SSSB wrote names one.
            const ours = fixed ? [] : orgSlugs
            // Under a fixed org source, deleted only when its claim names the tenant: with no provider org of the
            // tenant's to place it by, an account a single tenancy admits for claiming none may be another product's
            // user on a shared instance. Under the provider's org source, its orgs place it: deleted unless one is
            // outside the tenant's, claimed or not (safeinsights/sssb#101, A-4, as ruled on 2026-12-01).
            if (settings.accountErasure === 'delete' && (!fixed || record.tenantClaim === tenantSlug)) {
                const elsewhere = (await accounts.orgsOf(userId)).some((slug) => !ours.includes(slug))
                if (!elsewhere) return accounts.deleteAccount(userId)
            }
            await accounts.clearAppData(userId, ours)
            return 'kept'
        },
    }
}

/** What the auth settings need from an adapter beyond its port: the provider's facts, with no org or role in them. */
export interface ProviderIdentitySource {
    /** The person signed in on this request, or null. */
    current(): Promise<ProviderIdentity | null>
    /**
     * Another account by id: null when the provider has none, or would not let it act (a banned account). For a
     * person who arrived without a session (an API token, an inbound email), so they are judged as now.
     */
    account(userId: string): Promise<ProviderAccount | null>
    /**
     * The provider's id for the organization that holds `orgSlug` now, or null when none does: what a team's member
     * list and an invitation are checked against before the adapter is asked for them by slug (safeinsights/sssb#438).
     */
    orgId(orgSlug: string): Promise<string | null>
    /** The provider's raw operations for a personal-data request (`accountMethods`). */
    accounts: ProviderAccounts
    /**
     * The signed-in account's teams that an invitation put it in, each with the tenant the invitation named
     * (safeinsights/sssb#1064), for a multi tenancy to write the claim of an invitee who holds none. Empty when the
     * account holds anything under the tenant key, an empty value included, so a claim an operator blanked stays blank;
     * and empty for an account that once held a claim beside such a membership (one `writeTenantClaim` wrote, or one the
     * source saw held there and marked), so an invitation is a one-time bootstrap and a claim an operator removed (by
     * blanking the key, deleting it, or both) is never written back from the membership the invitation left. Such an
     * account invited again is the source's to log. Left out by a source whose accounts always hold a claim (the fake's).
     */
    invitedTenants?(userId: string): Promise<InvitedTeam[]>
    /**
     * Writes the account's tenant claim, only once `invitedTenants` named one tenant this deployment binds, and marks the
     * account in the same write as claimed from an invitation, so `invitedTenants` names nothing for it again.
     */
    writeTenantClaim?(userId: string, tenantSlug: string): Promise<void>
}

/** A team an invitation put an account in, as the provider's membership records it. */
export interface InvitedTeam {
    orgSlug: string
    providerOrgId: string
    tenantSlug: string
}

/** People whose invited teams named several tenants, each logged once per process: a bounded set. */
const AMBIGUOUS_INVITEES_REMEMBERED = 500

/**
 * How long, and for how many people, an account found to have no tenant to write is not asked again: the question
 * reads the account and its memberships, which a route handler pays for again on each request, and an account of
 * another product on a shared instance never gets one. Short, so an invitation accepted meanwhile places them soon.
 */
const UNCLAIMABLE_REMEMBERED_MS = 60_000
const UNCLAIMABLE_REMEMBERED = 1000

/** An org row as the binding check reads it (`organizations`, migration 0026). */
export interface OrgBinding {
    id: string
    tenantId: string
    /**
     * The slug of the row's tenant: what a multi tenancy's `getMember` holds the account's tenant claim to
     * (safeinsights/sssb#987). SSSB's rows always say; optional so that a stand-in written before it existed still
     * type-checks, and a row that does not say gives a credential no standing under a multi tenancy.
     */
    tenantSlug?: string
    slug: string
    /** The identity provider's id for the organization the row stands for; null while the row is unbound. */
    providerOrgId: string | null
}

/**
 * A provider organization the port refused to place anyone in, for the audit trail: the row that holds its slug was
 * `unbound`, or bound to another provider organization (`mismatch`). Either way the person got no standing there.
 */
export interface OrgBindingRefusal {
    tenantId: string
    orgId: string
    /** The person the provider placed in the organization. */
    userId: string
    reason: 'unbound' | 'mismatch'
    /** The provider organization that was refused. */
    providerOrgId: string
}

/** What the configured port reads from the org rows: the database's, injected so this module stays port-only. */
export interface OrgRows {
    /**
     * The display name of an org, by its tenant's slug and its own, or null when there is no such row: how a fixed org
     * source names its home org, since this module knows it only by slug. Left out (a test), the slug is the name.
     */
    name?(tenantSlug: string, orgSlug: string): Promise<string | null>
    /**
     * The org rows holding any of `orgSlugs`, with their bindings: in the tenant `tenantSlug` names when it is given,
     * in every tenant when it is not.
     */
    bindings(orgSlugs: readonly string[], tenantSlug?: string): Promise<OrgBinding[]>
    /** Records a refusal (an audit event). Best effort: a failure is logged, and the answer stays a refusal. */
    refused?(refusal: OrgBindingRefusal): Promise<void>
}

/** Where the port reads an org slug's row: in the tenant one of these names, in every tenant when neither is given. */
interface RowScope {
    tenantSlug?: string
    tenantId?: string
}

/** The adapter's own personal-data methods, as the port's. */
function adapterAccountMethods(base: AuthPort): AccountMethods {
    return {
        findAccount: (tenantSlug, lookup) => base.findAccount(tenantSlug, lookup),
        revokeInvites: (email, orgSlugs, tenantSlug) => base.revokeInvites(email, orgSlugs, tenantSlug),
        removeFromOrgs: (tenantSlug, userId, orgSlugs) => base.removeFromOrgs(tenantSlug, userId, orgSlugs),
        memberOrgs: (tenantSlug, userId, orgSlugs) => base.memberOrgs(tenantSlug, userId, orgSlugs),
        deleteAccount: (tenantSlug, userId, orgSlugs) => base.deleteAccount(tenantSlug, userId, orgSlugs),
    }
}

/** How many refusals one process remembers having recorded, so a refused session does not write a row per request. */
const REFUSALS_REMEMBERED = 1000

/**
 * What every auth port refuses of team management before it asks the provider (safeinsights/sssb#123), each adapter and
 * this configured port alike: a person changing or removing their own membership (an admin demoting themselves out of
 * the last admin seat, or leaving a team through the managers' door), and a role that is no role or is `none`, which is a
 * fixed org source's placement, never a membership.
 */
export function refuseTeamChange(change: { userId: string; actorUserId: string; role?: unknown }): void {
    if (change.actorUserId === change.userId) {
        throw new ForbiddenError('a member cannot change or remove their own membership')
    }
    if ('role' in change && (typeof change.role !== 'string' || !isRole(change.role) || change.role === 'none')) {
        throw new ForbiddenError('not a role a membership can hold')
    }
}

/**
 * The auth port as the deployment's settings place people (./auth-tenancy.ts), over either adapter, the fake or Clerk,
 * so the settings mean the same in a simulated world as in a deployment.
 *
 * **Under the provider's organizations, an org reaches the app only through the provider organization bound to its
 * row** (safeinsights/sssb#438). The provider names its organizations by slug, and a slug is whatever the provider
 * organization's admins set: on an instance that lets people create organizations, anyone could make one with the slug
 * of an org row no provider organization holds yet (the operator org before the operator created it), and be its
 * admin. So every org the adapter names is checked against the org rows (`OrgRows.bindings`) before it leaves this
 * port: the one row holding its slug (in the person's tenant for a session; for a credential, a member list or an
 * invitation, in the tenant the caller names (`OrgTenant`), in the configured tenant under a single tenancy, and in any
 * tenant under a multi one when the caller names none: safeinsights/sssb#802) must be bound to the provider
 * organization's own id (`providerOrgId`, `../core/org-binding.ts`). Where it is not
 * (no row, two rows, a row with no id, or one bound to another organization), the org gives no one anything:
 * - `getCurrentUser`: the person acts in no org (`orgSlug` '', the role `none`), as a person with no membership does.
 *   Since `orgSlug` names only a bound org, everything after the port (the org id a route looks up, the operator org's
 *   manage-all, an ability's sameOrg) holds without a check of its own.
 * - `getMember`: null, so a credential (a token, an inbound email) has no standing there.
 * - `listMembers`: empty, so no notification reaches the organization's members.
 * - `createInvite`: refused. `listMyOrgs` leaves the org out, and `setActiveOrg` refuses it.
 *
 * An unbound row and a mismatch get the same answer, and nothing here ever writes a binding: an operator binds a row
 * (the cutover row `auth-org-binding`), so a person can neither bind a row by reaching it first nor rebind one. A
 * refusal in `getCurrentUser` or `getMember` is recorded through `OrgRows.refused`, once per process for each row, what it
 * is bound to, and the refused provider organization: the record names the first person refused, not every one, and a
 * failed write is tried again by the next refusal. Refusals in `listMembers`, `createInvite` and `listMyOrgs`, and an
 * org with no row or two, are not recorded.
 *
 * **A required second factor (`AUTH_SECOND_FACTOR`, ./auth-tenancy.ts; safeinsights/sssb#421) is checked last, on the
 * person the rules above placed.** A session the setting covers and that has not passed a second factor
 * (`AuthUser.sessionSecondFactor`, of a person who has one set up) is nobody to the app:
 * - `getCurrentUser` answers null, so every page, layout and route that reads the session treats them as signed out;
 * - `requireUser` throws `SecondFactorRequiredError`, a 401;
 * - `refusal` says `second-factor-required`;
 * - `updateProfile`, `setActiveOrg` and `listMyOrgs` refuse them or list nothing;
 * - `pendingSecondFactor` hands the security page who they are, and nothing that places them.
 *
 * `some` covers a person in every team of theirs once a scope matches any of their bound teams, their role there,
 * standing in the operator org, or the app's rule for any of those placements. Credentials (`getMember`: a token, an
 * inbound email) have no session and are not covered.
 *
 * **Single tenancy changes where the tenant comes from, and nothing else.** The person's tenant is the configured one,
 * and a person whose account names a different tenant under the metadata key, or holds there something that is not a
 * slug, is no user at all, and has no standing anywhere as a credential (`getMember`): that is a multi-tenant instance
 * switched to this mode by mistake, and admitting them would put another tenant's people in this one. Refused without
 * signing out: this runs while server components render, where a session cookie cannot be changed, and on a shared
 * instance it would end their session in the other product. `refusal` says why to the sign-in page, which offers the
 * person an explicit sign-out (`@sssb/kit/components/auth/account-refused`). Over the provider's organizations, every method is
 * otherwise the adapter's, with its organizations, roles, members and invitations, checked for bindings as above; the
 * ones that act for the signed-in person (`updateProfile`, `createInvite`, `listMyOrgs`, `setActiveOrg`) run the tenant
 * guard first, and `getMember` runs it after the provider's membership.
 *
 * **A fixed org source places everyone in one org with one role**, and what each method means follows from it. It has
 * no provider organizations, so nothing is checked for a binding:
 * - `getCurrentUser`: the home org and the configured role, whatever the provider's metadata says. No role is read from
 *   the provider: on an instance shared with another product, that product may write the same metadata for its own
 *   reasons.
 * - `getMember`: the same standing, with the account's name and email, for an account the provider still has, in the
 *   home org; null for any other org, and for an unknown or banned account.
 * - `listMembers`: empty. Membership is implicit, and listing the provider's users would enumerate everyone on the
 *   instance, another product's users included, and mail them. So no one is an org admin: the end of a job submitted
 *   with a requester goes to that person instead (../server-lib/notify.ts `notifyJobTerminal`), and an app addresses
 *   its own notifications to the people it knows. SSSB's own rules let neither offered role submit a `Job` (create
 *   needs a non-restricted member), so such a job is one the app's own rules let the person start.
 * - `createInvite`: refused. Anyone the provider signs in is already placed in the home org; an app adds people through
 *   its provider's own sign-up.
 * - `listMyOrgs`: the home org alone, named by its org row's name (`OrgRows.name`; the slug when the row is missing).
 *   `setActiveOrg`: the home org is accepted and changes nothing; any other is refused.
 *
 * `signInPath` and `signOut` are always the adapter's, and `updateProfile` writes through it after the guard. The
 * personal-data methods are `accountMethods` over the source's `accounts`, as they are in each adapter itself.
 */
export function configuredAuth(
    base: AuthPort,
    settings: AuthSettings,
    source: ProviderIdentitySource,
    staffOrgSlug: string,
    rows: OrgRows,
    /**
     * The app's own rule for which people need a second factor (`secondFactorRequiredFor` on its abilities seam, over the
     * database: ./second-factor-rule.ts), or undefined when it has none. Read only under `AUTH_SECOND_FACTOR=some` with
     * `AUTH_SECOND_FACTOR_PEOPLE=app`, which refuses to start without it.
     */
    secondFactorRequiredFor?: (person: SecondFactorPerson) => Promise<boolean>,
    /**
     * The people directory's strategy (`peopleDirectoryOf`, ./people-directory.ts), whose `seen` records a session this
     * port resolved; left out (a test), nothing is recorded.
     */
    people?: Pick<PeopleDirectoryStrategy, 'seen'>,
    /**
     * The audit trail's sign-in recorder (`signInAuditOf`, ./sign-in-audit.ts), whose `seen` records a session's first
     * sight in a team (`sign-in.succeeded`); left out (a test), nothing is recorded.
     */
    signIns?: Pick<SignInAudit, 'seen'>,
): AuthPort {
    const { tenancy, orgSource, secondFactor } = settings
    const problem = fixedOrgProblem(orgSource, staffOrgSlug)
    if (problem) throw new Error(problem)
    if (secondFactor.kind === 'some' && secondFactor.people && !secondFactorRequiredFor) {
        throw new Error(
            "AUTH_SECOND_FACTOR_PEOPLE=app names the app's own rule, and the app's abilities seam exports no " +
                'secondFactorRequiredFor',
        )
    }
    // authSettings refuses this pairing; refused again here, for a caller that builds the settings itself.
    if (orgSource.kind === 'fixed' && tenancy.kind !== 'single')
        throw new Error('a fixed org source needs a single tenancy')

    const admitted = (claim: string | null | undefined) =>
        tenancy.kind === 'multi' || claim === undefined || claim === tenancy.tenantSlug
    const fixed = orgSource.kind === 'fixed' ? orgSource : null
    const fixedRestricted = fixed ? isRestricted(undefined, fixed.role) : false
    /**
     * Where a credential's, a member list's or team management's org slug is read (safeinsights/sssb#802): in the tenant
     * the caller names (`OrgTenant`), and under a single tenancy only ever in the configured one: another tenant named by
     * slug gives no scope (null), and one named by id matches no row. With no tenant named, a single tenancy reads the configured tenant, and a multi tenancy every
     * tenant, where the binding check then needs the slug to be held by one row only.
     */
    const scopeOf = (tenant: OrgTenant | undefined): RowScope | null => {
        if (tenancy.kind === 'single') {
            if (tenant && 'tenantSlug' in tenant && tenant.tenantSlug !== tenancy.tenantSlug) return null
            return {
                tenantSlug: tenancy.tenantSlug,
                ...(tenant && 'tenantId' in tenant ? { tenantId: tenant.tenantId } : {}),
            }
        }
        // Both, where a caller's value carries both (the union does not stop it): the row must match each.
        return {
            ...(tenant && 'tenantSlug' in tenant ? { tenantSlug: tenant.tenantSlug } : {}),
            ...(tenant && 'tenantId' in tenant ? { tenantId: tenant.tenantId } : {}),
        }
    }

    // In insertion order, so the oldest is forgotten first once it is full (a Set iterates in insertion order).
    const recorded = new Set<string>()
    const record = async (row: OrgBinding, userId: string, providerOrgId: string): Promise<void> => {
        // Keyed on what the row holds too, so a row an operator rebinds or unbinds is recorded again.
        const key = `${row.id} ${row.providerOrgId ?? ''} ${providerOrgId}`
        if (!rows.refused || recorded.has(key)) return
        if (recorded.size >= REFUSALS_REMEMBERED) recorded.delete(recorded.values().next().value!)
        recorded.add(key)
        const reason = row.providerOrgId === null ? 'unbound' : 'mismatch'
        try {
            await rows.refused({ tenantId: row.tenantId, orgId: row.id, userId, reason, providerOrgId })
        } catch (error) {
            // The refusal stands whether or not it was recorded; a failed write is tried again by a later refusal.
            recorded.delete(key)
            console.error('[auth] could not record a refused org binding', error)
        }
    }

    /**
     * The one org row holding `orgSlug` in `scope` (a tenant by slug or id, or every tenant), or null. No row: nothing
     * to stand in. Two rows (two tenants share the slug, read without a tenant): which one a provider organization
     * stands for cannot be told by slug, so neither. A scope that names no tenant this port serves (null) has no row.
     */
    const rowOf = async (orgSlug: string, scope: RowScope | null): Promise<OrgBinding | null> => {
        if (orgSlug === '' || scope === null) return null
        const held = (await rows.bindings([orgSlug], scope.tenantSlug)).filter(
            (row) => row.slug === orgSlug && (scope.tenantId === undefined || row.tenantId === scope.tenantId),
        )
        return held.length === 1 ? held[0]! : null
    }

    /**
     * The one org row holding `orgSlug` in `scope` when the provider organization `providerOrgId`, holding that slug,
     * stands for it; else null. A refusal for a person is recorded.
     */
    const bound = async (
        orgSlug: string,
        providerOrgId: string | null | undefined,
        scope: RowScope | null,
        userId?: string,
    ): Promise<OrgBinding | null> => {
        const row = await rowOf(orgSlug, scope)
        if (!row) return null
        if (bindingHolds(row.providerOrgId, providerOrgId)) return row
        if (userId && providerOrgId) await record(row, userId, providerOrgId)
        return null
    }

    /**
     * Whether the provider organization holding `orgSlug` now is the one its row is bound to, for a call the adapter then
     * makes by slug (a member list, an invitation). The row is read first, so a team with no bound row costs the
     * provider nothing.
     */
    const boundBySlug = async (orgSlug: string, scope: RowScope | null): Promise<boolean> => {
        const row = await rowOf(orgSlug, scope)
        if (!row?.providerOrgId) return false
        return bindingHolds(row.providerOrgId, await source.orgId(orgSlug))
    }

    /**
     * Of `orgSlugs`, in their order, those whose org row in `scope` is bound to the provider organization holding the
     * slug now (safeinsights/sssb#839): what a personal-data request's provider operations may act on. The rows are read
     * once per call, then the provider once per slug with a bound row, one after another: SSSB's erasure hands it a few slugs
     * (the person's own teams, or one team per revocation), never every team of the tenant. A slug the tenant holds unbound (a twin
     * of another tenant's team, which the provider organization stands for) is left out, so an erasure in one tenant
     * never revokes, removes or deletes through another tenant's team.
     */
    const boundSlugs = async (orgSlugs: readonly string[], scope: RowScope | null): Promise<string[]> => {
        if (scope === null || orgSlugs.length === 0) return []
        const unique = [...new Set(orgSlugs)]
        const held = (await rows.bindings(unique, scope.tenantSlug)).filter(
            (row) => scope.tenantId === undefined || row.tenantId === scope.tenantId,
        )
        const bound = new Set<string>()
        for (const slug of unique) {
            const rowsOfSlug = held.filter((row) => row.slug === slug)
            const row = rowsOfSlug.length === 1 ? rowsOfSlug[0]! : null
            if (row?.providerOrgId && bindingHolds(row.providerOrgId, await source.orgId(slug))) bound.add(slug)
        }
        return orgSlugs.filter((slug) => bound.has(slug))
    }

    /**
     * The tenant's teams the account belongs to at the provider (one `memberOrgs` call), split by whether the row is bound
     * to the provider organization holding the slug: only those are checked, so an erasure asks the provider about the
     * person's few teams, never about every team of the tenant. When `say` is set (step 3's `memberOrgs`, not
     * `deleteAccount`), a team left out is said in the server's log, by slug and tenant only: the erasure leaves that membership at the provider (a twin of another tenant's team, or a team of the
     * tenant an operator has not bound yet, which an operator then checks before binding it).
     */
    const membershipsOf = async (
        methods: AccountMethods,
        tenantSlug: string,
        userId: string,
        orgSlugs: readonly string[],
        say: boolean,
    ): Promise<{ bound: string[]; unbound: string[] }> => {
        const theirs = await methods.memberOrgs(tenantSlug, userId, orgSlugs)
        const bound = await boundSlugs(theirs, scopeOf({ tenantSlug }))
        const unbound = theirs.filter((slug) => !bound.includes(slug))
        for (const slug of say ? unbound : []) {
            console.warn(
                `SSSB personal data: an erasure in tenant ${tenantSlug} leaves a membership of team ${slug} at the ` +
                    'identity provider, whose organization its row is not bound to (safeinsights/sssb#839)',
            )
        }
        return { bound, unbound }
    }

    /**
     * The personal-data methods over the tenant's bound orgs only (`boundSlugs`). Under a fixed org source the methods
     * already act on no provider organization, so they are left as they are.
     */
    const boundAccountMethods = (methods: AccountMethods): AccountMethods =>
        fixed
            ? methods
            : {
                  findAccount: (tenantSlug, lookup) => methods.findAccount(tenantSlug, lookup),
                  revokeInvites: async (email, orgSlugs, tenantSlug) =>
                      methods.revokeInvites(
                          email,
                          await boundSlugs(orgSlugs, scopeOf(tenantSlug === undefined ? undefined : { tenantSlug })),
                          tenantSlug,
                      ),
                  // Its callers pass the teams `memberOrgs` answered: a few.
                  removeFromOrgs: async (tenantSlug, userId, orgSlugs) =>
                      methods.removeFromOrgs(tenantSlug, userId, await boundSlugs(orgSlugs, scopeOf({ tenantSlug }))),
                  memberOrgs: async (tenantSlug, userId, orgSlugs) =>
                      (await membershipsOf(methods, tenantSlug, userId, orgSlugs, true)).bound,
                  // A team the account belongs to whose row is unbound counts as outside the tenant: membership there
                  // keeps the account, never deletes it. The tenant's teams it does not belong to stay in the list, so the
                  // remembered team is cleared as before.
                  deleteAccount: async (tenantSlug, userId, orgSlugs) => {
                      // Said once, by step 3's `memberOrgs`, not again here.
                      const { unbound } = await membershipsOf(methods, tenantSlug, userId, orgSlugs, false)
                      return methods.deleteAccount(
                          tenantSlug,
                          userId,
                          orgSlugs.filter((slug) => !unbound.includes(slug)),
                      )
                  },
              }

    /** The person, acting in no org: what a session whose active org is not bound to its provider organization gets. */
    const inNoOrg = (user: AuthUser): AuthUser => {
        const rest: AuthUser = { ...user, role: 'none', orgSlug: '', restricted: isRestricted(undefined, 'none') }
        delete rest.providerOrgId
        return rest
    }

    /**
     * Whether the deployment requires a second factor of `user` (`AUTH_SECOND_FACTOR`). Under `some` the scopes cover a
     * PERSON, read against every placement they hold, not only the team the session acts in now: some of what a session
     * reaches is the person's across all their teams (their notifications, their own data's copy and erasure), so a
     * person covered in one team is covered in all of them. Covered under `some` when any of these holds:
     * - one of their teams (the one acted in, or any bound membership) is in `orgs`;
     * - their role there is in `roles`;
     * - they hold standing in the operator org, whose manage-all reaches every team, the covered ones included;
     * - the app's rule answers anything but `false` for any of those placements.
     */
    const requiresSecondFactor = async (
        user: Pick<AuthUser, 'id' | 'tenantSlug' | 'orgSlug' | 'role'>,
        orgs: () => Promise<Pick<OrgRef, 'slug' | 'role'>[]>,
    ): Promise<boolean> => {
        if (secondFactor.kind === 'off') return false
        if (secondFactor.kind === 'all') return true
        const placements: { orgSlug: string; role: AuthUser['role'] }[] = [{ orgSlug: user.orgSlug, role: user.role }]
        if (!fixed) {
            for (const org of await orgs()) placements.push({ orgSlug: org.slug, role: org.role })
        }
        for (const { orgSlug, role } of placements) {
            if (orgSlug !== '' && orgSlug === staffOrgSlug && hasStanding(role)) return true
            if (orgSlug !== '' && secondFactor.orgs.includes(orgSlug)) return true
            if (secondFactor.roles.includes(role)) return true
        }
        if (!secondFactor.people || !secondFactorRequiredFor) return false
        for (const { orgSlug, role } of placements) {
            // Anything but `false` requires one, so a rule that forgets to answer never waives it.
            const answer: unknown = await secondFactorRequiredFor({
                userId: user.id,
                tenantSlug: user.tenantSlug,
                orgSlug,
                role,
            })
            if (answer !== false) return true
        }
        return false
    }

    /**
     * The signed-in person as the settings place them, and whether all that stands between them and the app is the second
     * factor the deployment requires of their session (`pending`); null for nobody, or a person the settings refuse.
     */
    const resolve = async (): Promise<{
        user: AuthUser
        pending: boolean
        /** The person's bound orgs, read at most once per resolution and shared by whoever needs them. */
        orgs: () => Promise<OrgRef[]>
        /** The org row of the team the session acts in, where the binding check read it; null under a fixed source. */
        row: OrgBinding | null
    } | null> => {
        const placement = await placed()
        if (!placement) return null
        const { user, row } = placement
        let read: Promise<OrgRef[]> | undefined
        const orgs = () => (read ??= boundOrgsOf(user))
        // Passed only by a session that passed a second factor of a person who has one set up: a provider may count a
        // check that is no factor of theirs (Clerk's emailed code for a new device) as the session's second factor.
        if (secondFactor.kind === 'off' || (passedSecondFactor(user) && hasSecondFactor(user))) {
            return { user, pending: false, orgs, row }
        }
        return { user, pending: await requiresSecondFactor(user, orgs), orgs, row }
    }

    /**
     * The orgs the person belongs to whose rows are bound to their provider organizations, in the person's tenant: what
     * the switcher offers.
     */
    const boundOrgsOf = async (user: AuthUser): Promise<OrgRef[]> => {
        const mine = await base.listMyOrgs()
        if (mine.length === 0) return []
        const held = await rows.bindings(
            mine.map((org) => org.slug),
            user.tenantSlug,
        )
        return mine.filter((org) => {
            const rowsOfSlug = held.filter((row) => row.slug === org.slug)
            return rowsOfSlug.length === 1 && bindingHolds(rowsOfSlug[0]!.providerOrgId, org.providerOrgId)
        })
    }

    /**
     * The signed-in person as the settings place them, before the second-factor requirement, with the org row of the
     * team they act in where the binding check read it (null under a fixed org source, and for a person in no org).
     */
    const placed = async (): Promise<{ user: AuthUser; row: OrgBinding | null } | null> => {
        if (fixed) {
            const identity = await source.current()
            if (!identity || !admitted(identity.tenantClaim)) return null
            const user: AuthUser = {
                id: identity.id,
                name: identity.name,
                email: identity.email,
                emailVerified: identity.emailVerified,
                ...(identity.secondFactor ? { secondFactor: identity.secondFactor } : {}),
                ...(identity.sessionSecondFactor ? { sessionSecondFactor: identity.sessionSecondFactor } : {}),
                locale: identity.locale,
                ...(identity.timeZone === undefined ? {} : { timeZone: identity.timeZone }),
                role: fixed.role,
                // A fixed org source needs a single tenancy (refused above otherwise).
                tenantSlug: tenancy.kind === 'single' ? tenancy.tenantSlug : '',
                orgSlug: fixed.homeOrgSlug,
                restricted: fixedRestricted,
                ...(identity.session ? { session: identity.session } : {}),
            }
            return { user, row: null }
        }
        let user: AuthUser | null
        if (tenancy.kind === 'single') {
            // Single tenancy over the provider's organizations: the adapter's user, in the configured tenant. The
            // adapter reads the signed-in account again; within a server render Clerk's adapter shares that read with
            // the identity source's, so it costs no second call there (a route handler still makes both).
            const identity = await source.current()
            if (!identity || !admitted(identity.tenantClaim)) return null
            const read = await base.getCurrentUser()
            if (!read || read.id !== identity.id) return null
            user = { ...read, tenantSlug: tenancy.tenantSlug }
        } else {
            user = await base.getCurrentUser()
            if (!user) return null
            if (user.tenantSlug === '') user = await claimInvitedTenant(user)
        }
        if (user.orgSlug === '') return { user: inNoOrg(user), row: null }
        const row = await bound(user.orgSlug, user.providerOrgId, { tenantSlug: user.tenantSlug }, user.id)
        return row ? { user, row } : { user: inNoOrg(user), row: null }
    }

    const ambiguousInvitees = new Set<string>()
    /**
     * A multi tenancy's invitee who holds no tenant claim yet (safeinsights/sssb#1064): Clerk keeps an invitation's
     * metadata on the membership it makes (its guide to organization invitations), so nothing else writes the claim. The
     * tenant the invitation named counts only where that team is this deployment's: an org row in that tenant, bound to
     * the very organization the membership is in. Another deployment sharing the instance invites too, and its tenants
     * are not this one's to grant. One such tenant is written to the account and used; none leaves the person in no
     * team; several are left for an operator, logged once. Either is not asked again for a minute
     * (`UNCLAIMABLE_REMEMBERED_MS`). A failed write leaves them in no team for this request, and the next one tries
     * again. A claim the account holds, even an empty one, is never asked about, so none is moved; and an account that
     * once held a claim beside an invitation is never claimed from one again, so revoking the claim (an empty value, the
     * key removed, or the membership removed) holds: the invitation is a one-time bootstrap, not a standing grant.
     */
    const unclaimable = new Map<string, number>()
    const claimInvitedTenant = async (user: AuthUser): Promise<AuthUser> => {
        if (!source.invitedTenants || !source.writeTenantClaim) return user
        const until = unclaimable.get(user.id)
        if (until !== undefined && until > Date.now()) return user
        unclaimable.delete(user.id)
        const tenants = new Set<string>()
        for (const team of await source.invitedTenants(user.id)) {
            if (await bound(team.orgSlug, team.providerOrgId, { tenantSlug: team.tenantSlug }))
                tenants.add(team.tenantSlug)
        }
        if (tenants.size > 1 && !ambiguousInvitees.has(user.id)) {
            if (ambiguousInvitees.size >= AMBIGUOUS_INVITEES_REMEMBERED) ambiguousInvitees.clear()
            ambiguousInvitees.add(user.id)
            console.error(
                `[auth] ${user.id} holds no tenant claim, and invitations placed them in teams of ${tenants.size} ` +
                    'tenants: write their claim by hand; until then they act in no team',
            )
        }
        if (tenants.size !== 1) {
            // In insertion order, so the oldest is forgotten first once it is full.
            if (unclaimable.size >= UNCLAIMABLE_REMEMBERED) unclaimable.delete(unclaimable.keys().next().value!)
            unclaimable.set(user.id, Date.now() + UNCLAIMABLE_REMEMBERED_MS)
            return user
        }
        const tenantSlug = [...tenants][0]!
        try {
            await source.writeTenantClaim(user.id, tenantSlug)
        } catch (error) {
            console.error(`[auth] could not write the tenant claim of ${user.id}, who joined by invitation`, error)
            return user
        }
        return { ...user, tenantSlug }
    }

    /**
     * Hands the people directory (./people-directory.ts) and the audit trail's sign-in recorder (./sign-in-audit.ts) a
     * session the port resolved, of a person acting in a team: only from `getCurrentUser` and `requireUser`, after the
     * second-factor check, so a session still owing a required factor, a refused one and a credential (`getMember`) are
     * never recorded. Both at once; each never throws and waits a bounded time, and a failure here still never fails
     * the request.
     */
    const see = async (resolved: { user: AuthUser; row: OrgBinding | null }): Promise<void> => {
        if (resolved.user.orgSlug === '' || (!people?.seen && !signIns?.seen)) return
        const { user, row } = resolved
        const session = {
            user,
            org: row ? { tenantId: row.tenantId, orgId: row.id, providerOrgId: row.providerOrgId } : null,
        }
        // Each reports its own failures; a sighting or a sign-in row is never worth a request.
        await Promise.all([
            people?.seen?.(session).catch(() => undefined),
            signIns?.seen?.(session).catch(() => undefined),
        ])
    }

    /**
     * Team management's checks before the provider is asked, as `createInvite`'s (safeinsights/sssb#123): nothing to
     * manage under a fixed org source, where membership is implicit; a single tenancy's guard; and the org must be the
     * provider organization its row is bound to, or a member of an organization that merely holds the slug could be
     * promoted, removed or renamed through it.
     */
    const teamOrg = async (orgSlug: string, tenant: OrgTenant | undefined): Promise<void> => {
        if (fixed) {
            throw new ForbiddenError(
                'a fixed org source places everyone in the home org with one role, so there is no membership to manage ' +
                    '(AUTH_ORG_SOURCE=fixed)',
            )
        }
        if (tenancy.kind === 'single') await port.requireUser()
        if (!(await boundBySlug(orgSlug, scopeOf(tenant)))) {
            throw new ForbiddenError(`no organization of the identity provider is bound to org: ${orgSlug}`)
        }
    }

    /**
     * Read from the provider's member list just before a change to `userId`'s membership (one that takes the admin role
     * from them when `losesAdmin`):
     * - the role the caller authorized against (`expectedRole`) must still be theirs (`PreconditionFailedError`, a 409),
     *   so a change decided against a member cannot land on the admin an admin promoted them to meanwhile;
     * - taking the role from the org's last admin is refused (`LastAdminError`): a team nobody in it could manage again,
     *   and SSSB's handlers act only in the caller's active team, so no operator elsewhere could either. Only an admin who still has standing counts (`getMember`: not a banned account, nor, under a single
     *   tenancy, one claiming another tenant), so one who could never act is no admin left.
     * Two admins demoting each other at the same moment can still both pass (the provider offers no compare-and-set),
     * which the decision log records. A target who is no active member is left to the adapter, which answers null (false
     * for a removal).
     */
    const checkTarget = async (
        orgSlug: string,
        userId: string,
        expectedRole: Role | undefined,
        losesAdmin: boolean,
        tenant: OrgTenant | undefined,
    ): Promise<void> => {
        const active = (await base.listMembers(orgSlug)).filter((m) => m.status === 'active')
        const target = active.find((m) => m.id === userId)
        if (!target) return
        if (expectedRole !== undefined && target.role !== expectedRole) {
            throw new PreconditionFailedError('the member holds another role than the one the change was decided on')
        }
        if (target.role !== 'admin' || !losesAdmin) return
        for (const other of active) {
            if (other.role !== 'admin' || other.id === userId) continue
            if ((await port.getMember(orgSlug, other.id, tenant))?.role === 'admin') return
        }
        throw new LastAdminError()
    }

    const port: AuthPort = {
        async getCurrentUser(): Promise<AuthUser | null> {
            // A person whose session lacks the second factor required of it is nobody to the app: every page, layout and
            // route that reads the session treats them as signed out, so none can forget the requirement.
            const resolved = await resolve()
            if (!resolved || resolved.pending) return null
            await see(resolved)
            return resolved.user
        },

        async requireUser(): Promise<AuthUser> {
            const resolved = await resolve()
            if (!resolved) throw new AuthRequiredError()
            if (resolved.pending) throw new SecondFactorRequiredError()
            await see(resolved)
            return resolved.user
        },

        async requireRole(...roles): Promise<AuthUser> {
            const user = await port.requireUser()
            if (!roles.includes(user.role)) throw new ForbiddenError(`requires one of: ${roles.join(', ')}`)
            return user
        },

        signInPath(returnTo?: string): string {
            return base.signInPath(returnTo)
        },

        async signOut(): Promise<void> {
            await base.signOut()
        },

        async updateProfile(update): Promise<AuthUser> {
            // A single tenancy's guard (and a fixed org source's), and a required second factor, run before the write; the
            // adapter requires only a session, so under a multi tenancy with none required that read would guard nothing.
            if (tenancy.kind === 'single' || secondFactor.kind !== 'off') await port.requireUser()
            await base.updateProfile(update)
            return port.requireUser()
        },

        async getMember(orgSlug: string, userId: string, tenant?: OrgTenant): Promise<MemberStanding | null> {
            if (!fixed) {
                // The provider's organizations: its own membership first, so a non-member costs what it always did,
                // then the tenant guard (a single tenancy's), then the binding.
                const standing = await base.getMember(orgSlug, userId)
                if (!standing) return null
                if (tenancy.kind === 'single') {
                    const account = await source.account(userId)
                    if (!account || !admitted(account.tenantClaim)) return null
                }
                const row = await bound(orgSlug, standing.providerOrgId, scopeOf(tenant), userId)
                if (!row) return null
                // A multi tenancy's: the account must claim the tenant whose team this is, as its session would
                // (safeinsights/sssb#987). A person whose claim moved to another tenant acts there, so a credential of
                // theirs bound to a team of this one has no standing here, though the provider still lists them in it.
                if (tenancy.kind === 'multi') {
                    const account = await source.account(userId)
                    if (!account || row.tenantSlug === undefined || account.tenantClaim !== row.tenantSlug) return null
                }
                return standing
            }
            if (orgSlug !== fixed.homeOrgSlug || scopeOf(tenant) === null) return null
            // A tenant named by id must be the configured one: the home org's row read in both says so. Its slug is
            // checked by `scopeOf` alone, which costs no read.
            if (tenant && 'tenantId' in tenant && !(await rowOf(orgSlug, scopeOf(tenant)))) return null
            const account = await source.account(userId)
            if (!account || !admitted(account.tenantClaim)) return null
            return {
                role: fixed.role,
                restricted: fixedRestricted,
                name: account.name,
                email: account.email,
                emailVerified: account.emailVerified,
            }
        },

        async listMembers(orgSlug: string, tenant?: OrgTenant): Promise<Membership[]> {
            if (fixed) return []
            // Asked of the provider by slug, so checked first: the members of a provider organization that merely holds
            // the slug of an org row are not that org's, and must not be told its news.
            if (!(await boundBySlug(orgSlug, scopeOf(tenant)))) return []
            return base.listMembers(orgSlug)
        },

        async createInvite(invite): Promise<CreatedInvite> {
            if (fixed) {
                throw new ForbiddenError(
                    'a fixed org source places everyone the identity provider signs in in the home org, so there is ' +
                        'no one to invite (AUTH_ORG_SOURCE=fixed)',
                )
            }
            // A single tenancy's guard first. Under a multi tenancy the adapter's own check stands, as on the bare adapter:
            // Clerk's requires a session, and the fake none, which a demo preset's replay (no session) relies on. Then the
            // binding, for every tenancy: the invitation is to the provider organization holding the slug, so it must be
            // the one the org's row is bound to.
            if (tenancy.kind === 'single') await port.requireUser()
            const row = await rowOf(invite.orgSlug, scopeOf(invite.tenant))
            if (!row?.providerOrgId || !bindingHolds(row.providerOrgId, await source.orgId(invite.orgSlug))) {
                throw new ForbiddenError(`no organization of the identity provider is bound to org: ${invite.orgSlug}`)
            }
            // `none` is a fixed org source's placement, never a membership: no invitation offers it.
            if (!hasStanding(invite.role)) throw new ForbiddenError('not a role a membership can hold')
            // Under a multi tenancy the adapter is told the tenant by the slug of the row the invitation is to, whatever
            // the caller named it by: Clerk's carries it on the invitation, so the invitee's claim can be written once
            // they join (`claimInvitedTenant`, safeinsights/sssb#1064). A single tenancy's is configured: none is carried.
            const { email, role, orgSlug, acceptPageUrl } = invite
            return base.createInvite({
                email,
                role,
                orgSlug,
                acceptPageUrl,
                ...(tenancy.kind === 'multi' && row.tenantSlug ? { tenant: { tenantSlug: row.tenantSlug } } : {}),
            })
        },

        async updateMemberRole(change): Promise<Membership | null> {
            refuseTeamChange(change)
            await teamOrg(change.orgSlug, change.tenant)
            await checkTarget(
                change.orgSlug,
                change.userId,
                change.expectedRole,
                change.role !== 'admin',
                change.tenant,
            )
            return base.updateMemberRole(change)
        },

        async removeMember(removal): Promise<boolean> {
            refuseTeamChange(removal)
            await teamOrg(removal.orgSlug, removal.tenant)
            await checkTarget(removal.orgSlug, removal.userId, removal.expectedRole, true, removal.tenant)
            return base.removeMember(removal)
        },

        async revokeInvite(revocation): Promise<Membership | null> {
            await teamOrg(revocation.orgSlug, revocation.tenant)
            return base.revokeInvite(revocation)
        },

        async updateOrgName(orgSlug, name, tenant): Promise<void> {
            // No provider organization stands for the home org under a fixed org source: its row is its only name.
            if (fixed) return
            await teamOrg(orgSlug, tenant)
            return base.updateOrgName(orgSlug, name)
        },

        async listMyOrgs(): Promise<OrgRef[]> {
            const resolved = await resolve()
            if (!resolved || resolved.pending) return []
            const { user } = resolved
            if (fixed) {
                // The org row's name, read per call (a rename shows at once); the slug when the row is missing,
                // which the cutover row `auth-tenancy` says to create.
                // A failed read falls back too: a display name never takes the page down.
                const name =
                    (await rows.name?.(user.tenantSlug, fixed.homeOrgSlug).catch(() => null)) ?? fixed.homeOrgSlug
                return [{ slug: fixed.homeOrgSlug, name, role: fixed.role }]
            }
            return resolved.orgs()
        },

        async refusal(): Promise<AuthRefusal | null> {
            // The guard's own reason first, from the same identity read. Its callers are the sign-in pages, not every
            // request.
            if (tenancy.kind === 'single') {
                const identity = await source.current()
                if (identity && !admitted(identity.tenantClaim)) return { reason: 'other-tenant' }
            }
            if (secondFactor.kind === 'off') return null
            return (await resolve())?.pending ? { reason: 'second-factor-required' } : null
        },

        async secondFactorCoversPerson(): Promise<boolean> {
            if (secondFactor.kind === 'off') return false
            const resolved = await resolve()
            if (!resolved) return false
            return resolved.pending || (await requiresSecondFactor(resolved.user, resolved.orgs))
        },

        async secondFactorCoversAccount(tenantSlug: string, userId: string): Promise<boolean> {
            if (secondFactor.kind === 'off') return false
            if (secondFactor.kind === 'all') return true
            if (fixed) {
                return requiresSecondFactor(
                    { id: userId, tenantSlug, orgSlug: fixed.homeOrgSlug, role: fixed.role },
                    async () => [],
                )
            }
            // Every team of theirs whose row in the tenant is bound to the provider organization holding its slug, with
            // their role there: the placements a session of theirs would be judged at.
            const bound = await boundSlugs(await source.accounts.orgsOf(userId), scopeOf({ tenantSlug }))
            const placements: Pick<OrgRef, 'slug' | 'role'>[] = []
            for (const slug of bound) {
                const standing = await base.getMember(slug, userId)
                if (standing) placements.push({ slug, role: standing.role })
            }
            const first = placements[0]
            if (!first) return false
            return requiresSecondFactor({ id: userId, tenantSlug, orgSlug: first.slug, role: first.role }, async () =>
                placements.slice(1),
            )
        },

        async pendingSecondFactor(): Promise<PendingPerson | null> {
            if (secondFactor.kind === 'off') return null
            const resolved = await resolve()
            if (!resolved?.pending) return null
            const { user } = resolved
            // Who they are and what they have set up, and nothing that places them: no role, org or tenant.
            return {
                id: user.id,
                name: user.name,
                email: user.email,
                locale: user.locale,
                ...(user.secondFactor ? { secondFactor: user.secondFactor } : {}),
            }
        },

        async setActiveOrg(orgSlug: string): Promise<void> {
            // A session that lacks a required second factor switches nowhere: the requirement covers the person in every
            // team of theirs, so there is nowhere it would not apply.
            const resolved = await resolve()
            if (!resolved) throw new AuthRequiredError()
            if (resolved.pending) throw new SecondFactorRequiredError()
            if (fixed) {
                if (orgSlug !== fixed.homeOrgSlug) throw new ForbiddenError(`no membership in org: ${orgSlug}`)
                return
            }
            // Only an org the switcher offers: one the person belongs to whose row is bound to its provider organization.
            if (!(await resolved.orgs()).some((org) => org.slug === orgSlug)) {
                throw new ForbiddenError(`no membership in org: ${orgSlug}`)
            }
            return base.setActiveOrg(orgSlug)
        },

        // Personal-data requests: the provider's operations, confined to the tenant as these settings place people. On
        // the defaults the adapter's own, which are the same confinement over the same operations (each adapter builds
        // them with `accountMethods`), plus whatever the adapter adds (the fake finishes an erasure it finds cut off).
        ...boundAccountMethods(
            tenancy.kind === 'multi' && !fixed
                ? adapterAccountMethods(base)
                : accountMethods(source.accounts, settings),
        ),
    }
    return port
}
