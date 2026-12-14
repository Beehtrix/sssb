import { tours as appTours } from '@sssb/app-config/tours'
import type { ToursHandle, useTours as engine } from './use-tours'

/**
 * THE TOUR ENGINE'S STAND-IN, for a static demo built with `staticDemoConfig({ tours: false })` (`@sssb/tools/vite`,
 * safeinsights/sssb#656). The preset resolves the engine (./use-tours.tsx) to this module, so a demo whose app
 * registers no tours ships none of the engine: the handle below is the one the engine gives an app with no tours, so
 * the Simulator has no Tours tab and nothing draws an overlay.
 *
 * Its types come from the engine (type imports, erased before the build resolves anything), so a change to the handle
 * or to the hook's options fails the typecheck here rather than the demo.
 *
 * An app that registers a tour with the option still set would lose it without a word, so that throws instead, when the
 * shell renders: the app's static demo fails its own specs, and the message names the line to remove.
 */
const NO_TOURS: ToursHandle = Object.freeze({ tab: undefined, overlay: null, focus: undefined, expandRequest: 0 })

/** The engine's hook, as an app with no tours gets it: it takes the same options and reads none of them. */
export const useTours: typeof engine = () => {
    if (appTours.length > 0) {
        const count = appTours.length === 1 ? '1 tour' : `${appTours.length} tours`
        throw new Error(
            `This app registers ${count} (src/app-config/tours.ts), but its static demo is built with ` +
                '`staticDemoConfig({ tours: false })`, which leaves the tour engine out. Remove `tours: false` from ' +
                'vite.demo.config.ts to build the engine in.',
        )
    }
    return NO_TOURS
}
