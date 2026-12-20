import { APP_SLUG } from '@sssb/app-config/identity'
import { describe, expect, it } from 'vitest'
import { formatBackupCode, NO_SECOND_FACTOR } from '../core/second-factor'
import { hotp, base32Decode, totpCode, totpStep } from '../core/totp'
import type { SecondFactorChallenge, SecondFactorClient, SecondFactorOutcome } from '../ports/second-factor'
import { LOCKOUT_MS, MAX_FAILED_ATTEMPTS } from '../adapters/fake/second-factor-store'
import {
    REVERIFICATION_SCENARIOS,
    SESSION_AGE_MINUTES,
    scenarioName,
    walk,
} from '../adapters/reverification.test.table'
import { createDemoSecondFactors } from './second-factors'

const START = 1_700_000_000_000
const STEP_MS = 30_000

/** A seeded, deterministic byte source (mulberry32): the same run always draws the same secrets and codes. */
function seeded(seed: number): (length: number) => Uint8Array {
    let a = seed
    return (length) => {
        const out = new Uint8Array(length)
        for (let i = 0; i < length; i++) {
            a = (a + 0x6d2b79f5) | 0
            let t = Math.imul(a ^ (a >>> 15), 1 | a)
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
            out[i] = (((t ^ (t >>> 14)) >>> 0) & 0xff) >>> 0
        }
        return out
    }
}

function setup() {
    const clock = { now: START }
    const store = createDemoSecondFactors({ now: () => clock.now, random: seeded(7), issuer: 'demo-issuer' })
    const ana = { id: 'ana', email: 'ana@example.test' }
    const ben = { id: 'ben', email: 'ben@example.test' }
    const session: { user: { id: string; email: string } | null } = { user: ana }
    const client = store.client(() => session.user)
    // Their sign-ins, which start each session's reverification window.
    store.endSession(ana.id)
    store.endSession(ben.id)
    return { clock, store, ana, ben, session, client }
}

type Setup = ReturnType<typeof setup>

/** Enrols the signed-in person through the client; returns the secret and the backup codes. */
async function enrol(s: Setup): Promise<{ secret: string; backupCodes: readonly string[] }> {
    const started = await s.client.startAuthenticator()
    if (started.status !== 'done') throw new Error('start was not done')
    const { secret } = started.value
    const confirmed = await s.client.confirmAuthenticator(totpCode(secret, s.clock.now))
    if (confirmed.status !== 'done') throw new Error('confirm was not done')
    return { secret, backupCodes: confirmed.value.backupCodes }
}

/** Moves the clock to the next time step, where the next code is good. */
function nextStep(s: Setup): void {
    s.clock.now += STEP_MS
}

/** A six-digit code that is none of the codes good for `secret` around `at`. */
function wrongCode(secret: string, at: number): string {
    const bytes = base32Decode(secret)!
    const good = [-1, 0, 1].map((d) => hotp(bytes, totpStep(at) + d))
    for (let n = 0; n < 1000; n++) {
        const code = String(n).padStart(6, '0')
        if (!good.includes(code)) return code
    }
    throw new Error('no wrong code')
}

function asConfirm<T>(challenge: SecondFactorChallenge<T>): Extract<SecondFactorOutcome<T>, { status: 'confirm' }> {
    if (challenge.status !== 'confirm') throw new Error(`expected confirm, got ${challenge.status}`)
    return challenge
}

describe('setting up', () => {
    it('starts a pending secret that is no factor until a code confirms it', async () => {
        const s = setup()
        const started = await s.client.startAuthenticator()
        expect(started.status).toBe('done')
        if (started.status !== 'done') return
        expect(started.value.secret).toMatch(/^[A-Z2-7]{32}$/)
        expect(started.value.uri).toContain('otpauth://totp/demo-issuer:ana%40example.test')
        expect(started.value.uri).toContain(`secret=${started.value.secret}`)
        expect(s.store.state('ana')).toEqual(NO_SECOND_FACTOR)
        expect(s.store.signInChallenge('ana')).toBeNull()
        expect(s.store.currentCode('ana')).toBeNull()
    })

    it('uses the app slug as the issuer by default', async () => {
        const store = createDemoSecondFactors({ now: () => START, random: seeded(1) })
        store.endSession('ana')
        const started = await store.client(() => ({ id: 'ana', email: 'a@example.test' })).startAuthenticator()
        expect(started.status === 'done' && started.value.uri.startsWith(`otpauth://totp/${APP_SLUG}:`)).toBe(true)
    })

    it('confirms with the pending secret code and hands out the backup codes once', async () => {
        const s = setup()
        const { backupCodes } = await enrol(s)
        expect(backupCodes).toHaveLength(10)
        expect(new Set(backupCodes).size).toBe(10)
        expect(s.store.state('ana')).toEqual({ factors: ['authenticator'], backupCodes: true })
        expect(s.store.signInChallenge('ana')).toEqual({ factors: ['authenticator', 'backup'] })
        expect(await s.client.read()).toEqual({ factors: ['authenticator'], backupCodes: true })
    })

    it('a wrong code leaves the pending secret in place and counts', async () => {
        const s = setup()
        const started = await s.client.startAuthenticator()
        if (started.status !== 'done') throw new Error('start')
        const { secret } = started.value
        expect(await s.client.confirmAuthenticator(wrongCode(secret, s.clock.now))).toEqual({
            status: 'refused',
            reason: 'invalid-code',
        })
        expect(s.store.state('ana')).toEqual(NO_SECOND_FACTOR)
        expect((await s.client.confirmAuthenticator(totpCode(secret, s.clock.now))).status).toBe('done')
        expect(s.store.state('ana').factors).toEqual(['authenticator'])
    })

    it('confirming with nothing pending is an invalid code, and a second start is refused once enrolled', async () => {
        const s = setup()
        expect(await s.client.confirmAuthenticator('123456')).toEqual({ status: 'refused', reason: 'invalid-code' })
        await enrol(s)
        expect(await s.client.startAuthenticator()).toEqual({ status: 'refused', reason: 'failed' })
        expect(await s.client.confirmAuthenticator('123456')).toEqual({ status: 'refused', reason: 'failed' })
    })

    it('starting again replaces the pending secret', async () => {
        const s = setup()
        const first = await s.client.startAuthenticator()
        const second = await s.client.startAuthenticator()
        if (first.status !== 'done' || second.status !== 'done') throw new Error('start')
        expect(second.value.secret).not.toBe(first.value.secret)
        expect(await s.client.confirmAuthenticator(totpCode(first.value.secret, s.clock.now))).toEqual({
            status: 'refused',
            reason: 'invalid-code',
        })
        expect((await s.client.confirmAuthenticator(totpCode(second.value.secret, s.clock.now))).status).toBe('done')
    })

    it('locks a person out after 5 wrong codes for 5 minutes, then recovers', async () => {
        const s = setup()
        const started = await s.client.startAuthenticator()
        if (started.status !== 'done') throw new Error('start')
        const { secret } = started.value
        const bad = wrongCode(secret, s.clock.now)
        for (let i = 0; i < 4; i++) {
            expect(await s.client.confirmAuthenticator(bad)).toEqual({ status: 'refused', reason: 'invalid-code' })
        }
        // The fifth wrong code is itself a wrong code, and locks.
        expect(await s.client.confirmAuthenticator(bad)).toEqual({ status: 'refused', reason: 'invalid-code' })
        // Locked: even the right code is refused, without being looked at.
        expect(await s.client.confirmAuthenticator(totpCode(secret, s.clock.now))).toEqual({
            status: 'refused',
            reason: 'too-many-attempts',
        })
        s.clock.now += LOCKOUT_MS - 1
        expect(await s.client.confirmAuthenticator(totpCode(secret, s.clock.now))).toEqual({
            status: 'refused',
            reason: 'too-many-attempts',
        })
        s.clock.now += 1
        expect((await s.client.confirmAuthenticator(totpCode(secret, s.clock.now))).status).toBe('done')
    })

    it('a right code resets the count of wrong ones', async () => {
        const s = setup()
        const { secret } = await enrol(s)
        for (let round = 0; round < 3; round++) {
            nextStep(s)
            const bad = wrongCode(secret, s.clock.now)
            for (let i = 0; i < 4; i++) s.store.verifySignIn('ana', 'authenticator', bad)
            expect(s.store.verifySignIn('ana', 'authenticator', totpCode(secret, s.clock.now))).toBe('ok')
        }
    })
})

describe('the replay floor', () => {
    it('refuses a code at or before the last accepted step, and takes the next one', async () => {
        const s = setup()
        const { secret } = await enrol(s)
        // Enrolment accepted this step's code: it, and the previous step's, are used up.
        const same = totpCode(secret, s.clock.now)
        expect(s.store.verifySignIn('ana', 'authenticator', same)).toBe('invalid-code')
        expect(s.store.verifySignIn('ana', 'authenticator', totpCode(secret, s.clock.now - STEP_MS))).toBe(
            'invalid-code',
        )
        nextStep(s)
        const fresh = totpCode(secret, s.clock.now)
        expect(s.store.verifySignIn('ana', 'authenticator', fresh)).toBe('ok')
        // The accepted code cannot be used again, in the same step or the step after (still inside its window).
        expect(s.store.verifySignIn('ana', 'authenticator', fresh)).toBe('invalid-code')
        nextStep(s)
        expect(s.store.verifySignIn('ana', 'authenticator', fresh)).toBe('invalid-code')
    })

    it('holds for a removal: a code a sign-in just used is no proof', async () => {
        const s = setup()
        const { secret } = await enrol(s)
        nextStep(s)
        const code = totpCode(secret, s.clock.now)
        expect(s.store.verifySignIn('ana', 'authenticator', code)).toBe('ok')
        const removal = asConfirm(await s.client.removeAuthenticator())
        expect(await removal.confirm({ code })).toEqual({ status: 'refused', reason: 'invalid-code' })
        expect(s.store.state('ana').factors).toEqual(['authenticator'])
    })

    it('currentCode is the next unused step, which the app would show, and it is accepted', async () => {
        const s = setup()
        const { secret } = await enrol(s)
        // The current step is used up by the enrolment: the readout moves on to the next.
        expect(s.store.currentCode('ana')).toBe(totpCode(secret, s.clock.now + STEP_MS))
        nextStep(s)
        expect(s.store.currentCode('ana')).toBe(totpCode(secret, s.clock.now))
        expect(s.store.verifySignIn('ana', 'authenticator', s.store.currentCode('ana')!)).toBe('ok')
    })

    it('currentCode is the current step when nothing was used yet at it', async () => {
        const s = setup()
        const { secret } = await enrol(s)
        s.clock.now += 3 * STEP_MS
        expect(s.store.currentCode('ana')).toBe(totpCode(secret, s.clock.now))
    })
})

describe("the session's second factor", () => {
    it('a step-up asks for a code, and once one is taken the session passed one now', async () => {
        const s = setup()
        const { secret } = await enrol(s)
        expect(s.store.passedAt('ana')).toBeNull()
        nextStep(s)
        const step = asConfirm(await s.client.verify())
        expect(step.needs).toEqual(['code'])
        expect(await step.confirm({ code: wrongCode(secret, s.clock.now) })).toEqual({
            status: 'refused',
            reason: 'invalid-code',
        })
        expect(s.store.passedAt('ana')).toBeNull()
        expect(await step.confirm({ code: totpCode(secret, s.clock.now) })).toEqual({
            status: 'done',
            value: undefined,
        })
        expect(s.store.passedAt('ana')).toBe(s.clock.now)
        expect(s.store.passedAt('ben')).toBeNull()
    })

    it("a sign-in's second step passes one too, and a sign-out, a reset or an erasure forgets it", async () => {
        const s = setup()
        const { secret } = await enrol(s)
        nextStep(s)
        expect(s.store.verifySignIn('ana', 'authenticator', totpCode(secret, s.clock.now))).toBe('ok')
        expect(s.store.passedAt('ana')).toBe(s.clock.now)
        s.store.endSession('ana')
        expect(s.store.passedAt('ana')).toBeNull()
        nextStep(s)
        s.store.verifySignIn('ana', 'authenticator', totpCode(secret, s.clock.now))
        s.store.forget('ana')
        expect(s.store.passedAt('ana')).toBeNull()
    })

    it("the world's control stands in for a sign-in only for a person with a factor set up", async () => {
        const s = setup()
        s.store.standIn('ana')
        expect(s.store.passedAt('ana')).toBeNull()
        await enrol(s)
        s.store.standIn('ana')
        expect(s.store.passedAt('ana')).toBe(s.clock.now)
        expect(s.store.passedAt('ben')).toBeNull()
    })

    it("the code a removal or a renewal takes is the session's fresh check, as the fake's route counts it", async () => {
        const s = setup()
        const { secret } = await enrol(s)
        nextStep(s)
        const renewal = asConfirm(await s.client.regenerateBackupCodes())
        await renewal.confirm({ code: totpCode(secret, s.clock.now) })
        expect(s.store.passedAt('ana')).toBe(s.clock.now)
        nextStep(s)
        const removal = asConfirm(await s.client.removeAuthenticator())
        await removal.confirm({ code: totpCode(secret, s.clock.now) })
        expect(s.store.passedAt('ana')).toBe(s.clock.now)
    })

    it('a person with nothing set up is refused a step-up, and passes nothing', async () => {
        const s = setup()
        expect(await s.client.verify()).toEqual({ status: 'refused', reason: 'failed' })
        expect(s.store.passedAt('ana')).toBeNull()
        s.session.user = null
        expect(await s.client.verify()).toEqual({ status: 'refused', reason: 'failed' })
    })
})

describe('removing and renewing always ask first', () => {
    it('removal answers confirm, changes nothing until a right proof, and takes a wrong one then a right one', async () => {
        const s = setup()
        const { secret } = await enrol(s)
        nextStep(s)
        const first = await s.client.removeAuthenticator()
        const removal = asConfirm(first)
        expect(removal.needs).toEqual(['code'])
        expect(s.store.state('ana').factors).toEqual(['authenticator'])
        expect(await removal.confirm({ code: wrongCode(secret, s.clock.now) })).toEqual({
            status: 'refused',
            reason: 'invalid-code',
        })
        expect(s.store.state('ana').factors).toEqual(['authenticator'])
        // The same continuation takes a later right code.
        expect(await removal.confirm({ code: totpCode(secret, s.clock.now) })).toEqual({
            status: 'done',
            value: undefined,
        })
        expect(s.store.state('ana')).toEqual(NO_SECOND_FACTOR)
        expect(s.store.signInChallenge('ana')).toBeNull()
    })

    it('regeneration answers confirm, then replaces the whole set', async () => {
        const s = setup()
        const { secret, backupCodes } = await enrol(s)
        nextStep(s)
        const renewal = asConfirm(await s.client.regenerateBackupCodes())
        expect(renewal.needs).toEqual(['code'])
        // Nothing changed yet: an old code is still good.
        expect(await renewal.confirm({ code: wrongCode(secret, s.clock.now) })).toEqual({
            status: 'refused',
            reason: 'invalid-code',
        })
        const done = await renewal.confirm({ code: totpCode(secret, s.clock.now) })
        expect(done.status).toBe('done')
        if (done.status !== 'done') return
        expect(done.value.backupCodes).toHaveLength(10)
        for (const old of backupCodes) expect(done.value.backupCodes).not.toContain(old)
        // The old set is gone; the new one works.
        expect(s.store.verifySignIn('ana', 'backup', backupCodes[0]!)).toBe('invalid-code')
        expect(s.store.verifySignIn('ana', 'backup', done.value.backupCodes[0]!)).toBe('ok')
        expect(s.store.state('ana')).toEqual({ factors: ['authenticator'], backupCodes: true })
    })

    it('never answers done first, and cancel is a no-op', async () => {
        const s = setup()
        await enrol(s)
        const removal = asConfirm(await s.client.removeAuthenticator())
        const renewal = asConfirm(await s.client.regenerateBackupCodes())
        removal.cancel()
        renewal.cancel()
        expect(s.store.state('ana').factors).toEqual(['authenticator'])
        // A cancelled continuation is still just a continuation: nothing was torn down.
        nextStep(s)
        expect((await removal.confirm({ code: 'nope' })).status).toBe('refused')
    })

    it('refuses to start without an authenticator (failed) and while locked out (too-many-attempts)', async () => {
        const s = setup()
        expect(await s.client.removeAuthenticator()).toEqual({ status: 'refused', reason: 'failed' })
        expect(await s.client.regenerateBackupCodes()).toEqual({ status: 'refused', reason: 'failed' })
        const { secret } = await enrol(s)
        nextStep(s)
        const removal = asConfirm(await s.client.removeAuthenticator())
        const bad = wrongCode(secret, s.clock.now)
        for (let i = 0; i < 5; i++) await removal.confirm({ code: bad })
        expect(await s.client.removeAuthenticator()).toEqual({ status: 'refused', reason: 'too-many-attempts' })
        expect(await s.client.regenerateBackupCodes()).toEqual({ status: 'refused', reason: 'too-many-attempts' })
        // The held continuation is refused too, even with the right code.
        expect(await removal.confirm({ code: totpCode(secret, s.clock.now) })).toEqual({
            status: 'refused',
            reason: 'too-many-attempts',
        })
        s.clock.now += LOCKOUT_MS
        expect(asConfirm(await s.client.removeAuthenticator()).status).toBe('confirm')
        expect((await removal.confirm({ code: totpCode(secret, s.clock.now) })).status).toBe('done')
    })
})

describe('backup codes', () => {
    it('a backup code is a proof, consumed on use, in any typed form', async () => {
        const s = setup()
        const { backupCodes } = await enrol(s)
        const renewal = asConfirm(await s.client.regenerateBackupCodes())
        const code = backupCodes[0]!
        const typed = `${code.slice(0, 5)}-${code.slice(5)}`.toUpperCase()
        const done = await renewal.confirm({ code: typed, kind: 'backup' })
        expect(done.status).toBe('done')
        // Replaced as a whole, so the spent code is not in the new set either way, and is refused if tried again.
        expect(s.store.verifySignIn('ana', 'backup', code)).toBe('invalid-code')
    })

    it('is refused the second time it is used', async () => {
        const s = setup()
        const { backupCodes } = await enrol(s)
        expect(s.store.verifySignIn('ana', 'backup', backupCodes[0]!)).toBe('ok')
        expect(s.store.verifySignIn('ana', 'backup', backupCodes[0]!)).toBe('invalid-code')
        expect(s.store.verifySignIn('ana', 'backup', backupCodes[1]!)).toBe('ok')
    })

    it('a code that is not six digits is taken as a backup code whatever kind says', async () => {
        const s = setup()
        const { backupCodes } = await enrol(s)
        expect(s.store.verifySignIn('ana', 'authenticator', backupCodes[2]!)).toBe('ok')
        expect(s.store.verifySignIn('ana', 'authenticator', backupCodes[2]!)).toBe('invalid-code')
    })

    it('kind backup never takes an authenticator code', async () => {
        const s = setup()
        const { secret } = await enrol(s)
        nextStep(s)
        expect(s.store.verifySignIn('ana', 'backup', totpCode(secret, s.clock.now))).toBe('invalid-code')
        expect(s.store.verifySignIn('ana', 'authenticator', totpCode(secret, s.clock.now))).toBe('ok')
    })

    it('spending the last code leaves the authenticator alone, and the challenge offers it only', async () => {
        const s = setup()
        const { backupCodes } = await enrol(s)
        for (const code of backupCodes) expect(s.store.verifySignIn('ana', 'backup', code)).toBe('ok')
        expect(s.store.state('ana')).toEqual({ factors: ['authenticator'], backupCodes: false })
        expect(s.store.signInChallenge('ana')).toEqual({ factors: ['authenticator'] })
    })

    it('removing the last factor ends the backup codes, and a new enrolment has a new set; the old never work', async () => {
        const s = setup()
        const first = await enrol(s)
        nextStep(s)
        const removal = asConfirm(await s.client.removeAuthenticator())
        expect((await removal.confirm({ code: totpCode(first.secret, s.clock.now) })).status).toBe('done')
        expect(s.store.state('ana')).toEqual(NO_SECOND_FACTOR)
        nextStep(s)
        const second = await enrol(s)
        expect(second.secret).not.toBe(first.secret)
        expect(second.backupCodes).toHaveLength(10)
        for (const old of first.backupCodes) expect(second.backupCodes).not.toContain(old)
        // Four tries stay under the limit of five wrong codes.
        for (const old of first.backupCodes.slice(0, 4)) {
            expect(s.store.verifySignIn('ana', 'backup', old)).toBe('invalid-code')
        }
        expect(s.store.verifySignIn('ana', 'backup', second.backupCodes[0]!)).toBe('ok')
        expect(s.store.state('ana')).toEqual({ factors: ['authenticator'], backupCodes: true })
    })
})

describe('verifySignIn and signInChallenge', () => {
    it('signInChallenge is null without an authenticator, even with a pending secret', async () => {
        const s = setup()
        expect(s.store.signInChallenge('ana')).toBeNull()
        await s.client.startAuthenticator()
        expect(s.store.signInChallenge('ana')).toBeNull()
    })

    it('a person with no authenticator is asked for nothing', () => {
        const s = setup()
        expect(s.store.verifySignIn('ana', 'authenticator', '000000')).toBe('ok')
    })

    it('takes a right code once, refuses a wrong one, counts them, and locks for 5 minutes', async () => {
        const s = setup()
        const { secret } = await enrol(s)
        nextStep(s)
        const bad = wrongCode(secret, s.clock.now)
        for (let i = 0; i < 5; i++) expect(s.store.verifySignIn('ana', 'authenticator', bad)).toBe('invalid-code')
        const right = totpCode(secret, s.clock.now)
        expect(s.store.verifySignIn('ana', 'authenticator', right)).toBe('too-many-attempts')
        expect(s.store.verifySignIn('ana', 'backup', 'whatever')).toBe('too-many-attempts')
        s.clock.now += LOCKOUT_MS
        expect(s.store.verifySignIn('ana', 'authenticator', totpCode(secret, s.clock.now))).toBe('ok')
    })

    it("a lockout is one person's: another person is unaffected", async () => {
        const s = setup()
        const { secret } = await enrol(s)
        s.session.user = s.ben
        const other = await enrol(s)
        nextStep(s)
        const bad = wrongCode(secret, s.clock.now)
        for (let i = 0; i < 5; i++) s.store.verifySignIn('ana', 'authenticator', bad)
        expect(s.store.verifySignIn('ana', 'authenticator', totpCode(secret, s.clock.now))).toBe('too-many-attempts')
        expect(s.store.verifySignIn('ben', 'authenticator', totpCode(other.secret, s.clock.now))).toBe('ok')
    })

    it('an empty code is a wrong code and counts', async () => {
        const s = setup()
        await enrol(s)
        expect(s.store.verifySignIn('ana', 'authenticator', '')).toBe('invalid-code')
        expect(s.store.verifySignIn('ana', 'backup', '   ')).toBe('invalid-code')
    })
})

describe('the client acts on who() at call time', () => {
    it('refuses `failed` for every call when signed out', async () => {
        const s = setup()
        await enrol(s)
        s.session.user = null
        const failed = { status: 'refused', reason: 'failed' }
        expect(await s.client.startAuthenticator()).toEqual(failed)
        expect(await s.client.confirmAuthenticator('123456')).toEqual(failed)
        expect(await s.client.removeAuthenticator()).toEqual(failed)
        expect(await s.client.regenerateBackupCodes()).toEqual(failed)
        expect(await s.client.read()).toEqual(NO_SECOND_FACTOR)
        expect(s.store.state('ana').factors).toEqual(['authenticator'])
    })

    it('a continuation held past a switch of person changes nothing for the first person, and nothing for the second', async () => {
        const s = setup()
        const ana = await enrol(s)
        s.session.user = s.ben
        const bens = await enrol(s)
        nextStep(s)
        s.session.user = s.ana
        const removal = asConfirm(await s.client.removeAuthenticator())
        s.session.user = s.ben
        // Ana's right code, offered while Ben is who(): it is Ben's call, and it is not Ben's code.
        expect(await removal.confirm({ code: totpCode(ana.secret, s.clock.now) })).toEqual({
            status: 'refused',
            reason: 'invalid-code',
        })
        expect(s.store.state('ana').factors).toEqual(['authenticator'])
        expect(s.store.state('ben').factors).toEqual(['authenticator'])
        // And it acts on Ben, not on the person it was started for, once Ben's own proof is given.
        expect((await removal.confirm({ code: totpCode(bens.secret, s.clock.now) })).status).toBe('done')
        expect(s.store.state('ben')).toEqual(NO_SECOND_FACTOR)
        expect(s.store.state('ana').factors).toEqual(['authenticator'])
    })

    it('a continuation held past a sign-out acts on nobody', async () => {
        const s = setup()
        const { secret } = await enrol(s)
        nextStep(s)
        const removal = asConfirm(await s.client.removeAuthenticator())
        s.session.user = null
        expect(await removal.confirm({ code: totpCode(secret, s.clock.now) })).toEqual({
            status: 'refused',
            reason: 'failed',
        })
        s.session.user = s.ana
        expect(s.store.state('ana').factors).toEqual(['authenticator'])
        expect((await removal.confirm({ code: totpCode(secret, s.clock.now) })).status).toBe('done')
    })

    it("two clients over one store see each other's changes, each person only their own", async () => {
        const s = setup()
        const benClient: SecondFactorClient = s.store.client(() => s.ben)
        await enrol(s)
        expect(await benClient.read()).toEqual(NO_SECOND_FACTOR)
        expect(await s.client.read()).toEqual({ factors: ['authenticator'], backupCodes: true })
    })

    it("never returns a person's data for another id", async () => {
        const s = setup()
        await enrol(s)
        for (const id of ['ben', 'ANA', 'ana ', '', '__proto__', 'constructor', 'toString']) {
            expect(s.store.state(id)).toEqual(NO_SECOND_FACTOR)
            expect(s.store.signInChallenge(id)).toBeNull()
            expect(s.store.currentCode(id)).toBeNull()
        }
    })
})

describe('subscribe and reset', () => {
    it('calls subscribers on every change, and not after unsubscribing', async () => {
        const s = setup()
        let calls = 0
        const unsubscribe = s.store.subscribe(() => calls++)
        await s.client.read()
        expect(calls).toBe(0)
        const started = await s.client.startAuthenticator()
        if (started.status !== 'done') throw new Error('start')
        expect(calls).toBe(1)
        await s.client.confirmAuthenticator(totpCode(started.value.secret, s.clock.now))
        expect(calls).toBe(2)
        nextStep(s)
        s.store.verifySignIn('ana', 'authenticator', totpCode(started.value.secret, s.clock.now))
        expect(calls).toBe(3)
        unsubscribe()
        s.store.verifySignIn('ana', 'authenticator', '000000')
        expect(calls).toBe(3)
    })

    it('tells subscribers about a wrong code (the lockout state changed) and about a removal', async () => {
        const s = setup()
        const { secret } = await enrol(s)
        let calls = 0
        s.store.subscribe(() => calls++)
        nextStep(s)
        s.store.verifySignIn('ana', 'authenticator', wrongCode(secret, s.clock.now))
        expect(calls).toBe(1)
        const removal = asConfirm(await s.client.removeAuthenticator())
        expect(calls).toBe(1)
        await removal.confirm({ code: totpCode(secret, s.clock.now) })
        expect(calls).toBe(2)
    })

    it('reset forgets everything and tells subscribers', async () => {
        const s = setup()
        const { secret, backupCodes } = await enrol(s)
        let calls = 0
        s.store.subscribe(() => calls++)
        s.store.reset()
        expect(calls).toBe(1)
        expect(s.store.state('ana')).toEqual(NO_SECOND_FACTOR)
        expect(s.store.signInChallenge('ana')).toBeNull()
        expect(s.store.currentCode('ana')).toBeNull()
        // Nothing issued before works afterwards: there is no factor to prove with.
        expect(await s.client.removeAuthenticator()).toEqual({ status: 'refused', reason: 'failed' })
        // A new enrolment starts from a clean replay floor and lockout.
        const again = await enrol(s)
        expect(again.secret).not.toBe(secret)
        expect(again.backupCodes).not.toEqual(backupCodes)
    })
})

describe('defaults', () => {
    it('works on the wall clock and crypto randomness', async () => {
        const store = createDemoSecondFactors()
        store.endSession('ana')
        const client = store.client(() => ({ id: 'ana', email: 'ana@example.test' }))
        const started = await client.startAuthenticator()
        if (started.status !== 'done') throw new Error('start')
        const confirmed = await client.confirmAuthenticator(totpCode(started.value.secret, Date.now()))
        expect(confirmed.status).toBe('done')
        expect(store.currentCode('ana')).toMatch(/^\d{6}$/)
    })
})

describe('forgetting a person', () => {
    it('drops their factor and codes, and leaves everyone else alone', async () => {
        const s = setup()
        await enrol(s)
        s.session.user = s.ben
        await enrol(s)
        s.store.forget('ana')
        expect(s.store.state('ana')).toEqual({ factors: [], backupCodes: false })
        expect(s.store.signInChallenge('ana')).toBeNull()
        expect(s.store.currentCode('ana')).toBeNull()
        expect(s.store.state('ben').factors).toEqual(['authenticator'])
    })
})

describe("the demo fill's codes (the host's own)", () => {
    it('a set-up: the code the app shows for the pending secret, which finishes it', async () => {
        const s = setup()
        expect(s.store.setupCode('ana')).toBeNull()
        const started = await s.client.startAuthenticator()
        if (started.status !== 'done') throw new Error('start was not done')
        const code = s.store.setupCode('ana')
        expect(code).toBe(totpCode(started.value.secret, s.clock.now))
        expect(s.store.setupCode('ben')).toBeNull()
        expect((await s.client.confirmAuthenticator(code!)).status).toBe('done')
        expect(s.store.setupCode('ana')).toBeNull()
    })

    it('a backup code: an unspent one of the current set, and none without a factor', async () => {
        const s = setup()
        expect(s.store.backupCode('ana')).toBeNull()
        const { backupCodes } = await enrol(s)
        const shown = backupCodes.map(formatBackupCode)
        const first = s.store.backupCode('ana')
        expect(shown).toContain(first)
        expect(s.store.verifySignIn('ana', 'backup', first!)).toBe('ok')
        const next = s.store.backupCode('ana')
        expect(next).not.toBe(first)
        expect(shown).toContain(next)
        expect(s.store.backupCode('ben')).toBeNull()
    })
})

describe("the reverification window, the fake's", () => {
    const ELEVEN_MINUTES = 11 * 60_000

    it('holds the lockout to the fake store: the same constants, from one module', async () => {
        const core = await import('../core/simulated-identity')
        expect([MAX_FAILED_ATTEMPTS, LOCKOUT_MS]).toEqual([core.MAX_FAILED_ATTEMPTS, core.LOCKOUT_MS])
        expect([MAX_FAILED_ATTEMPTS, LOCKOUT_MS]).toEqual([5, 5 * 60_000])
    })

    it('a set-up inside the window asks nothing; past it, the password, and then nothing again', async () => {
        const s = setup()
        s.clock.now += 9 * 60_000
        expect((await s.client.startAuthenticator()).status).toBe('done')
        s.clock.now += ELEVEN_MINUTES
        const asked = await s.client.startAuthenticator()
        expect(asked).toMatchObject({ status: 'confirm', needs: ['password'] })
        if (asked.status !== 'confirm') throw new Error('expected a confirm')
        expect(await asked.confirm({ password: 'nope' })).toEqual({ status: 'refused', reason: 'invalid-code' })
        expect(await asked.confirm({ password: 'ana-password' })).toMatchObject({ status: 'done' })
        // The password was the session's fresh check, and no second factor.
        expect((await s.client.startAuthenticator()).status).toBe('done')
        expect(s.store.passedAt('ana')).toBeNull()
    })

    it("measures each person's window from their own sign-in, and a session that never began is asked", async () => {
        const s = setup()
        s.clock.now += ELEVEN_MINUTES
        s.store.endSession('ben')
        s.session.user = s.ben
        expect((await s.client.startAuthenticator()).status).toBe('done')
        s.session.user = s.ana
        expect((await s.client.startAuthenticator()).status).toBe('confirm')
        const fresh = createDemoSecondFactors({ now: () => START })
        expect((await fresh.client(() => s.ana).startAuthenticator()).status).toBe('confirm')
    })

    it('takes the window it is given, and a removal asks one code whatever the age', async () => {
        const s = setup()
        await enrol(s)
        s.clock.now += ELEVEN_MINUTES
        expect(await s.client.removeAuthenticator()).toMatchObject({ status: 'confirm', needs: ['code'] })
        const longer = createDemoSecondFactors({ now: () => s.clock.now, reverificationMinutes: 30 })
        longer.endSession('ana')
        s.clock.now += ELEVEN_MINUTES
        expect((await longer.client(() => s.ana).startAuthenticator()).status).toBe('done')
    })
})

describe('the reverification table, which the fake and the real client walk the same way', () => {
    it.each(REVERIFICATION_SCENARIOS.map((row) => [scenarioName(row), row] as const))('%s', async (_, row) => {
        const s = setup()
        if (row.person === 'authenticator') await enrol(s)
        s.clock.now += SESSION_AGE_MINUTES[row.age] * 60_000
        const walked = await walk(s.client, row.action, (needs) =>
            needs.includes('password') ? { password: 'ana-password' } : { code: s.store.currentCode('ana') ?? '' },
        )
        expect(walked).toEqual({ asked: row.asks, ended: 'done' })
    })
})

describe("the Simulator's stand-in is a new session", () => {
    it('carries nothing a removal left: a person with no factor has passed none, and sets one up pending', async () => {
        const s = setup()
        const { secret } = await enrol(s)
        nextStep(s)
        const removal = await s.client.removeAuthenticator()
        if (removal.status !== 'confirm') throw new Error('expected a confirm')
        await removal.confirm({ code: totpCode(secret, s.clock.now) })
        expect(s.store.passedAt('ana')).toBe(s.clock.now)
        s.store.standIn('ana')
        expect(s.store.passedAt('ana')).toBeNull()
        await enrol(s)
        expect(s.store.passedAt('ana')).toBeNull()
        s.store.standIn('ana')
        expect(s.store.passedAt('ana')).toBe(s.clock.now)
    })
})
