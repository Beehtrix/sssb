'use client'

import { useCallback, useSyncExternalStore } from 'react'
import { currentTourStarter, subscribeTourStarter } from './start-registry'

/**
 * Start a guided tour from the APP's own page (safeinsights/sssb#620): a "Take the tour" button, a link in a banner.
 *
 * The page's tour engine is the one a simulated host mounts (the static demo's shell, or the server's Simulator), so
 * this works on both hosts from anywhere in the page, whatever the React tree. Outside a simulated host there is no
 * engine, and both of these say so: `startTour` does nothing and answers `false`, and `useCanStartTour` answers `false`,
 * so a button shown only when it answers `true` never shows in a real deployment.
 *
 * A start builds the tour's start world, as the Simulator Tours tab's Start does. Unlike the tab, whose Start is
 * disabled while a tour runs, `startTour` takes over a running tour: the new one replaces it once its world is built.
 * This module is the only one an app needs for it: importing it pulls in no part of the engine.
 */

/** Start the tour with this id. Answers whether a tour engine took the start (false: none on this page, or no such tour). */
export function startTour(id: string): boolean {
    const starter = currentTourStarter()
    if (!starter?.ids.includes(id)) return false
    starter.start(id)
    return true
}

/** Whether `startTour(id)` would start a tour now: a simulated host's engine is mounted and registers that tour. */
export function useCanStartTour(id: string): boolean {
    const read = useCallback(() => currentTourStarter()?.ids.includes(id) ?? false, [id])
    // On the server, and on the first client render (hydration), no engine is mounted yet.
    return useSyncExternalStore(subscribeTourStarter, read, () => false)
}
