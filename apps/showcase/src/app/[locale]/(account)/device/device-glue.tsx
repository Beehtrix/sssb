'use client'

import { Container } from '@mantine/core'
import { useStepUp } from '@sssb/kit/components/auth/step-up'
import { DeviceApproval } from '@sssb/kit/components/cli-login/device-approval'
import { useKitFetch } from '@sssb/kit/components/kit-fetch'

async function failure(response: Response): Promise<Error> {
    const body = (await response.json().catch(() => ({}))) as { error?: string }
    return new Error(body.error ?? 'failed')
}

export function DeviceGlue({ locale, simulated, team }: { locale: string; simulated: boolean; team: string }) {
    const { run, dialog } = useStepUp({ simulated, locale })
    const kitFetch = useKitFetch()
    const post = (path: string, body: unknown) =>
        kitFetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return (
        // The page's one landmark: the card is not a page screen with a `main` of its own.
        <Container component="main" size="sm" py="xl">
            <DeviceApproval
                team={team}
                onLookUp={async (userCode) => {
                    const response = await post('/api/cli-login/device/lookup', { userCode })
                    if (response.status === 404) return null
                    if (!response.ok) throw await failure(response)
                    return (await response.json()) as { label: string; requestedAt: string }
                }}
                onDecide={async (input) => {
                    const response = await run(() => post('/api/cli-login/device/decide', input))
                    if (response.status === 404) return false
                    if (!response.ok) throw await failure(response)
                    return true
                }}
            />
            {dialog}
        </Container>
    )
}
