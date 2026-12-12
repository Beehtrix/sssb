/**
 * Where an app's `startTour` (./start-tour.ts) finds the page's tour engine (safeinsights/sssb#620).
 *
 * The engine (./use-tours.tsx) registers itself when it mounts and again whenever it takes the driver back, and
 * unregisters when it unmounts. One engine drives a page (safeinsights/sssb#516): the latest to mount, or the latest to
 * take the driver back, which is the latest to register here, so the last registration is the one a start goes to. With
 * none registered (a real deployment, where no simulated host mounts an engine) a start does nothing.
 *
 * Kept apart from ./start-tour.ts so the public subpath carries only `startTour` and `useCanStartTour`: registering is
 * the engine's business, never an app's.
 */

export interface TourStarter {
    /** The ids of the tours this engine can run. */
    ids: readonly string[]
    /** Start a tour: the engine's own start, which the Tours tab's Start also calls. */
    start: (id: string) => void
}

const starters: TourStarter[] = []
const listeners = new Set<() => void>()

function changed() {
    for (const listener of [...listeners]) listener()
}

/** Make `starter` the one a start goes to (registering it if it is not yet). Returns its unregister. */
export function registerTourStarter(starter: TourStarter): () => void {
    const at = starters.indexOf(starter)
    // Already the last: nothing changes.
    if (at < 0 || at !== starters.length - 1) {
        if (at >= 0) starters.splice(at, 1)
        starters.push(starter)
        changed()
    }
    return () => {
        const index = starters.indexOf(starter)
        if (index < 0) return
        starters.splice(index, 1)
        changed()
    }
}

/** The engine a start goes to now, or null. */
export function currentTourStarter(): TourStarter | null {
    return starters.at(-1) ?? null
}

/** Hear every change of who a start goes to. Returns the unsubscribe. */
export function subscribeTourStarter(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
}
