import type { Locale } from '../core/locale'
import type { Role } from '../core/roles'
import type { DbPort } from './db'
import type { SecondFactorState, SessionSecondFactor } from '../core/second-factor'

export interface AuthUser {
    id: string
    name: string
    email: string
    /**
     * Whether the identity provider has verified that this person controls `email`: the PRIMARY address only, never
     * a secondary one. Fail-closed: `false` when the provider says the address is unverified, says nothing, or has no
     * such address (`email` is then `''`). Anything an app grants by email address, such as a role an admin
     * pre-authorized for an address, is granted only when this is `true`: an unverified address is whatever the person
     * who signed up typed.
     */
    emailVerified: boolean
    /**
     * Which second factors this person has set up, and whether they hold backup codes. Optional, so a stand-in written
     * before it existed (a test double, an app-supplied auth adapter) still type-checks, and fail-closed: absent means
     * no factor, and backup codes never count, since a code is only the stand-in for a factor. Read it with
     * `hasSecondFactor(user)` (`@sssb/kit/core/second-factor`), never by hand. It says what the provider holds, not
     * that THIS session passed a second step; setting one up is the browser's, through `SecondFactorClient`
     * (`@sssb/kit/ports/second-factor`).
     */
    secondFactor?: SecondFactorState
    /**
     * That THIS session passed a second factor, and how many minutes ago: from the identity provider's session (Clerk's
     * `fva`), never from what the person has set up (`secondFactor`). Optional and fail-closed: absent means the
     * session has not passed one, or the provider does not say. Read it with `passedSecondFactor(user, maxAgeMinutes?)`
     * (`@sssb/kit/core/second-factor`). Where the deployment requires a second factor of the person
     * (`AUTH_SECOND_FACTOR` covers them), a session of theirs without one never reaches the app as an `AuthUser` at
     * all (`pendingSecondFactor`); a person it does not cover reaches it either way.
     */
    sessionSecondFactor?: SessionSecondFactor
    /**
     * That THIS session began before a second factor now on the person's account was added (safeinsights/sssb#806), as
     * the identity provider's adapter tells it: SSSB's Clerk adapter records the factors it sees on the account, and when
     * it first saw each. A step-up (`requireRecentSecondFactor`, `@sssb/kit/server-lib/second-factor`) refuses such a
     * session with `signInAgain`, whatever its `sessionSecondFactor`: someone holding a stolen session could have added
     * the factor themselves (an authenticator app, a phone), so a check with it proves nothing until the person signs in
     * again. `false` when the session began after every one; absent when the person has no factor, or the adapter does
     * not say (the simulated one, whose factors are only ever set up by the person, never does). Nothing else reads it:
     * a required second factor (`AUTH_SECOND_FACTOR`) still counts the session.
     */
    sessionPredatesSecondFactor?: boolean
    /** Role in the ACTIVE org (the Clerk org-membership role analog). */
    role: Role
    locale: Locale
    /**
     * The person's own display time zone (safeinsights/sssb#454): an IANA name, or `browser` ("use my browser's zone");
     * absent when they have set none, so their org's zone, then the deployment's, applies (`@sssb/kit/core/time-zone`).
     * Stored where `locale` is, and set the same way, through `updateProfile`. Optional, so a stand-in written before it
     * existed still type-checks.
     */
    timeZone?: string
    /** Ambient site claim from the deployment/session — never user-switchable in product UI. */
    tenantSlug: string
    /**
     * Slug of the org (product copy: "team") this session is currently acting in, or '' for a person with no
     * membership, who acts in no org: the role is then `none`, and the ability layer never reads '' as an org.
     */
    orgSlug: string
    /**
     * The identity provider's id for the organization `orgSlug` names, where the provider has organizations: what the
     * configured port checks against the org row's binding before it lets the org leave the port (safeinsights/sssb#438;
     * `../core/org-binding.ts`). Absent with no org, and under a fixed org source. An app never needs it: by the time
     * a user reaches the app, `orgSlug` names an org bound to this provider organization, or is ''.
     */
    providerOrgId?: string
    /** Limited-access seam: restricted members see a reduced feature surface. */
    restricted: boolean
    /**
     * The identity provider's session this user was read from (safeinsights/sssb#959): its id (Clerk's `sid`, the
     * simulated sign-in's own), and when it began where the adapter already knows it without asking the provider again
     * (the simulated one does; Clerk's session token does not say). What the audit trail's `sign-in.succeeded` is keyed
     * on, by a hash of the id, never the id itself. Optional: absent for a stand-in written before it existed, and for a
     * session that names none, which then records no sign-in. Not a secret (the browser holds it), but never log it.
     */
    session?: AuthSession
}

/** The identity provider's session an `AuthUser` was read from (`AuthUser.session`). */
export interface AuthSession {
    /** The provider's id for the session: stable for its whole life, across a team switch and a second factor. */
    id: string
    /** When the session began, an ISO 8601 instant, where the adapter knows it. */
    startedAt?: string
}

/**
 * A person's CURRENT standing in one org: what their session would carry if they were the caller. Read
 * for someone who reached the app WITHOUT a session (an inbound email, a personal API token), so their
 * role and `restricted` flag come from the same place a session's do, never from the credential. It also
 * says how to reach them (`name`, `email`), for a notification addressed to one known person, such as the
 * end of a job they started, where no members list names them.
 */
export interface MemberStanding {
    role: Role
    restricted: boolean
    /**
     * How to reach them. SSSB's adapters always say; optional so that a stand-in written before these existed (a
     * test double) still type-checks, and a recipient without an address is told in-app only.
     */
    name?: string | null
    /** The account's primary address, or `''` when it has none. */
    email?: string
    /**
     * Whether the provider has verified that primary address (`AuthUser.emailVerified`). Optional for the same reason
     * as `email`; absent reads as `false`, so a stand-in that does not say never grants by address.
     */
    emailVerified?: boolean
    /**
     * The identity provider's id for the organization the standing was read in (`AuthUser.providerOrgId`): what the
     * configured port checks against the org row's binding. Absent under a fixed org source.
     */
    providerOrgId?: string
}

/** An org the current user belongs to; `role` is their role in THAT org (drives the OrgSwitcher). */
export interface OrgRef {
    slug: string
    name: string
    role: Role
    /** The identity provider's id for the organization (`AuthUser.providerOrgId`); absent under a fixed org source. */
    providerOrgId?: string
}

export interface Membership {
    /** For an active member, the USER's id (same namespace as AuthUser.id — consumers compare the
     *  two); for a pending invitation, the invitation's id. */
    id: string
    name: string | null
    email: string
    role: Role
    status: 'active' | 'invited'
}

/**
 * The tenant an org-scoped call names its org in (safeinsights/sssb#802): its slug (a session's `user.tenantSlug`) or
 * its id (a job's or an inbound email's `tenantId`). Org slugs are unique within a tenant, not across tenants, so under
 * a multi tenancy a slug alone can name two teams. SSSB's configured port reads the org row in this tenant alone, so a
 * team whose slug another tenant also holds is still found; without it, the slug is read in every tenant, and a slug
 * two tenants hold names no team (no members, no standing, nothing to manage). Under a single tenancy the tenant is
 * the configured one, and naming another finds nothing. The adapters ignore it: the identity provider names its
 * organizations per instance, never per tenant.
 */
export type OrgTenant = { readonly tenantSlug: string } | { readonly tenantId: string }

export interface ProfileUpdate {
    name?: string
    locale?: Locale
    /**
     * The person's display time zone: an IANA name or `browser` sets it, null or `''` (`ProfileScreen`'s "none of my
     * own") clears it, absent leaves it as it is. An adapter refuses (`ForbiddenError`) anything else, as it refuses an
     * unknown locale.
     */
    timeZone?: string | null
}

export interface InviteInput {
    email: string
    role: Role
    orgSlug: string
    /**
     * The absolute URL of the app's accept page, with no query (`https://host/en/accept-invite`): where the invitee
     * lands. The adapter builds the link it returns from it, with whatever that page reads to find the invitation.
     */
    acceptPageUrl: string
    /** The tenant `orgSlug` is read in (`OrgTenant`): the inviter's, `user.tenantSlug`. */
    tenant?: OrgTenant
}

/** `AuthPort.updateMemberRole`'s input: who in which org gets which role, and who is asking. */
export interface MemberRoleChange {
    orgSlug: string
    /** The member's user id (`Membership.id` of an active member). */
    userId: string
    role: Role
    /** The person making the change: never the member themselves. */
    actorUserId: string
    /**
     * The role the caller read the member holding when it decided the change may happen. SSSB's configured port refuses
     * the change (`PreconditionFailedError`) when the member holds another by now: a manager below admin authorized
     * against a member must never reach one an admin promoted meanwhile.
     */
    expectedRole?: Role
    /** The tenant `orgSlug` is read in (`OrgTenant`): the session's, `user.tenantSlug`. */
    tenant?: OrgTenant
}

/** `AuthPort.removeMember`'s input. */
export interface MemberRemoval {
    orgSlug: string
    userId: string
    /** The person removing them: never the member themselves. */
    actorUserId: string
    /** The role the caller read them holding, as for `MemberRoleChange.expectedRole`. */
    expectedRole?: Role
    /** As `MemberRoleChange.tenant`. */
    tenant?: OrgTenant
}

/** `AuthPort.revokeInvite`'s input. */
export interface InviteRevocation {
    orgSlug: string
    /** The invitation's id (`Membership.id` of an invited row). */
    inviteId: string
    /** As `MemberRoleChange.tenant`. */
    tenant?: OrgTenant
}

/** A recorded invitation, and the link that lets its invitee accept it. */
export interface CreatedInvite extends Membership {
    /**
     * The link the invitation mail carries, or null when the provider gives none (it delivers the invitation itself).
     * Only the adapter can build it, since only the adapter knows what its accept page reads: the fake's
     * `?invite=<id>`, the provider's own ticket. It is the invitee's credential: mail it to them, and never return it
     * to the inviter.
     */
    acceptUrl: string | null
}

/**
 * Why a person the identity provider has signed in is not a user here. `other-tenant`: their account names another
 * tenant under the deployment's metadata key, or holds there something that is not a slug (a single tenancy's guard),
 * so it is taken to belong to another site.
 */
export interface AuthRefusal {
    reason: 'other-tenant' | 'second-factor-required'
}

/**
 * Who a requirement for a second factor is asked about: the person, and where their session acts (`AuthUser`'s fields of
 * the same names): one placement of theirs, the team the session acts in or another they belong to. The rule is asked
 * about each, and a person it covers in one is covered in all.
 */
export interface SecondFactorPerson {
    userId: string
    tenantSlug: string
    orgSlug: string
    role: Role
}

/**
 * The app's own rule for which people need a second factor (`AUTH_SECOND_FACTOR=some` with
 * `AUTH_SECOND_FACTOR_PEOPLE=app`): exported as `secondFactorRequiredFor` from the app's abilities seam
 * (`src/app-config/abilities.ts`). Name people by `userId` (from the app's own data, read through `ctx.db`, or a list),
 * never by email address: another product on a shared identity-provider instance may let anyone claim an address.
 * Anything but `false` requires a second factor, so a rule that forgets to answer requires one rather than waives it.
 * The abilities module is bundled for the browser too, so the rule imports types only and reads through `ctx.db`.
 */
export type SecondFactorRule = (
    person: SecondFactorPerson,
    ctx: { db: DbPort },
) => boolean | undefined | Promise<boolean | undefined>

/**
 * A person the identity provider has signed in whose session has not passed the second factor the deployment requires
 * of it (`AUTH_SECOND_FACTOR`, safeinsights/sssb#421): everything the security page needs to let them set one up or
 * sign in again, and nothing that places them. No role, org or tenant, so it is not an `AuthUser` and cannot be
 * authorized: holding one grants nothing.
 */
export interface PendingPerson {
    id: string
    name: string
    email: string
    locale: Locale
    /** What they have set up (`AuthUser.secondFactor`): none, or a factor this session has not used. */
    secondFactor?: SecondFactorState
}

/**
 * An account as a personal-data request needs it: who it is, and every address the provider has verified for it, so a
 * request can find what those addresses name (an invitation, an inbound email) as well as what its id names. Addresses
 * are lower-cased.
 */
export interface Account {
    id: string
    name: string | null
    emails: string[]
}

/** How to find an account: by its id, or by any address it holds (matched case-insensitively). */
export type AccountLookup = { id: string } | { email: string }

/**
 * What `deleteAccount` did: `deleted`, the identity provider's account is gone; `kept`, the account stays (the
 * deployment keeps provider accounts, `AUTH_ACCOUNT_ERASURE=keep`, the default, or the account also belongs to an org
 * outside the tenant's, or, under a fixed org source, its claim does not name the tenant), and at most the remembered team SSSB wrote to it for this tenant was cleared; `absent`, there
 * is no such account in this tenant (never was, already deleted, or it belongs to another tenant).
 */
export type AccountDeletion = 'deleted' | 'kept' | 'absent'

/**
 * Server-side auth port (ADR-0003). Sized to what the app needs — never to Clerk's API.
 * The custom Mantine auth UI is the ONLY auth UI; both adapters sit behind it.
 */
/** One page of the one-time second-factor sweep to read (`AuthPort.sweepSecondFactorsSeen`). */
export interface SecondFactorSweepPage {
    /** How many of the provider's users, oldest first, earlier pages read. */
    offset: number
    /** The most users this page reads. */
    limit: number
    /** Asked before each account: `false` stops the page there, the tick's time being up. */
    keepGoing: () => boolean
}

/** What a page of the sweep did. */
export interface SecondFactorSweepRead {
    /** The users it finished, from `offset` on, whether or not it wrote: the next page starts after them. */
    read: number
    /** The accounts it recorded. */
    recorded: number
    /** True when this page read the provider's last user. */
    last: boolean
}

export interface AuthPort {
    getCurrentUser(): Promise<AuthUser | null>
    /** @throws AuthRequiredError when signed out */
    requireUser(): Promise<AuthUser>
    /** @throws AuthRequiredError | ForbiddenError — roles are evaluated in the ACTIVE org */
    requireRole(...roles: Role[]): Promise<AuthUser>
    /** App-relative path (locale-less) the UI should send signed-out users to. */
    signInPath(returnTo?: string): string
    signOut(): Promise<void>
    updateProfile(update: ProfileUpdate): Promise<AuthUser>
    /**
     * The members and pending invitations of `orgSlug`, read in `tenant` (`OrgTenant`): pass it wherever the caller
     * knows it (a session's `{ tenantSlug: user.tenantSlug }`, a job's `{ tenantId }`). A job's and an inbound
     * handler's `ctx.auth` passes their own tenant where the handler names none.
     */
    listMembers(orgSlug: string, tenant?: OrgTenant): Promise<Membership[]>
    /**
     * `userId`'s current standing in `orgSlug`, or null when they have none: not an ACTIVE member of it
     * (never joined, removed, or only invited), or barred from the app altogether. A banned account has
     * no standing; a merely locked one keeps it, since anyone failing its sign-ins can lock it. The caller
     * is `abilityActorFromCredential` (@sssb/kit/authz/authorize), which asks on every call from a person who
     * arrived without a session, so removing a person from an org stops every credential they hold at
     * once. `tenant` as for `listMembers`.
     */
    getMember(orgSlug: string, userId: string, tenant?: OrgTenant): Promise<MemberStanding | null>
    /**
     * Records the invitation (per-org) and returns the link to accept it; sending the invitation email is the caller's
     * job (email port), with that link.
     */
    createInvite(invite: InviteInput): Promise<CreatedInvite>
    // ---- Team management (safeinsights/sssb#123) ----
    // None of these authorizes anything: the route that calls one has decided it may (`@sssb/kit/server-lib/team-handlers`
    // authorizes on `Membership` and `Org`, after reading the target). Each acts on `orgSlug` in the input's `tenant`, both of which
    // the route takes from the session's active org, never from the request. SSSB's configured port (never the adapters alone) checks the
    // org is bound to its provider organization (in the input's `tenant`, `OrgTenant`: without one, under a multi tenancy,
    // a slug two tenants share is no bound org), refuses
    // each but the rename under a fixed org source (there are no memberships to manage), and refuses a change that would
    // leave the org with no active admin who has standing (`LastAdminError`) or that was decided against a role the
    // member no longer holds (`expectedRole`, `PreconditionFailedError`).

    /**
     * Gives the ACTIVE member `userId` of `orgSlug` the role `role`, and returns their membership as it now is; null when
     * they are no active member of it (never joined, removed, or only invited). Refuses (`ForbiddenError`) `actorUserId`
     * acting on themselves, and the role `none`, which is a placement, never a membership.
     */
    updateMemberRole(change: MemberRoleChange): Promise<Membership | null>
    /**
     * Takes the active member `userId` out of `orgSlug`: true when they were removed, false when they were no active member
     * of it. Their account stays, as do their other teams. Every credential of theirs loses its standing in the org at
     * once (`getMember` reads afresh). Refuses `actorUserId` removing themselves (`ForbiddenError`).
     */
    removeMember(removal: MemberRemoval): Promise<boolean>
    /**
     * Revokes the PENDING invitation `inviteId` to `orgSlug` and returns it as it was listed (`Membership`, status
     * `invited`), or null when `orgSlug` has no pending invitation of that id (none at all, accepted, revoked, or another
     * org's).
     */
    revokeInvite(revocation: InviteRevocation): Promise<Membership | null>
    /**
     * Renames `orgSlug` at the identity provider, where it has organizations (a fixed org source has none: nothing to
     * do). The org's row in the database is the caller's to rename too (`@sssb/kit/server-lib/team`'s `renameTeam` does
     * both), since what reads a team's name without a session (a digest, a non-member) reads the row.
     */
    updateOrgName(orgSlug: string, name: string, tenant?: OrgTenant): Promise<void>
    /** Orgs the current user belongs to (drives the OrgSwitcher). */
    listMyOrgs(): Promise<OrgRef[]>
    /** @throws ForbiddenError when the user has no membership in that org */
    setActiveOrg(orgSlug: string): Promise<void>
    /**
     * Why the person signed in to the identity provider on this request is refused here, or null when nobody is
     * signed in or nobody is refused: what tells a refused person apart from a signed-out one, which `getCurrentUser`
     * answers alike (null). Optional: only a port that refuses people has it (a single tenancy's guard). The sign-in
     * page reads it to say why, and to offer an explicit sign-out (`@sssb/kit/components/auth/account-refused`).
     */
    refusal?(): Promise<AuthRefusal | null>
    /**
     * The signed-in person whose session lacks only the second factor the deployment requires (`PendingPerson`), or
     * null: nobody signed in, a person who is a user (`getCurrentUser`), or one refused for another reason. For the
     * surfaces that must reach such a person, and only them: the security page, and the simulated enrolment routes.
     * Optional, so a stand-in written before it existed type-checks; SSSB's configured port always has it, and answers
     * null where nothing is required.
     */
    pendingSecondFactor?(): Promise<PendingPerson | null>
    /**
     * Whether the deployment requires a second factor of the signed-in person (the requirement covers a person in every
     * team of theirs): for a sensitive action (a token that outlives the session, their own data's copy or erasure),
     * which asks for a recent second factor when this is true. False with nobody
     * signed in, and wherever nothing is required. Optional, as `pendingSecondFactor` is.
     */
    secondFactorCoversPerson?(): Promise<boolean>
    /**
     * One page of the one-time sweep (safeinsights/sssb#956) that records, outside any session, the second factors of
     * every account that has some and no record yet, so a session begun after it passes a step-up
     * (`AuthUser.sessionPredatesSecondFactor`). The scheduled tick calls it (`runSecondFactorSweep`,
     * ../server-lib/second-factor-sweep.ts) until a page says `last`, and keeps the offset. Only a provider that
     * says `sessionPredatesSecondFactor` has it; the simulated one does not, and has nothing to sweep.
     */
    sweepSecondFactorsSeen?(page: SecondFactorSweepPage): Promise<SecondFactorSweepRead>

    // ---- Personal-data requests (ADR-0016) ----
    // The call site is the framework's personal-data service, which erases or exports a person (safeinsights/sssb#101:
    // the slice after this one). None of these authorizes anything: the route that starts a request decides whether it
    // may. Each is confined to the tenant it is given, as a session is (`accountMethods` in
    // ../adapters/configured-auth.ts): an account whose tenant claim names another tenant does not exist for it. The
    // tenant is a parameter, not the session's, because a request is resumed by the scheduled tick, where there is no
    // session.

    /**
     * The account, by id or by any of its addresses, or null when this tenant has none. Only addresses the provider has
     * verified count: one a person added to their account without proving it is neither returned nor matched. A
     * banned account is found: it still has data to erase. When two accounts of this tenant hold the address (a
     * provider that allows it), neither is returned, and the call throws, since erasing the wrong one cannot be undone.
     */
    findAccount(tenantSlug: string, lookup: AccountLookup): Promise<Account | null>
    /**
     * Revokes every pending invitation to `email` in each of `orgSlugs` (the tenant's orgs: the caller reads them from
     * its own `organizations` rows), reading every page of each org's invitations. Matches the address
     * case-insensitively; an org the provider does not have is skipped. Returns how many it revoked. Under a fixed org
     * source there are no invitations: 0. SSSB's configured port acts only on an org whose row in `tenantSlug` is bound
     * to the provider organization holding its slug (safeinsights/sssb#839), so the revocation never reaches another
     * tenant's team of the same slug. A slug whose row in the tenant is unbound, or bound to another organization, is
     * skipped, and without `tenantSlug`, under a multi tenancy, so is a slug two tenants hold.
     */
    revokeInvites(email: string, orgSlugs: readonly string[], tenantSlug?: string): Promise<number>
    /**
     * Which of `orgSlugs` (the tenant's orgs, as for `revokeInvites`) the account belongs to, in their order: what an
     * erasure takes the person off (`removeFromOrgs`), asked of the provider once rather than once per org of the
     * tenant. Confined as `removeFromOrgs` is: none for an account that claims another tenant, and none under a fixed
     * org source. SSSB's configured port answers only the teams whose rows are bound to the provider organization
     * holding the slug (safeinsights/sssb#839), and `removeFromOrgs` acts only on those. `deleteAccount` counts a team
     * the account belongs to whose row is not bound as outside the tenant, so it keeps the account.
     */
    memberOrgs(tenantSlug: string, userId: string, orgSlugs: readonly string[]): Promise<string[]>
    /**
     * Removes the account from each of `orgSlugs` it belongs to, and returns how many. A person kept by the provider
     * (`AUTH_ACCOUNT_ERASURE=keep`) then has no team of this tenant left. The orgs confine it, so it acts on an account
     * of this tenant and on one that claims no tenant at all (an invitee whose claim was never written; in a single
     * tenancy, only for the configured tenant), but never on one that claims another tenant: 0 then, and under a fixed
     * org source, where membership is implicit.
     */
    removeFromOrgs(tenantSlug: string, userId: string, orgSlugs: readonly string[]): Promise<number>
    /**
     * The provider's half of an erasure, run last. `orgSlugs` are the tenant's orgs, as for `revokeInvites`. Under
     * `AUTH_ACCOUNT_ERASURE=delete` it deletes the account, unless the account belongs to an org outside `orgSlugs`
     * (another tenant's, or another product's on a shared instance), which deleting it would take from that org too:
     * then, and under `keep` (the default), it leaves the account, clears the remembered team SSSB wrote to it when
     * that is one of `orgSlugs`, and answers `kept`. Under a fixed org source no provider org is the tenant's, so any
     * provider membership keeps the account, and it deletes only an account whose claim names the tenant: one a single
     * tenancy admits for claiming none may be another product's user on a shared instance, so it is kept. Under the
     * provider's org source the account's orgs place it, claimed or not. Idempotent: a second call answers `absent` or
     * `kept`.
     */
    deleteAccount(tenantSlug: string, userId: string, orgSlugs: readonly string[]): Promise<AccountDeletion>
}
