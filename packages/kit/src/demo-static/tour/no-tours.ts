import { tours as appTours } from '@sssb/app-config/tours'
import type { reloadEndedATour as engineReloadEndedATour, ToursHandle, useTours as engine } from './use-tours'

/**
 * THE TOUR ENGINE'S STAND-IN, for a static demo built with `staticDemoConfig({ tours: false })` (`@sssb/tools/vite`,
 * safeinsights/sssb#656). The preset resolves the engine (./use-tours.tsx) to this module, so a demo whose app
 * registers no tours ships none of the engine. The handle below has no Tours tab, no focus and no expand request, as
 * the engine's has for an app with no tours, and no overlay at all where the engine's renders one with no tour active.
 *
 * Its types come from the engine (type imports, erased before the build resolves anything). A change to the handle
 * fails the typecheck here rather than the demo; the hook is typed as the engine's, so the shell's call is checked
 * against the engine's options, which this one reads none of.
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

/**
 * The engine's `reloadEndedATour`, which the shell asks as it first renders: with no tours, no tour was under way for a
 * reload to end. Every value the shell imports from the engine has its stand-in here, or the demo does not build.
 */
export const reloadEndedATour: typeof engineReloadEndedATour = () => false
