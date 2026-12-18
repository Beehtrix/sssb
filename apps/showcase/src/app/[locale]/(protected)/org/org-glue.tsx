'use client'

import { Anchor } from '@mantine/core'
import { useTranslations } from 'next-intl'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useRef, useState } from 'react'
import { OrgScreen, type OrgMember } from '@sssb/kit/components/org-screen'
import { useTeamActions } from '@sssb/kit/components/team-actions'
import { OrgTimeZoneCard } from '@sssb/kit/components/time-zone'
import { WebhookEndpointsCard, type WebhookEndpointItem } from '@sssb/kit/components/webhook-endpoints-card'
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
    const tActivity = useTranslations('auditList')
    const router = useRouter()
    // Inviting, changing a role, removing, revoking and renaming (safeinsights/sssb#123): the server-rendered member list
    // is read again after each.
    const { onRename, renameError, ...team } = useTeamActions({ run, onChanged: () => router.refresh() })
    const [endpoints, setEndpoints] = useState<WebhookEndpointItem[]>([])
    const [newSecret, setNewSecret] = useState<string | null>(null)

    // Monotonic guard: rapid toggle/delete/create each PATCH-then-refresh concurrently, and an older
    // GET resolving last must not overwrite the newer list on screen.
    const refreshSeq = useRef(0)
    const refreshEndpoints = useCallback(async () => {
        const seq = ++refreshSeq.current
        const response = await fetch('/api/webhook-endpoints')
        if (!response.ok) return
        const data = (await response.json()) as { endpoints: WebhookEndpointItem[] }
        if (seq === refreshSeq.current) setEndpoints(data.endpoints)
    }, [])

    // The org's display time zone (undefined until read): admins set it, as the route's authorize() requires.
    const [orgTimeZone, setOrgTimeZone] = useState<string | null | undefined>(undefined)
    useEffect(() => {
        if (!canManage) return
        void fetch('/api/org/time-zone').then(async (response) => {
            if (response.ok) setOrgTimeZone(((await response.json()) as { timeZone: string | null }).timeZone)
        })
    }, [canManage])

    useEffect(() => {
        // Only admins see and manage endpoints (the route also authorize()-gates every mutation).

        if (canManage) void refreshEndpoints()
    }, [canManage, refreshEndpoints])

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
                        const response = await fetch('/api/org/time-zone', {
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
                <WebhookEndpointsCard
                    endpoints={endpoints}
                    eventKindOptions={[...WEBHOOK_EVENT_KINDS]}
                    newSecret={newSecret}
                    onDismissSecret={() => setNewSecret(null)}
                    onCreate={async (input) => {
                        // The endpoint's signing secret outlives the session, so the server may ask for a recent second
                        // factor first: asked for in a dialog, and the call made once more.
                        const response = await run(() =>
                            fetch('/api/webhook-endpoints', {
                                method: 'POST',
                                headers: { 'content-type': 'application/json' },
                                body: JSON.stringify(input),
                            }),
                        )
                        // A refusal (a step-up the person did not answer, say) rejects, so the card keeps what they typed.
                        if (!response.ok) throw new Error(`POST /api/webhook-endpoints answered ${response.status}`)
                        const { secret } = (await response.json()) as { id: string; secret: string }
                        setNewSecret(secret)
                        // The endpoint exists now: a list that cannot be read again must not report it as failed, or
                        // a retry would make a second one.
                        await refreshEndpoints().catch(() => {})
                    }}
                    onToggle={async (id, enabled) => {
                        const response = await fetch(`/api/webhook-endpoints/${id}`, {
                            method: 'PATCH',
                            headers: { 'content-type': 'application/json' },
                            body: JSON.stringify({ enabled }),
                        })
                        if (response.ok) await refreshEndpoints()
                    }}
                    onDelete={async (id) => {
                        const response = await fetch(`/api/webhook-endpoints/${id}`, { method: 'DELETE' })
                        if (response.ok) await refreshEndpoints()
                    }}
                />
            ) : null}
        </OrgScreen>
    )
}
