import { abilityActorFromService, authorize } from '@sssb/kit/authz/authorize'
import { withServiceCaller } from '@sssb/kit/server-lib/service-caller'

/**
 * FIXTURE ROUTE — SCANNED, NEVER SERVED. See ../../dockets/route.ts for what this tree is.
 *
 * THIS FILE is the scan's MACHINE route: a caller that is not a person (a verified service key) making
 * a mutation, authorized like any other route by passing its machine actor to `authorize(...)`. Service
 * routes used to sit under a `service/` prefix exemption ("org-scoped by construction"); a machine
 * actor gave them a per-action check instead, so the exemption is gone and this route has to call
 * `authorize(...)` for real. It must ALSO be wrapped by `withServiceCaller`, the wrapper that verifies the
 * caller and builds that actor: the scan requires both under `service/`, per verb, so the handler is itself
 * the call (`export const POST = withServiceCaller(…)`), the shape the showcase's service route has.
 *
 * `withServiceCaller` is SSSB's own (`@sssb/kit/server-lib/service-caller`): the scan knows the wrapper by the file it
 * resolves to, so a stand-in of the fixture's would not be the gate (safeinsights/sssb#942). The POST hands it SSSB's
 * options too (`verifyServiceCaller`'s, safeinsights/sssb#735 and #736): the scan reads only the first argument as the
 * handler, and the gate still holds.
 */
/** The machine's READ, under the same two requirements: wrapped by `withServiceCaller`, and authorized. */
export const GET = withServiceCaller(async ({ identity }) => {
    authorize(abilityActorFromService(identity), 'read', { type: 'Job', orgId: identity.orgId })
    return Response.json({ jobs: [] })
})

export const POST = withServiceCaller(
    async ({ identity }) => {
        authorize(abilityActorFromService(identity), 'update', { type: 'Job', orgId: identity.orgId })
        return Response.json({ ok: true })
    },
    { allowNoAudience: true, maxTokenAge: 120 },
)
