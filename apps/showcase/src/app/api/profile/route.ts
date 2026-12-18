import { auth } from '@sssb/kit/adapters/index'
import { isLocale } from '@sssb/kit/core/locale'
import { isPersonTimeZone } from '@sssb/kit/core/time-zone'
import { readJsonObject, withPortErrors } from '../respond'

/**
 * The longest display name the route accepts: the auth port's own limit (256 characters, as both of SSSB's auth
 * adapters and its ProfileScreen enforce), so the screen, the route and the port agree on one number.
 */
const MAX_NAME_LENGTH = 256

/**
 * Updates the caller's own display name, locale and/or display time zone. The name is validated here, at the boundary: it
 * is rendered on pages every member of the org opens, so a value that is not a short string (an object,
 * an empty or a megabyte-long name) would break those pages for everyone, and in real mode would go to
 * the auth provider as is. An absent name leaves it unchanged; an unknown locale is ignored.
 */
export async function POST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        // Signed in first: a signed-out caller hears 401, never a 400 about a body it had no right to send.
        await auth.requireUser()
        const body = await readJsonObject(request)
        let name: string | undefined
        if (body.name !== undefined) {
            name = typeof body.name === 'string' ? body.name.trim() : ''
            if (name.length === 0 || name.length > MAX_NAME_LENGTH) {
                return Response.json({ error: 'invalid-name' }, { status: 400 })
            }
        }
        const locale = isLocale(body.locale) ? body.locale : undefined
        // The display time zone: an IANA name or `browser` sets it, '' or null clears it (the team's then applies),
        // absent leaves it. Anything else is refused, before anything is written.
        let timeZone: string | null | undefined
        if (body.timeZone === '' || body.timeZone === null) timeZone = null
        else if (body.timeZone !== undefined) {
            if (!isPersonTimeZone(body.timeZone)) return Response.json({ error: 'invalid-time-zone' }, { status: 400 })
            timeZone = body.timeZone
        }
        const user = await auth.updateProfile({ name, locale, timeZone })
        return Response.json({ user })
    })
}
