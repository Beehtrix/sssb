import { MantineProvider, Menu } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RealUserMenu } from '../adapters/real/user-menu'
import enFramework from '../i18n/messages/en.json'
import { UserMenu } from './auth/user-menu'
import { TOUCH_TARGET_PX } from './control-size'
import { FrameControlsProvider } from './frame-controls'
import { NotificationBell } from './notifications/notification-bell'
import { DisplayTimeZoneProvider } from './time-zone'

/**
 * The app's own user-menu entries and the touch size (safeinsights/sssb#604): given to the menu and the bell as props,
 * or through `FrameControlsProvider`, which is how a menu a server layout built (`RealUserMenu`) gets them.
 */
vi.mock('@clerk/nextjs', () => ({
    useClerk: () => ({ signOut: async () => {} }),
    useAuth: () => ({ isLoaded: true, sessionId: 'sess_1' }),
}))

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
})

async function mount(node: ReactNode): Promise<void> {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <DisplayTimeZoneProvider timeZone={undefined}>
                    <MantineProvider>{node}</MantineProvider>
                </DisplayTimeZoneProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
}

const user = { name: 'Ada Keeper', email: 'ada@example.test' }
/** An app's entry's label, as its catalog would give it. */
const SETTINGS = 'Settings'
const appItems = (id: string) => (
    <Menu.Item component="a" href="#/harbor-settings" data-testid={id}>
        {SETTINGS}
    </Menu.Item>
)
const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
const rows = () => [...document.querySelectorAll('[role="menuitem"]')].map((row) => row.getAttribute('data-testid'))
async function open(trigger: string) {
    await act(async () => byTestId(trigger).click())
}

describe("the user menu's app entries", () => {
    it('come after Profile and Security and before Sign out, from the prop', async () => {
        await mount(
            <UserMenu
                user={user}
                onProfile={() => {}}
                onSecurity={() => {}}
                onSignOut={() => {}}
                items={appItems('menu-app')}
            />,
        )
        await open('user-menu')
        expect(rows()).toEqual(['menu-profile', 'menu-security', 'menu-app', 'menu-signout'])
    })

    it('come from the provider, and the prop wins over it', async () => {
        await mount(
            <FrameControlsProvider userMenuItems={appItems('menu-from-provider')}>
                <UserMenu user={user} onSignOut={() => {}} />
            </FrameControlsProvider>,
        )
        await open('user-menu')
        expect(rows()).toEqual(['menu-from-provider', 'menu-signout'])
        for (const unmount of unmounts.splice(0)) act(unmount)

        await mount(
            <FrameControlsProvider userMenuItems={appItems('menu-from-provider')}>
                <UserMenu user={user} onSignOut={() => {}} items={appItems('menu-from-prop')} />
            </FrameControlsProvider>,
        )
        await open('user-menu')
        expect(rows()).toEqual(['menu-from-prop', 'menu-signout'])
        for (const unmount of unmounts.splice(0)) act(unmount)

        // `null` is a prop too: a menu inside the provider with none of the app's entries.
        await mount(
            <FrameControlsProvider userMenuItems={appItems('menu-from-provider')}>
                <UserMenu user={user} onSignOut={() => {}} items={null} />
            </FrameControlsProvider>,
        )
        await open('user-menu')
        expect(rows()).toEqual(['menu-signout'])
    })

    it('reach the menu a server layout built, through the provider', async () => {
        await mount(
            <FrameControlsProvider userMenuItems={appItems('menu-app')} size="touch">
                <RealUserMenu user={user} signedOutHref="/en" profileHref="/en/profile" />
            </FrameControlsProvider>,
        )
        await open('user-menu')
        expect(rows()).toEqual(['menu-profile', 'menu-app', 'menu-signout'])
        expect(byTestId('menu-app').style.minHeight).toBe(`${TOUCH_TARGET_PX}px`)
    })

    it('are none without either', async () => {
        await mount(<UserMenu user={user} onSignOut={() => {}} />)
        await open('user-menu')
        expect(rows()).toEqual(['menu-signout'])
    })
})

describe('the touch size', () => {
    it("gives the menu's trigger and every row, the app's included, at least 44 px", async () => {
        await mount(
            <UserMenu
                user={user}
                onProfile={() => {}}
                onSignOut={() => {}}
                items={appItems('menu-app')}
                size="touch"
            />,
        )
        expect(TOUCH_TARGET_PX).toBe(44)
        expect(byTestId('user-menu').style.minHeight).toBe('44px')
        expect(byTestId('user-menu').style.minWidth).toBe('44px')
        await open('user-menu')
        for (const id of ['menu-profile', 'menu-app', 'menu-signout']) {
            expect(byTestId(id).style.minHeight, id).toBe('44px')
        }
    })

    it("gives the bell's button at least 44 px, from the prop or the provider", async () => {
        await mount(<NotificationBell items={[]} unread={0} onOpen={() => {}} size="touch" />)
        expect(byTestId('notification-bell').style.minHeight).toBe('44px')
        expect(byTestId('notification-bell').style.minWidth).toBe('44px')
        for (const unmount of unmounts.splice(0)) act(unmount)

        await mount(
            <FrameControlsProvider size="touch">
                <NotificationBell items={[]} unread={0} onOpen={() => {}} />
            </FrameControlsProvider>,
        )
        expect(byTestId('notification-bell').style.minHeight).toBe('44px')
    })

    it("leaves Mantine's sizes alone by default, and a prop's default wins over the provider's touch", async () => {
        await mount(
            <>
                <UserMenu user={user} onSignOut={() => {}} />
                <NotificationBell items={[]} unread={0} onOpen={() => {}} />
            </>,
        )
        expect(byTestId('user-menu').style.minHeight).toBe('')
        expect(byTestId('notification-bell').style.minHeight).toBe('')
        await open('user-menu')
        expect(byTestId('menu-signout').style.minHeight).toBe('')
        for (const unmount of unmounts.splice(0)) act(unmount)

        await mount(
            <FrameControlsProvider size="touch">
                <NotificationBell items={[]} unread={0} onOpen={() => {}} size="default" />
            </FrameControlsProvider>,
        )
        expect(byTestId('notification-bell').style.minHeight).toBe('')
    })
})
