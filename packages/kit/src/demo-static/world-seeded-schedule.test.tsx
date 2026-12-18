import { loadAppMessages } from '@sssb/app-config/messages'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import enFramework from '../i18n/messages/en.json'
import { mergeMessages } from '../i18n/messages'
import { useDemoWorld } from './world'

/**
 * The demo's seeded schedule against its world clock. The fixture seeds no schedule, so this file gives it one: a
 * daily digest for depot (02:00 UTC), whose admin is Ada.
 */

vi.mock('@sssb/app-config/seed', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    jobSchedules: [
        {
            tenantSlug: 'harbor',
            orgSlug: 'depot',
            kind: 'digest-email',
            spec: { type: 'daily', atUtcHour: 2, atUtcMinute: 0 },
            createdBy: 'seed',
        },
    ],
}))

type World = ReturnType<typeof useDemoWorld>

const DAY_MS = 86_400_000

async function renderWorld(options?: Parameters<typeof useDemoWorld>[0]): Promise<{ current: World }> {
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

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    vi.useRealTimers()
})

describe('the demo twin marks mail seen at its world clock', () => {
    it('clears the unread count for a digest dated a week on, once the person has looked', async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(new Date('2026-11-17T12:00:00.000Z').getTime())
        const world = await renderWorld()
        act(() => world.current.signIn('fixture-lead'))
        const unread = () => world.current.people.find((p) => p.key === 'person:fixture-lead')!.unreadMail

        act(() => world.current.clock.advance(7 * DAY_MS))
        expect(unread()).toBeGreaterThan(0)
        act(() => world.current.mail.markSeen())
        expect(unread()).toBe(0)
    })
})

describe('the demo twin reseeds its schedules at its world clock', () => {
    it('computes the next run after a reset from world now, not from real now', async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        const mountedAt = new Date('2026-11-17T12:00:00.000Z').getTime()
        vi.setSystemTime(mountedAt)
        const world = await renderWorld()
        // A real day passes, crossing 02:00 on the 18th; the reset puts the world clock back at its mount time.
        vi.setSystemTime(mountedAt + DAY_MS)
        act(() => world.current.resetWorld())
        expect(world.current.clock.worldNowIso).toBe('2026-11-17T12:00:00.000Z')
        expect(world.current.schedules[0]!.nextRunAt).toBe('2026-11-18T02:00:00.000Z')
    })
})

describe("the demo twin gives every seeded team the schedules of the seam's teamSchedules", () => {
    it('adds one per team and kind the seed did not schedule, and leaves out a spec that does not parse', async () => {
        const world = await renderWorld({
            teamSchedules: {
                'export-dockets': { type: 'weekly', utcDay: 1, atUtcHour: 9, atUtcMinute: 0 },
                'sweep-dockets': { type: 'daily', atUtcHour: 3, atUtcMinute: 0 },
                'quiet-dockets': { type: 'daily', atUtcHour: 99, atUtcMinute: 0 },
            },
        })
        const rows = world.current.schedules.map((row) => `${row.tenantSlug}/${row.orgSlug}/${row.kind}`)
        // The seed's digest stays as it was; every team gets one of each kind whose spec parses.
        expect(rows.filter((row) => row.endsWith('/digest-email'))).toEqual(['harbor/depot/digest-email'])
        expect(rows).toEqual(
            expect.arrayContaining([
                'harbor/depot/export-dockets',
                'lakeside/wharf/export-dockets',
                'harbor/depot/sweep-dockets',
                'harbor/annex/sweep-dockets',
                'harbor/steward/sweep-dockets',
                'lakeside/wharf/sweep-dockets',
            ]),
        )
        expect(rows.some((row) => row.endsWith('/quiet-dockets'))).toBe(false)
    })
})

describe('the demo twin runs a teamSchedules kind as its own job when it fires', () => {
    it('queues and runs a job of the kind, and sends no digest for it', async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(new Date('2026-11-17T12:00:00.000Z').getTime())
        const world = await renderWorld({
            teamSchedules: { 'sweep-dockets': { type: 'daily', atUtcHour: 3, atUtcMinute: 0 } },
        })
        act(() => world.current.signIn('fixture-lead'))
        const digestsBefore = world.current.jobs.filter((job) => job.kind === 'digest-email').length

        // Past 03:00 on the 18th, but not past depot's 02:00 digest of the 19th.
        act(() => world.current.clock.advance(DAY_MS - 8 * 3_600_000))
        const swept = world.current.jobs.filter((job) => job.kind === 'sweep-dockets')
        expect(swept.map((job) => `${job.tenantSlug}/${job.orgSlug}`).sort()).toEqual([
            'harbor/annex',
            'harbor/depot',
            'harbor/steward',
            'lakeside/wharf',
        ])
        expect(swept.every((job) => job.status === 'completed')).toBe(true)
        // The digest fired once for depot (02:00 on the 18th), as before; the sweep sent no digest of its own.
        expect(world.current.jobs.filter((job) => job.kind === 'digest-email').length).toBe(digestsBefore + 1)
    })
})
