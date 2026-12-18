import { auth, db } from '../adapters/index'
import { authorize } from '../authz/authorize'
import { getNotificationsForRecipient, markNotificationsRead } from '../db/notifications'
import { tenantIdForSlug } from '../db/tenant-lookup'
import type { AuthUser } from '../ports/auth'
import { NotFoundError } from '../ports/errors'
import { refuseOtherMethod, withPortErrors } from './route-respond'

/**
 * The notification bell's route handlers, shipped in the kit so an app mounts each with one line (safeinsights/sssb#565),
 * as it mounts team management's and personal data's:
 *
 *     // src/app/api/notifications/route.ts
 *     export { notificationsGET as GET } from '@sssb/kit/server-lib/notification-handlers'
 *     // src/app/api/notifications/read/route.ts
 *     export { markNotificationsReadPOST as POST } from '@sssb/kit/server-lib/notification-handlers'
 *
 * The page frame's glue polls the first and calls the second when the bell opens, through `useNotificationFeed`
 * (`@sssb/kit/components/notifications/notification-bell`), which reads these paths by default.
 *
 * Both act on the signed-in person's own notifications only: each authorizes its self-only `Notification` subject on its
 * own path, and the queries filter on the session's user id, never one the request names. The authorization scan judges
 * them here, in the kit's source: each opens with `withPortErrors(request, …)` (the cross-site guard) and refuses
 * another method (405).
 */

/** The session's tenant, or a 404 where its slug names none. A person's notifications are theirs across the tenant. */
async function sessionTenant(user: AuthUser): Promise<string> {
    const tenantId = await tenantIdForSlug(db, user.tenantSlug)
    if (!tenantId) throw new NotFoundError()
    return tenantId
}

/** Postgres's own id shape (`gen_random_uuid()`), which a notification's id has. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The ids a mark-read body names: undefined for none (mark all), a list of row ids, or `invalid` for anything else. */
function idsOf(body: unknown): string[] | undefined | 'invalid' {
    const listed = typeof body === 'object' && body !== null ? (body as { ids?: unknown }).ids : undefined
    if (listed === undefined) return undefined
    if (!Array.isArray(listed) || !listed.every((id): id is string => typeof id === 'string' && UUID.test(id))) {
        return 'invalid'
    }
    return listed
}

/**
 * The bell's feed (mount as `GET` at `src/app/api/notifications/route.ts`): the signed-in person's newest notifications
 * (`items`, at most 20) and how many of all of theirs are unread (`unread`). Facts, not copy: the bell renders each from
 * its kind and payload (`notificationCopy`).
 */
export async function notificationsGET(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'GET')
        if (wrong) return wrong
        const user = await auth.requireUser()
        authorize(user, user.orgSlug, 'read', { type: 'Notification', ownerId: user.id })
        const tenantId = await sessionTenant(user)
        const { items, unread } = await getNotificationsForRecipient(db, tenantId, user.id)
        return Response.json({ items, unread })
    })
}

/**
 * Marks the signed-in person's notifications read (mount as `POST` at `src/app/api/notifications/read/route.ts`). A body
 * `{ ids: string[] }` names the rows; `{}`, or a body that does not parse, marks all of theirs, as the bell does when it
 * opens. `ids` that is not a list of row ids is a 400, never a silent "mark all". Answers how many rows it marked.
 */
export async function markNotificationsReadPOST(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const wrong = refuseOtherMethod(request, 'POST')
        if (wrong) return wrong
        const user = await auth.requireUser()
        authorize(user, user.orgSlug, 'update', { type: 'Notification', ownerId: user.id })
        const tenantId = await sessionTenant(user)
        const ids = idsOf(await request.json().catch(() => ({})))
        if (ids === 'invalid') return Response.json({ error: 'invalid-payload' }, { status: 400 })
        const marked = await markNotificationsRead(db, tenantId, user.id, new Date(), ids)
        return Response.json({ marked })
    })
}
