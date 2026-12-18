import { isSimulated } from '../adapters/index'
import type { SimulatorRouteContext } from './simulator-api'

/**
 * The Simulator panel's catch-all route, shipped in the kit so an app mounts it with one line (safeinsights/sssb#114):
 *
 *     // src/app/api/simulator/[...path]/route.ts
 *     export { simulatorGET as GET, simulatorPOST as POST } from '@sssb/kit/server-lib/simulator-routes'
 *
 * Every `/api/simulator/<path>` call the panel makes lands there and is answered by SSSB's `simulatorApi`
 * (`./simulator-api.ts`: People, Mail, Messages, Events, Jobs with the world clock, Hooks, Errors, Snapshots, and Tours
 * once the app registers one). A route file of the app's own beside it, `api/simulator/<name>/route.ts`, still wins for
 * its path.
 *
 * Each handler opens with the simulated-mode 404 and loads `simulatorApi` only after it, with `import()`, so a real
 * build never loads it. That first line is also the gate the authorization scan checks, here in the kit's source: the
 * framework's `simulator/` exemption (`@sssb/kit/authz/route-policy`) spares these handlers `authorize(...)` as a
 * simulated-world surface, and its cross-site entry for this path spares them the guard the scan cannot see,
 * `simulatorApi` running it itself, only while each opens with that line.
 */

/** The panel's reads (mount as `GET` at `src/app/api/simulator/[...path]/route.ts`). */
export async function simulatorGET(request: Request, context: SimulatorRouteContext): Promise<Response> {
    if (!isSimulated) return new Response(null, { status: 404 })
    const { simulatorApi } = await import('./simulator-api')
    return simulatorApi(request, context)
}

/** The panel's actions (mount as `POST` at `src/app/api/simulator/[...path]/route.ts`). */
export async function simulatorPOST(request: Request, context: SimulatorRouteContext): Promise<Response> {
    if (!isSimulated) return new Response(null, { status: 404 })
    const { simulatorApi } = await import('./simulator-api')
    return simulatorApi(request, context)
}
