import {
    appAbilityRules,
    appMachineAbilityRules,
    nonSessionAdministration,
    type AppMachineCredentialKind,
    type AppPersonCredentialKind,
    type AppSubjectFields,
    type AppSubjectType,
} from '@sssb/app-config/abilities'
import { personalData } from '@sssb/app-config/personal-data'
import type { PersonalDataPolicy } from './personal-data'
import { canManageOrg, hasStanding, isRole, mayGrantRole, mayManageMemberWithRole, type Role } from './roles'

/**
 * The authorization model. PURE TypeScript — imports only ./roles, ./personal-data's types and the app-config seam
 * (its abilities and, for the personal-data policy, its personal-data inventory)
 * (ADR-0006/-0012, lint-enforced): this file is the single source of truth for "who may do what" for
 * the FRAMEWORK's base subjects, shared verbatim by the server seam (packages/kit/src/authz/authorize.ts) and the
 * static demo twin. The public shape is deliberately CASL-like (can/cannot over action+subject) so the
 * hand-rolled rule table can be swapped for @casl/ability later without touching callers. Deny by
 * default: every path that isn't explicitly allowed is denied.
 *
 * FRAMEWORK/APP LINE (ADR-0012): the base union + switch below are framework; the APP's own subjects
 * register through the seam — the `default:` case delegates to appAbilityRules,
 * and the composed SubjectType is BaseSubjectType | AppSubjectType. An adopter extends abilities by
 * editing src/app-config/abilities.ts, never this file's base union or switch.
 *
 * TWO KINDS OF ACTOR, each carrying the {@link Credential} it proved itself with (ADR-0012 addendum,
 * 2026-11-16):
 * - A PERSON ({@link AbilityActor}) is judged by the rules below, whether it came through a session or
 *   through another credential a person holds (an inbound email, a personal API token). Only an actor
 *   that STATES a session credential wields `manageAll`; for any other credential, or none, this file
 *   ignores it.
 * - A MACHINE ({@link MachineActor}), such as a service key or a CI identity, is judged by a SEPARATE,
 *   deny-by-default table: the framework's {@link frameworkMachineRules} for base subjects and the app's
 *   `appMachineAbilityRules` for its own. A machine has no role, no `restricted` flag and no
 *   `manageAll`, so it can never reach a rule written for people.
 */

/**
 * What an actor may do. The first five are every subject's; the rest are the personal-data verbs
 * (safeinsights/sssb#101, ADR-0016): `erase` and `export` a `User` (a person themselves, or an operator), and
 * `approve`, `pause`, `resume`, `cancel` and `download` a `PersonalDataRequest`.
 */
export type AbilityAction =
    | 'create'
    | 'read'
    | 'update'
    | 'delete'
    | 'manage'
    | 'erase'
    | 'export'
    | 'approve'
    | 'pause'
    | 'resume'
    | 'cancel'
    | 'download'

/**
 * The framework's base subjects. 'JobSchedule', 'WebhookDelivery' and 'InboundEmail' have no per-actor
 * ability rules (all are system-managed — advanced by the cross-tenant scheduler / drained by the
 * webhook system / filed by the inbound-email intake, never mutated through a per-user route); each
 * exists as a SubjectType only so the audit trail can name it as a subject, and the switch denies them.
 * 'WebhookEndpoint' DOES have rules (the org-admin endpoint card). 'Notification'/
 * 'NotificationPref' and 'AgreementAcceptance' are SELF-ONLY, like 'User'. 'PersonalDataRequest' is a request to
 * erase (or export) a person, which operators decide on, the person may cancel if they started it, and a team admin
 * may pause while it is held, unless it is their own (safeinsights/sssb#101). 'AuditEvent' is one org's audit trail,
 * which its admins and staff may read as a list (safeinsights/sssb#473). 'PersonalToken' is a personal API token,
 * its owner's alone (safeinsights/sssb#108). A new base subject must also
 * say what a MACHINE may do with it: {@link frameworkMachineRules} is keyed by this union, so leaving it
 * out fails the typecheck.
 */
export const BASE_SUBJECT_TYPES = [
    'Job',
    'Membership',
    'Org',
    'User',
    'JobSchedule',
    'WebhookEndpoint',
    'WebhookDelivery',
    'InboundEmail',
    'Notification',
    'NotificationPref',
    'AgreementAcceptance',
    'PersonalDataRequest',
    'AuditEvent',
    'PersonalToken',
] as const
type BaseSubjectType = (typeof BASE_SUBJECT_TYPES)[number]

/**
 * An app subject named like a framework one would be decided by the framework's rule (the switch below reaches it
 * first), never by the app's: so the app's `AppSubjectType` is a set of named subjects sharing no member with the
 * framework's, and an app that declares one (an `AuditEvent` of its own, say), or declares `string`, fails to compile
 * here, naming the clash.
 */
const appSubjectTypesAreTheApps: Named<AppSubjectType> extends false
    ? { appSubjectTypeIsNotASetOfNames: AppSubjectType }
    : Disjoint<AppSubjectType, BaseSubjectType> extends true
      ? true
      : { appSubjectTypeNamesAFrameworkSubject: Extract<AppSubjectType, BaseSubjectType> } = true
void appSubjectTypesAreTheApps

/** The full subject union: framework base + the app's registered subjects (src/app-config/abilities.ts). */
export type SubjectType = BaseSubjectType | AppSubjectType

/**
 * The subject an ability is checked against: the shape below, with the app's own fields (`AppSubjectFields`) intersected in.
 * An INTERSECTION, not an `interface extends`, so the app may declare those fields as an interface, a type alias or a mapped type, and
 * an app with none writes `Record<never, never>` rather than an empty interface it must silence the linter for.
 */
export type AbilitySubject = AppSubjectFields & {
    type: SubjectType
    /** The org the subject lives in. `null`/absent means "not org-scoped" and never satisfies sameOrg. */
    orgId?: string | null
    /**
     * Owner of the subject, for self-only rules (User.update): for a `PersonalDataRequest`, the person it is about (its
     * subject's user id).
     */
    ownerId?: string
    /**
     * A `PersonalDataRequest`'s state (`@sssb/kit/db/personal-data`'s `PersonalDataRequestState`): a team admin may pause
     * a request only while it is `held`, and the person cancel theirs only while it is `requested` or `held`. Read from
     * the request row, never from the client.
     */
    requestState?: string | null
    /**
     * Who started a `PersonalDataRequest` (its `requested_by`): the person may cancel only a request they started
     * themselves, and an erasure an operator started is the operators' to cancel. Read from the request row.
     */
    requestedBy?: string | null
    /**
     * A `Membership`'s current role: the role the member holds, or the role an invitation offers (safeinsights/sssb#123).
     * Changing a member's role, removing them and revoking an invitation are judged against it, so a manager below admin
     * cannot act on an admin. Read from the identity provider (the team's `auth.listMembers`), never from the client.
     */
    memberRole?: Role | null
    /**
     * The role a `Membership` create (an invitation) or update (a role change) would grant: only a role the actor may
     * grant (`grantableRoles` in ./roles.ts) is admitted.
     */
    grantRole?: Role | null
}

/**
 * The credential kinds a PERSON can reach the app with: a browser `session`, an `inbound-email` from a
 * member's address (SSSB's intake), SSSB's personal API tokens (`api-token`, `@sssb/kit/server-lib/personal-tokens`,
 * safeinsights/sssb#108), and whatever the app registers on the seam (`AppPersonCredentialKind`, a token of its own).
 * Composed, never edited, so an app's kinds need no framework change.
 */
export type PersonCredentialKind = FrameworkPersonCredentialKind | AppPersonCredentialKind

/** SSSB's own person credential kinds, which an app's `AppPersonCredentialKind` may not name. */
export type FrameworkPersonCredentialKind = 'session' | 'inbound-email' | 'api-token'

/**
 * The credential kinds a MACHINE can reach the app with: SSSB's own per-org `service-key`, and whatever
 * the app registers on the seam (`AppMachineCredentialKind`, e.g. a CI OIDC token).
 */
export type MachineCredentialKind = 'service-key' | AppMachineCredentialKind

/**
 * The framework subjects whose non-read actions take a browser SESSION:
 * - ADMINISTRATION: inviting and managing members (Membership), changing the org (Org), registering and
 *   managing outbound webhook endpoints (WebhookEndpoint);
 * - ACCEPTING TERMS (AgreementAcceptance): a legal act a person makes in a browser, not by token or email;
 * - THE PERSON THEMSELVES (User: updating their profile, erasing themselves, asking for a copy of their data) and
 *   their PERSONAL-DATA REQUESTS (PersonalDataRequest: approving, pausing, resuming, cancelling one): an erasure
 *   cannot be undone, and a copy of a person's data is all of it, so neither is anything a token or an email may
 *   start (safeinsights/sssb#101).
 * A person may take these only through a stated session, unless the app widens one to a non-session
 * kind on the seam (`nonSessionAdministration`); erasing and exporting oneself never: a widened `User` admits `update`
 * only. Reads are not gated.
 *
 * Not listed: service keys (no route mints one, and they are no ability subject), the other self-only
 * subjects (Notification, NotificationPref: a person acting on their own things), the
 * system-managed subjects (JobSchedule, WebhookDelivery, InboundEmail: denied to everyone), and Job (a
 * product action).
 */
export const ADMINISTRATIVE_SUBJECTS = [
    'Membership',
    'Org',
    'WebhookEndpoint',
    'AgreementAcceptance',
    'User',
    'PersonalDataRequest',
] as const
export type AdministrativeSubjectType = (typeof ADMINISTRATIVE_SUBJECTS)[number]

/**
 * The non-session person credentials an app may widen a session-only subject to. Never `inbound-email`:
 * an email's From line is the weakest credential SSSB has, so nothing it sends may administer anything.
 * (`defineAbilitiesFor` refuses it at run time too, against a cast.)
 */
export type WidenableCredentialKind = Exclude<PersonCredentialKind, 'session' | 'inbound-email'>

/**
 * The contract for the app's `nonSessionAdministration` (src/app-config/abilities.ts): for each
 * session-only subject, the non-session person credential kinds that may act on it too. Empty, the
 * default, means each takes a browser session.
 */
export type NonSessionAdministration = {
    readonly [Subject in AdministrativeSubjectType]?: readonly WidenableCredentialKind[]
}

/**
 * True when two kind unions share no member, checked in BOTH directions: `Extract<A, B>` alone misses a
 * wide member, since `string` is not assignable to `'service-key'` while `'service-key'` is to `string`.
 */
type Disjoint<A, B> = [Extract<A, B> | Extract<B, A>] extends [never] ? true : false
/** True when a kind union is a set of named kinds, not `string` (which would admit every kind). */
type Named<K> = string extends K ? false : true

/**
 * The two kind unions must not overlap: a kind is a person's or a machine's, never both, or an audit
 * row's `credential_kind` could not say which. And each must be NAMED kinds: an app that registers
 * `string` would let a person claim `service-key`. Either mistake fails the typecheck here.
 */
const credentialKindsAreDisjoint: Disjoint<PersonCredentialKind, MachineCredentialKind> = true
// An app kind named like one of SSSB's would read as SSSB's in the audit trail and in `requirePersonCaller`'s checks.
const appPersonKindsAreTheApps: Disjoint<AppPersonCredentialKind, FrameworkPersonCredentialKind> = true
void appPersonKindsAreTheApps
const credentialKindsAreNamed: Named<PersonCredentialKind> & Named<MachineCredentialKind> = true
void credentialKindsAreDisjoint
void credentialKindsAreNamed

/**
 * HOW an actor proved who it is. `id` names WHICH credential (a token's row id, a service key's id, the
 * inbound email's id), so an audit row can say which one acted and a revocation can be traced. It is
 * never a secret. `null` when there is nothing to name: a session.
 */
export interface Credential<Kind extends string = PersonCredentialKind | MachineCredentialKind> {
    kind: Kind
    id: string | null
}

/** The fields every PERSON actor has, whichever credential brought them. */
interface PersonActorFields {
    kind?: 'person'
    userId: string
    /** Role in the ACTIVE org (mirrors AuthUser.role). */
    role: Role
    /** Limited-access seam: restricted members have a reduced feature surface (auth port). */
    restricted: boolean
    /** The org this actor is currently acting in — the anchor for every sameOrg check. */
    activeOrgId: string
}

/**
 * A PERSON acting in one org: built from a session by `abilityActorFromUser`, or, for a person who
 * reached the app with another credential, by `abilityActorFromCredential`, which re-reads the person's
 * standing through the auth port on every call (both in ../authz/authorize.ts). `kind` and `credential`
 * are optional, so a literal written before credentials existed still compiles where it can, and is still
 * judged by the person rules.
 *
 * TWO SHAPES, so the one mistake that matters is a type error. An actor whose `manageAll` may be true
 * must STATE a session credential, because only a stated session wields it ({@link defineAbilitiesFor}
 * enforces that at run time too). Every other actor has `manageAll: false`:
 * - `credential`: how this person reached the app. Absent means NOT STATED, which is never read as a
 *   session: such an actor does not wield `manageAll`, takes no session-only action on a framework
 *   subject, and records no credential in the audit trail. A literal that stands for a session says
 *   `{ kind: 'session', id: null }`, as `abilityActorFromUser` does.
 * - `manageAll`: the staff-org superpower, and it is LIVE. `abilityActorFromUser` sets it when the actor
 *   is ACTING AS the app's designated operator org (`staffOrgSlug` on the ADR-0012 seam). True
 *   short-circuits every per-subject rule below. It never crosses tenants: the rules it skips are already
 *   tenant-bounded, and every product query still runs inside withTenant (ADR-0004).
 */
export type AbilityActor = PersonActorFields &
    (
        | { credential?: Credential<PersonCredentialKind>; manageAll: false }
        | { credential: Credential<'session'>; manageAll: boolean }
    )

/**
 * A MACHINE acting in one org: a caller that is not a person — SSSB's own service keys, or a verifier
 * the app owns (a CI identity, an integration). Built by `abilityActorFromService` or `machineActor`
 * (../authz/authorize.ts), from a credential the route has already VERIFIED. Nothing in the type can
 * tell a verified machine from a literal built out of request input. Under `service/` the authorize
 * scan also requires `withServiceCaller`; anywhere else, the route is the only guard.
 *
 * Deliberately has no `role`, no `restricted` and no `manageAll`: a machine is not a member of anything,
 * so nothing written for people can be satisfied by one. What a machine may do is exactly what
 * {@link frameworkMachineRules} and the app's `appMachineAbilityRules` grant it, and both deny by default.
 */
export interface MachineActor {
    kind: 'machine'
    /** What vouched for it: SSSB's `service-key`, or a credential kind the app registers (a CI token). */
    credential: Credential<MachineCredentialKind>
    /**
     * `<credential kind>:<machine id>` — the machine's identity everywhere one is recorded: the audit
     * trail's `actor_user_id`, an owner column. Qualified by kind so two verifiers' ids cannot collide.
     */
    principalId: string
    /** The org the verified credential is bound to — the anchor for every sameOrg check. */
    activeOrgId: string
}

/** Anyone `authorize()` can judge: a person or a machine. */
export type Actor = AbilityActor | MachineActor

/**
 * The id to RECORD for an actor — `recordAuditEvent`'s `actorUserId`, or an owner column: a person's
 * user id, or a machine's kind-qualified principal id. One function so every call site attributes
 * a machine the same way.
 */
export function principalIdOf(actor: Actor): string {
    return actor.kind === 'machine' ? actor.principalId : actor.userId
}

/** The `sameOrg` helper the framework injects into every rule, its own and the app's. */
type SameOrg = (subject: AbilitySubject) => boolean

/**
 * The contract the app's `appMachineAbilityRules` (src/app-config/abilities.ts) conforms to. It is
 * called for APP subjects only; base subjects are {@link frameworkMachineRules}'s. An app that grants
 * machines nothing registers `() => false`.
 */
export type MachineAbilityRules = (
    actor: MachineActor,
    action: AbilityAction,
    subject: AbilitySubject,
    helpers: { sameOrg: SameOrg },
) => boolean

type FrameworkMachineRule = (
    actor: MachineActor,
    action: AbilityAction,
    subject: AbilitySubject,
    sameOrg: SameOrg,
) => boolean
const denyMachine: FrameworkMachineRule = () => false

/**
 * What a MACHINE may do with each framework base subject. Keyed by BaseSubjectType, so a new base
 * subject cannot be added without deciding this. One grant only:
 * - Job: read|update = an SSSB service-key caller, sameOrg. It is the counterparty the job service API
 *   exists for — it polls its own org's jobs and reports their status. Any other machine gets nothing.
 * - Everything else is denied: memberships, orgs, webhook endpoints and personal-data requests are administrative
 *   acts a person answers for; a team's audit trail is read by its admins, never a machine; User, Notification, NotificationPref and AgreementAcceptance are self-only and a
 *   machine has no self; the system-managed subjects have no per-actor rule for anyone.
 */
const frameworkMachineRules: Record<BaseSubjectType, FrameworkMachineRule> = {
    Job: (actor, action, subject, sameOrg) =>
        actor.credential.kind === 'service-key' && (action === 'read' || action === 'update') && sameOrg(subject),
    Membership: denyMachine,
    Org: denyMachine,
    User: denyMachine,
    JobSchedule: denyMachine,
    WebhookEndpoint: denyMachine,
    WebhookDelivery: denyMachine,
    InboundEmail: denyMachine,
    Notification: denyMachine,
    NotificationPref: denyMachine,
    AgreementAcceptance: denyMachine,
    PersonalDataRequest: denyMachine,
    AuditEvent: denyMachine,
    PersonalToken: denyMachine,
}

export interface Ability {
    can(action: AbilityAction, subject: AbilitySubject): boolean
    cannot(action: AbilityAction, subject: AbilitySubject): boolean
}

/**
 * An active-org id no org has: what the app's rules are shown for a person without standing (`hasStanding`) or with no
 * active org (''). Org ids are database uuids, so no subject's org field can hold it.
 */
const NO_STANDING_ORG = '\u0000no-standing'

/**
 * Whether a subject's org is the org an actor acts in. An empty org id names no org: the auth port's `orgSlug` is ''
 * for a person with no active membership (the real adapter's memberless account), and `canInActiveOrg` anchors both
 * sides to that slug, so `'' === ''` must not read as one org (safeinsights/sssb#332).
 */
function inActiveOrg(subject: AbilitySubject, activeOrgId: string): boolean {
    return typeof subject.orgId === 'string' && subject.orgId !== '' && subject.orgId === activeOrgId
}

/**
 * Compile the rule table for one actor. The framework rules (deny by default):
 * - manageAll → allow everything (held by a member acting AS the app's operator org; see above).
 * - Job:        read = sameOrg;  create              = !restricted && sameOrg.
 * - Membership: read = sameOrg;  create|manage        = canManageOrg && sameOrg, and for create a `grantRole`, when
 *               given, the actor may grant (`mayGrantRole`: admin any role with standing, staff the assignable ones);
 *               update (change a member's role) = canManageOrg && sameOrg && an `ownerId` that is not the actor, a
 *               `memberRole` the actor outranks (`mayManageMemberWithRole`: staff never acts on an admin) and a
 *               `grantRole` the actor may grant; delete (remove a member, revoke an invitation) = the same, without
 *               `grantRole`. Missing any of those fields denies (safeinsights/sssb#123).
 * - Org:        read = sameOrg;  update|manage         = canManageOrg && sameOrg.
 * - User:       update = self only (subject.ownerId === actor.userId); erase = self only, unless the app's policy
 *               says `selfErase: 'none'`; export = self only, when the policy says `selfExport`. Another person is
 *               erased (or exported) by an operator, through manageAll. Erase and export take a session even where
 *               the app's `nonSessionAdministration` widens `User`: the widening admits `update` only.
 * - PersonalDataRequest: pause = an org manager (canManageOrg) && sameOrg, only while the request is `held`, and never
 *               the erasure of themselves (subject.ownerId !== actor.userId; the request service refuses that to
 *               an operator too); cancel = the person it is about (subject.ownerId === actor.userId) who started it
 *               themselves (subject.requestedBy === actor.userId), only while it is `requested` or `held`.
 *               approve, resume, and anything else = manageAll only. The subject's `orgId` is a team the person
 *               belongs to, which the request service's `pauseRequest` checks for a team admin (the rule cannot):
 *               a team admin pauses an erasure of one of their own members, as that team.
 *               download = the person it is about (subject.ownerId === actor.userId) through a stated session, and
 *               NOBODY ELSE, an operator included: it is decided before manageAll, which never reaches it, and no
 *               `nonSessionAdministration` widening does either. A copy of a person's data is theirs alone.
 * - PersonalToken: create|read|delete = self only, through a stated session (safeinsights/sssb#1011: a token neither
 *               lists nor revokes its owner's tokens). Decided before manageAll, which never reaches it, and no
 *               `nonSessionAdministration` widening does either.
 * - AgreementAcceptance: create|read = self only (subject.ownerId === actor.userId) — accept for myself.
 * - Notification / NotificationPref: self only (subject.ownerId === actor.userId).
 * - WebhookEndpoint: read|create|update|delete = canManageOrg && sameOrg (its managers only; read covers the
 *               endpoints' deliveries, and an endpoint's URL may carry a credential).
 * - JobSchedule / WebhookDelivery / InboundEmail: system-managed, no rules (denied).
 * App-registered subjects are delegated to appAbilityRules via `default:`.
 *
 * A MACHINE actor never reaches any of that: it is judged by {@link frameworkMachineRules} for base
 * subjects and the app's `appMachineAbilityRules` for its own, and both deny by default.
 *
 * NARROWING. The app's rules see `actor.credential.kind`, so "this needs a browser session" is a line in
 * `appAbilityRules`. A per-CREDENTIAL ceiling (one token allowed less than its owner) is not built; if
 * one is ever needed it intersects here, `can(...) && withinCeiling(actor.credential, action, subject)`,
 * so every caller of `can` honours it.
 */
export function defineAbilitiesFor(actor: Actor): Ability {
    // Same org iff the subject is org-scoped AND its org is the one the actor is acting in.
    const sameOrg: SameOrg = (subject) => inActiveOrg(subject, actor.activeOrgId)

    if (actor.kind === 'machine') {
        // A machine bound to org '' is bound to no org: the app's machine rules are shown it as active in none, so a rule
        // that compares org ids itself cannot match '' against an empty field (the framework's use `sameOrg`). The copy
        // names each field, as the person's does below: a spread would drop fields defined as getters.
        const machine: MachineActor =
            actor.activeOrgId === ''
                ? {
                      kind: 'machine',
                      credential: actor.credential,
                      principalId: actor.principalId,
                      activeOrgId: NO_STANDING_ORG,
                  }
                : actor
        // Typed against the contract here, at CALL time rather than module load. A seam module that
        // value-imports this file AND exports this rule as a `const` would otherwise meet the binding before
        // it is initialized (an `export function` is hoisted and would not).
        const appMachineRules: MachineAbilityRules = appMachineAbilityRules
        const machineCan = (action: AbilityAction, subject: AbilitySubject): boolean =>
            Object.hasOwn(frameworkMachineRules, subject.type)
                ? frameworkMachineRules[subject.type as BaseSubjectType](machine, action, subject, sameOrg)
                : appMachineRules(machine, action, subject, { sameOrg })
        return { can: machineCan, cannot: (action, subject) => !machineCan(action, subject) }
    }
    // The person is judged as a COPY made by naming each field the rules read, never as `{ ...actor }`:
    // a spread copies own enumerable fields only, so an actor whose fields are getters on a class, or
    // live on a prototype, would arrive with no `restricted` and no `userId`. What is copied is what is
    // validated, and what is validated is all that is judged.
    const fields = personFieldsOf(actor)
    // Anything that is not a well-formed person is denied everything. A machine-shaped object that lost
    // its `kind` (a cast, a value rehydrated from storage) would otherwise be judged as a person with no
    // role, and `!restricted` holds for an undefined flag.
    if (!isWellFormedPerson(fields)) return { can: () => false, cannot: () => true }
    const copy = fields as AbilityActor

    // The staff superpower belongs to a SESSION acting as the operator org. Enforced here rather than
    // trusted to whoever built the actor: a person who came through any other credential (an email, a
    // token), or who states none, never wields it, even acting in the staff org. The app's rules are
    // handed the same effective value. A person without standing (role `none`, ./roles.ts `hasStanding`) never wields
    // it either: a fixed org source places every user of the identity provider in the home org, which may be the staff
    // org.
    const session = copy.credential?.kind === 'session'
    const standing = hasStanding(copy.role)
    // Read at call time, like the app's machine rules (see the machine branch above).
    const widening: NonSessionAdministration = nonSessionAdministration
    const person: AbilityActor =
        copy.manageAll && session && standing
            ? { ...copy, manageAll: true, credential: { kind: 'session', id: copy.credential?.id ?? null } }
            : { ...copy, manageAll: false }
    // sameOrg for the person reads the COPY's org, like every other person rule. A person without standing is in no
    // org for any rule, the framework's or the app's (which are handed this same predicate): being placed in an org is
    // not membership of it. Nor is a person whose active org is '' (no active membership) in one.
    const placed = standing && person.activeOrgId !== ''
    const personSameOrg: SameOrg = (subject) => placed && inActiveOrg(subject, person.activeOrgId)
    // The app's rules see a person without standing, or with no active org, as active in no org at all: its
    // `activeOrgId` is a value no org id equals, so a rule that compares org ids itself rather than calling `sameOrg` (a
    // two-sided subject's requester and responder sides, say) cannot grant it either, '' against an empty field
    // included.
    const ruleActor: AbilityActor = placed ? person : { ...person, activeOrgId: NO_STANDING_ORG }

    function can(action: AbilityAction, subject: AbilitySubject): boolean {
        // A copy of a person's data goes to that person, through a session, and to nobody else: decided BEFORE the
        // staff-org superpower, so an operator who may ask for someone's copy (manageAll) can never download it, and
        // before any widening, so no token or email can either. Standing is not asked: a person without one (a fixed
        // org source's `none`) still owns their copy.
        if (subject.type === 'PersonalDataRequest' && action === 'download') {
            return session && typeof subject.ownerId === 'string' && subject.ownerId === person.userId
        }
        // A personal API token acts as its owner, so it is its owner's alone: minted, listed and revoked only by them,
        // through a session (a token never mints its successor, and never lists or revokes its owner's tokens: a stolen
        // one would read their names and last use, or cut off the others, safeinsights/sssb#1011; no widening reaches
        // it). Decided BEFORE the staff-org superpower, so no operator mints a token that acts as someone else.
        // Standing is not asked: the token is judged by its owner's standing each time it is used.
        if (subject.type === 'PersonalToken') {
            if (typeof subject.ownerId !== 'string' || subject.ownerId === '' || subject.ownerId !== person.userId) {
                return false
            }
            return session && (action === 'create' || action === 'read' || action === 'delete')
        }
        // The staff-org superpower. manageAll precedes
        // the restricted checks: a restricted staff-org member would gain full authoring. Staff-org
        // membership is assumed non-restricted (nothing enforces it); if a restricted operator ever
        // becomes a real configuration, gate authoring verbs here first.
        if (person.manageAll) return true

        // Administration, and accepting terms, take a stated session, unless the app widened this subject
        // to this credential.
        // A refusal here is final; a pass falls through to the subject's own rule below.
        if (action !== 'read' && (ADMINISTRATIVE_SUBJECTS as readonly string[]).includes(subject.type) && !session) {
            const widenedTo: readonly string[] = widening[subject.type as AdministrativeSubjectType] ?? []
            const kind = person.credential?.kind
            // `inbound-email` is refused even if a cast put it in the list (WidenableCredentialKind).
            if (kind === undefined || kind === 'inbound-email' || !widenedTo.includes(kind)) return false
            // Erasing a person cannot be undone, and a copy is all of their data: no widening reaches either.
            if (subject.type === 'User' && (action === 'erase' || action === 'export')) return false
        }

        switch (subject.type) {
            case 'Job':
                if (action === 'read') return personSameOrg(subject)
                if (action === 'create') return !person.restricted && personSameOrg(subject)
                return false
            case 'Membership': {
                if (action === 'read') return personSameOrg(subject)
                const manager = canManageOrg(person.role) && personSameOrg(subject)
                if (action === 'manage') return manager
                // An invitation: a role the actor may grant, when the caller names it (SSSB's handler always does).
                if (action === 'create') {
                    return manager && (subject.grantRole == null || grantable(person.role, subject.grantRole))
                }
                if (action !== 'update' && action !== 'delete') return false
                // Someone else's membership (or an invitation, whose id is never a user's), of a rank the actor may act on.
                const target =
                    manager &&
                    typeof subject.ownerId === 'string' &&
                    subject.ownerId !== '' &&
                    subject.ownerId !== person.userId &&
                    typeof subject.memberRole === 'string' &&
                    isRole(subject.memberRole) &&
                    mayManageMemberWithRole(person.role, subject.memberRole)
                if (action === 'delete') return target
                return target && subject.grantRole != null && grantable(person.role, subject.grantRole)
            }
            case 'Org':
                if (action === 'read') return personSameOrg(subject)
                if (action === 'update' || action === 'manage')
                    return canManageOrg(person.role) && personSameOrg(subject)
                return false
            case 'User': {
                if (subject.ownerId !== person.userId) return false
                if (action === 'update') return true
                // The app's policy, read at call time (see the machine branch above).
                const policy: PersonalDataPolicy = personalData.policy
                if (action === 'erase') return policy.selfErase !== 'none'
                if (action === 'export') return policy.selfExport
                return false
            }
            case 'PersonalDataRequest':
                // A team admin may pause an erasure while it is held, to take over the person's work first, but never
                // their own; nothing more. The person may cancel their own while it is requested or held, if they
                // started it: an erasure an operator started is the operators' to cancel. Approving and resuming are the
                // operators'.
                if (action === 'pause') {
                    return (
                        canManageOrg(person.role) &&
                        personSameOrg(subject) &&
                        subject.requestState === 'held' &&
                        subject.ownerId !== person.userId
                    )
                }
                if (action === 'cancel') {
                    return (
                        subject.ownerId === person.userId &&
                        subject.requestedBy === person.userId &&
                        (subject.requestState === 'requested' || subject.requestState === 'held')
                    )
                }
                return false
            case 'Notification':
                // Self-only (like User): read/mark-read only your OWN notifications. The route ALSO
                // filters by recipient_user_id (the rls-independent recipient guard) — belt and braces.
                if (action === 'read' || action === 'update') return subject.ownerId === person.userId
                return false
            case 'NotificationPref':
                // Self-only: a user manages ONLY their own preferences. read/update/create/manage all
                // require ownership; the route always uses the session's user id, never a client one.
                if (action === 'read' || action === 'update' || action === 'create' || action === 'manage') {
                    return subject.ownerId === person.userId
                }
                return false
            case 'AgreementAcceptance':
                // Self-only (like User/Notification): a user may record/read only THEIR OWN acceptance.
                // The route always uses the session's user id as ownerId, never a client-supplied one.
                if (action === 'create' || action === 'read') return subject.ownerId === person.userId
                return false
            case 'AuditEvent':
                // A team's audit trail, read as a list (safeinsights/sssb#473): its admins and staff, as for managing
                // the org, never every member, since it records what the team's admins did. Nothing else is done to it.
                if (action === 'read') return canManageOrg(person.role) && personSameOrg(subject)
                return false
            case 'WebhookEndpoint':
                // Registering/managing an egress endpoint is an administrative act, gated like Org. Reading the team's
                // endpoints and their deliveries is its managers' too (safeinsights/sssb#1115): an endpoint's URL may
                // carry its receiver's credential in its query, so it is not every member's to read.
                if (action === 'read' || action === 'create' || action === 'update' || action === 'delete') {
                    return canManageOrg(person.role) && personSameOrg(subject)
                }
                return false
            case 'JobSchedule':
            case 'WebhookDelivery':
            case 'InboundEmail':
                // System-managed subjects: no per-actor rule, denied (they exist only to be named in
                // the audit trail). See the BaseSubjectType note above.
                return false
            default:
                // App subjects register through the seam (src/app-config/abilities.ts). Deny by default:
                // appAbilityRules returns false for anything it does not explicitly allow.
                return appAbilityRules(ruleActor, action, subject, { sameOrg: personSameOrg })
        }
    }

    return {
        can,
        cannot: (action, subject) => !can(action, subject),
    }
}

/** Whether `role` is a role at all, and one a member holding `actorRole` may grant. */
function grantable(actorRole: Role, role: unknown): boolean {
    return typeof role === 'string' && isRole(role) && mayGrantRole(actorRole, role)
}

/** The loose record {@link personFieldsOf} copies into, before it is validated. */
interface PersonFieldsCopy {
    kind: unknown
    credential: unknown
    userId: unknown
    role: unknown
    restricted: unknown
    activeOrgId: unknown
    manageAll: unknown
}

/**
 * Copy, by NAME, every field the person rules read, reading through getters and prototypes exactly
 * once. The credential is copied too, so a getter cannot answer `session` to the check and something
 * else to the rule.
 */
function personFieldsOf(actor: AbilityActor): PersonFieldsCopy {
    const loose = actor as unknown as Record<string, unknown>
    const credential = loose['credential'] as { kind?: unknown; id?: unknown } | undefined | null
    return {
        kind: loose['kind'],
        credential: credential == null ? undefined : { kind: credential.kind, id: credential.id },
        userId: loose['userId'],
        role: loose['role'],
        restricted: loose['restricted'],
        activeOrgId: loose['activeOrgId'],
        manageAll: loose['manageAll'],
    }
}

/**
 * The shape the person rules can judge: `kind` is 'person' or absent, `role` is a real role,
 * `restricted` and `manageAll` are booleans, and a credential, if any, has a string kind. The type
 * promises this; the check is for values that arrive around it.
 */
function isWellFormedPerson(loose: PersonFieldsCopy): boolean {
    const credential = loose.credential as { kind?: unknown; id?: unknown } | undefined
    return (
        (loose.kind === undefined || loose.kind === 'person') &&
        typeof loose.role === 'string' &&
        isRole(loose.role) &&
        typeof loose.restricted === 'boolean' &&
        typeof loose.userId === 'string' &&
        typeof loose.activeOrgId === 'string' &&
        typeof loose.manageAll === 'boolean' &&
        (credential === undefined ||
            (typeof credential.kind === 'string' && (credential.id === null || typeof credential.id === 'string')))
    )
}
