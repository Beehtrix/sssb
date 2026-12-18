import { auth } from '../adapters/index'
import { readJsonObject, refuseOtherMethod, withPortErrors } from './route-respond'

/**
 * The session's own route handlers, shipped in the kit so an app mounts each with one line instead of copying it
 * (safeinsights/sssb#114), as it mounts team management's and personal data's:
 *
 *     // src/app/api/auth/org/route.ts
 *     export { switchTeamPOST as POST } from '@sssb/kit/server-lib/session-handlers'
 *
 * | handler         | mount at                        | does                                         |
 * | --------------- | ------------------------------- | -------------------------------------------- |
 * | `switchTeamPOST` | `src/app/api/auth/org`         | make `{ orgSlug }` the session's active team |
 * | `signOutPOST`   | `src/app/api/auth/signout`      | end the session                              |
 *
 * Both act on the session's own person, so neither calls `authorize(...)`: each passes the authorization scan by the
 * framework's exemption for its path (`@sssb/kit/authz/route-policy`), whose gate the scan checks here, in the kit's
 * source: `switchTeamPOST` reaches `auth.setActiveOrg`, which refuses a team the person is not a member of, and
 * `signOutPOST` reaches `auth.signOut`. Mounted at any other path, either is judged as an ordinary route and fails.
 * Each opens with `withPortErrors(request, …)`, the cross-site guard, since a page on a sibling subdomain could
 * otherwise make the browser switch the person's team or sign them out with no click, and refuses another method
 * (405). The simulated world's own sign-in and invitation routes are `./simulated-session-handlers.ts`.
 */

/**
 * Makes `{ orgSlug }` the session's active team (mount as `POST` at `src/app/api/auth/org/route.ts`). 401 for a
 * signed-out caller before the body is read, 400 for a body without a slug, 403 from the auth port for a team the person
 * does not belong to.
 */
export async function switchTeamPOST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'POST')
        if (wrong) return wrong
        // Signed in first: a signed-out caller hears 401, never a 400 about a body it had no right to send.
        await auth.requireUser()
        const { orgSlug } = await readJsonObject(request)
        if (typeof orgSlug !== 'string' || !orgSlug) return Response.json({ error: 'invalid-payload' }, { status: 400 })
        await auth.setActiveOrg(orgSlug)
        return Response.json({ ok: true })
    })
}

/**
 * Ends the session (mount as `POST` at `src/app/api/auth/signout/route.ts`). The cross-site guard matters most on an
 * identity-provider instance shared with another product, whose session signing out may also end.
 */
export async function signOutPOST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'POST')
        if (wrong) return wrong
        await auth.signOut()
        return Response.json({ ok: true })
    })
}
