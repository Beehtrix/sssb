import { beforeEach, describe, expect, it } from 'vitest'
import type { FailedSignInOutcome } from '../db/sign-ins'
import type { DbPort } from '../ports/db'
import { forgetRefusedTokens, noteUnmatchedToken, recordRefusedToken, withinRefusalBudget } from './failed-sign-ins'

// Recording a refused personal API token (safeinsights/sssb#108), over a stand-in database: how often it asks the
// database, and that it never holds the refusal past its budget nor fails it. The rows themselves, and the database's
// own window, are ./personal-tokens.test.ts's and the proofs' (../db/sign-ins-proofs.ts).

const REFUSED = {
    tenantId: '00000000-0000-4000-8000-00000000000a',
    orgId: '00000000-0000-4000-8000-00000000000b',
    userId: 'fixture-crew',
    credentialId: '00000000-0000-4000-8000-00000000000c',
    reason: 'revoked' as const,
}

/** A deadline as the verifier sets one, two minutes ahead. */
const deadline = () => new Date(Date.now() + 2 * 60 * 1_000)

let asked = 0
/** A database that answers every write with `answer`, counting them. */
function stand(answer: () => Promise<never> | Promise<FailedSignInOutcome>): DbPort {
    return {
        withTenant: () => {
            asked += 1
            return answer()
        },
    } as unknown as DbPort
}

beforeEach(() => {
    asked = 0
    forgetRefusedTokens()
})

describe('recording a refused token', () => {
    it('asks the database once per token in its window, and again after it', async () => {
        let clock = 0
        const db = stand(() => Promise.resolve('written'))
        for (let i = 0; i < 5; i++) await recordRefusedToken(db, REFUSED, deadline(), { now: () => clock })
        expect(asked).toBe(1)
        await recordRefusedToken(db, { ...REFUSED, credentialId: 'another' }, deadline(), { now: () => clock })
        expect(asked).toBe(2)
        clock += 15 * 60 * 1_000
        await recordRefusedToken(db, REFUSED, deadline(), { now: () => clock })
        expect(asked).toBe(3)
    })

    it('never holds the refusal past its second, nor throws, and logs no token, person or team', async () => {
        const logged: string[] = []
        const started = Date.now()
        await recordRefusedToken(
            stand(() => new Promise<never>(() => undefined)),
            REFUSED,
            deadline(),
            { log: (line) => logged.push(line) },
        )
        expect(Date.now() - started).toBeLessThan(2_500)
        await recordRefusedToken(
            stand(() => Promise.reject(Object.assign(new Error(`about ${REFUSED.userId}`), { code: '08006' }))),
            { ...REFUSED, credentialId: 'failing' },
            deadline(),
            { log: (line) => logged.push(line) },
        )
        expect(logged).toEqual([
            "[personal-tokens] a refused token's sign-in.failed was not recorded in 1000 ms",
            "[personal-tokens] a refused token's sign-in.failed was not recorded: SQLSTATE 08006",
        ])
        for (const value of Object.values(REFUSED)) for (const line of logged) expect(line).not.toContain(value)
    })

    it('tries a token again after a write that failed', async () => {
        let fail = true
        const db = stand(() => (fail ? Promise.reject(new Error('down')) : Promise.resolve('written')))
        await recordRefusedToken(db, REFUSED, deadline(), { log: () => undefined })
        fail = false
        await recordRefusedToken(db, REFUSED, deadline(), { log: () => undefined })
        expect(asked).toBe(2)
    })

    it('tries a token again after a write that came too late, and not after one the database settled', async () => {
        let outcome: FailedSignInOutcome = 'late'
        const db = stand(() => Promise.resolve(outcome))
        await recordRefusedToken(db, REFUSED, deadline())
        await recordRefusedToken(db, REFUSED, deadline())
        expect(asked).toBe(2)
        for (const settled of ['recent', 'erasing'] as const) {
            outcome = settled
            await recordRefusedToken(db, { ...REFUSED, credentialId: settled }, deadline())
            await recordRefusedToken(db, { ...REFUSED, credentialId: settled }, deadline())
        }
        expect(asked).toBe(4)
    })

    it('settles a token past a cap, and says so in the log at most once a minute, naming the teams by id', async () => {
        let clock = 0
        const lines: string[] = []
        const db = stand(() => Promise.resolve('capped'))
        const options = { now: () => clock, log: (line: string) => lines.push(line) }
        const otherTeam = '00000000-0000-4000-8000-00000000000d'
        for (const id of ['one', 'two', 'three']) {
            await recordRefusedToken(db, { ...REFUSED, credentialId: id }, deadline(), options)
            await recordRefusedToken(db, { ...REFUSED, credentialId: id }, deadline(), options)
        }
        await recordRefusedToken(db, { ...REFUSED, orgId: otherTeam, credentialId: 'other' }, deadline(), options)
        expect(asked).toBe(4)
        expect(lines).toHaveLength(1)
        clock += 60 * 1_000
        await recordRefusedToken(db, { ...REFUSED, credentialId: 'four' }, deadline(), options)
        expect(lines).toHaveLength(2)
        expect(lines[1]).toContain(`${REFUSED.orgId} (3)`)
        expect(lines[1]).toContain(`${otherTeam} (1)`)
        for (const secret of [REFUSED.userId, REFUSED.credentialId, REFUSED.tenantId])
            expect(lines.join('\n')).not.toContain(secret)
    })

    it('waits for the whole of a refusal at most a second', async () => {
        const started = Date.now()
        await withinRefusalBudget(new Promise(() => undefined))
        await withinRefusalBudget(Promise.reject(new Error('swallowed')))
        expect(Date.now() - started).toBeLessThan(2_500)
    })
})

describe('a token that matches no row', () => {
    it('is a line in the log at most once a minute, saying how many', () => {
        const logged: string[] = []
        let clock = 1_000_000
        const note = () => noteUnmatchedToken({ now: () => clock, log: (line) => logged.push(line) })
        note()
        note()
        note()
        clock += 60_000
        note()
        expect(logged).toEqual([
            '[personal-tokens] refused 1 personal API token(s) that match no token of any tenant',
            '[personal-tokens] refused 3 personal API token(s) that match no token of any tenant',
        ])
    })
})
