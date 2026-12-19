import { acceptInvite, devSignIn } from '../adapters/fake/auth'
import { isSimulated } from '../adapters/index'
import { acceptInviteRequest, recordJoinAcceptances } from './accept-invite'
import { readJsonObject, refuseOtherMethod, withPortErrors } from './route-respond'

/**
 * The simulated world's sign-in and invitation routes, shipped in the kit so an app mounts each with one line
 * (safeinsights/sssb#114):
 *
 *     // src/app/api/auth/dev-signin/route.ts
 *     export { devSignInPOST as POST } from '@sssb/kit/server-lib/simulated-session-handlers'
 *
 * | handler            | mount at                            | does                                          |
 * | ------------------ | ----------------------------------- | --------------------------------------------- |
 * | `devSignInPOST`    | `src/app/api/auth/dev-signin`       | sign in as a seeded person (the dev picker)   |
 * | `acceptInvitePOST` | `src/app/api/auth/accept-invite`    | accept an invitation (the accept-invite page) |
 *
 * Both answer 404 outside simulated mode, as their first line: in real mode the identity provider signs people in and
 * its ticket sign-up accepts an invitation. Neither calls `authorize(...)`, since nobody is signed in yet: each passes
 * the authorization scan by the framework's exemption for its path (`@sssb/kit/authz/route-policy`), whose gate the scan
 * checks here, in the kit's source (`devSignInPOST` opens with the simulated-mode 404, `acceptInvitePOST` reaches
 * `acceptInvite`, holding the invitation's id being what authorizes it). Mounted at a path whose exemption it does not
 * meet, either is judged as an ordinary route and fails. Each then opens with `withPortErrors(request, …)`, the cross-site guard: a simulated
 * build can be hosted.
 */

/** The longest code read: far past a backup code and its separators. */
const MAX_CODE_LENGTH = 64

/**
 * Simulated-mode sign-in as a seeded person (mount as `POST` at `src/app/api/auth/dev-signin/route.ts`): `{ personId }`,
 * and for a person who has set up a second factor, again with the code, `{ personId, code, kind }` (`kind` is
 * `'authenticator'` or `'backup'`). 200 `{ ok: true }` once the person is signed in. Anything else is not a 2xx, so a
 * picker that knows no second step shows a refusal: 401 `{ status: 'needs-second-factor', factors }` when a code is
 * needed, 401 `{ status: 'refused', reason }` for a code that was not taken, 429 for too many wrong codes. Whether a code
 * is needed is the fake identity provider's decision (`devSignIn`), never this route's.
 */
export async function devSignInPOST(request: Request): Promise<Response> {
    if (!isSimulated) return Response.json({ error: 'not found' }, { status: 404 })
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'POST')
        if (wrong) return wrong
        const { personId, code, kind } = await readJsonObject(request)
        if (typeof personId !== 'string' || !personId)
            return Response.json({ error: 'invalid-payload' }, { status: 400 })
        const badCode = code !== undefined && (typeof code !== 'string' || !code || code.length > MAX_CODE_LENGTH)
        const badKind = kind !== undefined && kind !== 'authenticator' && kind !== 'backup'
        if (badCode || badKind || (code === undefined && kind !== undefined))
            return Response.json({ error: 'invalid-payload' }, { status: 400 })
        const result =
            typeof code === 'string'
                ? await devSignIn(personId, kind === undefined ? { code } : { code, kind })
                : await devSignIn(personId)
        if (result.status === 'complete') return Response.json({ ok: true })
        const tooMany = result.status === 'refused' && result.reason === 'too-many-attempts'
        return Response.json(result, { status: tooMany ? 429 : 401 })
    })
}

/**
 * Accepting an invitation in the simulated world (mount as `POST` at `src/app/api/auth/accept-invite/route.ts`):
 * `{ inviteId, name, locale? }` from the accept page. The new person is signed in, or an account that already holds the
 * invited address joins the team, and the agreements the page showed are recorded as accepted: 200 `{ ok: true }`.
 * An existing account with a second factor is signed in only with its code, as `devSignInPOST` asks: 401
 * `{ status: 'needs-second-factor', factors }` without one (the page then asks for it and posts again with
 * `{ code, kind? }`), 401 `{ status: 'refused', reason }` for a code that was not taken, 429 for too many wrong codes.
 * Until it completes, nothing is joined or recorded, and the invitation stays pending.
 */
export async function acceptInvitePOST(request: Request): Promise<Response> {
    if (!isSimulated) return new Response(null, { status: 404 })
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'POST')
        if (wrong) return wrong
        const accepted = acceptInviteRequest(await readJsonObject(request))
        if (!accepted) return Response.json({ error: 'invalid request' }, { status: 400 })
        const result = await acceptInvite(accepted.inviteId, accepted.profile, accepted.proof)
        if (result.status === 'complete') {
            // An account of another tenant joined no team it acts in, so it agreed to nothing of the inviting tenant's.
            if (result.tenantSlug !== null)
                await recordJoinAcceptances({ id: result.id, tenantSlug: result.tenantSlug })
            return Response.json({ ok: true })
        }
        const tooMany = result.status === 'refused' && result.reason === 'too-many-attempts'
        return Response.json(result, { status: tooMany ? 429 : 401 })
    })
}
