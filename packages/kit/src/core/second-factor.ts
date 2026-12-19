/**
 * What a person has set up as a second sign-in factor, as `AuthUser.secondFactor` says it, and the backup codes that
 * stand in for one. PURE TypeScript (ADR-0006, lint-enforced): the same module runs on the server, in the browser and
 * in the `file://` static demo. The TOTP half is ./totp.ts. Randomness is the caller's, as there.
 *
 * ONE RULE LIVES HERE: backup codes are not a factor. A person with codes and no authenticator or phone has no second
 * factor, because a code is only worth something as the stand-in for one, so `secondFactorState` never reports
 * `backupCodes` without a factor and `hasSecondFactor` counts `factors` alone. Every adapter builds its state through
 * `secondFactorState`, so the invariant is stated once.
 */

/** A second factor a person can have: an authenticator app (TOTP), or a phone number a code is texted to. */
export type EnrolledFactor = 'authenticator' | 'phone'

/**
 * A person's second-factor state: which factors they have, in the fixed order of `EnrolledFactor`, and whether they
 * hold backup codes (always false with no factor: build it with `secondFactorState`).
 */
export interface SecondFactorState {
    readonly factors: readonly EnrolledFactor[]
    readonly backupCodes: boolean
}

/** The state of a person with nothing set up. */
export const NO_SECOND_FACTOR: SecondFactorState = Object.freeze({ factors: Object.freeze([]), backupCodes: false })

/**
 * The state for what an identity provider says a person has. Factors come out in the fixed order authenticator,
 * phone; `backupCodes` is false whenever there is no factor, whatever was passed.
 */
export function secondFactorState(input: {
    authenticator: boolean
    phone: boolean
    backupCodes: boolean
}): SecondFactorState {
    const factors: EnrolledFactor[] = []
    // Exactly `true`, so a value a loosely typed caller got wrong ('false', 1) is no factor.
    if (input.authenticator === true) factors.push('authenticator')
    if (input.phone === true) factors.push('phone')
    if (factors.length === 0) return NO_SECOND_FACTOR
    return Object.freeze({ factors: Object.freeze(factors), backupCodes: input.backupCodes === true })
}

/**
 * Whether `user` has a second factor set up: at least one of `factors`. Backup codes never count. Fail-closed: a user
 * that does not say (`AuthUser.secondFactor` is optional, so a stand-in written before it existed type-checks), and no
 * user at all, have none.
 */
export function hasSecondFactor(user: { secondFactor?: SecondFactorState | undefined } | null | undefined): boolean {
    const factors: unknown = user?.secondFactor?.factors
    return Array.isArray(factors) && factors.some((factor) => factor === 'authenticator' || factor === 'phone')
}

/**
 * That THIS SESSION passed a second factor, and how long ago, in whole minutes (`AuthUser.sessionSecondFactor`): what a
 * requirement for one (`AUTH_SECOND_FACTOR`, ../adapters/configured-auth.ts) and a step-up for a sensitive action read.
 * It is never what a person has set up (`SecondFactorState`): a person with an authenticator app can hold a session that
 * never used it.
 */
export interface SessionSecondFactor {
    readonly ageMinutes: number
}

/**
 * The session's second factor from an identity provider's factor-verification age, `[firstFactorAge,
 * secondFactorAge]` in minutes with -1 for "not in this session" (Clerk's `auth().factorVerificationAge`, its session
 * token's `fva` claim). Fail-closed: anything but a pair whose second entry is a whole number of minutes, zero or more,
 * is no second factor (undefined).
 */
export function sessionSecondFactorFrom(factorVerificationAge: unknown): SessionSecondFactor | undefined {
    if (!Array.isArray(factorVerificationAge) || factorVerificationAge.length !== 2) return undefined
    const age: unknown = factorVerificationAge[1]
    if (typeof age !== 'number' || !Number.isInteger(age) || age < 0) return undefined
    return Object.freeze({ ageMinutes: age })
}

/**
 * Whether `user`'s session passed a second factor, at most `maxAgeMinutes` ago when given. Fail-closed: a user that
 * does not say (the field is optional, so a stand-in written before it existed type-checks), a malformed age, and no
 * user at all, have not.
 */
export function passedSecondFactor(
    user: { sessionSecondFactor?: SessionSecondFactor | undefined } | null | undefined,
    maxAgeMinutes?: number,
): boolean {
    const age: unknown = user?.sessionSecondFactor?.ageMinutes
    if (typeof age !== 'number' || !Number.isInteger(age) || age < 0) return false
    return maxAgeMinutes === undefined || age <= maxAgeMinutes
}

/**
 * Whether `user`'s session passed a second factor of a person who has one set up: what a credential minted from the
 * session records (safeinsights/sssb#985). A provider may count a check that is no factor of the person's (Clerk's
 * emailed code for a new device) as the session's second factor, so passing one is not enough alone.
 */
export function sessionPassedOwnSecondFactor(
    user:
        | { secondFactor?: SecondFactorState | undefined; sessionSecondFactor?: SessionSecondFactor | undefined }
        | null
        | undefined,
): boolean {
    return hasSecondFactor(user) && passedSecondFactor(user)
}

/** How many backup codes a person is given at once. */
export const BACKUP_CODE_COUNT = 10

/** How many characters a backup code has (shown as two groups of five). */
export const BACKUP_CODE_LENGTH = 10

/**
 * What a backup code is made of: lower-case letters and digits with the look-alikes left out (no `0`, `o`, `1`, `i`
 * or `l`), so a code read off a printed page is typed right. 31 characters.
 */
const BACKUP_CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'

/** The largest multiple of the alphabet's size within a byte: a byte at or past it is thrown away (no modulo bias). */
const UNBIASED_BYTES = 256 - (256 % BACKUP_CODE_ALPHABET.length)

/** `count` characters of the alphabet, each from a random byte kept only if it falls in an unbiased range. */
function randomCharacters(random: (length: number) => Uint8Array, count: number): string {
    let out = ''
    for (let round = 0; out.length < count; round++) {
        // A source that never gives a byte in range (all 0xff) would ask for ever.
        if (round >= 1000) throw new Error('generateBackupCodes: the random source gave no usable bytes')
        // Ask for more than needed: about 3% of bytes are discarded.
        const bytes = random(count * 2)
        if (bytes.length === 0) throw new Error('generateBackupCodes: the random source gave no bytes')
        for (const byte of bytes) {
            if (byte >= UNBIASED_BYTES) continue
            out += BACKUP_CODE_ALPHABET[byte % BACKUP_CODE_ALPHABET.length]!
            if (out.length === count) break
        }
    }
    return out
}

/**
 * `BACKUP_CODE_COUNT` distinct backup codes of `BACKUP_CODE_LENGTH` characters, from `random` (a source of random
 * bytes: `crypto.getRandomValues` over a `Uint8Array` of that length). Each character is drawn by rejection sampling,
 * so no character is likelier than another; a code the set already holds is drawn again.
 */
export function generateBackupCodes(random: (length: number) => Uint8Array): string[] {
    const codes = new Set<string>()
    // A source that keeps repeating itself would draw the same code for ever: give up far past any chance of a real one.
    for (let draws = 0; codes.size < BACKUP_CODE_COUNT; draws++) {
        if (draws >= BACKUP_CODE_COUNT * 100) throw new Error('generateBackupCodes: the random source repeats itself')
        codes.add(randomCharacters(random, BACKUP_CODE_LENGTH))
    }
    return [...codes]
}

/** A backup code as a person typed it, reduced to what is compared: lower case, no whitespace, no hyphens. */
export function normalizeBackupCode(input: string): string {
    return input.toLowerCase().replace(/[\s-]+/g, '')
}

/** A backup code as it is shown: in two groups of five, `xxxxx-xxxxx`. */
export function formatBackupCode(code: string): string {
    const normal = normalizeBackupCode(code)
    const half = Math.ceil(normal.length / 2)
    return `${normal.slice(0, half)}-${normal.slice(half)}`
}
