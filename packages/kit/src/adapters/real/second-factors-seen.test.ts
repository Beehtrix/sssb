import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
    forgetSecondFactorsSeen,
    recordedSeen,
    recordUnseenSecondFactors,
    SECOND_FACTORS_SEEN_KEY,
    secondFactorsOf,
    sessionPredatesSecondFactor,
    storedSeen,
    type SecondFactorAccount,
    type SecondFactorsSeen,
    type SecondFactorsSeenDeps,
} from './second-factors-seen'

/**
 * A step-up refuses a session older than a second factor now on the account (safeinsights/sssb#806): someone holding a
 * stolen session could add their own authenticator app or phone through Clerk's API and pass the step-up with it. Clerk
 * says only which factors are set up, so SSSB records them with the moment it first sees one, and compares the
 * session's start with that. Clerk is replaced by the deps here; never run against a real Clerk instance (cutover row
 * `auth-second-factor`).
 */

const NOW = Date.UTC(2026, 11, 17, 12)
const MINUTE = 60_000

function deps(sessions: Record<string, { userId?: unknown; createdAt?: unknown }> = {}) {
    const writes: Array<[string, SecondFactorsSeen | null]> = []
    const warnings: string[] = []
    let now = NOW
    const readSession = vi.fn(async (sessionId: string) => {
        const session = sessions[sessionId]
        if (!session) throw new Error('not found')
        return session
    })
    const d: SecondFactorsSeenDeps = {
        now: () => now,
        writeSeen: async (userId: string, seen: SecondFactorsSeen | null) => {
            writes.push([userId, seen])
        },
        readSession,
        warn: (message: string) => warnings.push(message),
    }
    return { d, writes, warnings, readSession, tick: (ms: number) => (now += ms) }
}

/** An account holding `factors` (`totp`, `backup`, `phone:<id>`) and the record `seen`, stored as Clerk holds it. */
function account(factors: string[], seen?: SecondFactorsSeen | unknown, extra: Partial<SecondFactorAccount> = {}) {
    const stored =
        seen && typeof seen === 'object' && 'at' in seen && Array.isArray((seen as SecondFactorsSeen).factors)
            ? storedSeen(seen as SecondFactorsSeen)
            : seen
    return {
        id: 'user_1',
        totpEnabled: factors.includes('totp'),
        backupCodeEnabled: factors.includes('backup'),
        phoneNumbers: factors
            .filter((factor) => factor.startsWith('phone:'))
            .map((factor) => ({ id: factor.slice('phone:'.length), reservedForSecondFactor: true })),
        updatedAt: NOW - 5 * MINUTE,
        privateMetadata: seen === undefined ? {} : { [SECOND_FACTORS_SEEN_KEY]: stored },
        ...extra,
    }
}

beforeEach(() => forgetSecondFactorsSeen())

describe('a session older than a second factor (safeinsights/sssb#806)', () => {
    it('is refused when it began before the recorded moment, and passes when it began after', async () => {
        const at = NOW - 10 * MINUTE
        const { d, writes } = deps({
            sess_old: { userId: 'user_1', createdAt: at - 1 },
            sess_new: { userId: 'user_1', createdAt: at },
        })
        const seen = { at, factors: ['totp'] }
        expect(await sessionPredatesSecondFactor(account(['totp'], seen), 'sess_old', d)).toBe(true)
        expect(await sessionPredatesSecondFactor(account(['totp'], seen), 'sess_new', d)).toBe(false)
        expect(writes).toEqual([])
    })

    it('records the first sighting of a factor, so every session that existed then is refused', async () => {
        const { d, writes } = deps({ sess_thief: { userId: 'user_1', createdAt: NOW - 60 * MINUTE } })
        expect(await sessionPredatesSecondFactor(account(['totp']), 'sess_thief', d)).toBe(true)
        expect(writes).toEqual([['user_1', { at: NOW, factors: ['totp'] }]])
    })

    it('a phone added beside a recorded one is new: the moment moves, and a session from before it is refused', async () => {
        const at = NOW - 60 * MINUTE
        const { d, writes } = deps({ sess_1: { userId: 'user_1', createdAt: NOW - 30 * MINUTE } })
        const victim = { at, factors: ['phone:idn_victim'] }
        expect(await sessionPredatesSecondFactor(account(['phone:idn_victim'], victim), 'sess_1', d)).toBe(false)
        expect(
            await sessionPredatesSecondFactor(account(['phone:idn_thief', 'phone:idn_victim'], victim), 'sess_1', d),
        ).toBe(true)
        expect(writes).toEqual([['user_1', { at: NOW, factors: ['phone:idn_thief', 'phone:idn_victim'] }]])
    })

    it('an app or backup codes added to a phone-only account are new too', async () => {
        for (const added of ['totp', 'backup']) {
            const { d } = deps({ sess_1: { userId: 'user_1', createdAt: NOW - 30 * MINUTE } })
            const seen = { at: NOW - 60 * MINUTE, factors: ['phone:idn_1'] }
            expect(await sessionPredatesSecondFactor(account([added, 'phone:idn_1'], seen), 'sess_1', d), added).toBe(
                true,
            )
        }
    })

    it('a factor removed leaves the moment, and the same kind added back later is new', async () => {
        const at = NOW - 60 * MINUTE
        const { d, writes } = deps({ sess_1: { userId: 'user_1', createdAt: NOW - 30 * MINUTE } })
        // The app goes, the phone stays: still after the moment.
        expect(
            await sessionPredatesSecondFactor(
                account(['phone:idn_1'], { at, factors: ['phone:idn_1', 'totp'] }),
                'sess_1',
                d,
            ),
        ).toBe(false)
        expect(writes).toEqual([['user_1', { at, factors: ['phone:idn_1'] }]])
        // An app again, seen against the record that dropped it: a new moment.
        expect(
            await sessionPredatesSecondFactor(
                account(['phone:idn_1', 'totp'], { at, factors: ['phone:idn_1'] }),
                'sess_1',
                d,
            ),
        ).toBe(true)
        expect(writes[1]).toEqual(['user_1', { at: NOW, factors: ['phone:idn_1', 'totp'] }])
    })

    it("records the later of this server's clock and Clerk's updatedAt, so a server clock behind Clerk's lets nothing through", async () => {
        const ahead = NOW + 3 * MINUTE
        const { d, writes } = deps({ sess_1: { userId: 'user_1', createdAt: NOW + MINUTE } })
        expect(await sessionPredatesSecondFactor(account(['totp'], undefined, { updatedAt: ahead }), 'sess_1', d)).toBe(
            true,
        )
        expect(writes).toEqual([['user_1', { at: ahead, factors: ['totp'] }]])
    })

    it('records afresh over a record that is not `{ at, factors }` of the right types', async () => {
        for (const bad of [
            NOW,
            '2026-12-17',
            { at: -1, factors: 'totp' },
            { at: 1.5, factors: 'totp' },
            { at: NOW, factors: ['totp'] },
            { factors: 'totp' },
            null,
        ]) {
            const { d, writes } = deps({ sess_1: { userId: 'user_1', createdAt: NOW - MINUTE } })
            const stored = { privateMetadata: { [SECOND_FACTORS_SEEN_KEY]: bad } }
            expect(
                await sessionPredatesSecondFactor(account(['totp'], undefined, stored), 'sess_1', d),
                JSON.stringify(bad),
            ).toBe(true)
            expect(writes).toEqual([['user_1', { at: NOW, factors: ['totp'] }]])
        }
    })

    it('fails closed when a factor just seen cannot be recorded', async () => {
        const { d, warnings } = deps({ sess_1: { userId: 'user_1', createdAt: NOW + MINUTE } })
        const failing = { ...d, writeSeen: async () => Promise.reject(new Error('Clerk is down')) }
        expect(await sessionPredatesSecondFactor(account(['totp']), 'sess_1', failing)).toBe(true)
        expect(warnings.join('\n')).toMatch(/could not record sssbSecondFactorsSeen for user_1 \(Clerk is down\)/)
    })

    it('a factor added beside a record it cannot update is refused, as Clerk fails and through the back-off', async () => {
        const { d, tick } = deps({ sess_1: { userId: 'user_1', createdAt: NOW - 30 * MINUTE } })
        const write = vi.fn(async () => Promise.reject(new Error('Clerk is down')))
        const failing = { ...d, writeSeen: write }
        const victim = { at: NOW - 60 * MINUTE, factors: ['phone:idn_victim'] }
        const both = account(['phone:idn_thief', 'phone:idn_victim'], victim)
        // The session began after the recorded moment, so only the unrecorded addition refuses it.
        expect(await sessionPredatesSecondFactor(both, 'sess_1', failing)).toBe(true)
        tick(MINUTE / 2)
        expect(await sessionPredatesSecondFactor(both, 'sess_1', failing)).toBe(true)
        expect(write).toHaveBeenCalledTimes(1)
    })

    it('a removal it cannot record still compares against the moment, which covers what is left', async () => {
        const { d } = deps({ sess_1: { userId: 'user_1', createdAt: NOW } })
        const failing = { ...d, writeSeen: async () => Promise.reject(new Error('Clerk is down')) }
        const seen = { at: NOW - MINUTE, factors: ['backup', 'totp'] }
        expect(await sessionPredatesSecondFactor(account(['totp'], seen), 'sess_1', failing)).toBe(false)
    })

    it("fails closed on no session id, a session it cannot read, one that is not the account's, or one with no start", async () => {
        const seen = { at: NOW - 10 * MINUTE, factors: ['totp'] }
        const { d, warnings } = deps({
            sess_other: { userId: 'user_2', createdAt: NOW },
            sess_nostart: { userId: 'user_1' },
            sess_badstart: { userId: 'user_1', createdAt: 'yesterday' },
        })
        for (const sessionId of [undefined, null, '', 'sess_missing', 'sess_other', 'sess_nostart', 'sess_badstart']) {
            expect(await sessionPredatesSecondFactor(account(['totp'], seen), sessionId, d), String(sessionId)).toBe(
                true,
            )
        }
        expect(warnings.join('\n')).toMatch(/could not read session sess_missing/)
    })

    it('fails closed on a phone reserved for second factor that has no id to tell it by, and records nothing', async () => {
        const { d, writes } = deps({ sess_1: { userId: 'user_1', createdAt: NOW } })
        for (const id of [undefined, '', 7, 'a,b']) {
            const phones = { phoneNumbers: [{ id, reservedForSecondFactor: true }] }
            const seen = { at: NOW - MINUTE, factors: ['phone:x'] }
            expect(await sessionPredatesSecondFactor(account([], seen, phones), 'sess_1', d), String(id)).toBe(true)
        }
        expect(writes).toEqual([])
    })

    it('reads a session start once per server, and a failed read once a minute', async () => {
        const seen = { at: NOW - 10 * MINUTE, factors: ['totp'] }
        const { d, readSession, warnings, tick } = deps({ sess_1: { userId: 'user_1', createdAt: NOW } })
        await sessionPredatesSecondFactor(account(['totp'], seen), 'sess_1', d)
        await sessionPredatesSecondFactor(account(['totp'], seen), 'sess_1', d)
        expect(readSession).toHaveBeenCalledTimes(1)
        expect(await sessionPredatesSecondFactor(account(['totp'], seen), 'sess_missing', d)).toBe(true)
        expect(await sessionPredatesSecondFactor(account(['totp'], seen), 'sess_missing', d)).toBe(true)
        expect(readSession).toHaveBeenCalledTimes(2)
        expect(warnings).toHaveLength(1)
        tick(MINUTE)
        await sessionPredatesSecondFactor(account(['totp'], seen), 'sess_missing', d)
        expect(readSession).toHaveBeenCalledTimes(3)
    })

    it('says nothing for an account with no factor, and clears a record, so the next factor is recorded when seen', async () => {
        const { d, writes } = deps()
        expect(await sessionPredatesSecondFactor(account([]), 'sess_1', d)).toBeUndefined()
        expect(
            await sessionPredatesSecondFactor(
                account([], undefined, { totpEnabled: 'true', backupCodeEnabled: 1 }),
                's',
                d,
            ),
        ).toBeUndefined()
        expect(writes).toEqual([])
        expect(
            await sessionPredatesSecondFactor(account([], { at: NOW, factors: ['totp'] }), 'sess_1', d),
        ).toBeUndefined()
        expect(writes).toEqual([['user_1', null]])
    })

    it('a failed clear is only a warning: there is no factor for a step-up to take meanwhile', async () => {
        const { d, warnings } = deps()
        const failing = { ...d, writeSeen: async () => Promise.reject(new Error('Clerk is down')) }
        expect(
            await sessionPredatesSecondFactor(account([], { at: NOW, factors: ['totp'] }), 's', failing),
        ).toBeUndefined()
        expect(warnings.join('\n')).toMatch(/could not clear sssbSecondFactorsSeen/)
    })
})

describe('writes to the record', () => {
    it('backs off for a minute after a failed write, refusing meanwhile without asking Clerk', async () => {
        const write = vi.fn(async () => Promise.reject(new Error('rate limited')))
        const { d, warnings, tick } = deps({ sess_1: { userId: 'user_1', createdAt: NOW + MINUTE } })
        const failing = { ...d, writeSeen: write }
        expect(await sessionPredatesSecondFactor(account(['totp']), 'sess_1', failing)).toBe(true)
        expect(await sessionPredatesSecondFactor(account(['totp']), 'sess_1', failing)).toBe(true)
        expect(write).toHaveBeenCalledTimes(1)
        expect(warnings).toHaveLength(1)
        tick(MINUTE)
        expect(await sessionPredatesSecondFactor(account(['totp']), 'sess_1', failing)).toBe(true)
        expect(write).toHaveBeenCalledTimes(2)
    })

    it('makes one write for requests that see the same factors at once, and each compares against the moment written', async () => {
        let release: () => void = () => {}
        const write = vi.fn(() => new Promise<void>((resolve) => (release = resolve)))
        const { d, tick } = deps({ sess_1: { userId: 'user_1', createdAt: NOW + MINUTE / 2 } })
        const racing = { ...d, writeSeen: write }
        const first = sessionPredatesSecondFactor(account(['totp']), 'sess_1', racing)
        tick(MINUTE)
        const second = sessionPredatesSecondFactor(account(['totp']), 'sess_1', racing)
        release()
        // The second joined the first's write, of NOW, so a session begun after NOW passes in both.
        expect(await Promise.all([first, second])).toEqual([false, false])
        expect(write).toHaveBeenCalledTimes(1)
    })

    it('never joins a write of another set: a factor added while a removal is in flight gets its own moment', async () => {
        let release: () => void = () => {}
        const writes: Array<SecondFactorsSeen | null> = []
        const write = vi.fn((_userId: string, seen: SecondFactorsSeen | null) => {
            writes.push(seen)
            return writes.length === 1 ? new Promise<void>((resolve) => (release = resolve)) : Promise.resolve()
        })
        const at = NOW - 60 * MINUTE
        const { d } = deps({ sess_1: { userId: 'user_1', createdAt: NOW - 30 * MINUTE } })
        const racing = { ...d, writeSeen: write }
        // A removal (the app goes) is written under the old moment and held open.
        const removal = sessionPredatesSecondFactor(
            account(['phone:idn_1'], { at, factors: ['phone:idn_1', 'totp'] }),
            'sess_1',
            racing,
        )
        // Meanwhile a phone is added: its write is its own, under a new moment, and the session is refused.
        const addition = sessionPredatesSecondFactor(
            account(['phone:idn_1', 'phone:idn_2', 'totp'], { at, factors: ['phone:idn_1', 'totp'] }),
            'sess_1',
            racing,
        )
        expect(await addition).toBe(true)
        release()
        expect(await removal).toBe(false)
        expect(writes).toEqual([
            { at, factors: ['phone:idn_1'] },
            { at: NOW, factors: ['phone:idn_1', 'phone:idn_2', 'totp'] },
        ])
    })
})

describe('the factors and the record', () => {
    it('lists the factors that count, sorted, each phone by its id', () => {
        expect(
            secondFactorsOf({
                id: 'u',
                totpEnabled: true,
                backupCodeEnabled: true,
                phoneNumbers: [
                    { id: 'idn_b', reservedForSecondFactor: true },
                    { id: 'idn_a', reservedForSecondFactor: true },
                    { id: 'idn_c', reservedForSecondFactor: false },
                    null,
                ],
            }),
        ).toEqual(['backup', 'phone:idn_a', 'phone:idn_b', 'totp'])
        expect(secondFactorsOf({ id: 'u', totpEnabled: 'true', phoneNumbers: 'x' })).toEqual([])
    })

    it("reads the account's own key only, and round-trips what it stores", () => {
        const seen = { at: NOW, factors: ['phone:idn_a', 'totp'] }
        expect(recordedSeen({ [SECOND_FACTORS_SEEN_KEY]: storedSeen(seen) })).toEqual(seen)
        expect(storedSeen(seen)).toEqual({ at: NOW, factors: 'phone:idn_a,totp' })
        expect(recordedSeen({ [SECOND_FACTORS_SEEN_KEY]: { at: NOW, factors: '' } })).toEqual({ at: NOW, factors: [] })
        expect(recordedSeen(Object.create({ [SECOND_FACTORS_SEEN_KEY]: storedSeen(seen) }))).toBeUndefined()
        for (const bad of [undefined, null, 'x', {}]) expect(recordedSeen(bad)).toBeUndefined()
    })
})

/**
 * The one-time sweep (safeinsights/sssb#956) records an account outside any session, so a person who has had a factor
 * for weeks and signs in after it passes their first step-up, while #806's guarantee still holds: a session from before
 * the sweep, and one from before a factor added after it, are refused.
 */
describe("the one-time sweep's record of an account (safeinsights/sssb#956)", () => {
    /** The account as Clerk holds it after the sweep wrote `seen` into its private metadata. */
    const sweptAccount = (factors: string[], seen: SecondFactorsSeen) => account(factors, seen)

    it('records an account with factors and no record, at the moment of the sweep', async () => {
        const { d, writes } = deps()
        expect(await recordUnseenSecondFactors(account(['backup', 'totp']), d)).toBe(true)
        expect(writes).toEqual([['user_1', { at: NOW, factors: ['backup', 'totp'] }]])
    })

    it("never records a moment earlier than the account's updatedAt", async () => {
        const { d, writes } = deps()
        await recordUnseenSecondFactors(account(['totp'], undefined, { updatedAt: NOW + 3 * MINUTE }), d)
        expect(writes).toEqual([['user_1', { at: NOW + 3 * MINUTE, factors: ['totp'] }]])
    })

    it('leaves an account that has a record, one with no factor, and one whose phone has no id, to the request path', async () => {
        const { d, writes } = deps()
        expect(await recordUnseenSecondFactors(account(['totp'], { at: NOW - MINUTE, factors: ['totp'] }), d)).toBe(
            false,
        )
        expect(await recordUnseenSecondFactors(account([]), d)).toBe(false)
        const noId = account([], undefined, { phoneNumbers: [{ reservedForSecondFactor: true }] })
        expect(await recordUnseenSecondFactors(noId, d)).toBe(false)
        expect(writes).toEqual([])
    })

    it('throws when the write fails, so the sweep stops at the account', async () => {
        const { d } = deps()
        const refusing: SecondFactorsSeenDeps = {
            ...d,
            writeSeen: async () => {
                throw new Error('Clerk refused the write')
            },
        }
        await expect(recordUnseenSecondFactors(account(['totp']), refusing)).rejects.toThrow('Clerk refused the write')
    })

    it('lets a session begun after the sweep pass, and still refuses one begun before it', async () => {
        const { d, writes, tick } = deps({
            sess_before: { userId: 'user_1', createdAt: NOW - 1 },
            sess_after: { userId: 'user_1', createdAt: NOW + MINUTE },
        })
        await recordUnseenSecondFactors(account(['totp']), d)
        const seen = writes[0]![1]!
        tick(2 * MINUTE)
        // The person signed in after the sweep: their first request finds the record, writes nothing, and passes.
        expect(await sessionPredatesSecondFactor(sweptAccount(['totp'], seen), 'sess_after', d)).toBe(false)
        expect(await sessionPredatesSecondFactor(sweptAccount(['totp'], seen), 'sess_before', d)).toBe(true)
        expect(writes).toHaveLength(1)
    })

    it('still refuses a session begun after the sweep when a factor was added after the sweep, before the first read', async () => {
        const { d, writes, tick } = deps({ sess_stolen: { userId: 'user_1', createdAt: NOW + MINUTE } })
        await recordUnseenSecondFactors(account(['phone:idn_1']), d)
        const seen = writes[0]![1]!
        tick(5 * MINUTE)
        // A thief holding a session begun after the sweep adds their own app; the first read sees it as new.
        expect(await sessionPredatesSecondFactor(sweptAccount(['phone:idn_1', 'totp'], seen), 'sess_stolen', d)).toBe(
            true,
        )
        expect(writes[1]).toEqual(['user_1', { at: NOW + 5 * MINUTE, factors: ['phone:idn_1', 'totp'] }])
    })

    it('refuses, as before, the first read of an account the sweep has not reached', async () => {
        const { d } = deps({ sess_fresh: { userId: 'user_1', createdAt: NOW - MINUTE } })
        expect(await sessionPredatesSecondFactor(account(['totp']), 'sess_fresh', d)).toBe(true)
    })
})
