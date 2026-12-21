'use client'

import { Anchor } from '@mantine/core'
import { useTranslations } from 'next-intl'
import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import { useKitFetch } from '@sssb/kit/components/kit-fetch'
import { OrgScreen, type OrgMember } from '@sssb/kit/components/org-screen'
import { useTeamActions } from '@sssb/kit/components/team-actions'
import { OrgTimeZoneCard } from '@sssb/kit/components/time-zone'
import {
    useWebhookEndpoints,
    WebhookDeliveriesCard,
    WebhookEndpointsCard,
} from '@sssb/kit/components/webhook-endpoints-card'
import { WEBHOOK_EVENT_KINDS } from '@sssb/kit/core/webhook-events'
import { useStepUp } from '@sssb/kit/components/auth/step-up'

export function OrgGlue({
    orgName,
    members,
    roles,
    viewer,
    canManage,
    simulated,
    locale,
    activityHref,
}: {
    orgName: string
    members: OrgMember[]
    roles: string[]
    viewer: { id: string; role: string }
    canManage: boolean
    simulated: boolean
    locale: string
    /** The team's activity page, for those who may read it. */
    activityHref: string | null
}) {
    const { run, dialog } = useStepUp({ simulated, locale })
    const kitFetch = useKitFetch()
    const tActivity = useTranslations('auditList')
    const router = useRouter()
    // Inviting, changing a role, removing, revoking and renaming (safeinsights/sssb#123): the server-rendered member list
    // is read again after each.
    const { onRename, renameError, ...team } = useTeamActions({ run, onChanged: () => router.refresh() })
    // The team's outbound webhook endpoints and their deliveries, for its managers (SSSB's handlers under
    // /api/webhook-endpoints and /api/webhook-deliveries, safeinsights/sssb#1115); registering one may ask for a step-up.
    const webhooks = useWebhookEndpoints({ run, enabled: canManage })

    // The org's display time zone (undefined until read): admins set it, as the route's authorize() requires.
    const [orgTimeZone, setOrgTimeZone] = useState<string | null | undefined>(undefined)
    useEffect(() => {
        if (!canManage) return
        void kitFetch('/api/org/time-zone').then(async (response) => {
            if (response.ok) setOrgTimeZone(((await response.json()) as { timeZone: string | null }).timeZone)
        })
    }, [canManage, kitFetch])

    return (
        <OrgScreen
            orgName={orgName}
            members={members}
            roles={roles}
            viewer={viewer}
            canManage={canManage}
            {...team}
            // Renaming is the team's managers' (the `Org` update rule), as inviting is.
            {...(canManage && { onRename, renameError })}
        >
            {dialog}
            {activityHref ? (
                <Anchor href={activityHref} data-testid="org-activity-link">
                    {tActivity('title')}
                </Anchor>
            ) : null}
            {canManage && orgTimeZone !== undefined ? (
                <OrgTimeZoneCard
                    initial={orgTimeZone}
                    onSave={async (timeZone) => {
                        const response = await kitFetch('/api/org/time-zone', {
                            method: 'PUT',
                            headers: { 'content-type': 'application/json' },
                            body: JSON.stringify({ timeZone }),
                        })
                        if (!response.ok) throw new Error(`PUT /api/org/time-zone answered ${response.status}`)
                        // Every time on the page is the server's to render in the org's new zone.
                        window.location.reload()
                    }}
                />
            ) : null}
            {canManage ? (
                <>
                    <WebhookEndpointsCard {...webhooks.endpointsCard} eventKindOptions={[...WEBHOOK_EVENT_KINDS]} />
                    <WebhookDeliveriesCard {...webhooks.deliveriesCard} />
                </>
            ) : null}
        </OrgScreen>
    )
}
