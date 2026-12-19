import { getTranslations } from 'next-intl/server'
import { auth, db } from '@sssb/kit/adapters/index'
import { authorize } from '@sssb/kit/authz/authorize'
import { parseAuditListQuery } from '@sssb/kit/core/audit-list'
import { clampKeysetLimit } from '@sssb/kit/core/keyset'
import { parseDbKeysetCursor } from '@sssb/kit/db/keyset'
import {
    AUDIT_LIST_PAGE_SIZE,
    AuditListQueryError,
    auditListSubjectFor,
    loadAuditPage,
} from '@sssb/kit/server-lib/audit-list'
import { deskAuditDetails, deskSubjectSearch } from '@/domain/audit-hooks'
import { withPortErrors } from '../respond'

/**
 * GET /api/audit?group=&actor=&from=&to=&q=&failed=&tz=&cursor=&limit=&actors= — one page of the team's audit trail
 * (safeinsights/sssb#473), for the team's activity page (`/org/activity`).
 *
 * Every parameter is untrusted. The filters are parsed for shape here (`parseAuditListQuery`) and judged by
 * `loadAuditPage` against what the reader is offered (a group, an actor); `tz` is the zone the reader's screen shows
 * times in, which the day filters' days are days of. The team is the session's, never a parameter. The read is
 * authorized on the list's own subject before anything is looked up, and again inside `loadAuditPage`.
 */
export async function GET(request: Request): Promise<Response> {
    return withPortErrors(request, async () => {
        const user = await auth.requireUser()
        authorize(user, user.orgSlug, 'read', await auditListSubjectFor(user))
        const params = new URL(request.url).searchParams
        const cursor = parseDbKeysetCursor(params.get('cursor'))
        if (cursor.kind === 'invalid') return Response.json({ error: 'invalid-cursor' }, { status: 400 })
        const parsed = parseAuditListQuery(params)
        if (parsed.kind === 'invalid')
            return Response.json({ error: 'invalid-query', field: parsed.field }, { status: 400 })
        const translator = await getTranslations({ locale: user.locale })
        try {
            const page = await loadAuditPage(
                { db, auth },
                user,
                {
                    query: parsed.query,
                    after: cursor.position ?? null,
                    // A screen that lands on a later page asks once for the actors its filter offers.
                    offerActors: params.get('actors') === '1',
                    limit: clampKeysetLimit(params.get('limit'), AUDIT_LIST_PAGE_SIZE),
                    timeZone: params.get('tz') || 'UTC',
                    translator,
                    locale: user.locale,
                },
                { details: deskAuditDetails, subjectSearch: deskSubjectSearch },
            )
            return Response.json(page)
        } catch (error) {
            if (error instanceof AuditListQueryError)
                return Response.json({ error: 'invalid-query', field: error.field }, { status: 400 })
            throw error
        }
    })
}
