import { describe, expect, it } from 'vitest'
import { secondFactorState } from '../core/second-factor'
import type { AuthUser } from '../ports/auth'
import { ForbiddenError, SecondFactorStepUpError } from '../ports/errors'
import { requireRecentSecondFactor } from './second-factor'

const ENROLLED = secondFactorState({ authenticator: true, phone: false, backupCodes: true })
const PERSON: AuthUser = {
    id: 'user_1',
    name: 'Pat',
    email: 'pat@example.test',
    emailVerified: true,
    locale: 'en',
    role: 'member',
    tenantSlug: 'harbor',
    orgSlug: 'depot',
    restricted: false,
}
const passed = (ageMinutes: number): AuthUser => ({
    ...PERSON,
    secondFactor: ENROLLED,
    sessionSecondFactor: { ageMinutes },
})

/** What the helper threw for `user`, or null. */
function refusal(user: AuthUser, maxAgeMinutes: number): SecondFactorStepUpError | null {
    try {
        requireRecentSecondFactor(user, { maxAgeMinutes })
        return null
    } catch (error) {
        if (error instanceof SecondFactorStepUpError) return error
        throw error
    }
}

describe('a step-up before a sensitive action (safeinsights/sssb#421)', () => {
    it('passes a session that passed a second factor within the age, the bound included', () => {
        expect(refusal(passed(0), 10)).toBeNull()
        expect(refusal(passed(10), 10)).toBeNull()
        expect(refusal(passed(0), 0)).toBeNull()
    })

    it('refuses an older one, with the age it asks for, as a 403 a route mapper already knows', () => {
        const refused = refusal(passed(11), 10)
        expect(refused).toBeInstanceOf(ForbiddenError)
        expect(refused).toMatchObject({ maxAgeMinutes: 10, enrol: false })
    })

    it('refuses a session that passed none, and never takes what is set up for what was passed', () => {
        expect(refusal({ ...PERSON, secondFactor: ENROLLED }, 1440)).toMatchObject({ enrol: false })
        // A verification the provider counted for a person with nothing set up (an emailed new-device code) is none.
        expect(refusal({ ...PERSON, sessionSecondFactor: { ageMinutes: 0 } }, 10)).toMatchObject({ enrol: true })
    })

    it('passes a phone-only person on a fresh check, and sends them to set up an app when it is stale', () => {
        const phone = secondFactorState({ authenticator: false, phone: true, backupCodes: false })
        expect(refusal({ ...PERSON, secondFactor: phone, sessionSecondFactor: { ageMinutes: 0 } }, 10)).toBeNull()
        // A step-up can ask only for an authenticator code or a backup code.
        expect(refusal({ ...PERSON, secondFactor: phone, sessionSecondFactor: { ageMinutes: 20 } }, 10)).toMatchObject({
            enrol: true,
        })
        expect(refusal(passed(20), 10)).toMatchObject({ enrol: false })
    })

    it('tells a person with nothing set up to set one up first', () => {
        expect(refusal(PERSON, 10)).toMatchObject({ maxAgeMinutes: 10, enrol: true })
    })

    it('refuses a session older than the authenticator app however fresh its code, to sign in again (#806)', () => {
        const stale = { ...passed(0), sessionPredatesSecondFactor: true }
        const refused = refusal(stale, 10)
        expect(refused).toBeInstanceOf(ForbiddenError)
        expect(refused).toMatchObject({ maxAgeMinutes: 10, enrol: false, signInAgain: true })
        // One begun after it passes as before, and so does one the adapter says nothing about (the simulated one).
        expect(refusal({ ...passed(0), sessionPredatesSecondFactor: false }, 10)).toBeNull()
        expect(refusal(passed(0), 10)).toBeNull()
        // Anything else the field holds is read as predating: fail-closed.
        expect(refusal({ ...passed(0), sessionPredatesSecondFactor: 'no' as unknown as boolean }, 10)).toMatchObject({
            signInAgain: true,
        })
        // A stale code is no reason to ask for a code first: no code would get this session past.
        expect(refusal({ ...stale, sessionSecondFactor: { ageMinutes: 30 } }, 10)).toMatchObject({ signInAgain: true })
    })

    it('refuses a phone-only session older than the phone, however fresh its texted code (#806)', () => {
        const phone = secondFactorState({ authenticator: false, phone: true, backupCodes: false })
        const user = { ...PERSON, secondFactor: phone, sessionSecondFactor: { ageMinutes: 0 } }
        expect(refusal({ ...user, sessionPredatesSecondFactor: true }, 10)).toMatchObject({
            enrol: false,
            signInAgain: true,
        })
        expect(refusal({ ...user, sessionPredatesSecondFactor: false }, 10)).toBeNull()
    })

    it('says nothing of signing in again to a person with no factor, who sets one up first', () => {
        expect(refusal({ ...PERSON, sessionPredatesSecondFactor: true }, 10)).toMatchObject({
            enrol: true,
            signInAgain: false,
        })
    })

    it('refuses a bound that is not a whole number of minutes in a day as a programming error, never a 403', () => {
        for (const bad of [-1, 1.5, 1441, Number.NaN, Number.POSITIVE_INFINITY]) {
            expect(() => requireRecentSecondFactor(passed(0), { maxAgeMinutes: bad }), String(bad)).toThrow(
                /maxAgeMinutes must be a whole number from 0 to 1440/,
            )
            expect(() => requireRecentSecondFactor(passed(0), { maxAgeMinutes: bad })).not.toThrow(ForbiddenError)
        }
    })
})
