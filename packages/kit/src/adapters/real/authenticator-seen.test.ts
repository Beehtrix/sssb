import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
    AUTHENTICATOR_SEEN_KEY,
    forgetSessionStarts,
    recordedSeenAt,
    sessionPredatesAuthenticator,
    type AuthenticatorSeenDeps,
} from './authenticator-seen'

/**
 * A step-up refuses a session older than the account's authenticator app (safeinsights/sssb#806): someone holding a
 * stolen session of a phone-only person could add their own app through Clerk's API and pass the step-up with it. Clerk
 * says only that an app is set up, so SSSB records when it first sees one, and compares the session's start with that.
 * Clerk is replaced by the deps here; never run against a real Clerk instance (cutover row `auth-second-factor`).
 */

const NOW = Date.UTC(2026, 11, 17, 12)
const MINUTE = 60_000

function deps(sessions: Record<string, { userId?: unknown; createdAt?: unknown }> = {}) {
    const writes: Array<[string, number | null]> = []
    const warnings: string[] = []
    const readSession = vi.fn(async (sessionId: string) => {
        const session = sessions[sessionId]
        if (!session) throw new Error('not found')
        return session
    })
    const d: AuthenticatorSeenDeps = {
        now: () => NOW,
        writeSeenAt: async (userId, seenAt) => {
            writes.push([userId, seenAt])
        },
        readSession,
        warn: (message) => warnings.push(message),
    }
    return { d, writes, warnings, readSession }
}

const withApp = (seenAt?: unknown, extra: Record<string, unknown> = {}) => ({
    id: 'user_1',
    totpEnabled: true,
    updatedAt: NOW - 5 * MINUTE,
    privateMetadata: seenAt === undefined ? {} : { [AUTHENTICATOR_SEEN_KEY]: seenAt },
    ...extra,
})

beforeEach(() => forgetSessionStarts())

describe('a session older than the authenticator app (safeinsights/sssb#806)', () => {
    it('is refused when it began before the recorded moment, and passes when it began after', async () => {
        const seenAt = NOW - 10 * MINUTE
        const { d, writes } = deps({
            sess_old: { userId: 'user_1', createdAt: seenAt - 1 },
            sess_new: { userId: 'user_1', createdAt: seenAt },
        })
        expect(await sessionPredatesAuthenticator(withApp(seenAt), 'sess_old', d)).toBe(true)
        expect(await sessionPredatesAuthenticator(withApp(seenAt), 'sess_new', d)).toBe(false)
        expect(writes).toEqual([])
    })

    it('records the first sighting of an app, so every session that existed then is refused', async () => {
        const { d, writes } = deps({ sess_thief: { userId: 'user_1', createdAt: NOW - 60 * MINUTE } })
        expect(await sessionPredatesAuthenticator(withApp(), 'sess_thief', d)).toBe(true)
        expect(writes).toEqual([['user_1', NOW]])
    })

    it("records the later of this server's clock and Clerk's updatedAt, so a server clock behind Clerk's lets nothing through", async () => {
        const ahead = NOW + 3 * MINUTE
        const { d, writes } = deps({ sess_1: { userId: 'user_1', createdAt: NOW + MINUTE } })
        expect(await sessionPredatesAuthenticator(withApp(undefined, { updatedAt: ahead }), 'sess_1', d)).toBe(true)
        expect(writes).toEqual([['user_1', ahead]])
    })

    it('records afresh over a record that is not a positive whole number of milliseconds', async () => {
        for (const bad of ['2026-12-17', -1, 0, 1.5, Number.NaN, null, { at: NOW }]) {
            const { d, writes } = deps({ sess_1: { userId: 'user_1', createdAt: NOW - MINUTE } })
            expect(await sessionPredatesAuthenticator(withApp(bad), 'sess_1', d), String(bad)).toBe(true)
            expect(writes).toEqual([['user_1', NOW]])
        }
    })

    it('fails closed when the moment cannot be recorded', async () => {
        const { d, warnings } = deps({ sess_1: { userId: 'user_1', createdAt: NOW + MINUTE } })
        const failing = { ...d, writeSeenAt: async () => Promise.reject(new Error('Clerk is down')) }
        expect(await sessionPredatesAuthenticator(withApp(), 'sess_1', failing)).toBe(true)
        expect(warnings.join('\n')).toMatch(/could not record sssbAuthenticatorSeenAt for user_1 \(Clerk is down\)/)
    })

    it("fails closed on no session id, a session it cannot read, one that is not the account's, or one with no start", async () => {
        const seenAt = NOW - 10 * MINUTE
        const { d, warnings } = deps({
            sess_other: { userId: 'user_2', createdAt: NOW },
            sess_nostart: { userId: 'user_1' },
            sess_badstart: { userId: 'user_1', createdAt: 'yesterday' },
        })
        for (const sessionId of [undefined, null, '', 'sess_missing', 'sess_other', 'sess_nostart', 'sess_badstart']) {
            expect(await sessionPredatesAuthenticator(withApp(seenAt), sessionId, d), String(sessionId)).toBe(true)
        }
        expect(warnings.join('\n')).toMatch(/could not read session sess_missing/)
    })

    it('reads a session start once per server, since it never changes, and a failed read is tried again', async () => {
        const seenAt = NOW - 10 * MINUTE
        const { d, readSession } = deps({ sess_1: { userId: 'user_1', createdAt: NOW } })
        await sessionPredatesAuthenticator(withApp(seenAt), 'sess_1', d)
        await sessionPredatesAuthenticator(withApp(seenAt), 'sess_1', d)
        expect(readSession).toHaveBeenCalledTimes(1)
        await sessionPredatesAuthenticator(withApp(seenAt), 'sess_missing', d)
        await sessionPredatesAuthenticator(withApp(seenAt), 'sess_missing', d)
        expect(readSession).toHaveBeenCalledTimes(3)
    })

    it('says nothing for an account with no app, and clears a record, so the next app is recorded when it is seen', async () => {
        const { d, writes } = deps()
        for (const totpEnabled of [false, undefined, 'true', 1]) {
            expect(await sessionPredatesAuthenticator(withApp(undefined, { totpEnabled }), 'sess_1', d)).toBeUndefined()
        }
        expect(writes).toEqual([])
        expect(await sessionPredatesAuthenticator(withApp(NOW, { totpEnabled: false }), 'sess_1', d)).toBeUndefined()
        expect(writes).toEqual([['user_1', null]])
    })

    it('an app removed and another added, each seen, is a new moment: a session from between them is refused', async () => {
        const firstApp = NOW - 60 * MINUTE
        const { d, writes } = deps({ sess_between: { userId: 'user_1', createdAt: NOW - 30 * MINUTE } })
        // Seen without an app: the old record is cleared.
        await sessionPredatesAuthenticator(withApp(firstApp, { totpEnabled: false }), 'sess_between', d)
        // Seen with the new one: recorded now, after the session began.
        expect(await sessionPredatesAuthenticator(withApp(), 'sess_between', d)).toBe(true)
        expect(writes).toEqual([
            ['user_1', null],
            ['user_1', NOW],
        ])
    })

    it('a failed clear is only a warning: there is no app for a step-up to accept meanwhile', async () => {
        const { d, warnings } = deps()
        const failing = { ...d, writeSeenAt: async () => Promise.reject(new Error('Clerk is down')) }
        expect(await sessionPredatesAuthenticator(withApp(NOW, { totpEnabled: false }), 's', failing)).toBeUndefined()
        expect(warnings.join('\n')).toMatch(/could not clear sssbAuthenticatorSeenAt/)
    })
})

describe('recordedSeenAt', () => {
    it("reads the account's own key only, as a positive whole number of milliseconds", () => {
        expect(recordedSeenAt({ [AUTHENTICATOR_SEEN_KEY]: NOW })).toBe(NOW)
        expect(recordedSeenAt(Object.create({ [AUTHENTICATOR_SEEN_KEY]: NOW }))).toBeUndefined()
        for (const bad of [undefined, null, 'x', {}, { [AUTHENTICATOR_SEEN_KEY]: '1' }]) {
            expect(recordedSeenAt(bad)).toBeUndefined()
        }
    })
})
