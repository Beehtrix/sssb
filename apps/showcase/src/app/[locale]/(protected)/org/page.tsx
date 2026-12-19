import { setRequestLocale } from 'next-intl/server'
import { redirect } from 'next/navigation'
import { auth, isSimulated } from '@sssb/kit/adapters/index'
import { authorize, canInActiveOrg } from '@sssb/kit/authz/authorize'
import { canReadAuditList } from '@sssb/kit/server-lib/audit-list'
import { teamScreenProps } from '@sssb/kit/server-lib/team'
import { OrgGlue } from './org-glue'

export default async function OrgPage({ params }: { params: Promise<{ locale: string }> }) {
    const { locale } = await params
    setRequestLocale(locale)
    const user = await auth.getCurrentUser()
    if (!user) redirect(`/${locale}${auth.signInPath()}`)
    // The member list is org-scoped data: a person placed in the org without standing (the role `none`) may not read
    // it, so they go to their own profile instead (safeinsights/sssb#265 is the screen they should get). Keyed by the
    // active org's slug, so the slug anchors both sides, as the invite route's Membership check does.
    if (!canInActiveOrg(user, 'read', 'Membership')) redirect(`/${locale}/profile`)
    authorize(user, user.orgSlug, 'read', { type: 'Membership', orgId: user.orgSlug })

    // The team's name is its row's, which a rename updates (safeinsights/sssb#123), never the seed's.
    return (
        <OrgGlue
            {...await teamScreenProps(user)}
            simulated={isSimulated}
            locale={locale}
            activityHref={(await canReadAuditList(user)) ? `/${locale}/org/activity` : null}
        />
    )
}
