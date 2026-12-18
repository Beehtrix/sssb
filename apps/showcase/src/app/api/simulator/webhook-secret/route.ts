import { isDemoMode, isSimulated } from '@sssb/kit/adapters/index'
import { devWebhookSecret } from '@sssb/kit/adapters/fake/service-auth'
import { withPortErrors } from '../../respond'

/**
 * Simulator-mode gate, not a role gate (design invariant): 404s outside simulated mode, first line.
 * Reveals the per-checkout inbound-webhook secret, the cron route's credential, so the operator can
 * hand-POST /api/webhooks/cron as the scheduled tick would. /api/webhooks/jobs refuses it: a build
 * reports its job's end with that job's own token, which /api/simulator/actors/builds hands out
 * (safeinsights/sssb#329). Simulated-mode only — the real secret lives in the environment.
 *
 * Never on a hosted demo (`DEMO_MODE=1`), which anyone who reaches it drives: with the secret, they could call every
 * `webhooks/` route of the demo, the tick and the Standard Webhooks routes it keys among them (safeinsights/sssb#203).
 * A developer's own `next dev` and CI's e2e build still answer it, the second for the spec that proves a build's job
 * cannot be completed with it. On a dev server the request proxy has already refused a rebound host name.
 */
export async function GET(request: Request): Promise<Response> {
    if (!isSimulated) return new Response(null, { status: 404 })
    if (isDemoMode) return new Response(null, { status: 404 })
    return withPortErrors(request, async () => Response.json({ secret: devWebhookSecret() }))
}
