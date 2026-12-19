'use client'

import { Avatar, Menu, UnstyledButton, VisuallyHidden } from '@mantine/core'
import { useTranslations } from 'next-intl'
import type { ReactNode } from 'react'
import { touchTarget, type ControlSize } from '../control-size'
import { useFrameControls } from '../frame-controls'
import { ShieldIcon, SignOutIcon, UserIcon } from './auth-icons'
import { avatarInitials } from './initials'
import { PreviewRow } from './preview-row'

export interface MenuUser {
    name: string
    email: string
}

/**
 * Lean take on Clerk's UserButton (ADR-0003): an avatar trigger opening a popover whose header is
 * the user preview row (name + email), then the account actions with leading icons. The app's own entries (`items`)
 * come after Profile and Security and before Sign out; `size` `'touch'` gives the trigger and every row, the app's
 * included, a 44 px hit area. Either may come from the nearest `FrameControlsProvider`
 * (`@sssb/kit/components/frame-controls`) instead, the prop winning (safeinsights/sssb#604).
 */
export function UserMenu({
    user,
    onProfile,
    onSecurity,
    onSignOut,
    items,
    size,
}: {
    user: MenuUser
    /** Omit in an app that mounts no profile route — the entry is then not offered at all, which is
     *  the UI form of ADR-0012's "unused capability = empty registration". */
    onProfile?: () => void
    /** Omit in an app that mounts no security screen: the entry is then not offered, as `onProfile`'s. */
    onSecurity?: () => void
    onSignOut: () => void
    /** The app's own entries: Mantine `Menu.Item`s, shown before Sign out. */
    items?: ReactNode
    /** `'touch'` for a 44 px trigger and rows (`ControlSize`). */
    size?: ControlSize | undefined
}) {
    const t = useTranslations('auth')
    const controls = useFrameControls()
    // `null` is a prop like any other: it wins, as an empty menu of the app's entries.
    const appItems = items !== undefined ? items : controls.userMenuItems
    const target = touchTarget(size ?? controls.size)

    return (
        <Menu
            position="bottom-end"
            width={260}
            styles={{ item: target }}
            // No focus placeholder: Mantine puts a focusable `div` inside `role="menu"` otherwise, and a menu may hold only
            // menu items (axe's aria-required-children, safeinsights/sssb#990).
            withInitialFocusPlaceholder={false}
        >
            <Menu.Target>
                {/* The trigger shows only initials. They are a symbol, like a "B" on a Bold button, not a
                    label (WCAG 2.5.3's carve-out), so they are aria-hidden and a visually hidden line names
                    the button with the user's full name (the email when the name is blank). Named by its
                    content, never an aria-label: axe 4.14 compares an aria-label with the on-screen
                    initials. A checker that compares the computed name instead may still flag this. */}
                <UnstyledButton
                    data-testid="user-menu"
                    style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', ...target }}
                >
                    <VisuallyHidden>{t('userMenuLabel', { name: user.name.trim() || user.email })}</VisuallyHidden>
                    <Avatar
                        aria-hidden
                        radius="xl"
                        styles={{ placeholder: { color: '#fff', background: 'var(--mantine-color-dark-6)' } }}
                    >
                        {avatarInitials(user.name, user.email)}
                    </Avatar>
                </UnstyledButton>
            </Menu.Target>
            <Menu.Dropdown>
                <Menu.Label>
                    <PreviewRow
                        name={user.name}
                        fallback={user.email}
                        title={user.name}
                        subtitle={user.email}
                        rounded
                    />
                </Menu.Label>
                <Menu.Divider />
                {onProfile ? (
                    <Menu.Item leftSection={<UserIcon />} onClick={onProfile} data-testid="menu-profile">
                        {t('profileLink')}
                    </Menu.Item>
                ) : null}
                {onSecurity ? (
                    <Menu.Item leftSection={<ShieldIcon />} onClick={onSecurity} data-testid="menu-security">
                        {t('securityTitle')}
                    </Menu.Item>
                ) : null}
                {appItems}
                <Menu.Item leftSection={<SignOutIcon />} onClick={onSignOut} data-testid="menu-signout">
                    {t('signOut')}
                </Menu.Item>
            </Menu.Dropdown>
        </Menu>
    )
}
