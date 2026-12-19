import { loadAppMessages } from '@sssb/app-config/messages'
import { strFromU8, unzipSync } from 'fflate'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import enFramework from '../i18n/messages/en.json'
import { mergeMessages } from '../i18n/messages'
import { useDemoWorld } from './world'

/**
 * The static demo's twin of the personal API tokens against its world (./token-twin.ts has the rules): a person's own
 * tokens in the team they act in, the audit rows the server writes, the erasure that deletes them and the copy that
 * lists them. Ada (`fixture-lead`) manages `depot` and `annex`; Bo (`fixture-hand`) is staff in `depot`; Cy
 * (`fixture-crew`) is a member of `depot`; Di (`fixture-steward`) is an operator.
 */

type World = ReturnType<typeof useDemoWorld>

const DAY_MS = 86_400_000

const unmounts: Array<() => void> = []
const saved: Blob[] = []
const originals = { create: URL.createObjectURL, revoke: URL.revokeObjectURL, click: HTMLAnchorElement.prototype.click }

beforeEach(() => {
    saved.length = 0
    URL.createObjectURL = (blob: Blob | MediaSource) => {
        saved.push(blob as Blob)
        return 'blob:copy'
    }
    URL.revokeObjectURL = () => undefined
    HTMLAnchorElement.prototype.click = () => undefined
})

afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    URL.createObjectURL = originals.create
    URL.revokeObjectURL = originals.revoke
    HTMLAnchorElement.prototype.click = originals.click
})

async function renderWorld(): Promise<{ current: World }> {
    const messages = mergeMessages(enFramework, await loadAppMessages('en'))
    const result = {} as { current: World }
    function Probe() {
        result.current = useDemoWorld()
        return null
    }
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const root = createRoot(document.createElement('div'))
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={messages}>
                <Probe />
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    return result
}

const mint = (world: { current: World }, label: string, expiresInDays: number | null = 90) => {
    let text = ''
    act(() => {
        text = world.current.personalTokens.mint({ label, expiresInDays })
    })
    return text
}

const refusedWith = (call: () => unknown) => {
    let message = ''
    act(() => {
        try {
            call()
        } catch (error) {
            message = (error as Error).message
        }
    })
    return message
}

describe("the demo world's personal API tokens", () => {
    it('mints for the signed-in person in the team they act in, numbering the fake text per world', async () => {
        const world = await renderWorld()
        act(() => world.current.signIn('fixture-lead'))
        expect(world.current.personalTokens.list()).toEqual([])
        expect(mint(world, 'laptop')).toBe('demo-token-1-not-real')
        act(() => world.current.setActiveOrgSlug('annex'))
        expect(mint(world, 'ci box', null)).toBe('demo-token-2-not-real')

        const listed = world.current.personalTokens.list()
        expect(listed.map((t) => [t.label, t.orgId, t.expiresAt === null])).toEqual([
            ['ci box', 'annex', true],
            ['laptop', 'depot', false],
        ])
        expect(listed.every((t) => t.lastUsedAt === null && t.revokedAt === null && t.teamName !== null)).toBe(true)
        // Nobody else sees them, and a world reset forgets them and restarts the numbering.
        act(() => world.current.signIn('fixture-crew'))
        expect(world.current.personalTokens.list()).toEqual([])
        act(() => world.current.resetWorld())
        act(() => world.current.signIn('fixture-lead'))
        expect(world.current.personalTokens.list()).toEqual([])
        expect(mint(world, 'again')).toBe('demo-token-1-not-real')
    })

    it('refuses with the server codes, and mints nothing', async () => {
        const world = await renderWorld()
        act(() => world.current.signIn('fixture-lead'))
        expect(refusedWith(() => world.current.personalTokens.mint({ label: '  ', expiresInDays: 30 }))).toBe(
            'invalid-label',
        )
        expect(refusedWith(() => world.current.personalTokens.mint({ label: 'x', expiresInDays: 0 }))).toBe(
            'invalid-expiry',
        )
        for (let i = 0; i < 25; i++) mint(world, `t${i}`)
        expect(refusedWith(() => world.current.personalTokens.mint({ label: 'one more', expiresInDays: 30 }))).toBe(
            'too-many',
        )
        expect(world.current.personalTokens.list()).toHaveLength(25)
    })

    it('refuses a person who is signed in nowhere', async () => {
        const world = await renderWorld()
        expect(refusedWith(() => world.current.personalTokens.mint({ label: 'x', expiresInDays: 30 }))).toBe('failed')
    })

    it('revokes their own token once, and nobody elses', async () => {
        const world = await renderWorld()
        act(() => world.current.signIn('fixture-lead'))
        mint(world, 'laptop')
        const id = world.current.personalTokens.list()[0]!.id
        act(() => world.current.signIn('fixture-crew'))
        expect(refusedWith(() => world.current.personalTokens.revoke(id))).toBe('not-found')
        act(() => world.current.signIn('fixture-lead'))
        act(() => world.current.personalTokens.revoke(id))
        expect(world.current.personalTokens.list()[0]).toMatchObject({ id, revokedReason: 'owner' })
        expect(world.current.personalTokens.list()[0]!.revokedAt).not.toBeNull()
        expect(refusedWith(() => world.current.personalTokens.revoke(id))).toBe('not-found')
    })

    it("expires a token by the world's clock, and counts it no more as live", async () => {
        const world = await renderWorld()
        act(() => world.current.signIn('fixture-lead'))
        mint(world, 'short', 1)
        mint(world, 'long', 90)
        act(() => world.current.clock.advance(2 * DAY_MS))
        expect(world.current.personalTokens.list().map((t) => t.label)).toEqual(['long', 'short'])
    })

    it("writes the server's audit rows: created in the active team, revoked in the token's", async () => {
        const world = await renderWorld()
        act(() => world.current.signIn('fixture-lead'))
        mint(world, 'laptop')
        const id = world.current.personalTokens.list()[0]!.id
        act(() => world.current.setActiveOrgSlug('annex'))
        act(() => world.current.personalTokens.revoke(id))
        const rows = world.current.auditEntries.filter((e) => e.action.startsWith('personal-token.'))
        expect(rows.map((e) => [e.action, e.subjectType, e.subjectId, e.actorUserId, e.orgSlug, e.detail])).toEqual([
            [
                'personal-token.revoked',
                'PersonalToken',
                id,
                'fixture-lead',
                'depot',
                { owner: 'fixture-lead', reason: 'owner' },
            ],
            [
                'personal-token.created',
                'PersonalToken',
                id,
                'fixture-lead',
                'depot',
                { owner: 'fixture-lead', expires: 'set' },
            ],
        ])
        // Neither the text nor a label is in the trail.
        expect(JSON.stringify(world.current.auditEntries)).not.toMatch(/demo-token|laptop/)
    })

    it('deletes their tokens when the person is erased, and no one elses', async () => {
        const world = await renderWorld()
        act(() => world.current.signIn('fixture-crew'))
        mint(world, 'cy laptop')
        act(() => world.current.signIn('fixture-lead'))
        mint(world, 'ada laptop')
        expect(world.current.tokens).toHaveLength(2)
        act(() => world.current.signIn('fixture-steward'))
        await act(async () => world.current.personalData.requestEraseFor('fixture-crew'))
        act(() => world.current.clock.advance(10 * DAY_MS))
        expect(world.current.allPeople.map((p) => p.id)).not.toContain('fixture-crew')
        expect(world.current.tokens.map((t) => t.label)).toEqual(['ada laptop'])
        // No audit row names them any more.
        expect(JSON.stringify(world.current.auditEntries)).not.toContain('fixture-crew')
    })

    it("lists the person's tokens in their copy, in the server's columns and with no text", async () => {
        const world = await renderWorld()
        act(() => world.current.signIn('fixture-crew'))
        const text = mint(world, 'cy laptop', 30)
        await act(async () => world.current.personalData.requestExport())
        act(() => world.current.personalData.downloadExport())
        const bytes = new Uint8Array(await new Response(saved.at(-1)).arrayBuffer())
        const files = Object.fromEntries(
            Object.entries(unzipSync(bytes)).map(([path, data]) => [path, strFromU8(data)]),
        )
        const section = JSON.parse(files['sections/personalTokens.json'] ?? '{}') as {
            teams: { team: { slug: string }; rows: Record<string, unknown>[] }[]
        }
        expect(section.teams).toHaveLength(1)
        expect(section.teams[0]!.team.slug).toBe('depot')
        expect(section.teams[0]!.rows).toHaveLength(1)
        expect(Object.keys(section.teams[0]!.rows[0]!).sort()).toEqual(
            ['created_at', 'expires_at', 'label', 'last_used_at', 'org_id', 'revoked_at', 'revoked_reason'].sort(),
        )
        expect(section.teams[0]!.rows[0]).toMatchObject({ label: 'cy laptop', revoked_at: null, last_used_at: null })
        for (const [path, content] of Object.entries(files)) expect(content, path).not.toContain(text)
    })

    it("revokes a removed member's live tokens in the team, one audit row each under the manager who removed them", async () => {
        const world = await renderWorld()
        act(() => world.current.signIn('fixture-hand'))
        mint(world, 'short', 1)
        mint(world, 'live one')
        mint(world, 'live two')
        act(() => world.current.signIn('fixture-lead'))
        mint(world, 'managers own')
        // A day and a bit on, the short one has expired by itself: removing leaves it as it is.
        act(() => world.current.clock.advance(DAY_MS + 60_000))
        await act(() => world.current.removeMember('fixture-hand'))

        const byLabel = Object.fromEntries(world.current.tokens.map((t) => [t.label, t]))
        expect(byLabel['live one']).toMatchObject({ revokedReason: 'member-removed' })
        expect(byLabel['live two']).toMatchObject({ revokedReason: 'member-removed' })
        expect(byLabel['short']).toMatchObject({ revokedAt: null, revokedReason: null })
        expect(byLabel['managers own']).toMatchObject({ revokedAt: null })
        const rows = world.current.auditEntries.filter((e) => e.action === 'personal-token.revoked')
        expect(rows.map((e) => [e.actorUserId, e.orgSlug, e.detail])).toEqual([
            ['fixture-lead', 'depot', { owner: 'fixture-hand', reason: 'member-removed' }],
            ['fixture-lead', 'depot', { owner: 'fixture-hand', reason: 'member-removed' }],
        ])
        expect(rows.map((e) => e.subjectId).sort()).toEqual([byLabel['live one']!.id, byLabel['live two']!.id].sort())
    })
})
