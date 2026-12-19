import { loadAppMessages } from '@sssb/app-config/messages'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import enFramework from '../i18n/messages/en.json'
import { mergeMessages } from '../i18n/messages'
import type { DemoWorldOptions } from './contracts'
import { useDemoWorld } from './world'

/** The static demo marks a person seen in the team they act in, once it has signed them in. */

type World = ReturnType<typeof useDemoWorld>

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    vi.useRealTimers()
})

async function renderWorld(options: DemoWorldOptions = {}): Promise<{ current: World }> {
    const messages = mergeMessages(enFramework, await loadAppMessages('en'))
    const result = {} as { current: World }
    function Probe() {
        result.current = useDemoWorld(options)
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

const seen = (world: { current: World }, id: string) =>
    world.current.people.find((p) => p.key === `person:${id}`)?.lastSeen

describe('the demo twin of the people directory', () => {
    it('sees a person in the team they sign in to, then in each team they switch to', async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(new Date('2026-12-10T12:00:00.000Z'))
        const world = await renderWorld()
        expect(seen(world, 'fixture-lead')).toEqual([])

        act(() => void world.current.signIn('fixture-lead'))
        expect(seen(world, 'fixture-lead')).toEqual([{ orgSlug: 'depot', at: '2026-12-10T12:00:00.000Z' }])
        expect(seen(world, 'fixture-hand')).toEqual([])

        vi.setSystemTime(new Date('2026-12-10T13:00:00.000Z'))
        act(() => world.current.setActiveOrgSlug('annex'))
        expect(seen(world, 'fixture-lead')).toEqual([
            { orgSlug: 'annex', at: '2026-12-10T13:00:00.000Z' },
            { orgSlug: 'depot', at: '2026-12-10T12:00:00.000Z' },
        ])
    })

    it('keeps what it has seen after a sign-out, and forgets it on a world reset', async () => {
        const world = await renderWorld()
        act(() => void world.current.signIn('fixture-crew'))
        act(() => world.current.signOut())
        expect(seen(world, 'fixture-crew')).toHaveLength(1)
        act(() => world.current.resetWorld())
        expect(seen(world, 'fixture-crew')).toEqual([])
    })

    it("never records one person under another's saved name", async () => {
        const world = await renderWorld()
        act(() => void world.current.signIn('fixture-lead'))
        act(() => world.current.saveProfile({ name: 'Renamed Lead' }))
        act(() => world.current.signOut())
        act(() => void world.current.signIn('fixture-crew'))
        expect(world.current.name).toBe('Cy Rigger')
        const names = world.current.directory.map((row) => [row.personId, row.name])
        expect(names).toEqual([
            ['fixture-lead', 'Renamed Lead'],
            ['fixture-crew', 'Cy Rigger'],
        ])
    })

    it('does not see a session that still owes a second factor', async () => {
        const world = await renderWorld({ secondFactor: 'all' })
        act(() => void world.current.signIn('fixture-crew'))
        expect(world.current.pendingSecondFactor).toBe(true)
        expect(seen(world, 'fixture-crew')).toEqual([])
    })
})

describe('the demo twin of the sign-in rows (safeinsights/sssb#959)', () => {
    const signIns = (world: { current: World }) =>
        world.current.auditEntries
            .filter((entry) => entry.action === 'sign-in.succeeded')
            .map((entry) => ({ actor: entry.actorUserId, org: entry.orgSlug, session: entry.detail?.['session'] }))

    it('writes one row per session per team, and a new session at the next sign-in', async () => {
        const world = await renderWorld()
        act(() => void world.current.signIn('fixture-lead'))
        act(() => world.current.setActiveOrgSlug('annex'))
        act(() => world.current.setActiveOrgSlug('depot'))
        const first = signIns(world)
        expect(first.map(({ actor, org }) => [actor, org])).toEqual([
            ['fixture-lead', 'annex'],
            ['fixture-lead', 'depot'],
        ])
        expect(first[0]!.session).toMatch(/^[0-9a-f]{16}$/)
        expect(first[1]!.session).toBe(first[0]!.session)
        act(() => world.current.signOut())
        act(() => void world.current.signIn('fixture-lead'))
        const again = signIns(world)
        expect(again).toHaveLength(3)
        expect(again[0]!.session).not.toBe(first[0]!.session)
    })
})
