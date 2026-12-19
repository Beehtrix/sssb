import { setRequestLocale } from 'next-intl/server'
import { redirect } from 'next/navigation'
import { auth } from '@sssb/kit/adapters/index'
import { authorize } from '@sssb/kit/authz/authorize'
import { parseAuditListQuery } from '@sssb/kit/core/audit-list'
import { auditListSubjectFor, canReadAuditList } from '@sssb/kit/server-lib/audit-list'
import { ActivityGlue } from './activity-glue'

/**
 * The team's activity (safeinsights/sssb#473, #465): its audit trail, with filters held in this page's URL. The data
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
    // A URL the list cannot read is replaced by the plain one, so the address never claims filters it is not applying.
    if (parsed.kind === 'invalid') redirect(`/${locale}/org/activity`)
    return <ActivityGlue query={parsed.query} />
}
