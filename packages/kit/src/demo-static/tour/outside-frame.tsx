'use client'

import { Stack, Text } from '@mantine/core'
import type { ReactNode } from 'react'
import { tourToken } from './tokens'
import type { OutsideView } from './tour-stage'

/**
 * The parts of the OUTSIDE frame (safeinsights/sssb#633, #677): the frame a stage card wears when it shows something
 * outside the product, an email arriving in someone's mail client or an external system at work. Those look like the
 * product's own screens, so a viewer cannot tell what the product does from what the world around it does and the demo
 * only simulates. The card says so by its frame: striped (`outside-frame-bg`), with the "Outside the app" badge as its
 * label, and the place (what the card shows, "Email" or an actor's title) as the heading of its panel, with one line
 * under it on what plays it in the demo.
 *
 * `TourDialog` (./tour-stage.tsx) draws the frame itself and puts these in it, so nothing of the card lies outside the
 * frame. `outside` is the card view's, every string already resolved by the engine (`OutsideView`): nothing here
 * translates. The test ids (`tour-outside-frame` on the frame, and the three below) are the ones an app's specs read.
 */

/** The frame's background when it shows something outside the product: stripes, as one CSS `background`. */
export const OUTSIDE_FRAME_BG = tourToken('outside-frame-bg')

/** The badge, as the outside frame's label: on a solid ground, so the stripes never run behind its words. */
export function OutsideBadge({ outside, id }: { outside: OutsideView; id: string }) {
    return (
        <Text
            id={id}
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
                // One line in the frame's 40 px edge, however long an app's own wording is: it never spills into the panel.
                display: 'inline-block',
                maxWidth: '100%',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
            }}
        >
            {outside.badge}
        </Text>
    )
}

/** The panel's heading on an outside card: the place, which names the dialog, and what plays it, under it. */
export function OutsideHeading({ outside, id, place }: { outside: OutsideView; id: string; place: ReactNode }) {
    return (
        <Stack gap={2}>
            <Text id={id} fw={700} size="lg" data-testid="tour-outside-place" style={{ color: tourToken('dialog-fg') }}>
                {place}
            </Text>
            <Text size="xs" data-testid="tour-outside-played-by" style={{ color: tourToken('dialog-muted') }}>
                {outside.playedBy}
            </Text>
        </Stack>
    )
}
