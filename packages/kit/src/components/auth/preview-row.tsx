'use client'

import { Avatar, Group, Stack, Text } from '@mantine/core'
import type { ReactNode } from 'react'
import { avatarInitials } from './initials'

// Avatars are a dark filled neutral (white initials on near-black): the hash-colored
// `color="initials"` variants — and even Mantine's default gray placeholder — land at ~3.7–4.4:1 for
// many hue+initials combinations and can't clear WCAG AA reliably (Mantine's default autoContrast
// threshold doesn't align with 4.5:1 either; SSSB's theme sets its own, ../../theme.ts). White-on-dark
// is ~15:1 for any initials. See docs/build-notes.md.

/**
 * The one identity row behind both the OrgSwitcher and the UserMenu — an initials avatar plus a
 * stacked title / subtitle, truncation-safe. Clerk composes its OrganizationPreview and UserPreview
 * from a single such element; we do the same in Mantine (ADR-0003, one owned auth UI).
 */
export function PreviewRow({
    name,
    fallback,
    title,
    subtitle,
    badge,
    rounded = false,
    size = 'md',
}: {
    /** Seeds the initials avatar (org name or person name). */
    name: string
    /** Where the initials come from when `name` has no word that starts with a letter (a person's email).
     *  The title when omitted. */
    fallback?: string
    title: string
    subtitle?: ReactNode
    badge?: ReactNode
    /** Round avatar for people, squared for orgs (mirrors Clerk's org-vs-user distinction). */
    rounded?: boolean
    size?: 'sm' | 'md'
}) {
    const dim = size === 'sm' ? 30 : 38
    return (
        <Group gap="sm" wrap="nowrap" style={{ minWidth: 0 }}>
            <Avatar
                radius={rounded ? 'xl' : 'sm'}
                size={dim}
                // Decorative: the title beside it already says the name, so assistive tech skips the
                // initials rather than read "DO Dana Okoye".
                aria-hidden
                styles={{
                    placeholder: { color: '#fff', background: 'var(--mantine-color-dark-6)' },
                }}
            >
                {avatarInitials(name, fallback ?? title)}
            </Avatar>
            <Stack gap={2} style={{ minWidth: 0 }}>
                <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
                    {/* Explicit dark color: inside Mantine's Menu.Label (user menu header) an
                        uncolored Text would inherit the label's dimmed gray-6 (~3.3:1, fails AA). */}
                    <Text size="sm" fw={600} truncate c="gray.9">
                        {title}
                    </Text>
                    {badge}
                </Group>
                {subtitle != null ? (
                    <Text size="xs" c="gray.7" truncate component="div">
                        {subtitle}
                    </Text>
                ) : null}
            </Stack>
        </Group>
    )
}
