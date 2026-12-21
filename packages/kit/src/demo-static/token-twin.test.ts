import { describe, expect, it, vi } from 'vitest'
// The server's label rule is read here only to hold the twin's copy equal to it; the module is the server's.
vi.mock('server-only', () => ({}))
vi.mock('../adapters/index', () => ({ db: {}, auth: {} }))

import { PERSONAL_TOKENS_LISTED, PERSONAL_TOKENS_MAX_DAILY, PERSONAL_TOKENS_MAX_LIVE } from '../db/personal-tokens'
import { PERSONAL_TOKEN_MAX_DAYS, personalTokenLabel } from '../server-lib/personal-tokens'
import {
    DEMO_TOKEN_MAX_DAYS,
    DEMO_TOKENS_LISTED,
    DEMO_TOKENS_MAX_DAILY,
    DEMO_TOKENS_MAX_LIVE,
    DemoTokenRefusedError,
    type DemoToken,
    demoTokenExportRows,
    demoTokenLabel,
    demoTokenText,
    eraseDemoTokens,
    listDemoTokens,
    mintDemoToken,
    revokeDemoToken,
    revokeDemoTokensInTeam,
} from './token-twin'

const NOW = Date.parse('2026-12-19T12:00:00.000Z')
const DAY = 86_400_000

function mint(rows: readonly DemoToken[], over: Partial<Parameters<typeof mintDemoToken>[1]> = {}) {
    return mintDemoToken(rows, {
        personId: 'p1',
        orgSlug: 'depot',
        label: 'laptop',
        expiresInDays: 90,
        nowMs: NOW,
        seq: rows.length + 1,
        ...over,
    })
}

const refusal = (call: () => unknown) => {
    try {
        call()
    } catch (error) {
        expect(error).toBeInstanceOf(DemoTokenRefusedError)
        return (error as DemoTokenRefusedError).message
    }
    return null
}

describe('the demo twin of personal API tokens', () => {
    it('mirrors the server numbers, which this test holds equal', () => {
        expect(DEMO_TOKENS_MAX_LIVE).toBe(PERSONAL_TOKENS_MAX_LIVE)
        expect(DEMO_TOKENS_MAX_DAILY).toBe(PERSONAL_TOKENS_MAX_DAILY)
        expect(DEMO_TOKEN_MAX_DAYS).toBe(PERSONAL_TOKEN_MAX_DAYS)
        expect(DEMO_TOKENS_LISTED).toBe(PERSONAL_TOKENS_LISTED)
    })

    it("judges a label as the server's does", () => {
        const samples: unknown[] = [
            'laptop',
            '  padded  ',
            '',
            '   ',
            'x'.repeat(100),
            'x'.repeat(101),
            '😀'.repeat(100),
            '😀'.repeat(101),
            'two\nlines',
            'tab\there',
            'zero​width',
            'line sep',
            'para\u2029sep',
            42,
            null,
            undefined,
        ]
        for (const sample of samples) expect(demoTokenLabel(sample)).toBe(personalTokenLabel(sample))
    })

    it('gives a token text that is readable, numbered and nothing like a real token', () => {
        expect(demoTokenText(7)).toBe('demo-token-7-not-real')
        const text = mint([]).text
        expect(text).not.toMatch(/sssb_pat_/)
        expect(text).not.toMatch(/[0-9a-f]{16,}/i)
        expect(text.length).toBeLessThan(40)
    })

    it('mints a row that has no use, shows the text once and keeps it nowhere', () => {
        const { rows, row, text } = mint([])
        expect(row).toMatchObject({
            personId: 'p1',
            orgSlug: 'depot',
            label: 'laptop',
            createdAt: '2026-12-19T12:00:00.000Z',
            expiresAt: new Date(NOW + 90 * DAY).toISOString(),
            lastUsedAt: null,
            revokedAt: null,
            revokedReason: null,
        })
        expect(JSON.stringify(rows)).not.toContain(text)
        expect(mint([], { expiresInDays: null }).row.expiresAt).toBeNull()
        expect(mint([], { label: '  trimmed ' }).row.label).toBe('trimmed')
    })

    it('refuses what the server refuses, with its codes', () => {
        expect(refusal(() => mint([], { label: ' ' }))).toBe('invalid-label')
        expect(refusal(() => mint([], { label: 'a\nb' }))).toBe('invalid-label')
        for (const days of [0, -1, 1.5, 367, '30', undefined, Number.NaN]) {
            expect(refusal(() => mint([], { expiresInDays: days }))).toBe('invalid-expiry')
        }
        expect(mint([], { expiresInDays: 366 }).row.expiresAt).not.toBeNull()
        expect(mint([], { expiresInDays: 1 }).row.expiresAt).not.toBeNull()
    })

    it('refuses the 26th live token in a team, and not another team or person', () => {
        let rows: readonly DemoToken[] = []
        for (let i = 0; i < DEMO_TOKENS_MAX_LIVE; i++) rows = mint(rows, { label: `t${i}` }).rows
        expect(refusal(() => mint(rows))).toBe('too-many')
        expect(mint(rows, { orgSlug: 'annex' }).rows).toHaveLength(DEMO_TOKENS_MAX_LIVE + 1)
        expect(mint(rows, { personId: 'p2' }).rows).toHaveLength(DEMO_TOKENS_MAX_LIVE + 1)
        // A revoked token frees a slot.
        const freed = revokeDemoToken(rows, 'p1', 'token-1', NOW)!.rows
        expect(mint(freed).rows).toHaveLength(DEMO_TOKENS_MAX_LIVE + 1)
    })

    it("applies the deployment's lower cap under refuse, as the server does", () => {
        const cap = { maxLive: 2, onCap: 'refuse' } as const
        let rows: readonly DemoToken[] = []
        rows = mint(rows, { cap }).rows
        rows = mint(rows, { cap }).rows
        expect(refusal(() => mint(rows, { cap }))).toBe('too-many')
        expect(mint(rows, { cap, orgSlug: 'annex' }).revoked).toEqual([])
    })

    it('under revoke-least-recently-used, makes the token and revokes the least recently used past the cap', () => {
        const cap = { maxLive: 2, onCap: 'revoke-least-recently-used' } as const
        let rows: readonly DemoToken[] = []
        rows = mint(rows, { cap, label: 'first', nowMs: NOW }).rows
        rows = mint(rows, { cap, label: 'second', nowMs: NOW + 1000 }).rows
        // Another team's and another person's tokens are not counted, nor revoked.
        rows = mint(rows, { cap, label: 'elsewhere', orgSlug: 'annex', nowMs: NOW }).rows
        rows = mint(rows, { cap, label: 'theirs', personId: 'p2', nowMs: NOW }).rows
        const third = mint(rows, { cap, label: 'third', nowMs: NOW + 2000 })
        expect(third.revoked.map((row) => [row.label, row.revokedReason])).toEqual([['first', 'cap']])
        const live = third.rows.filter((row) => row.revokedAt === null).map((row) => row.label)
        expect(live.sort()).toEqual(['elsewhere', 'second', 'theirs', 'third'])
        // A cap lowered below what the person holds: one mint leaves the cap, the new token counted.
        const lowered = mint(third.rows, { cap: { maxLive: 1, onCap: 'revoke-least-recently-used' }, label: 'fourth' })
        expect(lowered.revoked.map((row) => row.label).sort()).toEqual(['second', 'third'])
        // The day's mints still refuse: the policy makes room only among live tokens.
        let many: readonly DemoToken[] = []
        for (let i = 0; i < DEMO_TOKENS_MAX_DAILY; i++) many = mint(many, { cap, label: `t${i}` }).rows
        expect(refusal(() => mint(many, { cap }))).toBe('too-many')
    })

    it('refuses the 51st mint of a day, revoked ones counted, and allows it a day on', () => {
        let rows: readonly DemoToken[] = []
        for (let i = 0; i < DEMO_TOKENS_MAX_DAILY; i++) {
            rows = mint(rows, { label: `t${i}` }).rows
            rows = revokeDemoToken(rows, 'p1', `token-${i + 1}`, NOW)!.rows
        }
        expect(refusal(() => mint(rows))).toBe('too-many')
        expect(mint(rows, { nowMs: NOW + DAY + 1 }).rows).toHaveLength(DEMO_TOKENS_MAX_DAILY + 1)
    })

    it('revokes only their own token not revoked yet, once, recording the owner', () => {
        const { rows } = mint([])
        expect(revokeDemoToken(rows, 'p2', 'token-1', NOW)).toBeNull()
        expect(revokeDemoToken(rows, 'p1', 'nope', NOW)).toBeNull()
        const revoked = revokeDemoToken(rows, 'p1', 'token-1', NOW + 1000)!
        expect(revoked.row).toMatchObject({ revokedAt: '2026-12-19T12:00:01.000Z', revokedReason: 'owner' })
        expect(revokeDemoToken(revoked.rows, 'p1', 'token-1', NOW)).toBeNull()
    })

    it("lists the person's tokens of every team as the server does: live first, newest first, ended last", () => {
        let rows: readonly DemoToken[] = []
        rows = mint(rows, { label: 'old', nowMs: NOW - 3 * DAY }).rows
        rows = mint(rows, { label: 'short', nowMs: NOW - 2 * DAY, expiresInDays: 1 }).rows
        rows = mint(rows, { label: 'gone', nowMs: NOW - 2 * DAY }).rows
        rows = revokeDemoToken(rows, 'p1', 'token-3', NOW - DAY)!.rows
        rows = mint(rows, { label: 'annex one', orgSlug: 'annex', nowMs: NOW - DAY }).rows
        rows = mint(rows, { label: 'same instant', nowMs: NOW - DAY }).rows
        rows = mint(rows, { label: 'someone else', personId: 'p2' }).rows
        const listed = listDemoTokens(rows, 'p1', NOW, (slug) => (slug === 'depot' ? 'Depot' : null))
        expect(listed.map((t) => t.label)).toEqual(
            ['same instant', 'annex one', 'old', 'gone', 'short'].filter(Boolean),
        )
        expect(listed.map((t) => t.teamName)).toEqual(['Depot', null, 'Depot', 'Depot', 'Depot'])
        expect(listed.every((t) => t.lastUsedAt === null)).toBe(true)
        expect(listed[0]).not.toHaveProperty('personId')
    })

    it("keeps at most the server's cap of ended tokens in a list, and every live one", () => {
        let rows: readonly DemoToken[] = []
        for (let i = 0; i < PERSONAL_TOKENS_LISTED + 20; i++) {
            rows = mint(rows, { nowMs: NOW - (200 - i) * 60_000, orgSlug: `team-${i}` }).rows
            rows = revokeDemoToken(rows, 'p1', `token-${i + 1}`, NOW)!.rows
        }
        rows = mint(rows, { label: 'live' }).rows
        const listed = listDemoTokens(rows, 'p1', NOW, () => null)
        expect(listed).toHaveLength(PERSONAL_TOKENS_LISTED + 1)
        expect(listed[0]!.label).toBe('live')
    })

    it("revokes a person's live tokens in one team with a reason, and leaves the rest", () => {
        let rows: readonly DemoToken[] = []
        rows = mint(rows, { label: 'live' }).rows
        rows = mint(rows, { label: 'expires', expiresInDays: 1, nowMs: NOW - 2 * DAY }).rows
        rows = mint(rows, { label: 'other team', orgSlug: 'annex' }).rows
        rows = mint(rows, { label: 'other person', personId: 'p2' }).rows
        rows = mint(rows, { label: 'already' }).rows
        rows = revokeDemoToken(rows, 'p1', 'token-5', NOW - 1000)!.rows
        const ended = revokeDemoTokensInTeam(rows, 'p1', 'depot', 'member-removed', NOW)
        expect(ended.revoked.map((t) => [t.label, t.revokedReason])).toEqual([['live', 'member-removed']])
        expect(ended.rows.map((t) => [t.label, t.revokedReason])).toEqual([
            ['live', 'member-removed'],
            ['expires', null],
            ['other team', null],
            ['other person', null],
            ['already', 'owner'],
        ])
        expect(ended.revoked[0]!.revokedAt).toBe('2026-12-19T12:00:00.000Z')
    })

    it('erases a person and gives a copy of the server columns, never the text', () => {
        const a = mint([], { label: 'one' })
        const b = mint(a.rows, { label: 'two', personId: 'p2' })
        expect(eraseDemoTokens(b.rows, 'p1').map((r) => r.personId)).toEqual(['p2'])
        const exported = demoTokenExportRows(b.rows, 'p1')
        expect(exported).toEqual([
            {
                org_id: 'depot',
                label: 'one',
                created_at: '2026-12-19T12:00:00.000Z',
                expires_at: new Date(NOW + 90 * DAY).toISOString(),
                last_used_at: null,
                revoked_at: null,
                revoked_reason: null,
            },
        ])
        expect(JSON.stringify(exported)).not.toContain(a.text)
    })
})
