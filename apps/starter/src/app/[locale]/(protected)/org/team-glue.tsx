'use client'

import { useRouter } from 'next/navigation'
import { OrgScreen, type OrgMember } from '@sssb/kit/components/org-screen'
import { useTeamActions } from '@sssb/kit/components/team-actions'
import { useStepUp } from '@sssb/kit/components/auth/step-up'
import {
    useWebhookEndpoints,
    WebhookDeliveriesCard,
    WebhookEndpointsCard,
} from '@sssb/kit/components/webhook-endpoints-card'
import { WEBHOOK_EVENT_KINDS } from '@sssb/kit/core/webhook-events'

/**
 * The team screen, wired to the team routes; inviting, changing a role and removing may ask for a second factor. Its
 * managers also register the team's outbound webhook endpoints and see their deliveries, through the routes under
 * `src/app/api/webhook-endpoints/` and `src/app/api/webhook-deliveries/`; registering one may ask for a second factor.
 */
export function TeamGlue({
    canManage,
    simulated,
    locale,
    ...screen
}: {
    orgName: string
    members: OrgMember[]
    roles: string[]
    viewer: { id: string; role: string }
    canManage: boolean
    simulated: boolean
    locale: string
}) {
    const { run, dialog } = useStepUp({ simulated, locale })
    const router = useRouter()
    const { onRename, renameError, ...team } = useTeamActions({ run, onChanged: () => router.refresh() })
    const webhooks = useWebhookEndpoints({ run, enabled: canManage })
    return (
        <OrgScreen {...screen} canManage={canManage} {...team} {...(canManage && { onRename, renameError })}>
            {dialog}
            {canManage ? (
                <>
                    <WebhookEndpointsCard {...webhooks.endpointsCard} eventKindOptions={[...WEBHOOK_EVENT_KINDS]} />
                    <WebhookDeliveriesCard {...webhooks.deliveriesCard} />
                </>
            ) : null}
        </OrgScreen>
    )
}
