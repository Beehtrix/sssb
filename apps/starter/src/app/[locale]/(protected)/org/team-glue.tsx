'use client'

import { useRouter } from 'next/navigation'
import { OrgScreen, type OrgMember } from '@sssb/kit/components/org-screen'
import { useTeamActions } from '@sssb/kit/components/team-actions'
import { useStepUp } from '@sssb/kit/components/auth/step-up'

/** The team screen, wired to the team routes; inviting, changing a role and removing may ask for a second factor. */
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
    return (
        <OrgScreen {...screen} canManage={canManage} {...team} {...(canManage && { onRename, renameError })}>
            {dialog}
        </OrgScreen>
    )
}
