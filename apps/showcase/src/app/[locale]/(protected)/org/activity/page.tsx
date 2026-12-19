import { setRequestLocale } from 'next-intl/server'
import { redirect } from 'next/navigation'
import { auth } from '@sssb/kit/adapters/index'
import { authorize } from '@sssb/kit/authz/authorize'
import { parseAuditListQuery } from '@sssb/kit/core/audit-list'
import { parseDbKeysetCursor } from '@sssb/kit/db/keyset'
import { auditListSubjectFor, canReadAuditList } from '@sssb/kit/server-lib/audit-list'
import { ActivityGlue } from './activity-glue'

/**
 * The team's activity (safeinsights/sssb#473, #465): its audit trail, with its filters and its page held in this page's
 * URL (safeinsights/sssb#557), so a reload, Back and a shared link land on the same page. The data
 * is `GET /api/audit`'s, which authorizes on its own path; this page only decides who may open it.
 */
export default async function ActivityPage({
    params,
    searchParams,
}: {
    params: Promise<{ locale: string }>
    searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
    const { locale } = await params
    setRequestLocale(locale)
    const user = await auth.getCurrentUser()
    if (!user) redirect(`/${locale}${auth.signInPath()}`)
    // A person who may not read the trail goes back to the team's page, which they may open.
    if (!(await canReadAuditList(user))) redirect(`/${locale}/org`)
    authorize(user, user.orgSlug, 'read', await auditListSubjectFor(user))
    const parsed = parseAuditListQuery(await searchParams)
    // A URL the list cannot read is replaced by the plain one, so the address never claims filters it is not applying,
    // nor a page it cannot show: a cursor whose row id `audit_events` could not hold is one.
    if (parsed.kind === 'invalid') redirect(`/${locale}/org/activity`)
    const { cursor, back = [] } = parsed.position
    for (const each of cursor === undefined ? [] : [cursor, ...back])
        if (parseDbKeysetCursor(each).kind !== 'after') redirect(`/${locale}/org/activity`)
    return <ActivityGlue query={parsed.query} position={parsed.position} />
}
