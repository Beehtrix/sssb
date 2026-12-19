import { auth } from '@sssb/kit/adapters/index'
import { withPortErrors } from '../stand-ins'

/**
 * FIXTURE ROUTE — SCANNED, NEVER SERVED. See ../dockets/route.ts for what this tree is.
 *
 * THIS FILE backs the `profile/route.ts` EXACT exemption: self-service, where the subject IS the
 * caller (User.update is self-only), so there is no cross-actor authorization to perform. The gate the
 * exemption rests on is `auth.updateProfile(`, and that gate is what makes the claim CHECKABLE rather
 * than merely asserted: `updateProfile` takes no user id, so it can only ever write the session's own
 * user. A route that updates some OTHER user by id cannot be written through it, and therefore cannot
 * inherit this exemption just by being named `profile/route.ts`.
 *
 * `auth` is SSSB's own (@sssb/kit/adapters/index), not a stand-in: the gate is pinned to the kit's file and the
 * name it exports there (safeinsights/sssb#1001), so a stand-in `auth.updateProfile` would not be the gate, as an
 * app's own look-alike is not. A port rename breaks the build here too.
 */
export async function PUT(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const user = await auth.updateProfile({ name: 'Ada Keeper' })
        return Response.json({ user })
    })
}
