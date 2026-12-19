import { isRole, ROLES, type Role } from '../core/roles'
/**
 * How the auth adapters place a signed-in person: the deployment's two choices, read here from the environment, which
 * `SssbApp` sets from the app's `params.auth` (an app's own infra sets it itself). Both adapters read them, the fake as
 * well as Clerk, so a simulated world runs the same placement as the deployment when its environment says so. Each
 * answers its own question, and one pairing is refused (below).
 *
 * **Where the tenant comes from, `AUTH_TENANCY`:**
 * - `multi` (the default, what every deployment did before the switch existed): the tenant is the user's own claim, in
 *   their identity provider's public metadata under `AUTH_TENANT_METADATA_KEY` (default `tenantSlug`).
 * - `single`: `AUTH_TENANT_SLUG` fixes it. No tenant metadata is needed. A user whose metadata names a DIFFERENT tenant
 *   under the key, or holds there something that is not a slug, is refused, so a multi-tenant instance switched to this
 *   mode by mistake cannot pour every tenant's users into one. Nothing else changes: the person's organizations, roles,
 *   invitations and notifications are whatever the org source says.
 *
 * **Where organizations and roles come from, `AUTH_ORG_SOURCE`:**
 * - `provider` (the default, ADR-0003): the identity provider's organizations, and the role on each membership.
 * - `fixed`: for an app that uses the identity provider without its organizations. Every person it signs in is placed
 *   in one org, `AUTH_HOME_ORG_SLUG`, with one role, `AUTH_DEFAULT_ROLE`: `none` (the default), which grants nothing a
 *   membership would (../core/roles.ts `hasStanding`), or `restricted`, which reads what a restricted member reads and
 *   writes nothing org-scoped through SSSB's rules. No role that writes is offered: on an identity-provider instance
 *   shared with another product, everyone that product signs in gets it. The app's own rules grant the rest.
 *
 * **What an erasure does to the provider's account, `AUTH_ACCOUNT_ERASURE`** (ADR-0016):
 * - `keep` (the default): the account stays. The provider's half of an erasure removes it from this tenant's teams,
 *   revokes its pending invitations to them (`removeFromOrgs`, `revokeInvites`) and clears the remembered team SSSB wrote
 *   to it when that is one of the tenant's. Safe on an instance shared with another product, where deleting the account
 *   would remove the person from that product too.
 * - `delete`: the erasure also deletes the account, as its last step, unless the account also belongs to an org outside
 *   the tenant's, or, under a fixed org source, its tenant claim does not name the tenant (`deleteAccount` then keeps
 *   it; ./configured-auth.ts). For an app that owns its instance.
 *
 * **Whether a session must have passed a second factor, `AUTH_SECOND_FACTOR`** (safeinsights/sssb#421):
 * - `off` (the default): no session needs one. A person may still set one up, and sign-in then asks for it.
 * - `all`: every signed-in session must have passed a second factor; until it has, the person is nobody to the app but
 *   their own security page (./configured-auth.ts).
 * - `some`: a person's sessions must have passed one when ANY of its scopes matches ANY of their teams:
 *   `AUTH_SECOND_FACTOR_ORGS` (comma-separated org slugs), `AUTH_SECOND_FACTOR_ROLES` (comma-separated roles, the
 *   person's role in a team) and `AUTH_SECOND_FACTOR_PEOPLE=app` (the people the app's own rule names,
 *   `secondFactorRequiredFor` on its abilities seam). At least one is set. Standing in the operator org, whose
 *   manage-all reaches every team, always requires one under `some`. Under a fixed org source everyone shares one
 *   org and one role, so only `AUTH_SECOND_FACTOR_PEOPLE` means anything there, and the other two are refused.
 *
 * **What fills the people directory, `AUTH_PEOPLE_DIRECTORY`** (safeinsights/sssb#474, ./people-directory.ts):
 * - `sign-in` (the default): a person is recorded from their own session, in the team it acts in, as they use the app:
 *   under the provider's organizations a person with standing in a bound team, under a fixed org source only a person
 *   the app's `peopleDirectoryRecords` rule admits (nobody without one). Never from a listing of the provider's users.
 * - `off`: nothing is recorded, and the directory names nobody. For an app that names people from a table of its own.
 *
 * One pairing is refused: a fixed org source needs a single tenancy. It reads nothing from the provider about orgs or
 * roles, so with a multi tenancy the tenant claim in the provider's metadata would be the only thing deciding whose
 * data a person reaches, and a credential (`getMember`) could not be checked against the tenant its org belongs to.
 * On an instance shared with another product, that product's operator writes that metadata.
 *
 * Each is an explicit switch, never inferred from which settings happen to be set, so a deployment that
 * half-configures one fails at boot instead of quietly changing who sees what.
 */

export const AUTH_TENANCY_CHOICES = ['multi', 'single'] as const
export const AUTH_ORG_SOURCE_CHOICES = ['provider', 'fixed'] as const
/** What an erasure does to the identity provider's account; the first is the default. */
export const AUTH_ACCOUNT_ERASURE_CHOICES = ['keep', 'delete'] as const
/** The roles a fixed org source may give everyone, lowest first: neither writes anything org-scoped in SSSB's rules. */
export const FIXED_ORG_ROLES = ['none', 'restricted'] as const
export type FixedOrgRole = (typeof FIXED_ORG_ROLES)[number]
/** Whether a session must have passed a second factor; the first is the default. */
export const AUTH_SECOND_FACTOR_CHOICES = ['off', 'all', 'some'] as const
/** What fills the people directory (safeinsights/sssb#474); the first is the default. */
export const AUTH_PEOPLE_DIRECTORY_CHOICES = ['sign-in', 'off'] as const

export type AuthTenancy = { kind: 'multi' } | { kind: 'single'; tenantSlug: string }
export type AuthOrgSource = { kind: 'provider' } | { kind: 'fixed'; homeOrgSlug: string; role: FixedOrgRole }
export type AuthAccountErasure = (typeof AUTH_ACCOUNT_ERASURE_CHOICES)[number]
export type AuthPeopleDirectory = (typeof AUTH_PEOPLE_DIRECTORY_CHOICES)[number]
/**
 * Which sessions must have passed a second factor: none, all, or those a scope of `some` matches (any of them). `orgs`
 * and `roles` are read against every team of the person's; `people` asks the app's own rule about each.
 */
export type AuthSecondFactor =
    | { kind: 'off' }
    | { kind: 'all' }
    | { kind: 'some'; orgs: readonly string[]; roles: readonly Role[]; people: boolean }

export interface AuthSettings {
    tenancy: AuthTenancy
    orgSource: AuthOrgSource
    /** The public-metadata key holding a user's tenant claim: read in multi tenancy, checked in single. */
    tenantMetadataKey: string
    /** Whether an erasure deletes the provider's account (`delete`) or leaves it (`keep`, the default). */
    accountErasure: AuthAccountErasure
    /** Which sessions must have passed a second factor (`off`, the default, for none). */
    secondFactor: AuthSecondFactor
    /**
     * What fills the people directory: `sign-in` (the default), each person from their own session, or `off`. Optional,
     * so settings a caller builds itself (a test) still type-check; absent reads as `sign-in`.
     */
    peopleDirectory?: AuthPeopleDirectory
}

const DEFAULT_TENANT_METADATA_KEY = 'tenantSlug'
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const METADATA_KEY = /^(?!(?:__proto__|constructor|prototype)$)[A-Za-z_][A-Za-z0-9_]*$/

type Env = Readonly<Record<string, string | undefined>>

/** Every setting either choice reads, each mapped to its cutover row. */
const SINGLE_TENANCY_ENV: Readonly<Record<string, string>> = { AUTH_TENANT_SLUG: 'auth-tenancy' }
const FIXED_ORG_ENV: Readonly<Record<string, string>> = { AUTH_HOME_ORG_SLUG: 'auth-tenancy' }
/** Optional in a fixed org source (it defaults to `none`), so required nowhere, and refused elsewhere. */
const FIXED_ORG_OPTIONAL = ['AUTH_DEFAULT_ROLE']
/** The scopes of a second factor's `some`, each optional (one at least), and refused under `off` and `all`. */
const SECOND_FACTOR_SCOPES = ['AUTH_SECOND_FACTOR_ORGS', 'AUTH_SECOND_FACTOR_ROLES', 'AUTH_SECOND_FACTOR_PEOPLE']

/** A comma-separated list's entries, trimmed, empty ones dropped. */
function listOf(env: Env, name: string): string[] {
    return (env[name] ?? '')
        .split(',')
        .map((entry) => entry.trim())
        .filter((entry) => entry !== '')
}

function secondFactorSettings(env: Env, orgSource: AuthOrgSource): AuthSecondFactor {
    const kind = choice(env, 'AUTH_SECOND_FACTOR', AUTH_SECOND_FACTOR_CHOICES)
    if (kind !== 'some') {
        strays(env, SECOND_FACTOR_SCOPES, `AUTH_SECOND_FACTOR is ${kind}`, 'AUTH_SECOND_FACTOR=some')
        return { kind }
    }
    const orgs = listOf(env, 'AUTH_SECOND_FACTOR_ORGS')
    const badOrg = orgs.find((org) => !SLUG.test(org))
    if (badOrg !== undefined) throw new Error(`AUTH_SECOND_FACTOR_ORGS must list org slugs (got "${badOrg}")`)
    const roles = listOf(env, 'AUTH_SECOND_FACTOR_ROLES')
    const badRole = roles.find((role) => !isRole(role))
    if (badRole !== undefined) {
        throw new Error(`AUTH_SECOND_FACTOR_ROLES must list roles of ${ROLES.join(', ')} (got "${badRole}")`)
    }
    const people = env['AUTH_SECOND_FACTOR_PEOPLE'] ?? ''
    if (people !== '' && people !== 'app') {
        throw new Error(`AUTH_SECOND_FACTOR_PEOPLE must be app, the app's own rule (got "${people}")`)
    }
    if (orgs.length === 0 && roles.length === 0 && people === '') {
        throw new Error(
            'AUTH_SECOND_FACTOR=some needs a scope: AUTH_SECOND_FACTOR_ORGS, AUTH_SECOND_FACTOR_ROLES or ' +
                'AUTH_SECOND_FACTOR_PEOPLE=app',
        )
    }
    if (orgSource.kind === 'fixed' && (orgs.length > 0 || roles.length > 0)) {
        throw new Error(
            'AUTH_SECOND_FACTOR_ORGS and AUTH_SECOND_FACTOR_ROLES mean nothing under AUTH_ORG_SOURCE=fixed, where ' +
                "everyone has one org and one role: use AUTH_SECOND_FACTOR=all, or the app's rule " +
                '(AUTH_SECOND_FACTOR_PEOPLE=app)',
        )
    }
    return { kind: 'some', orgs: [...new Set(orgs)], roles: [...new Set(roles)] as Role[], people: people === 'app' }
}

function choice<T extends string>(env: Env, name: string, choices: readonly T[]): T {
    const value = env[name] || choices[0]
    if (!(choices as readonly string[]).includes(value as string)) {
        throw new Error(`${name} must be one of ${choices.join(', ')} (got "${value}")`)
    }
    return value as T
}

function strays(env: Env, names: readonly string[], setting: string, needs: string): void {
    const set = names.filter((name) => env[name])
    if (set.length > 0) {
        throw new Error(
            `${set.join(' and ')} ${set.length > 1 ? 'are' : 'is'} set but ${setting}: set ${needs} to use ` +
                `${set.length > 1 ? 'them' : 'it'}, or remove ${set.length > 1 ? 'them' : 'it'}`,
        )
    }
}

function slug(env: Env, name: string, needer: string): string {
    const value = env[name] ?? ''
    if (!SLUG.test(value)) throw new Error(`${needer} needs ${name}, a slug (got "${value}")`)
    return value
}

/**
 * The deployment's auth settings, from `env` (the process's own by default). Throws on an unknown choice, a malformed
 * slug, key or role, or a setting its choice does not use; a missing setting a choice needs is the boot check's to
 * report (`assertRealEnv`), and throws here only when the settings are read without it.
 */
export function authSettings(env: Env = process.env): AuthSettings {
    const tenancyKind = choice(env, 'AUTH_TENANCY', AUTH_TENANCY_CHOICES)
    const orgSourceKind = choice(env, 'AUTH_ORG_SOURCE', AUTH_ORG_SOURCE_CHOICES)
    const accountErasure = choice(env, 'AUTH_ACCOUNT_ERASURE', AUTH_ACCOUNT_ERASURE_CHOICES)
    const peopleDirectory = choice(env, 'AUTH_PEOPLE_DIRECTORY', AUTH_PEOPLE_DIRECTORY_CHOICES)
    const tenantMetadataKey = env['AUTH_TENANT_METADATA_KEY'] || DEFAULT_TENANT_METADATA_KEY
    if (!METADATA_KEY.test(tenantMetadataKey)) {
        throw new Error(`AUTH_TENANT_METADATA_KEY must be a plain identifier (got "${tenantMetadataKey}")`)
    }
    // An invitation carries the tenant to the membership beside the role (./real/auth.ts `createInvite`), under this key.
    if (tenantMetadataKey === 'role') {
        throw new Error(
            'AUTH_TENANT_METADATA_KEY must not be "role", which an invitation and a membership hold beside it',
        )
    }

    let tenancy: AuthTenancy
    if (tenancyKind === 'multi') {
        strays(env, Object.keys(SINGLE_TENANCY_ENV), 'AUTH_TENANCY is multi', 'AUTH_TENANCY=single')
        tenancy = { kind: 'multi' }
    } else {
        tenancy = { kind: 'single', tenantSlug: slug(env, 'AUTH_TENANT_SLUG', 'AUTH_TENANCY=single') }
    }

    let orgSource: AuthOrgSource
    if (orgSourceKind === 'provider') {
        strays(
            env,
            [...Object.keys(FIXED_ORG_ENV), ...FIXED_ORG_OPTIONAL],
            'AUTH_ORG_SOURCE is provider',
            'AUTH_ORG_SOURCE=fixed',
        )
        orgSource = { kind: 'provider' }
    } else {
        const homeOrgSlug = slug(env, 'AUTH_HOME_ORG_SLUG', 'AUTH_ORG_SOURCE=fixed')
        const role = env['AUTH_DEFAULT_ROLE'] || FIXED_ORG_ROLES[0]
        if (!(FIXED_ORG_ROLES as readonly string[]).includes(role)) {
            throw new Error(
                `AUTH_DEFAULT_ROLE must be one of ${FIXED_ORG_ROLES.join(', ')} (got "${role}"): everyone the ` +
                    'identity provider signs in gets it, so no role that writes is offered',
            )
        }
        orgSource = { kind: 'fixed', homeOrgSlug, role: role as FixedOrgRole }
        if (tenancy.kind === 'multi') {
            throw new Error(
                'AUTH_ORG_SOURCE=fixed needs AUTH_TENANCY=single: with a multi tenancy the tenant claim in the identity ' +
                    "provider's metadata would be all that places a person",
            )
        }
    }
    return {
        tenancy,
        orgSource,
        tenantMetadataKey,
        accountErasure,
        secondFactor: secondFactorSettings(env, orgSource),
        peopleDirectory,
    }
}

/**
 * The settings the deployment's choices require, each mapped to its cutover row: a single tenancy's tenant slug, a
 * fixed org source's home org slug, or none.
 */
export function authRequiredEnv(env: Env = process.env): Record<string, string> {
    return {
        ...((env['AUTH_TENANCY'] || 'multi') === 'single' ? SINGLE_TENANCY_ENV : {}),
        ...((env['AUTH_ORG_SOURCE'] || 'provider') === 'fixed' ? FIXED_ORG_ENV : {}),
    }
}

/**
 * Why a fixed org source cannot run with this app's staff org, or null. The staff org's members wield manage-all
 * (../core/abilities.ts), and every role a fixed org source offers but `none` has standing, so placing everyone the
 * identity provider signs in in the staff org with one would hand them all manage-all. Checked where the auth port is
 * built, with the seam's `staffOrgSlug`, since only the app knows it (`SssbApp` cannot, at synth).
 */
export function fixedOrgProblem(orgSource: AuthOrgSource, staffOrgSlug: string): string | null {
    if (orgSource.kind !== 'fixed' || orgSource.role === 'none' || orgSource.homeOrgSlug !== staffOrgSlug) return null
    return (
        `AUTH_HOME_ORG_SLUG is the staff org ("${staffOrgSlug}") and AUTH_DEFAULT_ROLE is "${orgSource.role}": ` +
        'everyone the identity provider signs in would wield manage-all. Use another home org, or the role none'
    )
}
