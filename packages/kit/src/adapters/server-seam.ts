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
 * Says in the server's log that the seam failed to load, once for each distinct error and consequence in the process's life: every
 * job and every erasure asks again (a load that fails is tried again), and a broken deployment would otherwise write the
 * line on each. The error stays in the log: it can name a module path or the missing environment of the app's
 * registry, which nothing an admin reads should carry.
 */
const warned = new Set<string>()
export function warnSeamFailed(error: unknown, consequence: string): void {
    const message = error instanceof Error ? error.message : String(error)
    // Keyed on what it stops too: a job's warning must not silence the line saying erasures cannot run.
    const key = `${consequence}\n${message}`
    if (warned.has(key)) return
    warned.add(key)
    console.warn(`SSSB: the server-only seam (src/app-config/server.ts) failed to load, so ${consequence}: ${message}`)
}

/**
 * {@link appContext} as the job runners hand it on: a seam that fails to load gives no `ctx.app`, with a warning
 * ({@link warnSeamFailed}), rather than failing every job, most of which never read it; a handler that needs it fails
 * its own job. The personal-data runner is stricter: an erasure must not finish while an outside tool's data is still
 * held, so a seam that fails there fails the step (`server-lib/personal-data.ts`).
 */
export async function appContextOrNone(): Promise<AppContext | undefined> {
    try {
        return await appContext()
    } catch (error) {
        warnSeamFailed(error, 'job handlers get no ctx.app')
        return undefined
    }
}
