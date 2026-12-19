import { MantineProvider } from '@mantine/core'
import axe from 'axe-core'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import enFramework from '../i18n/messages/en.json'
import { OrgSwitcher } from './auth/org-switcher'
import { UserMenu } from './auth/user-menu'
import { NotificationBell } from './notifications/notification-bell'
import { DisplayTimeZoneProvider } from './time-zone'

/**
 * SSSB's three frame menus, open, under axe (safeinsights/sssb#990). Mantine's `Menu` renders a focusable placeholder
 * inside the dropdown's `role="menu"` unless told not to, and a menu may hold only menu items, so axe reported
 * `aria-required-children` on every open one. The user menu and the team switcher set
 * `withInitialFocusPlaceholder={false}`; the bell, whose rows are a feed rather than actions, is a popover, a dialog
 * named by its title.
 */
const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
})

/** Renders `node`, clicks the element `trigger` names, and returns the page (the dropdown is portalled to it). */
async function open(node: ReactNode, trigger: string): Promise<HTMLElement> {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <DisplayTimeZoneProvider timeZone={undefined}>
                    {/* `env="test"`: no transition, so the dropdown is shown at once, not `display: none` (which axe skips) */}
                    <MantineProvider env="test">{node}</MantineProvider>
                </DisplayTimeZoneProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    // focused first, as a keyboard user's activation leaves it: the dialog returns focus to what had it
    await act(async () => {
        const button = container.querySelector<HTMLElement>(trigger)!
        button.focus()
        button.click()
    })
    return document.body
}

const MENUS: [string, ReactNode, string, 'menu' | 'dialog'][] = [
    [
        'the user menu',
        <UserMenu
            key="user"
            user={{ name: 'Ada Keeper', email: 'ada@example.test' }}
            onSignOut={() => {}}
            onProfile={() => {}}
        />,
        '[data-testid="user-menu"]',
        'menu',
    ],
    [
        'the notification bell',
        <NotificationBell
            key="bell"
            items={[
                {
                    id: 'n1',
                    kind: 'job.completed',
                    payload: { jobId: 'j1', jobKind: 'report', status: 'completed' },
                    readAt: null,
                    createdAt: '2026-12-01T10:00:00Z',
                },
            ]}
            unread={1}
            onOpen={() => {}}
        />,
        '[data-testid="notification-bell"]',
        // a feed, not a list of actions: a popover, whose dropdown is a dialog
        'dialog',
    ],
    [
        'the team switcher',
        <OrgSwitcher
            key="org"
            orgs={[
                { slug: 'harbor', name: 'Harbor' },
                { slug: 'lakeside', name: 'Lakeside' },
            ]}
            activeSlug="harbor"
            onSwitch={() => {}}
        />,
        'button',
        'menu',
    ],
]

describe('SSSB’s frame menus, open, under axe', () => {
    it.each(MENUS)('%s, open, passes axe', async (_name, node, trigger, role) => {
        const page = await open(node, trigger)
        const menu = page.querySelector(`[role="${role}"]`)
        expect(menu, 'it opened').not.toBeNull()
        // Colour needs a layout engine, which a unit test does not have; landmarks are the page's, not a menu's.
        const result = await axe.run(page, {
            rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
        })
        expect(result.violations.map(({ id }) => id)).toEqual([])
        // The scan really saw what opened: a menu's children, a dialog's name.
        expect(result.passes.map(({ id }) => id)).toContain(
            role === 'menu' ? 'aria-required-children' : 'aria-dialog-name',
        )
    })
})

describe('the bell’s dialog and the keyboard', () => {
    it('takes focus on open and gives it back to the bell on Escape', async () => {
        const page = await open(MENUS[1]![1], '[data-testid="notification-bell"]')
        const dialog = page.querySelector<HTMLElement>('[role="dialog"]')!
        expect(dialog.contains(document.activeElement), 'focus is in the dialog').toBe(true)
        await act(async () => {
            document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        })
        expect(page.querySelector('[role="dialog"]')).toBeNull()
        expect(document.activeElement?.getAttribute('data-testid')).toBe('notification-bell')
    })
})

describe('the bell’s feed and the keyboard', () => {
    it('can be scrolled from the keyboard: its scroll area is focusable and named by the title', async () => {
        const page = await open(MENUS[1]![1], '[data-testid="notification-bell"]')
        const dialog = page.querySelector<HTMLElement>('[role="dialog"]')!
        const viewport = dialog.querySelector<HTMLElement>('[tabindex="0"]')
        expect(viewport, 'a focusable viewport').not.toBeNull()
        const title = dialog.getAttribute('aria-labelledby')!
        expect(viewport!.getAttribute('aria-labelledby')).toBe(title)
    })
})
