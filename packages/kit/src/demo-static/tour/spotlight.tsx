'use client'

import { Box } from '@mantine/core'
import { useEffect, useState } from 'react'
import type { TourMiss } from './contracts'
import { cancellable } from './driver'
import { colorAlpha, resolvedTourToken, tourToken } from './tokens'

/**
 * The SPOTLIGHT: what a step's `spotlight` selector does to the page. `useSpotlight` is the engine's effect (it finds
 * the target, haloes it and reports whether it is lit); `SpotlightScrim` is the dimming layer the overlay draws while
 * it is. Both were moved out of ./use-tours.tsx and ./tour-overlay.tsx without change (the commit that did it changed
 * nothing else), so the slice that changes how a target is lit has a file of its own; the theme tokens (./tokens.ts)
 * came after.
 */

/** How long the spotlight effect waits for its target before calling it a miss. */
const SPOTLIGHT_TIMEOUT_MS = 1_500
const SPOTLIGHT_POLL_MS = 60

/**
 * The vignette: dim the page, halo the target. Answers whether the target is lit. The backdrop renders only once the
 * target is actually there, so a stale selector never leaves the page dimmed with nothing lit — and it
 * is recorded as a miss, because a spotlight that stopped pointing at anything is exactly the
 * rot this gate exists to catch.
 */
export function useSpotlight({
    spotlight,
    touring,
    addMiss,
}: {
    spotlight: string | null
    touring: boolean
    addMiss: (miss: TourMiss) => void
}): boolean {
    const [spotlit, setSpotlit] = useState(false)

    useEffect(() => {
        if (!spotlight || !touring) {
            // Syncing an external system (the DOM styles this effect owns) back to "nothing lit" — the
            // legitimate case the set-state-in-effect rule carves out.
            // eslint-disable-next-line react-hooks/set-state-in-effect
            setSpotlit(false)
            return
        }
        let target: HTMLElement | null = null
        let halo: Animation | undefined
        let previous: { position: string; zIndex: string } | null = null
        const deadline = Date.now() + SPOTLIGHT_TIMEOUT_MS
        const poll = setInterval(() => {
            const el = document.querySelector<HTMLElement>(spotlight)
            if (!el) {
                if (Date.now() > deadline) {
                    clearInterval(poll)
                    addMiss({ action: 'spotlight', target: spotlight })
                }
                return
            }
            clearInterval(poll)
            target = el
            previous = { position: el.style.position, zIndex: el.style.zIndex }
            // Lift the target above the backdrop. `static` cannot take a z-index, so it becomes
            // relative — the smallest change that makes stacking work on an arbitrary element.
            if (getComputedStyle(el).position === 'static') el.style.position = 'relative'
            el.style.zIndex = '1150'
            // Keyframes take literal values, never a `var()`: the halo token is read as the browser computes it here.
            const color = resolvedTourToken('halo', el)
            const glow = (ring: number, ringPercent: number, blur: number, spread: number, glowPercent: number) =>
                `0 0 0 ${ring}px ${colorAlpha(color, ringPercent)}, 0 0 ${blur}px ${spread}px ${colorAlpha(color, glowPercent)}`
            halo = cancellable(
                el.animate(
                    [
                        { boxShadow: glow(6, 75, 60, 10, 35) },
                        { boxShadow: glow(11, 50, 70, 16, 22) },
                        { boxShadow: glow(6, 75, 60, 10, 35) },
                    ],
                    { duration: 1500, iterations: Infinity },
                ),
            )
            setSpotlit(true)
            try {
                el.scrollIntoView({ block: 'center', behavior: 'smooth' })
            } catch {
                // no layout engine (unit tests) — the halo is still attached
            }
        }, SPOTLIGHT_POLL_MS)
        return () => {
            clearInterval(poll)
            halo?.cancel()
            if (target && previous) {
                target.style.position = previous.position
                target.style.zIndex = previous.zIndex
            }
            setSpotlit(false)
        }
    }, [addMiss, spotlight, touring])

    return spotlit
}

/**
 * The vignette. Pointer-events off: it dims, it never intercepts. The shield above it takes a viewer's
 * clicks, and one on the step's advance target counts as Next.
 */
export function SpotlightScrim() {
    return (
        <Box
            data-testid="tour-spotlight"
            style={{
                position: 'fixed',
                inset: 0,
                zIndex: 1100,
                background: tourToken('scrim'),
                pointerEvents: 'none',
            }}
        />
    )
}
