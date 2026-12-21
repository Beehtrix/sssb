/**
 * Where an app's `useRunningTour` (./running-tour.ts) reads the tour the page's engine is running (safeinsights/sssb#1133).
 *
 * The engine (./use-tours.tsx) publishes what its bar shows after each commit, and null when it runs no tour or
 * unmounts. One engine drives a page (safeinsights/sssb#516), so the slot holds one tour: the latest engine to publish a
 * running tour owns it, and only its owner clears it, so an engine another mount idled cannot clear the tour the new one
 * resumed.
 *
 * Kept apart from ./running-tour.ts so the public subpath carries only the hook and its types: publishing is the
 * engine's business, never an app's.
 */

import type { RunningTour } from './running-tour'

let slot: { owner: object; tour: RunningTour } | null = null
const listeners = new Set<() => void>()

function same(a: RunningTour | null, b: RunningTour | null): boolean {
    if (a === null || b === null) return a === b
    return a.id === b.id && a.step === b.step && a.total === b.total
}

/** Publish `owner`'s running tour, or null when it runs none. A null clears the slot only where `owner` holds it. */
export function publishRunningTour(owner: object, tour: RunningTour | null) {
    if (tour === null) {
        if (slot?.owner !== owner) return
        slot = null
    } else {
        if (slot?.owner === owner && same(slot.tour, tour)) return
        // A fresh object per change, so `useSyncExternalStore` sees one, and the same object between changes.
        slot = { owner, tour: { id: tour.id, step: tour.step, total: tour.total } }
    }
    for (const listener of [...listeners]) listener()
}

/** The tour the page's engine is running now, or null. */
export function currentRunningTour(): RunningTour | null {
    return slot?.tour ?? null
}

/** Hear every change of the running tour. Returns the unsubscribe. */
export function subscribeRunningTour(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
}
