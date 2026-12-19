import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { secondFactorState } from '../../core/second-factor'
import enFramework from '../../i18n/messages/en.json'
import type { SecondFactorOutcome, SecondFactorProof } from '../../ports/second-factor'
import { REVERIFICATION_SCENARIOS, SESSION_AGE_MINUTES, scenarioName, walk } from '../reverification.test.table'

/**
 * The real security screen's client with Clerk replaced: a fake user (`createTOTP`, `verifyTOTP`, `disableTOTP`,
 * `createBackupCode`, `reload`), a fake session's verification (`startVerification` and the two attempts), and a fake
 * `useReverification` that asks before running a call Clerk marks as needing a fresh check. The secret, the codes and
 * the password are made up. The screen has run once against a real Clerk instance (cutover row `auth-second-factor`,
 * 2026-12-06); these tests do not.
 */

/** Clerk's API error, as `isClerkAPIResponseError` recognises it. */
class ApiError extends Error {
    readonly status: number
    readonly errors: { code: string }[]
    constructor(status: number, errors: { code: string }[]) {
        super(errors.map((entry) => entry.code).join(', '))
        this.status = status
        this.errors = errors
    }
}
const apiError = (code: string, status = 422) => new ApiError(status, [{ code }])

vi.mock('@clerk/nextjs/errors', () => ({
    isClerkAPIResponseError: (error: unknown) => error instanceof ApiError,
}))

type Level = 'first_factor' | 'second_factor' | 'multi_factor'
type Status = 'needs_first_factor' | 'needs_second_factor' | 'complete'

const SECRET = 'FAKEFAKEFAKEFAKE'
const URI = `otpauth://totp/Example:ada%40example.test?secret=${SECRET}&issuer=Example`
const GOOD_CODE = '123456'
const GOOD_BACKUP = 'abcdefghjk'
const GOOD_PASSWORD = 'correct horse'
/** The code Clerk texts to the person's phone, and the id of the number it texts. */
const GOOD_TEXT = '654321'
const PHONE_ID = 'idn_phone_one'
const NEW_CODES = ['newcode001', 'newcode002']
const ENROL_CODES = ['enrolcode1', 'enrolcode2']

/** Which Clerk calls want a fresh check before they run, and at which level; consumed as each is asked for. */
let asks: Partial<Record<'createTOTP' | 'verifyTOTP' | 'disableTOTP' | 'createBackupCode', Level[]>> = {}
class NeedsCheck extends Error {
    readonly level: Level | undefined
    constructor(level: Level | undefined) {
        super('reverification')
        this.level = level
    }
}
/**
 * SSSB's model of Clerk's reverification window, for the table shared with the fake (`../reverification.test.table.ts`):
 * when set, a call that changes a second factor throws Clerk's error, which arrives with no level, once the age of the
 * person's strongest factor's last check (a code's for a person with an app, the password's otherwise) is past the
 * window; a verification completed at a level makes that check fresh. Off (null) for every other test.
 */
let windowModel: { minutes: number; firstFactorAge: number; secondFactorAge: number } | null = null
function wantsCheck(call: keyof typeof asks): void {
    const level = asks[call]?.shift()
    if (level) throw new NeedsCheck(level)
    if (windowModel && call !== 'verifyTOTP') {
        const age = user.totpEnabled === true ? windowModel.secondFactorAge : windowModel.firstFactorAge
        if (age > windowModel.minutes) throw new NeedsCheck(undefined)
    }
}
/** A verification the session completed makes the check at its level fresh, in the window model. */
function checkedNow(status: Status, factor: 'first' | 'second'): void {
    if (!windowModel || status !== 'complete') return
    if (factor === 'first') windowModel.firstFactorAge = 0
    else windowModel.secondFactorAge = 0
}

const user = {
    id: 'user_1',
    totpEnabled: false as unknown,
    backupCodeEnabled: false as unknown,
    phoneNumbers: [] as unknown,
    pendingSecret: false,
    createTOTP: vi.fn(async () => {
        wantsCheck('createTOTP')
        user.pendingSecret = true
        return { secret: SECRET, uri: URI } as { secret?: string; uri?: string }
    }),
    verifyTOTP: vi.fn(async ({ code }: { code: string }) => {
        wantsCheck('verifyTOTP')
        if (code !== GOOD_CODE) throw apiError('form_code_incorrect')
        const hadCodes = user.backupCodeEnabled === true
        user.totpEnabled = true
        user.backupCodeEnabled = true
        // Clerk's finding: codes come back only to a person who held none.
        return { verified: true as unknown, ...(hadCodes ? {} : { backupCodes: ENROL_CODES }) }
    }),
    disableTOTP: vi.fn(async () => {
        wantsCheck('disableTOTP')
        user.totpEnabled = false
        return { object: 'totp', deleted: true as unknown }
    }),
    createBackupCode: vi.fn(async () => {
        wantsCheck('createBackupCode')
        user.backupCodeEnabled = true
        return { codes: NEW_CODES as unknown }
    }),
    reload: vi.fn(async () => user),
}
/** Another account, as the session's user once another session has become the active one. */
const someoneElse = { id: 'user_2' }

/** The session's verification: the level it was started at and where it stands. */
const session = {
    user: user as { id: string },
    current: null as null | { level: Level; status: Status },
    secondFactors: ['totp', 'backup_code'] as string[],
    firstFactors: ['password'] as string[],
    startVerification: vi.fn(async ({ level }: { level: Level }) => {
        // A second-factor check for a person with no second factor asks for the first one instead (assumed of Clerk,
        // to be confirmed at cutover).
        const counted = (user as { twoFactorEnabled?: unknown }).twoFactorEnabled === true
        const second = level === 'second_factor' && (user.totpEnabled === true || holdsPhone() || counted)
        session.current = { level, status: second ? 'needs_second_factor' : 'needs_first_factor' }
        return verification()
    }),
    attemptFirstFactorVerification: vi.fn(async ({ password }: { strategy: string; password: string }) => {
        if (password !== GOOD_PASSWORD) throw apiError('form_password_incorrect')
        session.current!.status = session.current!.level === 'multi_factor' ? 'needs_second_factor' : 'complete'
        checkedNow(session.current!.status, 'first')
        return verification()
    }),
    /** Texts a code to the phone (Clerk's `prepareSecondFactorVerification`): the verification, unchanged. */
    prepareSecondFactorVerification: vi.fn<
        (params: { strategy: string; phoneNumberId?: string }) => Promise<VerificationStub>
    >(async () => verification()),
    attemptSecondFactorVerification: vi.fn(async ({ strategy, code }: { strategy: string; code: string }) => {
        const good = strategy === 'backup_code' ? GOOD_BACKUP : strategy === 'phone_code' ? GOOD_TEXT : GOOD_CODE
        if (code !== good) throw apiError('form_code_incorrect')
        session.current!.status = 'complete'
        checkedNow('complete', 'second')
        return verification()
    }),
    // A fresh session token, which carries the new verification (`fva`) to the server.
    getToken: vi.fn<(options?: { skipCache?: boolean }) => Promise<string>>(async () => 'token'),
}
/** What the stub session's verification calls answer. */
interface VerificationStub {
    status: Status
    level: Level
    supportedFirstFactors: { strategy: string }[]
    supportedSecondFactors: ({ strategy: string } | { strategy: string; phoneNumberId: string })[]
}
function verification(): VerificationStub {
    return {
        status: session.current!.status,
        level: session.current!.level,
        supportedFirstFactors: session.firstFactors.map((strategy) => ({ strategy })),
        supportedSecondFactors: session.secondFactors.map((strategy) =>
            strategy === 'phone_code' ? { strategy, phoneNumberId: PHONE_ID } : { strategy },
        ),
    }
}

/** Whether the user holds a phone number reserved for their second factor. */
function holdsPhone(): boolean {
    const phones: unknown = user.phoneNumbers
    return (
        Array.isArray(phones) &&
        phones.some((phone: { reservedForSecondFactor?: unknown }) => phone.reservedForSecondFactor === true)
    )
}

/**
 * `useReverification` as @clerk/shared 4.50.0 runs a call with `onNeedsReverification`: when Clerk wants a fresh check it
 * asks once; on `complete` it retries the call once, and a retry that still wants a check comes back as the hint itself,
 * a value, never a second question; on `cancel` the call rejects. A call that throws Clerk's error arrives with no level
 * (`NeedsCheck(undefined)`); a test that names one stands for a hint answered with its config.
 */
const reverification = { complete: vi.fn(), cancel: vi.fn() }
const HINT = { clerk_error: { type: 'forbidden', reason: 'reverification-error' } }
async function runReverified<T>(
    call: () => Promise<T>,
    listen: (params: { level: Level | undefined; complete: () => void; cancel: () => void }) => void,
): Promise<T> {
    try {
        return await call()
    } catch (error) {
        if (!(error instanceof NeedsCheck)) throw error
        const retry = await new Promise<boolean>((resolve) =>
            listen({
                level: error.level,
                complete: () => {
                    reverification.complete()
                    resolve(true)
                },
                cancel: () => {
                    reverification.cancel()
                    resolve(false)
                },
            }),
        )
        if (!retry) throw new Error('reverification cancelled', { cause: error })
        try {
            return await call()
        } catch (again) {
            if (again instanceof NeedsCheck) return HINT as T
            throw again
        }
    }
}

let signedIn = true
async function client() {
    const { realClient } = await import('./security-form')
    return realClient({
        user: () => (signedIn ? (user as never) : null),
        session: () => (signedIn ? (session as never) : null),
        run: runReverified as never,
    })
}

beforeEach(() => {
    asks = {}
    windowModel = null
    signedIn = true
    user.totpEnabled = false
    user.backupCodeEnabled = false
    user.phoneNumbers = []
    user.pendingSecret = false
    session.current = null
    session.user = user
    session.secondFactors = ['totp', 'backup_code']
    session.firstFactors = ['password']
    for (const fn of [
        user.createTOTP,
        user.verifyTOTP,
        user.disableTOTP,
        user.createBackupCode,
        user.reload,
        session.startVerification,
        session.attemptFirstFactorVerification,
        session.prepareSecondFactorVerification,
        session.attemptSecondFactorVerification,
        session.getToken,
        reverification.complete,
        reverification.cancel,
    ])
        fn.mockClear()
})

type Confirming<T> = Extract<SecondFactorOutcome<T>, { status: 'confirm' }>
function confirming<T>(outcome: SecondFactorOutcome<T>): Confirming<T> {
    expect(outcome.status).toBe('confirm')
    return outcome as Confirming<T>
}

describe('reading the state', () => {
    it("reads Clerk's user again, counting only a literal true, and a phone reserved for second factor", async () => {
        const c = await client()
        expect(await c.read()).toEqual({ factors: [], backupCodes: false })
        user.totpEnabled = true
        user.backupCodeEnabled = true
        user.phoneNumbers = [{ reservedForSecondFactor: false }, { reservedForSecondFactor: true }]
        expect(await c.read()).toEqual({ factors: ['authenticator', 'phone'], backupCodes: true })
        user.totpEnabled = 'true'
        user.phoneNumbers = null
        user.backupCodeEnabled = 1
        expect(await c.read()).toEqual({ factors: [], backupCodes: false })
        expect(user.reload).toHaveBeenCalledTimes(3)
    })

    it('throws when nobody is signed in, which the screen shows as a read that failed', async () => {
        signedIn = false
        await expect((await client()).read()).rejects.toThrow()
    })
})

describe('setting up an authenticator', () => {
    it('gives the secret and its URI, then the codes Clerk issues with a first enrolment', async () => {
        const c = await client()
        expect(await c.startAuthenticator()).toEqual({ status: 'done', value: { secret: SECRET, uri: URI } })
        expect(await c.confirmAuthenticator(GOOD_CODE)).toEqual({ status: 'done', value: { backupCodes: ENROL_CODES } })
        expect(user.verifyTOTP).toHaveBeenCalledWith({ code: GOOD_CODE })
        expect(user.createBackupCode).not.toHaveBeenCalled()
        expect(user.reload).toHaveBeenCalled()
    })

    it('replaces codes the person already held (kept through a removal) with a new set, at once', async () => {
        user.backupCodeEnabled = true
        const c = await client()
        await c.startAuthenticator()
        expect(await c.confirmAuthenticator(GOOD_CODE)).toEqual({ status: 'done', value: { backupCodes: NEW_CODES } })
        expect(user.createBackupCode).toHaveBeenCalledTimes(1)
    })

    it('asks for a code from the new app when Clerk wants a fresh check before replacing the kept codes', async () => {
        user.backupCodeEnabled = true
        asks.createBackupCode = ['second_factor']
        const c = await client()
        await c.startAuthenticator()
        const step = confirming(await c.confirmAuthenticator(GOOD_CODE))
        expect(step.needs).toEqual(['code'])
        expect(user.createBackupCode).toHaveBeenCalledTimes(1) // asked, not yet done
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'done', value: { backupCodes: NEW_CODES } })
        expect(session.startVerification).toHaveBeenCalledWith({ level: 'second_factor' })
        expect(reverification.complete).toHaveBeenCalledTimes(1)
        expect(user.createBackupCode).toHaveBeenCalledTimes(2)
    })

    it('finishes replacing the kept codes on the next try only after a fresh check, if replacing failed', async () => {
        user.backupCodeEnabled = true
        user.createBackupCode.mockRejectedValueOnce(new Error('network down'))
        const c = await client()
        await c.startAuthenticator()
        expect(await c.confirmAuthenticator(GOOD_CODE)).toEqual({ status: 'refused', reason: 'failed' })
        // Whatever is typed into the set-up field, new codes are not shown on the session alone.
        const step = confirming(await c.confirmAuthenticator('anything at all'))
        expect(step.needs).toEqual(['code'])
        expect(user.createBackupCode).toHaveBeenCalledTimes(1)
        expect(await step.confirm({ code: '000000' })).toEqual({ status: 'refused', reason: 'invalid-code' })
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'done', value: { backupCodes: NEW_CODES } })
        // Clerk took the app's code once; it is not checked again.
        expect(user.verifyTOTP).toHaveBeenCalledTimes(1)
    })

    it('decides whether the person held codes on the user read again, not on a stale flag', async () => {
        const c = await client()
        await c.startAuthenticator()
        // The flag the page holds says no codes; Clerk's user, read again, has them.
        user.reload.mockImplementationOnce(async () => ({ ...user, backupCodeEnabled: true }))
        user.backupCodeEnabled = false
        user.verifyTOTP.mockImplementationOnce(async () => {
            user.totpEnabled = true
            return { verified: true }
        })
        expect(await c.confirmAuthenticator(GOOD_CODE)).toEqual({ status: 'done', value: { backupCodes: NEW_CODES } })
        expect(user.createBackupCode).toHaveBeenCalledTimes(1)
    })

    it('replaces codes when Clerk issued none with the app yet the person holds a set', async () => {
        const c = await client()
        // A set-up this client began, for a person with no second factor yet (a holder's is checked first).
        user.totpEnabled = false
        await c.startAuthenticator()
        user.verifyTOTP.mockImplementationOnce(async () => {
            user.totpEnabled = true
            user.backupCodeEnabled = true
            return { verified: true }
        })
        expect(await c.confirmAuthenticator(GOOD_CODE)).toEqual({ status: 'done', value: { backupCodes: NEW_CODES } })
    })

    it('shows no codes when Clerk issued none and the person holds none (backup codes off on the instance)', async () => {
        const c = await client()
        // A set-up this client began, for a person with no second factor yet (a holder's is checked first).
        user.totpEnabled = false
        await c.startAuthenticator()
        user.verifyTOTP.mockImplementationOnce(async () => {
            user.totpEnabled = true
            return { verified: true }
        })
        expect(await c.confirmAuthenticator(GOOD_CODE)).toEqual({ status: 'done', value: { backupCodes: [] } })
        expect(user.createBackupCode).not.toHaveBeenCalled()
    })

    it('replaces codes when Clerk issued none and the user cannot be read again after the code was taken', async () => {
        const c = await client()
        // A set-up this client began, for a person with no second factor yet (a holder's is checked first).
        user.totpEnabled = false
        await c.startAuthenticator()
        user.verifyTOTP.mockImplementationOnce(async () => {
            user.totpEnabled = true
            return { verified: true }
        })
        // The read before the code says no codes; the read after fails.
        user.reload.mockImplementationOnce(async () => user).mockRejectedValueOnce(new Error('network down'))
        expect(await c.confirmAuthenticator(GOOD_CODE)).toEqual({ status: 'done', value: { backupCodes: NEW_CODES } })
    })

    it('starts a new set-up fresh: codes owed from an abandoned one do not skip checking the new code', async () => {
        user.backupCodeEnabled = true
        user.createBackupCode.mockRejectedValueOnce(new Error('network down'))
        const c = await client()
        await c.startAuthenticator()
        expect(await c.confirmAuthenticator(GOOD_CODE)).toEqual({ status: 'refused', reason: 'failed' })
        // The person leaves the set-up and begins another (say, after removing the app again).
        user.totpEnabled = false
        await c.startAuthenticator()
        expect(await c.confirmAuthenticator(GOOD_CODE)).toEqual({ status: 'done', value: { backupCodes: NEW_CODES } })
        expect(user.verifyTOTP).toHaveBeenCalledTimes(2)
    })

    it('replaces codes when the user cannot be read again before the code is checked', async () => {
        const c = await client()
        await c.startAuthenticator()
        user.reload.mockRejectedValueOnce(new Error('network down'))
        expect(await c.confirmAuthenticator(GOOD_CODE)).toEqual({ status: 'done', value: { backupCodes: NEW_CODES } })
    })

    it('refuses a wrong code as invalid-code, and Clerk counting too many tries as too-many-attempts', async () => {
        const c = await client()
        await c.startAuthenticator()
        expect(await c.confirmAuthenticator('000000')).toEqual({ status: 'refused', reason: 'invalid-code' })
        user.verifyTOTP.mockRejectedValueOnce(apiError('too_many_requests', 429))
        expect(await c.confirmAuthenticator(GOOD_CODE)).toEqual({ status: 'refused', reason: 'too-many-attempts' })
        user.verifyTOTP.mockRejectedValueOnce(apiError('user_locked', 403))
        expect(await c.confirmAuthenticator(GOOD_CODE)).toEqual({ status: 'refused', reason: 'too-many-attempts' })
        user.verifyTOTP.mockRejectedValueOnce(apiError('something_else'))
        expect(await c.confirmAuthenticator(GOOD_CODE)).toEqual({ status: 'refused', reason: 'failed' })
        expect(await c.confirmAuthenticator(GOOD_CODE)).toEqual({ status: 'done', value: { backupCodes: ENROL_CODES } })
    })

    it('fails a call Clerk answered without doing it (no secret, an unverified answer)', async () => {
        const c = await client()
        user.createTOTP.mockResolvedValueOnce({})
        expect(await c.startAuthenticator()).toEqual({ status: 'refused', reason: 'failed' })
        // A set-up that did start, then an answer that is not a verification.
        expect((await c.startAuthenticator()).status).toBe('done')
        user.verifyTOTP.mockResolvedValueOnce({ verified: undefined })
        expect(await c.confirmAuthenticator(GOOD_CODE)).toEqual({ status: 'refused', reason: 'failed' })
    })

    it('fails, without throwing, a Clerk call that throws, and a person who is not signed in', async () => {
        const c = await client()
        user.createTOTP.mockRejectedValueOnce(new Error('network down'))
        expect(await c.startAuthenticator()).toEqual({ status: 'refused', reason: 'failed' })
        signedIn = false
        expect(await c.startAuthenticator()).toEqual({ status: 'refused', reason: 'failed' })
        expect(await c.confirmAuthenticator(GOOD_CODE)).toEqual({ status: 'refused', reason: 'failed' })
        expect(await c.removeAuthenticator()).toEqual({ status: 'refused', reason: 'failed' })
        expect(await c.regenerateBackupCodes()).toEqual({ status: 'refused', reason: 'failed' })
    })
})

describe('removing the authenticator and replacing the backup codes always ask first', () => {
    beforeEach(() => {
        user.totpEnabled = true
        user.backupCodeEnabled = true
    })

    it('a step-up starts the same code-only check, then renews the session token so the server sees it', async () => {
        const c = await client()
        const step = confirming(await c.verify())
        expect(step.needs).toEqual(['code'])
        expect(session.startVerification).toHaveBeenCalledWith({ level: 'second_factor' })
        expect(session.getToken).not.toHaveBeenCalled()
        expect(await step.confirm({ code: 'nope' })).toMatchObject({ status: 'refused', reason: 'invalid-code' })
        expect(session.getToken).not.toHaveBeenCalled()
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'done', value: undefined })
        expect(session.attemptSecondFactorVerification).toHaveBeenCalledWith({ strategy: 'totp', code: GOOD_CODE })
        expect(session.getToken).toHaveBeenCalledWith({ skipCache: true })
    })

    it('a step-up is refused when the token cannot be renewed, since a retry would carry the old one', async () => {
        session.getToken.mockRejectedValueOnce(new Error('network down'))
        const c = await client()
        const step = confirming(await c.verify())
        expect(await step.confirm({ code: GOOD_CODE })).toMatchObject({ status: 'refused', reason: 'failed' })
    })

    it('a step-up is refused for a person with no second factor, and never answered by a password', async () => {
        user.totpEnabled = false
        const c = await client()
        expect(await c.verify()).toMatchObject({ status: 'refused', reason: 'failed' })
        expect(session.attemptFirstFactorVerification).not.toHaveBeenCalled()
        signedIn = false
        expect(await c.verify()).toMatchObject({ status: 'refused', reason: 'failed' })
    })

    it('removal starts a fresh second-factor check and changes nothing until it passes', async () => {
        const c = await client()
        const step = confirming(await c.removeAuthenticator())
        expect(step.needs).toEqual(['code'])
        expect(session.startVerification).toHaveBeenCalledWith({ level: 'second_factor' })
        expect(user.disableTOTP).not.toHaveBeenCalled()
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'done', value: undefined })
        expect(session.attemptSecondFactorVerification).toHaveBeenCalledWith({ strategy: 'totp', code: GOOD_CODE })
        expect(user.disableTOTP).toHaveBeenCalledTimes(1)
    })

    it('replacing the codes starts the same check, and takes a backup code as the proof', async () => {
        const c = await client()
        const step = confirming(await c.regenerateBackupCodes())
        expect(step.needs).toEqual(['code'])
        expect(user.createBackupCode).not.toHaveBeenCalled()
        expect(await step.confirm({ code: GOOD_BACKUP, kind: 'backup' })).toEqual({
            status: 'done',
            value: { backupCodes: NEW_CODES },
        })
        expect(session.attemptSecondFactorVerification).toHaveBeenCalledWith({
            strategy: 'backup_code',
            code: GOOD_BACKUP,
        })
    })

    it('takes the same confirm again after a wrong code, until the right one', async () => {
        const c = await client()
        const step = confirming(await c.removeAuthenticator())
        expect(await step.confirm({ code: '000000' })).toEqual({ status: 'refused', reason: 'invalid-code' })
        expect(await step.confirm({ code: '111111' })).toEqual({ status: 'refused', reason: 'invalid-code' })
        expect(user.disableTOTP).not.toHaveBeenCalled()
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'done', value: undefined })
        // One verification for all three tries: a wrong code does not start another.
        expect(session.startVerification).toHaveBeenCalledTimes(1)
    })

    it('says too-many-attempts when Clerk does, and starts a new verification on the next try', async () => {
        const c = await client()
        const step = confirming(await c.removeAuthenticator())
        session.attemptSecondFactorVerification.mockRejectedValueOnce(apiError('too_many_requests', 429))
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'refused', reason: 'too-many-attempts' })
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'done', value: undefined })
        expect(session.startVerification).toHaveBeenCalledTimes(2)
    })

    it('asks for a fresh proof on a new verification when the change itself failed after the check passed', async () => {
        const c = await client()
        user.disableTOTP.mockRejectedValueOnce(new Error('network down'))
        const step = confirming(await c.removeAuthenticator())
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'refused', reason: 'failed' })
        // The passed check is not left standing: anything but a right code is refused.
        expect(await step.confirm({ code: 'garbage' })).toEqual({ status: 'refused', reason: 'invalid-code' })
        expect(user.disableTOTP).toHaveBeenCalledTimes(1)
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'done', value: undefined })
        expect(session.startVerification).toHaveBeenCalledTimes(2)
        expect(user.disableTOTP).toHaveBeenCalledTimes(2)
    })

    it('does not make the change when cancel arrives while the proof is being tried', async () => {
        const c = await client()
        const step = confirming(await c.removeAuthenticator())
        const pending = step.confirm({ code: GOOD_CODE })
        step.cancel()
        expect(await pending).toEqual({ status: 'refused', reason: 'failed' })
        expect(user.disableTOTP).not.toHaveBeenCalled()
    })

    it('refuses a proof once another account is signed in on the session, and makes no change', async () => {
        const c = await client()
        const step = confirming(await c.removeAuthenticator())
        session.user = someoneElse
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'refused', reason: 'failed' })
        expect(session.attemptSecondFactorVerification).not.toHaveBeenCalled()
        expect(user.disableTOTP).not.toHaveBeenCalled()
    })

    it('never counts a restarted verification that comes back complete with nothing tried', async () => {
        const c = await client()
        const step = confirming(await c.removeAuthenticator())
        // A failure that is not a wrong code drops the verification, so the next try starts a new one.
        session.attemptSecondFactorVerification.mockRejectedValueOnce(new Error('network down'))
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'refused', reason: 'failed' })
        session.startVerification.mockImplementationOnce(async ({ level }) => {
            session.current = { level, status: 'complete' }
            return verification()
        })
        expect(await step.confirm({ code: '000000' })).toEqual({ status: 'refused', reason: 'failed' })
        expect(user.disableTOTP).not.toHaveBeenCalled()
    })

    it('refuses a restarted removal check that Clerk would answer with a password alone', async () => {
        const c = await client()
        const step = confirming(await c.removeAuthenticator())
        session.attemptSecondFactorVerification.mockRejectedValueOnce(new Error('network down'))
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'refused', reason: 'failed' })
        session.startVerification.mockImplementationOnce(async ({ level }) => {
            session.current = { level, status: 'needs_first_factor' }
            return verification()
        })
        expect(await step.confirm({ password: GOOD_PASSWORD, code: GOOD_CODE })).toEqual({
            status: 'refused',
            reason: 'failed',
        })
        expect(session.attemptFirstFactorVerification).not.toHaveBeenCalled()
        expect(user.disableTOTP).not.toHaveBeenCalled()
    })

    it('asks for a fresh proof when the change throws rather than refuses', async () => {
        const c = await client()
        const step = confirming(await c.removeAuthenticator())
        // A Clerk method that throws before it returns a promise makes the change itself reject: here the user read
        // after the removal answers with one whose `createBackupCode` does, while the account keeps its app.
        user.disableTOTP.mockImplementationOnce(async () => ({ object: 'totp', deleted: true }))
        user.reload.mockImplementationOnce(
            async () =>
                ({
                    ...user,
                    totpEnabled: false,
                    createBackupCode: () => {
                        throw new Error('synchronous failure')
                    },
                }) as never,
        )
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'refused', reason: 'failed' })
        // No passed check is left behind: anything but a right code is refused.
        expect(await step.confirm({ code: 'garbage' })).toEqual({ status: 'refused', reason: 'invalid-code' })
    })

    it('refuses a removal check that Clerk would answer with a password alone', async () => {
        const c = await client()
        session.startVerification.mockImplementationOnce(async ({ level }) => {
            session.current = { level, status: 'needs_first_factor' }
            return verification()
        })
        expect(await c.removeAuthenticator()).toEqual({ status: 'refused', reason: 'failed' })
    })

    it('replaces a set Clerk kept through removing the last factor with one nobody sees', async () => {
        const c = await client()
        const step = confirming(await c.removeAuthenticator())
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'done', value: undefined })
        expect(user.createBackupCode).toHaveBeenCalledTimes(1)
    })

    it('leaves a kept set alone while Clerk still counts it as a second factor, so sign-in still works', async () => {
        ;(user as { twoFactorEnabled?: unknown }).twoFactorEnabled = true
        try {
            const c = await client()
            const step = confirming(await c.removeAuthenticator())
            expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'done', value: undefined })
            expect(user.createBackupCode).not.toHaveBeenCalled()
        } finally {
            delete (user as { twoFactorEnabled?: unknown }).twoFactorEnabled
        }
    })

    it('leaves the backup codes alone when a phone is still a second factor', async () => {
        user.phoneNumbers = [{ reservedForSecondFactor: true }]
        const c = await client()
        const step = confirming(await c.removeAuthenticator())
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'done', value: undefined })
        expect(user.createBackupCode).not.toHaveBeenCalled()
    })

    it('still reports a removal done when replacing the kept set afterwards fails', async () => {
        const c = await client()
        user.createBackupCode.mockRejectedValueOnce(new Error('network down'))
        const step = confirming(await c.removeAuthenticator())
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'done', value: undefined })
    })

    it('fails a removal Clerk answered without doing (the user read again still has the authenticator)', async () => {
        const c = await client()
        user.disableTOTP.mockResolvedValueOnce({ object: 'totp', deleted: true })
        const step = confirming(await c.removeAuthenticator())
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'refused', reason: 'failed' })
    })

    it('fails a check Clerk answered without moving, never counting it as passed', async () => {
        const c = await client()
        session.attemptSecondFactorVerification.mockImplementationOnce(async () => verification())
        const step = confirming(await c.removeAuthenticator())
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'refused', reason: 'failed' })
        expect(user.disableTOTP).not.toHaveBeenCalled()
    })

    it('refuses to start when Clerk offers no way this screen can answer, or the check cannot start', async () => {
        const c = await client()
        session.secondFactors = ['phone_code', 'passkey']
        expect(await c.removeAuthenticator()).toEqual({ status: 'refused', reason: 'failed' })
        session.secondFactors = ['totp']
        session.startVerification.mockRejectedValueOnce(apiError('too_many_requests', 429))
        expect(await c.regenerateBackupCodes()).toEqual({ status: 'refused', reason: 'too-many-attempts' })
        session.startVerification.mockImplementationOnce(async ({ level }) => {
            session.current = { level, status: 'complete' }
            return verification()
        })
        // A check that is somehow already complete cannot be asked for anything: fail closed.
        expect(await c.removeAuthenticator()).toEqual({ status: 'refused', reason: 'failed' })
        expect(user.disableTOTP).not.toHaveBeenCalled()
        expect(user.createBackupCode).not.toHaveBeenCalled()
    })

    it('answers failed after cancel, and never makes the change', async () => {
        const c = await client()
        const step = confirming(await c.removeAuthenticator())
        step.cancel()
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'refused', reason: 'failed' })
        expect(user.disableTOTP).not.toHaveBeenCalled()
    })
})

describe("Clerk's reverification becomes the screen's confirm step, never Clerk's own UI", () => {
    beforeEach(() => {
        user.totpEnabled = true
        user.backupCodeEnabled = true
    })

    it.each([
        ['first_factor', ['password'], { password: GOOD_PASSWORD }],
        ['second_factor', ['code'], { code: GOOD_CODE }],
        ['multi_factor', ['password', 'code'], { password: GOOD_PASSWORD, code: GOOD_CODE }],
    ] as const)('maps %s to needs %j and completes it with that proof', async (level, needs, proof) => {
        const c = await client()
        asks.disableTOTP = [level]
        const first = confirming(await c.removeAuthenticator())
        const second = confirming(await first.confirm({ code: GOOD_CODE }))
        expect(second.needs).toEqual(needs)
        expect(session.startVerification).toHaveBeenLastCalledWith({ level })
        expect(await second.confirm(proof as SecondFactorProof)).toEqual({ status: 'done', value: undefined })
        expect(reverification.complete).toHaveBeenCalledTimes(1)
        expect(reverification.cancel).not.toHaveBeenCalled()
    })

    it('asks for the code next when a multi-factor check took only the password', async () => {
        const c = await client()
        asks.createTOTP = ['multi_factor']
        user.totpEnabled = false
        const step = confirming(await c.startAuthenticator())
        const next = confirming(await step.confirm({ password: GOOD_PASSWORD }))
        expect(next.needs).toEqual(['code'])
        expect(await next.confirm({ code: GOOD_CODE })).toEqual({ status: 'done', value: { secret: SECRET, uri: URI } })
    })

    it('refuses a wrong password as invalid-code and takes the same confirm again', async () => {
        // A person with no second factor, whom setting up asks for nothing of its own: Clerk's check is what is tested.
        user.totpEnabled = false
        const c = await client()
        asks.createTOTP = ['first_factor']
        const step = confirming(await c.startAuthenticator())
        expect(await step.confirm({ password: 'wrong' })).toEqual({ status: 'refused', reason: 'invalid-code' })
        expect(reverification.complete).not.toHaveBeenCalled()
        expect(await step.confirm({ password: GOOD_PASSWORD })).toEqual({
            status: 'done',
            value: { secret: SECRET, uri: URI },
        })
    })

    it("cancelling the step cancels Clerk's reverification, and the call is not made", async () => {
        // A person with no second factor, whom setting up asks for nothing of its own: Clerk's check is what is tested.
        user.totpEnabled = false
        const c = await client()
        asks.createTOTP = ['second_factor']
        const step = confirming(await c.startAuthenticator())
        step.cancel()
        expect(reverification.cancel).toHaveBeenCalledTimes(1)
        expect(user.pendingSecret).toBe(false)
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'refused', reason: 'failed' })
    })

    it('takes a request with no level, as @clerk/shared 4.50.0 delivers a thrown one, as a second-factor check', async () => {
        const c = await client()
        user.createBackupCode.mockImplementationOnce(async () => {
            throw new NeedsCheck(undefined)
        })
        const step = confirming(await c.regenerateBackupCodes())
        const asked = confirming(await step.confirm({ code: GOOD_CODE }))
        expect(asked.needs).toEqual(['code'])
        expect(session.startVerification).toHaveBeenLastCalledWith({ level: 'second_factor' })
        expect(await asked.confirm({ code: GOOD_CODE })).toEqual({ status: 'done', value: { backupCodes: NEW_CODES } })
    })

    it('asks a person with no second factor for their password when Clerk names no level, even after a restart', async () => {
        user.totpEnabled = false
        const c = await client()
        user.createTOTP.mockImplementationOnce(async () => {
            throw new NeedsCheck(undefined)
        })
        const step = confirming(await c.startAuthenticator())
        expect(step.needs).toEqual(['password'])
        session.attemptFirstFactorVerification.mockRejectedValueOnce(new Error('network down'))
        expect(await step.confirm({ password: GOOD_PASSWORD })).toEqual({ status: 'refused', reason: 'failed' })
        // The next try starts a new verification, which asks for the password again: not refused as code-only.
        expect(await step.confirm({ password: GOOD_PASSWORD })).toEqual({
            status: 'done',
            value: { secret: SECRET, uri: URI },
        })
        expect(session.startVerification).toHaveBeenCalledTimes(2)
    })

    it('cancels and fails a level it does not know, and a check it cannot answer, rather than show anything', async () => {
        // A person with no second factor, whom setting up asks for nothing of its own: Clerk's check is what is tested.
        user.totpEnabled = false
        const c = await client()
        user.createTOTP.mockImplementationOnce(async () => {
            throw new NeedsCheck('strict' as never)
        })
        expect(await c.startAuthenticator()).toEqual({ status: 'refused', reason: 'failed' })
        expect(reverification.cancel).toHaveBeenCalledTimes(1)
        session.firstFactors = ['email_code']
        asks.createTOTP = ['first_factor']
        expect(await c.startAuthenticator()).toEqual({ status: 'refused', reason: 'failed' })
        expect(reverification.cancel).toHaveBeenCalledTimes(2)
    })

    it('does not run a set-up code again after Clerk retried it and refused it: the step is spent', async () => {
        const c = await client()
        // A set-up this client began, for a person with no second factor yet (a holder's is checked first).
        user.totpEnabled = false
        await c.startAuthenticator()
        user.verifyTOTP
            .mockImplementationOnce(async () => {
                throw new NeedsCheck('first_factor')
            })
            .mockImplementationOnce(async () => {
                throw apiError('form_code_incorrect')
            })
        const step = confirming(await c.confirmAuthenticator(GOOD_CODE))
        expect(await step.confirm({ password: GOOD_PASSWORD })).toEqual({ status: 'refused', reason: 'failed' })
        expect(await step.confirm({ password: GOOD_PASSWORD })).toEqual({ status: 'refused', reason: 'failed' })
        expect(user.verifyTOTP).toHaveBeenCalledTimes(2)
        // The spent step checks nothing more: no proof is used up on a step that cannot succeed.
        expect(session.startVerification).toHaveBeenCalledTimes(1)
        expect(session.attemptFirstFactorVerification).toHaveBeenCalledTimes(1)
    })

    it('replaces owed codes from the same step, after a fresh proof, when the retried set-up got as far as owing them', async () => {
        user.backupCodeEnabled = true
        const c = await client()
        // A set-up this client began, for a person with no second factor yet (a holder's is checked first).
        user.totpEnabled = false
        await c.startAuthenticator()
        user.verifyTOTP.mockImplementationOnce(async () => {
            throw new NeedsCheck('first_factor')
        })
        user.createBackupCode.mockRejectedValueOnce(new Error('network down'))
        const step = confirming(await c.confirmAuthenticator(GOOD_CODE))
        expect(await step.confirm({ password: GOOD_PASSWORD })).toEqual({ status: 'refused', reason: 'failed' })
        expect(user.totpEnabled).toBe(true)
        expect(await step.confirm({ password: 'wrong' })).toEqual({ status: 'refused', reason: 'invalid-code' })
        expect(user.createBackupCode).toHaveBeenCalledTimes(1)
        expect(await step.confirm({ password: GOOD_PASSWORD })).toEqual({
            status: 'done',
            value: { backupCodes: NEW_CODES },
        })
        expect(user.verifyTOTP).toHaveBeenCalledTimes(2)
    })

    it('runs any other call again after a fresh proof, never blaming that proof for the call refusing', async () => {
        // A person with no second factor, whom setting up asks for nothing of its own: Clerk's check is what is tested.
        user.totpEnabled = false
        const c = await client()
        user.createTOTP
            .mockImplementationOnce(async () => {
                throw new NeedsCheck('first_factor')
            })
            .mockRejectedValueOnce(apiError('form_code_incorrect'))
            .mockRejectedValueOnce(apiError('form_code_incorrect'))
        const step = confirming(await c.startAuthenticator())
        expect(await step.confirm({ password: GOOD_PASSWORD })).toEqual({ status: 'refused', reason: 'failed' })
        // A fresh proof is checked, and the call is run again from the start; its refusal is still not the proof's.
        expect(await step.confirm({ password: GOOD_PASSWORD })).toEqual({ status: 'refused', reason: 'failed' })
        expect(await step.confirm({ password: GOOD_PASSWORD })).toEqual({
            status: 'done',
            value: { secret: SECRET, uri: URI },
        })
        expect(session.startVerification).toHaveBeenCalledTimes(3)
    })

    it('refuses as failed, never as a wrong proof, a call that Clerk retried after the proof and then refused', async () => {
        const c = await client()
        // A set-up this client began, for a person with no second factor yet (a holder's is checked first).
        user.totpEnabled = false
        await c.startAuthenticator()
        user.verifyTOTP.mockImplementationOnce(async () => {
            throw new NeedsCheck('first_factor')
        })
        user.verifyTOTP.mockImplementationOnce(async () => {
            throw apiError('form_code_incorrect')
        })
        const step = confirming(await c.confirmAuthenticator(GOOD_CODE))
        expect(await step.confirm({ password: GOOD_PASSWORD })).toEqual({ status: 'refused', reason: 'failed' })
    })

    it("fails a retry Clerk answers with its hint, and never asks Clerk's UI for more", async () => {
        // A person with no second factor, whom setting up asks for nothing of its own: Clerk's check is what is tested.
        user.totpEnabled = false
        const c = await client()
        user.createTOTP
            .mockImplementationOnce(async () => {
                throw new NeedsCheck('first_factor')
            })
            .mockImplementationOnce(async () => {
                throw new NeedsCheck('first_factor')
            })
        const step = confirming(await c.startAuthenticator())
        expect(await step.confirm({ password: GOOD_PASSWORD })).toEqual({ status: 'refused', reason: 'failed' })
        expect(user.createTOTP).toHaveBeenCalledTimes(2)
    })

    it('asks for the password again when a multi-factor check had to start over after the password was taken', async () => {
        // A person with no second factor, whom setting up asks for nothing of its own: Clerk's check is what is tested.
        user.totpEnabled = false
        const c = await client()
        asks.createTOTP = ['multi_factor']
        const step = confirming(await c.startAuthenticator())
        const codeStep = confirming(await step.confirm({ password: GOOD_PASSWORD }))
        expect(codeStep.needs).toEqual(['code'])
        session.attemptSecondFactorVerification.mockRejectedValueOnce(new Error('network down'))
        expect(await codeStep.confirm({ code: GOOD_CODE })).toEqual({ status: 'refused', reason: 'failed' })
        // The new verification wants the password first: the step that only asks for a code hands on to one that asks.
        const again = confirming(await codeStep.confirm({ code: GOOD_CODE }))
        expect(again.needs).toEqual(['password', 'code'])
        expect(await again.confirm({ password: GOOD_PASSWORD, code: GOOD_CODE })).toEqual({
            status: 'done',
            value: { secret: SECRET, uri: URI },
        })
    })

    it('drops a verification whose status it does not know, and starts a new one on the next try', async () => {
        user.totpEnabled = true
        const c = await client()
        const step = confirming(await c.removeAuthenticator())
        session.attemptSecondFactorVerification.mockImplementationOnce(async () => ({
            ...verification(),
            status: '' as Status,
        }))
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'refused', reason: 'failed' })
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'done', value: undefined })
        expect(session.startVerification).toHaveBeenCalledTimes(2)
    })

    it('counts a code Clerk says is malformed as a wrong code, keeping the same verification', async () => {
        user.totpEnabled = true
        const c = await client()
        const step = confirming(await c.removeAuthenticator())
        session.attemptSecondFactorVerification.mockRejectedValueOnce(apiError('form_param_format_invalid'))
        expect(await step.confirm({ code: '12' })).toEqual({ status: 'refused', reason: 'invalid-code' })
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'done', value: undefined })
        expect(session.startVerification).toHaveBeenCalledTimes(1)
    })

    it('runs the whole call again when its confirm is called after Clerk already retried it and it failed', async () => {
        // A person with no second factor, whom setting up asks for nothing of its own: Clerk's check is what is tested.
        user.totpEnabled = false
        const c = await client()
        user.createTOTP
            .mockImplementationOnce(async () => {
                throw new NeedsCheck('first_factor')
            })
            .mockImplementationOnce(async () => ({}))
        const step = confirming(await c.startAuthenticator())
        // Clerk retried the call and it came back with nothing: a failure the person may try again from the step.
        expect(await step.confirm({ password: GOOD_PASSWORD })).toEqual({ status: 'refused', reason: 'failed' })
        expect(await step.confirm({ password: GOOD_PASSWORD })).toEqual({
            status: 'done',
            value: { secret: SECRET, uri: URI },
        })
        expect(reverification.complete).toHaveBeenCalledTimes(1)
    })
})

describe('setting up an app asks a person who holds a second factor to prove it first (safeinsights/sssb#448)', () => {
    /** A person whose only factor is their phone: Clerk takes a texted code, and a backup code if they hold any. */
    function phoneOnly({ backupCodes = false }: { backupCodes?: boolean } = {}) {
        user.totpEnabled = false
        user.phoneNumbers = [{ reservedForSecondFactor: true }]
        user.backupCodeEnabled = backupCodes
        session.secondFactors = backupCodes ? ['phone_code', 'backup_code'] : ['phone_code']
    }

    it('texts a phone-only person a code and creates nothing until it is taken', async () => {
        phoneOnly()
        const c = await client()
        const step = confirming(await c.startAuthenticator())
        expect(step.needs).toEqual(['phone-code'])
        expect(session.startVerification).toHaveBeenCalledWith({ level: 'second_factor' })
        expect(session.prepareSecondFactorVerification).toHaveBeenCalledWith({
            strategy: 'phone_code',
            phoneNumberId: PHONE_ID,
        })
        expect(user.createTOTP).not.toHaveBeenCalled()
        expect(await step.confirm({ code: '000000', kind: 'phone' })).toEqual({
            status: 'refused',
            reason: 'invalid-code',
        })
        expect(user.createTOTP).not.toHaveBeenCalled()
        expect(await step.confirm({ code: GOOD_TEXT, kind: 'phone' })).toEqual({
            status: 'done',
            value: { secret: SECRET, uri: URI },
        })
        expect(session.attemptSecondFactorVerification).toHaveBeenLastCalledWith({
            strategy: 'phone_code',
            code: GOOD_TEXT,
        })
        expect(user.createTOTP).toHaveBeenCalledTimes(1)
    })

    it('asks every time, whatever the session: a second set-up texts a new code', async () => {
        phoneOnly()
        const c = await client()
        const first = confirming(await c.startAuthenticator())
        expect(await first.confirm({ code: GOOD_TEXT, kind: 'phone' })).toMatchObject({ status: 'done' })
        const second = confirming(await c.startAuthenticator())
        expect(second.needs).toEqual(['phone-code'])
        expect(session.prepareSecondFactorVerification).toHaveBeenCalledTimes(2)
        expect(user.createTOTP).toHaveBeenCalledTimes(1)
    })

    it('offers a backup code beside the texted one to a person who holds both', async () => {
        phoneOnly({ backupCodes: true })
        const c = await client()
        const step = confirming(await c.startAuthenticator())
        expect(step.needs).toEqual(['phone-code', 'code'])
        expect(await step.confirm({ code: GOOD_BACKUP, kind: 'backup' })).toMatchObject({ status: 'done' })
        expect(session.attemptSecondFactorVerification).toHaveBeenLastCalledWith({
            strategy: 'backup_code',
            code: GOOD_BACKUP,
        })
    })

    it('asks a person with an authenticator for its code before a new secret', async () => {
        user.totpEnabled = true
        const c = await client()
        const step = confirming(await c.startAuthenticator())
        expect(step.needs).toEqual(['code'])
        expect(session.prepareSecondFactorVerification).not.toHaveBeenCalled()
        expect(user.createTOTP).not.toHaveBeenCalled()
        expect(await step.confirm({ code: GOOD_CODE })).toMatchObject({ status: 'done' })
    })

    it('asks a person with no second factor for nothing of its own', async () => {
        const c = await client()
        expect(await c.startAuthenticator()).toEqual({ status: 'done', value: { secret: SECRET, uri: URI } })
        expect(session.startVerification).not.toHaveBeenCalled()
    })

    it('counts a user it cannot read again as holding a factor: a check, never a secret on the session alone', async () => {
        const c = await client()
        user.reload.mockRejectedValueOnce(new Error('network down'))
        // No factor to check: the check cannot be answered, and nothing is created.
        expect(await c.startAuthenticator()).toEqual({ status: 'refused', reason: 'failed' })
        expect(user.createTOTP).not.toHaveBeenCalled()
    })

    it('cancelling the check creates nothing, and a texted code is refused where only an app or backup code counts', async () => {
        phoneOnly()
        const c = await client()
        const step = confirming(await c.startAuthenticator())
        step.cancel()
        expect(await step.confirm({ code: GOOD_TEXT, kind: 'phone' })).toEqual({ status: 'refused', reason: 'failed' })
        expect(user.createTOTP).not.toHaveBeenCalled()
        // A step-up is answered with an app or backup code alone: a phone-only person is not offered a text.
        expect(await c.verify()).toEqual({ status: 'refused', reason: 'failed' })
    })

    it('a removal stays code-only for a person who holds an app and a phone, and refuses a texted code', async () => {
        user.totpEnabled = true
        user.phoneNumbers = [{ reservedForSecondFactor: true }]
        session.secondFactors = ['totp', 'backup_code', 'phone_code']
        const c = await client()
        const step = confirming(await c.removeAuthenticator())
        expect(step.needs).toEqual(['code'])
        expect(session.prepareSecondFactorVerification).not.toHaveBeenCalled()
        expect(await step.confirm({ code: GOOD_TEXT, kind: 'phone' })).toEqual({ status: 'refused', reason: 'failed' })
        expect(user.totpEnabled).toBe(true)
    })

    it('confirms only a secret this client created past its check, never one Clerk holds from elsewhere', async () => {
        phoneOnly()
        const c = await client()
        // A pending secret Clerk may hold (from an earlier page, or a call that skipped this one): not confirmed here.
        expect(await c.confirmAuthenticator(GOOD_CODE)).toEqual({ status: 'refused', reason: 'failed' })
        expect(user.verifyTOTP).not.toHaveBeenCalled()
        // Nor after a set-up whose check was cancelled, which created nothing.
        confirming(await c.startAuthenticator()).cancel()
        expect(await c.confirmAuthenticator(GOOD_CODE)).toEqual({ status: 'refused', reason: 'failed' })
        expect(user.verifyTOTP).not.toHaveBeenCalled()
        // Past the check, it is; and once confirmed, a second confirmation needs a new set-up.
        const step = confirming(await c.startAuthenticator())
        expect(await step.confirm({ code: GOOD_TEXT, kind: 'phone' })).toMatchObject({ status: 'done' })
        expect(await c.confirmAuthenticator(GOOD_CODE)).toMatchObject({ status: 'done' })
        expect(await c.confirmAuthenticator(GOOD_CODE)).toEqual({ status: 'refused', reason: 'failed' })
        expect(user.verifyTOTP).toHaveBeenCalledTimes(1)
    })

    it('checks a person whose backup codes Clerk still counts as a factor, and not one whose kept codes it does not', async () => {
        user.backupCodeEnabled = true
        session.secondFactors = ['backup_code']
        ;(user as { twoFactorEnabled?: unknown }).twoFactorEnabled = true
        try {
            const c = await client()
            const step = confirming(await c.startAuthenticator())
            expect(step.needs).toEqual(['code'])
            expect(user.createTOTP).not.toHaveBeenCalled()
            expect(await step.confirm({ code: GOOD_BACKUP, kind: 'backup' })).toMatchObject({ status: 'done' })
        } finally {
            delete (user as { twoFactorEnabled?: unknown }).twoFactorEnabled
        }
        const c = await client()
        expect(await c.startAuthenticator()).toMatchObject({ status: 'done' })
    })

    it('refuses a set-up when the signed-in person is gone once the user was read', async () => {
        const c = await client()
        user.reload.mockImplementationOnce(async () => {
            signedIn = false
            return user
        })
        expect(await c.startAuthenticator()).toEqual({ status: 'refused', reason: 'failed' })
        expect(user.createTOTP).not.toHaveBeenCalled()
    })

    it('refuses a confirmation when the signed-in person is gone once the user was read', async () => {
        const c = await client()
        expect((await c.startAuthenticator()).status).toBe('done')
        user.reload.mockImplementationOnce(async () => {
            signedIn = false
            return user
        })
        expect(await c.confirmAuthenticator(GOOD_CODE)).toEqual({ status: 'refused', reason: 'failed' })
        expect(user.verifyTOTP).not.toHaveBeenCalled()
    })

    it("answers Clerk's request to reverify the confirmation with a texted code too", async () => {
        phoneOnly()
        asks.verifyTOTP = ['second_factor']
        const c = await client()
        const gate = confirming(await c.startAuthenticator())
        expect(await gate.confirm({ code: GOOD_TEXT, kind: 'phone' })).toMatchObject({ status: 'done' })
        const clerks = confirming(await c.confirmAuthenticator(GOOD_CODE))
        expect(clerks.needs).toEqual(['phone-code'])
        expect(await clerks.confirm({ code: GOOD_TEXT, kind: 'phone' })).toMatchObject({ status: 'done' })
        expect(user.totpEnabled).toBe(true)
    })

    it('texts the code once the password moves a check to its second step, before asking for it', async () => {
        phoneOnly()
        asks.createTOTP = ['multi_factor']
        const c = await client()
        const gate = confirming(await c.startAuthenticator())
        const clerks = confirming(await gate.confirm({ code: GOOD_TEXT, kind: 'phone' }))
        // Clerk's multi-factor check of a phone-only person: the password first, then the code texted once it is taken.
        expect(clerks.needs).toEqual(['password'])
        session.prepareSecondFactorVerification.mockClear()
        const texted = confirming(await clerks.confirm({ password: GOOD_PASSWORD }))
        expect(texted.needs).toEqual(['phone-code'])
        expect(session.prepareSecondFactorVerification).toHaveBeenCalledTimes(1)
        expect(await texted.confirm({ code: GOOD_TEXT, kind: 'phone' })).toEqual({
            status: 'done',
            value: { secret: SECRET, uri: URI },
        })
    })

    it("answers Clerk's own request to reverify the set-up with a texted code, so a phone-only person is never stuck", async () => {
        phoneOnly()
        asks.createTOTP = ['second_factor']
        const c = await client()
        const gate = confirming(await c.startAuthenticator())
        // SSSB's check, then Clerk's own: both by text.
        const clerks = confirming(await gate.confirm({ code: GOOD_TEXT, kind: 'phone' }))
        expect(clerks.needs).toEqual(['phone-code'])
        expect(await clerks.confirm({ code: GOOD_TEXT, kind: 'phone' })).toEqual({
            status: 'done',
            value: { secret: SECRET, uri: URI },
        })
        expect(reverification.complete).toHaveBeenCalledTimes(1)
    })
})

describe('RealSecurityScreen and RealUserMenu', () => {
    const hooks = {
        reverificationOptions: [] as unknown[],
    }
    let root: Root
    let container: HTMLElement

    beforeEach(() => {
        ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
        hooks.reverificationOptions = []
        vi.resetModules()
        vi.doMock('@clerk/nextjs', () => ({
            useUser: () => ({ isLoaded: true, isSignedIn: true, user }),
            useSession: () => ({ isLoaded: true, isSignedIn: true, session }),
            useReverification: (
                fetcher: (call: () => Promise<unknown>) => Promise<unknown>,
                options: { onNeedsReverification: Parameters<typeof runReverified>[1] },
            ) => {
                hooks.reverificationOptions.push(options)
                // As Clerk: a check it wants goes to the handler the component gave, read when it is needed.
                return (call: () => Promise<unknown>) =>
                    runReverified(
                        () => fetcher(call),
                        (params) => options.onNeedsReverification(params),
                    )
            },
            useClerk: () => ({ signOut: vi.fn() }),
            useAuth: () => ({ isLoaded: true, sessionId: 'sess_1' }),
        }))
        container = document.createElement('div')
        document.body.append(container)
        root = createRoot(container)
    })
    afterEach(() => {
        act(() => root.unmount())
        container.remove()
        vi.doUnmock('@clerk/nextjs')
        vi.unstubAllGlobals()
    })

    const button = (id: string) => container.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)
    const click = (id: string) => act(async () => button(id)!.click())

    it("renders the kit's screen, hands Clerk a handler for every reverification, and removes after the proof", async () => {
        user.totpEnabled = true
        user.backupCodeEnabled = true
        const { RealSecurityScreen } = await import('./security-form')
        await act(async () => {
            root.render(
                <NextIntlClientProvider locale="en" messages={enFramework}>
                    <MantineProvider>
                        <RealSecurityScreen
                            initial={secondFactorState({ authenticator: true, phone: false, backupCodes: true })}
                        />
                    </MantineProvider>
                </NextIntlClientProvider>,
            )
        })
        expect(container.querySelector('[data-testid="security-screen"]')).not.toBeNull()
        // Clerk is always handed `onNeedsReverification`, which is what keeps its own modal shut.
        expect(hooks.reverificationOptions.length).toBeGreaterThan(0)
        for (const options of hooks.reverificationOptions)
            expect(typeof (options as { onNeedsReverification?: unknown }).onNeedsReverification).toBe('function')

        await click('security-remove')
        await click('security-remove-confirm')
        expect(container.querySelector('[data-testid="confirm-identity"]')).not.toBeNull()
        expect(user.disableTOTP).not.toHaveBeenCalled()
        const field = container.querySelector<HTMLInputElement>('[data-testid="confirm-identity-code"]')!
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, GOOD_CODE)
            field.dispatchEvent(new Event('input', { bubbles: true }))
        })
        await click('confirm-identity-submit')
        expect(user.disableTOTP).toHaveBeenCalledTimes(1)
        expect(container.querySelector('[data-testid="security-authenticator-status"]')?.textContent).toBe(
            enFramework.auth.securityAuthenticatorOff,
        )
    })

    it("hands an app's component the same client outside the screen, whose step-up checks a code over Clerk", async () => {
        user.totpEnabled = true
        const { useRealSecondFactorClient } = await import('./security-form')
        let client: import('../../ports/second-factor').SecondFactorClient | undefined
        function Harness() {
            client = useRealSecondFactorClient()
            return null
        }
        await act(async () => root.render(<Harness />))
        const step = await client!.verify()
        if (step.status !== 'confirm') throw new Error(`expected a confirm, got ${step.status}`)
        expect(step.needs).toEqual(['code'])
        expect(await step.confirm({ code: GOOD_CODE })).toEqual({ status: 'done', value: undefined })
        expect(session.attemptSecondFactorVerification).toHaveBeenCalledWith({ strategy: 'totp', code: GOOD_CODE })
        expect(session.getToken).toHaveBeenCalledWith({ skipCache: true })
    })

    it('hands a component that loads it with import() the same client through a bridge, and takes it back', async () => {
        user.totpEnabled = true
        const { RealSecondFactorClientBridge } = await import('./security-form')
        const clients: unknown[] = []
        const onClient = (client: unknown) => clients.push(client)
        await act(async () => root.render(<RealSecondFactorClientBridge onClient={onClient} />))
        expect(clients).toHaveLength(1)
        const client = clients[0] as import('../../ports/second-factor').SecondFactorClient
        expect((await client.verify()).status).toBe('confirm')
        await act(async () => root.render(<></>))
        expect(clients.at(-1)).toBeNull()
    })

    it('lets a pending person with an app give a code over Clerk, renews the token and asks the page again', async () => {
        user.totpEnabled = true
        user.backupCodeEnabled = true
        const { RealSecurityScreen } = await import('./security-form')
        const { SecurityScreenContext } = await import('../../components/auth/security-screen')
        const onChanged = vi.fn()
        const signInAgain = vi.fn()
        await act(async () => {
            root.render(
                <NextIntlClientProvider locale="en" messages={enFramework}>
                    <MantineProvider>
                        <SecurityScreenContext.Provider value={{ pending: { returnTo: '/en/dashboard', signInAgain } }}>
                            <RealSecurityScreen
                                initial={secondFactorState({ authenticator: true, phone: false, backupCodes: true })}
                                onChanged={onChanged}
                            />
                        </SecurityScreenContext.Provider>
                    </MantineProvider>
                </NextIntlClientProvider>,
            )
        })
        await click('security-verify')
        expect(session.startVerification).toHaveBeenCalledWith({ level: 'second_factor' })
        await type('confirm-identity-code', GOOD_CODE)
        await click('confirm-identity-submit')
        expect(session.attemptSecondFactorVerification).toHaveBeenCalledWith({ strategy: 'totp', code: GOOD_CODE })
        expect(session.getToken).toHaveBeenCalledWith({ skipCache: true })
        expect(onChanged).toHaveBeenCalledTimes(1)
        expect(signInAgain).not.toHaveBeenCalled()
    })

    async function renderScreen(state = secondFactorState({ authenticator: false, phone: false, backupCodes: false })) {
        const { RealSecurityScreen } = await import('./security-form')
        await act(async () => {
            root.render(
                <NextIntlClientProvider locale="en" messages={enFramework}>
                    <MantineProvider>
                        <RealSecurityScreen initial={state} />
                    </MantineProvider>
                </NextIntlClientProvider>,
            )
        })
    }
    const type = (id: string, value: string) =>
        act(async () => {
            const field = container.querySelector<HTMLInputElement>(`[data-testid="${id}"]`)!
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
            field.dispatchEvent(new Event('input', { bubbles: true }))
        })

    it("shows Clerk's request for a fresh check as the screen's own step, and carries the call on after it", async () => {
        // As Clerk sends it for a thrown call: no level. A person with no second factor yet is asked for the password.
        user.createTOTP.mockImplementationOnce(async () => {
            throw new NeedsCheck(undefined)
        })
        await renderScreen()
        await click('security-set-up')
        expect(container.querySelector('[data-testid="confirm-identity"]')).not.toBeNull()
        expect(container.querySelector('[data-testid="confirm-identity-code"]')).toBeNull()
        expect(user.pendingSecret).toBe(false)
        await type('confirm-identity-password', GOOD_PASSWORD)
        await click('confirm-identity-submit')
        expect(reverification.complete).toHaveBeenCalledTimes(1)
        expect(container.querySelector('[data-testid="security-secret"]')?.textContent).toContain(SECRET)
    })

    it("cancelling the screen's step cancels Clerk's request, and nothing is set up", async () => {
        asks.createTOTP = ['second_factor']
        await renderScreen()
        await click('security-set-up')
        await click('confirm-identity-cancel')
        expect(reverification.cancel).toHaveBeenCalledTimes(1)
        expect(user.pendingSecret).toBe(false)
        expect(container.querySelector('[data-testid="security-set-up"]')).not.toBeNull()
    })

    it("offers the menu's security entry only with a securityHref, and goes there", async () => {
        const assign = vi.fn()
        vi.stubGlobal('location', { ...window.location, assign })
        const { RealUserMenu } = await import('./user-menu')
        const menuUser = { name: 'Ada Lane', email: 'ada@example.test' }
        const render = (securityHref?: string) =>
            act(async () => {
                root.render(
                    <NextIntlClientProvider locale="en" messages={enFramework}>
                        <MantineProvider>
                            <RealUserMenu
                                user={menuUser as never}
                                signedOutHref="/en/signin"
                                {...(securityHref ? { securityHref } : {})}
                            />
                        </MantineProvider>
                    </NextIntlClientProvider>,
                )
            })
        const open = async () => {
            const trigger = container.querySelector<HTMLButtonElement>('button')!
            await act(async () => trigger.click())
        }
        await render()
        await open()
        expect(document.querySelector('[data-testid="menu-security"]')).toBeNull()
        await render('/en/security')
        await open()
        const entry = document.querySelector<HTMLElement>('[data-testid="menu-security"]')
        expect(entry).not.toBeNull()
        await act(async () => entry!.click())
        expect(assign).toHaveBeenCalledWith('/en/security')
    })
})

describe('the reverification table, which the fake walks the same way (SSSB’s model of Clerk)', () => {
    it.each(REVERIFICATION_SCENARIOS.map((row) => [scenarioName(row), row] as const))('%s', async (_, row) => {
        user.totpEnabled = row.person === 'authenticator'
        user.backupCodeEnabled = row.person === 'authenticator'
        const age = SESSION_AGE_MINUTES[row.age]
        windowModel = { minutes: 10, firstFactorAge: age, secondFactorAge: age }
        const walked = await walk(await client(), row.action, (needs) =>
            needs.includes('password') ? { password: GOOD_PASSWORD } : { code: GOOD_CODE },
        )
        expect(walked).toEqual({ asked: row.asks, ended: 'done' })
    })
})
