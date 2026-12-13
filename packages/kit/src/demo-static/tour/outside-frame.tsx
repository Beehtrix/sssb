'use client'

import { Box, Group, Stack, Text } from '@mantine/core'
import type { ReactNode } from 'react'
import { useId } from 'react'
import { colorAlpha, tourToken } from './tokens'
import type { OutsideView } from './tour-stage'

/** How wide a stripe and its gap are, in the frame's margin. */
const STRIPE_PX = 10

/**
 * The frame a stage card wears when it shows something OUTSIDE the product (safeinsights/sssb#633): an email arriving in
 * someone's mail client, or an external system at work. Those look like the product's own screens, so a viewer cannot
 * tell what the product does from what the world around it does and the demo only simulates. The frame says so: a dashed,
 * striped border, an "outside the app" badge, the place (what the card shows, "Email" or an actor's title) and one line
 * on what plays it in the demo. Its colours are the `outside-*` theme tokens (./tokens.ts), so it takes the app's theme.
 *
 * `outside` is the card view's, every string already resolved by the engine (`OutsideView`): this component translates
 * nothing. Null means no frame (an action's `outside: false`): the children show as they would without it. The content
 * sits on a solid panel inside the frame, so what the card shows stays as readable as it is without the stripes.
 */
export function OutsideFrame({ outside, children }: { outside: OutsideView | null; children: ReactNode }) {
    const headingId = useId()
    if (outside === null) return <>{children}</>
    return (
        <Box
            role="group"
            aria-labelledby={headingId}
            data-testid="tour-outside-frame"
            style={{
                borderWidth: 2,
                borderStyle: 'dashed',
                borderColor: tourToken('outside-border'),
                borderRadius: 12,
                padding: 8,
                background: `repeating-linear-gradient(135deg, ${tourToken('outside-stripe')} 0 ${STRIPE_PX}px, transparent ${STRIPE_PX}px ${STRIPE_PX * 2}px)`,
            }}
        >
            <Stack gap={8}>
                <Group id={headingId} gap={8} wrap="wrap" align="center" style={{ padding: '2px 4px 0' }}>
                    <Text
                        component="span"
                        size="xs"
                        fw={800}
                        tt="uppercase"
                        data-testid="tour-outside-badge"
                        style={{
                            background: tourToken('outside-badge-bg'),
                            color: tourToken('outside-badge-fg'),
                            borderRadius: 999,
                            padding: '2px 10px',
                            letterSpacing: 0.5,
                        }}
                    >
                        {outside.badge}
                    </Text>
                    <Text
                        component="span"
                        size="sm"
                        fw={700}
                        data-testid="tour-outside-place"
                        style={{ color: tourToken('dialog-fg') }}
                    >
                        {outside.place}
                    </Text>
                    <Text
                        component="span"
                        size="xs"
                        data-testid="tour-outside-played-by"
                        style={{ color: tourToken('dialog-muted') }}
                    >
                        {outside.playedBy}
                    </Text>
                </Group>
                <Stack
                    gap="sm"
                    style={{
                        background: tourToken('dialog-bg'),
                        borderWidth: 1,
                        borderStyle: 'solid',
                        borderColor: colorAlpha(tourToken('outside-border'), 40),
                        borderRadius: 8,
                        padding: 12,
                    }}
                >
                    {children}
                </Stack>
            </Stack>
        </Box>
    )
}
