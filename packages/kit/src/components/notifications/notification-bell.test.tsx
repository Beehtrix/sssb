import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import { DisplayTimeZoneProvider } from '../time-zone'
import { NotificationBell, type NotificationItem } from './notification-bell'

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
})

const items: NotificationItem[] = [
    {
        id: 'n1',
        kind: 'personal-data.erasure-held',
        payload: { requestId: 'r1', email: 'cy@example.test', holdUntil: '2026-12-15T09:00:00Z' },
        readAt: null,
        createdAt: '2026-12-01T09:00:00Z',
    },
    {
        id: 'n2',
        kind: 'job.completed',
        payload: { jobId: 'j1', jobKind: 'report', status: 'completed' },
        readAt: null,
        createdAt: '2026-12-01T10:00:00Z',
    },
]

async function mount(hrefFor?: (item: NotificationItem) => string | null, timeZone?: string) {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <DisplayTimeZoneProvider timeZone={timeZone}>
                    <MantineProvider>
                        <NotificationBell
                            items={items}
                            unread={2}
                            onOpen={() => {}}
                            {...(hrefFor ? { hrefFor } : {})}
                        />
                    </MantineProvider>
                </DisplayTimeZoneProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    await act(async () => {
        container.querySelector<HTMLElement>('[data-testid="notification-bell"]')!.click()
    })
    return document.body
}

describe('NotificationBell hrefFor', () => {
    it('wraps an item in a link when hrefFor returns a string, and leaves the others as they were', async () => {
        const body = await mount((item) => (item.id === 'n1' ? '/held/r1' : null))
        const links = body.querySelectorAll<HTMLAnchorElement>('[data-testid="notification-link"]')
        expect(links).toHaveLength(1)
        expect(links[0]!.getAttribute('href')).toBe('/held/r1')
        expect(links[0]!.tagName).toBe('A')
        const rows = body.querySelectorAll('[data-testid="notification-item"]')
        expect(rows).toHaveLength(2)
        expect(rows[0]!.contains(links[0]!)).toBe(true)
        expect(rows[1]!.querySelector('a')).toBeNull()
    })

    it('shows no link at all without hrefFor', async () => {
        const body = await mount()
        expect(body.querySelectorAll('[data-testid="notification-item"]')).toHaveLength(2)
        expect(body.querySelector('[data-testid="notification-link"]')).toBeNull()
    })
})

describe('NotificationBell days (safeinsights/sssb#460)', () => {
    const held = () => document.body.querySelectorAll('[data-testid="notification-item"]')[0]!.textContent ?? ''

    it("names the hold's end as a day in the reader's display zone, with the zone's short name", async () => {
        // 09:00 UTC on the 15th is 03:00 on the 15th in Chicago; the instant in the row, not its UTC day, decides.
        await mount(undefined, 'America/Chicago')
        expect(held()).toContain('erased on Dec 15, 2026 CST')
    })

    it('names the day before west of UTC when the instant falls before midnight there', async () => {
        items[0] = {
            ...items[0]!,
            payload: { requestId: 'r1', email: 'cy@example.test', holdUntil: '2026-12-15T03:00:00Z' },
        }
        try {
            await mount(undefined, 'America/Chicago')
            expect(held()).toContain('erased on Dec 14, 2026 CST')
        } finally {
            items[0] = {
                ...items[0]!,
                payload: { requestId: 'r1', email: 'cy@example.test', holdUntil: '2026-12-15T09:00:00Z' },
            }
        }
    })

    it('names the UTC day, as before, when no zone is set', async () => {
        await mount()
        expect(held()).toContain('erased on 2026-12-15.')
    })
})
