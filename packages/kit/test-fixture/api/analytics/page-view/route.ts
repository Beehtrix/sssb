import { analytics } from '@sssb/kit/adapters/index'
import { withPortErrors } from '../../stand-ins'

/**
 * FIXTURE ROUTE — SCANNED, NEVER SERVED. See ../../dockets/route.ts for what this tree is.
 *
 * THIS FILE backs the `analytics/page-view/route.ts` EXACT exemption: a telemetry beacon records a
 * page view and mutates no product resource. The gate is `analytics.capture(` — the beacon speaks to
 * the analytics port, which is the checkable half of "mutates no product resource"; a same-named route
 * that wrote product rows instead would not contain it.
 *
 * `analytics` is SSSB's own (@sssb/kit/adapters/index), not a stand-in: the gate is pinned to the kit's file and
 * the name it exports there (safeinsights/sssb#1001), as ../../profile/route.ts says.
 */
export async function POST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        await analytics.capture('page_view', { path: '/fixture' })
        return new Response(null, { status: 204 })
    })
}
