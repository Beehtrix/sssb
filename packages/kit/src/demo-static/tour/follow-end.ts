'use client'

import { type RefObject, useEffect, useLayoutEffect, useRef } from 'react'

/** How far from the end still counts as the end, in px: a fractional scroll position never lands exactly on it. */
const END_SLACK = 2

/** Input that is the viewer's own: a smooth scroll the box is still making stops being "ours" the moment they act. */
const VIEWER_INPUT = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const

function reducedMotion(): boolean {
    return (
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
    )
}

/**
 * A log that follows its newest line (safeinsights/sssb#675): each time `count` grows, the box scrolls to its end, while
 * the viewer is at the end of it. A viewer who has scrolled up to read is left where they are, and the box follows again
 * once they are back at the end. The scroll is smooth, or at once under reduced motion.
 *
 * A smooth scroll the box makes itself reports its progress as scroll events short of the end; those are not the
 * viewer leaving, so the box tells them apart by input of the viewer's own (a wheel, a touch, a press, a key), which
 * ends the box's own scroll as theirs.
 */
export function useFollowEnd(ref: RefObject<HTMLElement | null>, count: number): void {
    // Whether the box is following the end: true until the viewer scrolls away from it.
    const following = useRef(true)
    // Whether a scroll the box started is still under way.
    const scrolling = useRef(false)
    const seen = useRef<number | null>(null)

    useEffect(() => {
        const box = ref.current
        if (!box) return
        const onScroll = () => {
            const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight <= END_SLACK
            if (atEnd) {
                following.current = true
                scrolling.current = false
            } else if (!scrolling.current) following.current = false
        }
        const onViewer = () => {
            scrolling.current = false
        }
        box.addEventListener('scroll', onScroll)
        for (const type of VIEWER_INPUT) box.addEventListener(type, onViewer, { passive: true })
        return () => {
            box.removeEventListener('scroll', onScroll)
            for (const type of VIEWER_INPUT) box.removeEventListener(type, onViewer)
        }
    }, [ref])

    // After the new line is drawn, before it is painted: the box has its new height when it scrolls.
    useLayoutEffect(() => {
        const box = ref.current
        const before = seen.current
        seen.current = count
        if (!box || typeof box.scrollTo !== 'function') return
        // Lines already there when the box first appears (an actor's log the card opens on) show their end at once.
        if (before === null) {
            if (count > 0) box.scrollTo({ top: box.scrollHeight, behavior: 'auto' })
            return
        }
        if (count <= before || !following.current) return
        scrolling.current = true
        box.scrollTo({ top: box.scrollHeight, behavior: reducedMotion() ? 'auto' : 'smooth' })
    }, [ref, count])
}
