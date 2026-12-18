import type { AppContext } from '../core/app-context'

/**
 * The app's server-only seam module (`@sssb/app-config/server`, `src/app-config/server.ts`), loaded the first time
 * something asks for it, never while a module of SSSB's loads: a server seam may import the registry (./index.ts, for
 * `isSimulated` or `db`, or the app's own registry, which imports it), and the registry builds strategies as it loads,
 * so a static import here would close a cycle that breaks whichever of the two modules loads first (an error, or a load
 * that never finishes). Loaded once; a load that fails is tried again next time.
 */
let serverSeamLoad: Promise<unknown> | undefined
export function serverSeam(): Promise<unknown> {
    serverSeamLoad ??= import('@sssb/app-config/server').catch((error: unknown) => {
        serverSeamLoad = undefined
        throw error
    })
    return serverSeamLoad
}

/**
 * What the server seam exports as `appContext`, the app's own server-side services (its ports, an outside tool's
 * client), which SSSB hands to the app's personal-data hooks and job handlers as `context.app` (safeinsights/sssb#885).
 * Those two are registered in seam modules the browser bundles too, so they may not load a server module themselves,
 * not even with `import()`: Next refuses the build, and the static demo inlines it. Undefined when the seam exports
 * none; a seam that fails to load throws.
 */
export async function appContext(): Promise<AppContext | undefined> {
    const seam = (await serverSeam()) as Record<string, unknown>
    return seam['appContext'] as AppContext | undefined
}

/**
 * {@link appContext} as the runners hand it on: a seam that fails to load gives no `context.app`, with a warning in the
 * server's log, rather than failing every job and every erasure, most of which never read it. A hook or a handler that
 * needs it then fails at its own step, saying what it lacked. The seam's error stays in the log: it can name a module
 * path or the missing environment of the app's registry, which nothing an admin reads should carry.
 */
export async function appContextOrNone(): Promise<AppContext | undefined> {
    try {
        return await appContext()
    } catch (error) {
        console.warn(
            `SSSB: the server-only seam (src/app-config/server.ts) failed to load, so hooks and job handlers get no ` +
                `context.app: ${error instanceof Error ? error.message : String(error)}`,
        )
        return undefined
    }
}
