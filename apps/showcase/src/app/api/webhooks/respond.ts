import { AuthRequiredError } from '@sssb/kit/ports/errors'
import { type ClaimedMailgunWebhook, verifyAndClaimMailgunWebhook } from '@sssb/kit/service-auth/mailgun'
import { verifyWebhookCaller } from '@sssb/kit/service-auth/webhook'
import { mapPortErrors } from '../respond'

/**
 * Wraps an inbound-webhook route handler. Checks the shared webhook secret on the FIRST line — a
 * missing/wrong secret is an opaque 401 `{ error: 'unauthorized' }` — then runs the handler inside
 * mapPortErrors, whose InvalidTransitionError → 409 mapping means a webhook redelivery racing a
 * state change surfaces as a 409, not a 500.
 *
 * Like /api/service/*, these routes ship in REAL builds; never add `export const runtime = 'edge'`
 * (node:crypto for the constant-time secret compare).
 */
export function withWebhookSecret<P = Record<string, string>>(
    handler: (ctx: { request: Request; params: P }) => Promise<Response>,
): (request: Request, context: { params: Promise<P> }) => Promise<Response> {
    return async (request, context) => {
        try {
            verifyWebhookCaller(request)
        } catch (error) {
            if (error instanceof AuthRequiredError) return Response.json({ error: 'unauthorized' }, { status: 401 })
            throw error
        }
        const params = (await context?.params) as P
        // mapPortErrors already maps InvalidTransitionError → the 409 body described above.
        return mapPortErrors(() => handler({ request, params }))
    }
}

/**
 * Wraps the Mailgun INBOUND webhook route. Mailgun POSTs `multipart/form-data` and signs the
 * request as HMAC-SHA256(signingKey, `${timestamp}${token}`); this reads the form ONCE, verifies the
 * signature + freshness + single-use token (verifyAndClaimMailgunWebhook, which claims the token in the database every
 * server instance shares), then hands the parsed FormData to the handler. A missing/invalid signature is the same
 * opaque 401 as the shared-secret path; an unparseable body is a 400; a replay store that cannot answer throws, a 5xx,
 * and Mailgun retries. When the handler then throws or answers 5xx, the claim is released, so
 * Mailgun's retry of the unprocessed message is processed rather than refused as a replay. Intake throws only before this
 * delivery calls an app's handler (once it has, it answers), so the retry is safe: a message whose handler another
 * delivery has called is answered from its row and runs nothing (`messageId`, ./email/route.ts). Sits under the `webhooks/` authorize()-exemption (a machine caller, not a user session — the
 * exemption's mustMatch accepts this wrapper as well as withWebhookSecret). Ships in REAL builds; keep
 * the node runtime upstream for consistency with the shared-secret wrapper (the Mailgun compare itself is the
 * pure-TS timingSafeHexEqual from core, not node:crypto).
 */
export function withMailgunSignature(
    handler: (ctx: { form: FormData; request: Request }) => Promise<Response>,
): (request: Request) => Promise<Response> {
    return async (request) => {
        return mapPortErrors(async () => {
            let form: FormData
            try {
                form = await request.formData()
            } catch {
                return Response.json({ error: 'invalid-payload' }, { status: 400 })
            }
            let claimed: ClaimedMailgunWebhook
            try {
                claimed = await verifyAndClaimMailgunWebhook({
                    timestamp: String(form.get('timestamp') ?? ''),
                    token: String(form.get('token') ?? ''),
                    signature: String(form.get('signature') ?? ''),
                })
            } catch (error) {
                if (error instanceof AuthRequiredError) {
                    return Response.json({ error: 'unauthorized' }, { status: 401 })
                }
                throw error
            }
            try {
                const response = await handler({ form, request })
                // Released quietly: a store that cannot release must not replace the handler's own answer.
                if (response.status >= 500) await claimed.release().catch(() => {})
                return response
            } catch (error) {
                // The handler's error is the one to see: a store that also fails to release must not replace it.
                await claimed.release().catch(() => {})
                throw error
            }
        })
    }
}
