'use client'

import { useSyncExternalStore } from 'react'
import { currentRunningTour, subscribeRunningTour } from './running-registry'

/**
 * Read the guided tour the page is running, from the APP's own components (safeinsights/sssb#1133): a view that changes
 * while a tour runs, a banner that says where the viewer is.
 *
 * The page's tour engine is the one a simulated host mounts (the static demo's shell, or the server's Simulator), so this
 * reads the same on both hosts, from anywhere in the page. Outside a simulated host there is no engine, and the hook
 * answers null. Importing this module pulls in no part of the engine.
 *
 * Its answer goes null when the tour ends, and for a moment while a host remounts the engine (a provider keyed by person
 * above `DemoShell`) until the new engine resumes the step: react to a tour's end through `DemoShell`'s `onTourEnd`,
 * which says whether the viewer finished it, never through this going null.
 */

/** The tour the page is running, as its bar shows it. */
export interface RunningTour {
    /** The tour's id, as the app registers it (`TourDefinition.id`). */
    id: string
    /** The step the bar shows, from 1 to `total`: 0 while the tour's opening page (`TourDefinition.intro`) is up. */
    step: number
    /** How many steps the tour has. */
    total: number
}

/** How a tour ended, for `DemoShell`'s `onTourEnd`. */
export interface TourEnd {
    /** The tour's id. */
    tourId: string
    /**
     * Whether the viewer finished it: Next (or Finish) on its last step. False for every other end: Exit, Leave from the
     * guard's prompt, a reload that took the tour's world with it, and another tour started over it.
     */
    finished: boolean
}

/** The tour the page is running now, or null: none, no simulated host, or on the server. */
export function useRunningTour(): RunningTour | null {
    // On the server, and on the first client render (hydration), no engine has published yet.
    return useSyncExternalStore(subscribeRunningTour, currentRunningTour, () => null)
}
