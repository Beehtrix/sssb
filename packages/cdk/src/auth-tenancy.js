// @ts-check

/**
 * The app's auth settings, as its `params.auth` declares them, and the settings they set in the server's environment
 * (@sssb/kit's `adapters/auth-tenancy.ts`, which the framework reads at boot; this package's test checks the choices
 * agree, through the framework each app resolves). Left out, it sets nothing, and the framework takes its defaults:
 * multi tenancy with the `tenantSlug` metadata key, and the identity provider's organizations.
 *
 * Two choices, one pairing refused:
 * - `tenancy`, where the tenant comes from: `'multi'` (the default), each user's claim in their identity provider's
 *   metadata, under `tenantMetadataKey` when given; or `'single'`, the deployment's `tenantSlug`. A single tenancy
 *   changes nothing else.
 * - `orgSource`, where organizations and roles come from: `'provider'` (the default), the identity provider's
 *   organizations and per-membership roles; or `'fixed'`, for an app that uses the provider without its organizations:
 *   every user it signs in is placed in `homeOrgSlug` with `defaultRole` (`'none'` when left out, or `'restricted'`).
 *   On a provider instance shared with another product, that product's users all sign in.
 *
 * And one setting of its own:
 * - `accountErasure`, what an erasure does to the identity provider's account (ADR-0016): `'keep'` (the default) leaves
 *   it, and removes only this app's footprint (its teams, invitations and remembered team); `'delete'` deletes it
 *   (unless it also belongs to an org outside the tenant's), for an app that owns its provider instance. Never
 *   `'delete'` on an instance shared with another product: the person would lose their account there too.
 * - `peopleDirectory`, what fills the people directory (safeinsights/sssb#474): `'sign-in'` (the default) records each
 *   person from their own session as they use the app (under `orgSource: 'fixed'`, only those the app's
 *   `peopleDirectoryRecords` rule admits); `'off'` records nothing, for an app that names people from its own table.
 *
 * - `personalTokens`, the cap on a person's live personal API tokens in one team (safeinsights/sssb#1075):
 *   `{ maxLivePerPerson?, onCap? }`, a whole number from 1 to the framework's own cap of 25 and `'refuse'` (the
 *   default) or `'revoke-least-recently-used'`. It sets nothing in the environment: the server reads it from the app's
 *   identity seam (`personalTokens`), which the app's conformance suite holds equal to this; it is checked here so a
 *   deployment never ships one the framework would refuse at its first mint.
 *
 * And whether a session must have passed a second factor (safeinsights/sssb#421):
 * - `secondFactor`: `'off'` (the default), `'all'`, or `{ some: { orgs?, roles?, people? } }`, which requires it when
 *   any scope matches any of the person's teams: `orgs`, org slugs; `roles`, the person's role in a team;
 *   `people: true`, the people the app's own rule names (`secondFactorRequiredFor` on its abilities seam). At least
 *   one scope; under `orgSource: 'fixed'` only `people`, since everyone there shares one org and one role.
 *
 * Validated here, at synth, so a deployment never ships a setting the framework would refuse at boot: an unknown key or
 * choice, a slug that is not one, a choice without its slug, a slug or role its choice does not use, or a default role
 * outside the safe set. One check is the framework's alone, at boot: a fixed home org that is the app's staff org with
 * a role other than `'none'`, since only the app's seam names its staff org.
 */
export const AUTH_TENANCY_CHOICES = ['multi', 'single']
export const AUTH_ORG_SOURCE_CHOICES = ['provider', 'fixed']
export const FIXED_ORG_ROLES = ['none', 'restricted']
export const AUTH_ACCOUNT_ERASURE_CHOICES = ['keep', 'delete']
export const AUTH_PEOPLE_DIRECTORY_CHOICES = ['sign-in', 'off']
export const AUTH_SECOND_FACTOR_CHOICES = ['off', 'all', 'some']
/** What a mint at the token cap does (@sssb/kit's `core/personal-token-cap.ts`; this package's test checks they agree). */
export const PERSONAL_TOKEN_CAP_POLICIES = ['refuse', 'revoke-least-recently-used']
/** The framework's own cap on a person's live tokens in a team, which `maxLivePerPerson` can only lower. */
export const PERSONAL_TOKENS_MAX_LIVE = 25
/** The framework's roles (@sssb/kit's `core/roles.ts` `ROLES`; this package's test checks they agree). */
export const ROLES = ['admin', 'staff', 'member', 'guest', 'restricted', 'none']

const KEYS = [
    'tenancy',
    'tenantSlug',
    'tenantMetadataKey',
    'orgSource',
    'homeOrgSlug',
    'defaultRole',
    'accountErasure',
    'secondFactor',
    'peopleDirectory',
    'personalTokens',
]
const SOME_KEYS = ['orgs', 'roles', 'people']
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const METADATA_KEY = /^(?!(?:__proto__|constructor|prototype)$)[A-Za-z_][A-Za-z0-9_]*$/

/**
 * @param {Record<string, unknown>} given
 * @param {string} name
 * @param {string[]} choices
 * @returns {string}
 */
function choiceOf(given, name, choices) {
    const value = given[name] ?? choices[0]
    if (typeof value !== 'string' || !choices.includes(value)) {
        throw new Error(`SssbApp: params.auth.${name} must be ${choices.join(' or ')} (got ${JSON.stringify(value)})`)
    }
    return value
}

/**
 * @param {Record<string, unknown>} given
 * @param {string[]} names
 * @param {string} setting
 * @param {string} needed
 * @param {string} chosen
 */
function refuseStrays(given, names, setting, needed, chosen) {
    const stray = names.filter((name) => given[name] !== undefined)
    if (stray.length > 0) {
        throw new Error(
            `SssbApp: params.auth.${stray.join(' and ')} need ${setting} '${needed}' (${setting} is '${chosen}')`,
        )
    }
}

/**
 * @param {Record<string, unknown>} given
 * @param {string} name
 * @param {string} needer
 * @returns {string}
 */
function slugOf(given, name, needer) {
    const value = given[name]
    if (typeof value !== 'string' || !SLUG.test(value)) {
        throw new Error(`SssbApp: ${needer} needs params.auth.${name}, a slug (got ${JSON.stringify(value)})`)
    }
    return value
}

/**
 * The settings `params.auth.secondFactor` sets, or a thrown error naming what is wrong.
 * @param {unknown} given
 * @param {string} orgSource
 * @returns {Record<string, string>}
 */
function secondFactorEnvironment(given, orgSource) {
    if (given === undefined) return {}
    if (typeof given === 'string') {
        if (given !== 'off' && given !== 'all') {
            throw new Error(
                `SssbApp: params.auth.secondFactor must be 'off', 'all' or { some: { ... } } (got ${JSON.stringify(given)})`,
            )
        }
        return { AUTH_SECOND_FACTOR: given }
    }
    const some =
        typeof given === 'object' && given !== null && !Array.isArray(given) && Object.keys(given).join() === 'some'
            ? /** @type {Record<string, unknown>} */ (given)['some']
            : undefined
    if (typeof some !== 'object' || some === null || Array.isArray(some)) {
        throw new Error(
            `SssbApp: params.auth.secondFactor must be 'off', 'all' or { some: { ... } } (got ${JSON.stringify(given)})`,
        )
    }
    const scope = /** @type {Record<string, unknown>} */ (some)
    const unknown = Object.keys(scope).filter((key) => !SOME_KEYS.includes(key))
    if (unknown.length > 0) {
        throw new Error(
            `SssbApp: params.auth.secondFactor.some has no ${unknown.join(', ')} (it takes ${SOME_KEYS.join(', ')})`,
        )
    }
    /** @type {Record<string, string>} */
    const env = { AUTH_SECOND_FACTOR: 'some' }
    /**
     * @param {string} name
     * @param {(value: unknown) => boolean} valid
     * @param {string} what
     */
    const listOf = (name, valid, what) => {
        const value = scope[name]
        if (value === undefined) return []
        if (!Array.isArray(value) || value.length === 0 || !value.every(valid)) {
            throw new Error(
                `SssbApp: params.auth.secondFactor.some.${name} must be a list of ${what} (got ${JSON.stringify(value)})`,
            )
        }
        return /** @type {string[]} */ (value)
    }
    const orgs = listOf('orgs', (org) => typeof org === 'string' && SLUG.test(org), 'org slugs')
    const roles = listOf(
        'roles',
        (role) => typeof role === 'string' && ROLES.includes(role),
        `roles (${ROLES.join(', ')})`,
    )
    const people = scope['people']
    if (people !== undefined && people !== true) {
        throw new Error(
            `SssbApp: params.auth.secondFactor.some.people must be true, the app's own rule (got ${JSON.stringify(people)})`,
        )
    }
    if (orgs.length === 0 && roles.length === 0 && people !== true) {
        throw new Error('SssbApp: params.auth.secondFactor.some needs a scope: orgs, roles or people')
    }
    if (orgSource === 'fixed' && (orgs.length > 0 || roles.length > 0)) {
        throw new Error(
            "SssbApp: params.auth.secondFactor.some.orgs and .roles mean nothing under orgSource 'fixed', where everyone " +
                "has one org and one role: use 'all', or the app's rule (people: true)",
        )
    }
    if (orgs.length > 0) env['AUTH_SECOND_FACTOR_ORGS'] = orgs.join(',')
    if (roles.length > 0) env['AUTH_SECOND_FACTOR_ROLES'] = roles.join(',')
    if (people === true) env['AUTH_SECOND_FACTOR_PEOPLE'] = 'app'
    return env
}

/**
 * Checks an app's `params.auth.personalTokens`, which sets nothing in the environment, or throws naming what is wrong.
 * @param {unknown} value
 */
function personalTokenCap(value) {
    if (value === undefined) return
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new Error(`SssbApp: params.auth.personalTokens must be an object (got ${JSON.stringify(value)})`)
    }
    const given = /** @type {Record<string, unknown>} */ (value)
    const unknown = Object.keys(given).filter((key) => key !== 'maxLivePerPerson' && key !== 'onCap')
    if (unknown.length > 0) {
        throw new Error(
            `SssbApp: params.auth.personalTokens has no ${unknown.join(', ')} (it takes maxLivePerPerson, onCap)`,
        )
    }
    const max = given['maxLivePerPerson']
    if (
        max !== undefined &&
        (typeof max !== 'number' || !Number.isInteger(max) || max < 1 || max > PERSONAL_TOKENS_MAX_LIVE)
    ) {
        throw new Error(
            `SssbApp: params.auth.personalTokens.maxLivePerPerson must be a whole number from 1 to ` +
                `${PERSONAL_TOKENS_MAX_LIVE}, the framework's own cap (got ${JSON.stringify(max)})`,
        )
    }
    const onCap = given['onCap']
    if (onCap !== undefined && (typeof onCap !== 'string' || !PERSONAL_TOKEN_CAP_POLICIES.includes(onCap))) {
        throw new Error(
            `SssbApp: params.auth.personalTokens.onCap must be ${PERSONAL_TOKEN_CAP_POLICIES.join(' or ')} ` +
                `(got ${JSON.stringify(onCap)})`,
        )
    }
}

/**
 * The server's settings for an app's `params.auth`, or a thrown error naming what is wrong.
 * @param {unknown} auth
 * @returns {Record<string, string>}
 */
export function authEnvironment(auth) {
    if (auth === undefined) return {}
    if (typeof auth !== 'object' || auth === null || Array.isArray(auth)) {
        throw new Error(`SssbApp: params.auth must be an object (got ${JSON.stringify(auth)})`)
    }
    const given = /** @type {Record<string, unknown>} */ (auth)
    const unknown = Object.keys(given).filter((key) => !KEYS.includes(key))
    if (unknown.length > 0) {
        throw new Error(`SssbApp: params.auth has no ${unknown.join(', ')} (it takes ${KEYS.join(', ')})`)
    }
    const tenancy = choiceOf(given, 'tenancy', AUTH_TENANCY_CHOICES)
    const orgSource = choiceOf(given, 'orgSource', AUTH_ORG_SOURCE_CHOICES)
    /** @type {Record<string, string>} */
    const env = { AUTH_TENANCY: tenancy, AUTH_ORG_SOURCE: orgSource }

    const key = given['tenantMetadataKey']
    if (key !== undefined) {
        if (typeof key !== 'string' || !METADATA_KEY.test(key)) {
            throw new Error(
                `SssbApp: params.auth.tenantMetadataKey must be a plain identifier (got ${JSON.stringify(key)})`,
            )
        }
        env['AUTH_TENANT_METADATA_KEY'] = key
    }

    // Set only when given, as the metadata key is: left out, the framework keeps the account.
    if (given['accountErasure'] !== undefined) {
        env['AUTH_ACCOUNT_ERASURE'] = choiceOf(given, 'accountErasure', AUTH_ACCOUNT_ERASURE_CHOICES)
    }
    // Set only when given: left out, the framework records people at sign-in.
    if (given['peopleDirectory'] !== undefined) {
        env['AUTH_PEOPLE_DIRECTORY'] = choiceOf(given, 'peopleDirectory', AUTH_PEOPLE_DIRECTORY_CHOICES)
    }

    personalTokenCap(given['personalTokens'])

    if (tenancy === 'multi') refuseStrays(given, ['tenantSlug'], 'tenancy', 'single', 'multi')
    else env['AUTH_TENANT_SLUG'] = slugOf(given, 'tenantSlug', "tenancy 'single'")

    if (orgSource === 'provider') {
        refuseStrays(given, ['homeOrgSlug', 'defaultRole'], 'orgSource', 'fixed', 'provider')
    } else {
        if (tenancy !== 'single') {
            throw new Error(
                "SssbApp: params.auth.orgSource 'fixed' needs tenancy 'single': with a multi tenancy the tenant claim in " +
                    "the identity provider's metadata would be all that places a person",
            )
        }
        env['AUTH_HOME_ORG_SLUG'] = slugOf(given, 'homeOrgSlug', "orgSource 'fixed'")
        const role = given['defaultRole']
        if (role !== undefined) {
            if (typeof role !== 'string' || !FIXED_ORG_ROLES.includes(role)) {
                throw new Error(
                    `SssbApp: params.auth.defaultRole must be ${FIXED_ORG_ROLES.join(' or ')} (got ` +
                        `${JSON.stringify(role)}): everyone the identity provider signs in gets it, so no role that ` +
                        'writes is offered',
                )
            }
            env['AUTH_DEFAULT_ROLE'] = role
        }
    }
    return { ...env, ...secondFactorEnvironment(given['secondFactor'], orgSource) }
}

/**
 * What the Migrator is told of the auth settings (`authEnvironment`'s result): a single tenancy with a fixed org source
 * names its tenant and home org, whose rows the framework's migrator then makes where they do not exist yet
 * (@sssb/kit's `db/single-tenancy.ts`, safeinsights/sssb#1134); any other pairing names no row, and the Migrator is told
 * nothing, so its environment, and with it its version, is what it was before.
 *
 * @param {Record<string, string>} authEnv
 * @returns {Record<string, string>}
 */
export function migratorAuthEnvironment(authEnv) {
    if (authEnv['AUTH_TENANCY'] !== 'single' || authEnv['AUTH_ORG_SOURCE'] !== 'fixed') return {}
    /** @type {Record<string, string>} */
    const env = {}
    for (const name of ['AUTH_TENANCY', 'AUTH_TENANT_SLUG', 'AUTH_ORG_SOURCE', 'AUTH_HOME_ORG_SLUG']) {
        const value = authEnv[name]
        if (value === undefined) throw new Error(`SssbApp: the auth settings name no ${name}`)
        env[name] = value
    }
    return env
}
