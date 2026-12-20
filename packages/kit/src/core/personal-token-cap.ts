/**
 * The cap on a person's live personal API tokens, as a deployment declares it and as SSSB applies it. Pure, and free of
 * the seam, so `@sssb/cdk`'s test can read its constants; the seam's declaration is ./personal-token-cap-seam.ts's.
 */

/**
 * How many live personal API tokens one person may hold in one team: SSSB's own cap, which a deployment may lower and
 * never raise (`params.auth.personalTokens.maxLivePerPerson`). A token is cheap to make and hard to account for, and a
 * person who needs more has forgotten what the others are for.
 */
export const PERSONAL_TOKENS_MAX_LIVE = 25

/** What a mint past the cap does: refuse it (`too-many`), or revoke the person's least recently used token there. */
export const PERSONAL_TOKEN_CAP_POLICIES = ['refuse', 'revoke-least-recently-used'] as const
export type PersonalTokenCapPolicy = (typeof PERSONAL_TOKEN_CAP_POLICIES)[number]

/**
 * A deployment's cap on a person's live personal API tokens (`params.auth.personalTokens`, `config/params.ts`), as the
 * app declares it: both fields optional.
 */
export interface PersonalTokenCapSetting {
    /** A whole number from 1 to {@link PERSONAL_TOKENS_MAX_LIVE}; left undefined, SSSB's own cap. */
    readonly maxLivePerPerson?: number | undefined
    /** What a mint at the cap does; left undefined, `refuse`. */
    readonly onCap?: PersonalTokenCapPolicy | undefined
}

/** The cap a mint applies: per person, per team. */
export interface PersonalTokenCap {
    readonly maxLive: number
    readonly onCap: PersonalTokenCapPolicy
}

/** SSSB's own cap: {@link PERSONAL_TOKENS_MAX_LIVE} live tokens, a mint past it refused. */
export const DEFAULT_PERSONAL_TOKEN_CAP: PersonalTokenCap = Object.freeze({
    maxLive: PERSONAL_TOKENS_MAX_LIVE,
    onCap: 'refuse',
})

/**
 * `value` read as an app's cap declaration: undefined declares nothing (SSSB's own cap, refused past it), and anything
 * else must be an object with at most `maxLivePerPerson`, a whole number from 1 to {@link PERSONAL_TOKENS_MAX_LIVE}, and
 * `onCap`, one of {@link PERSONAL_TOKEN_CAP_POLICIES}. Throws naming what is wrong; `where` says whose declaration it is.
 */
export function parsePersonalTokenCap(value: unknown, where: string): PersonalTokenCap {
    if (value === undefined) return DEFAULT_PERSONAL_TOKEN_CAP
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new Error(`SSSB personal tokens: ${where} must be an object (got ${JSON.stringify(value)})`)
    }
    const given = value as Record<string, unknown>
    const stray = Object.keys(given).find((key) => key !== 'maxLivePerPerson' && key !== 'onCap')
    if (stray !== undefined) {
        throw new Error(
            `SSSB personal tokens: ${where} names ${JSON.stringify(stray)}, which is not maxLivePerPerson or onCap`,
        )
    }
    const max = given['maxLivePerPerson'] === undefined ? PERSONAL_TOKENS_MAX_LIVE : given['maxLivePerPerson']
    if (typeof max !== 'number' || !Number.isInteger(max) || max < 1 || max > PERSONAL_TOKENS_MAX_LIVE) {
        throw new Error(
            `SSSB personal tokens: ${where}.maxLivePerPerson must be a whole number from 1 to ` +
                `${PERSONAL_TOKENS_MAX_LIVE}, SSSB's own cap, which it can only lower (got ${JSON.stringify(max)})`,
        )
    }
    const onCap = given['onCap'] === undefined ? PERSONAL_TOKEN_CAP_POLICIES[0] : given['onCap']
    if (typeof onCap !== 'string' || !(PERSONAL_TOKEN_CAP_POLICIES as readonly string[]).includes(onCap)) {
        throw new Error(
            `SSSB personal tokens: ${where}.onCap must be one of ${PERSONAL_TOKEN_CAP_POLICIES.join(', ')} ` +
                `(got ${JSON.stringify(onCap)})`,
        )
    }
    return { maxLive: max, onCap: onCap as PersonalTokenCapPolicy }
}
