'use client'

import { Container } from '@mantine/core'
import { useSearchParams } from 'next/navigation'
import { Suspense } from 'react'
import { useStepUp } from '@sssb/kit/components/auth/step-up'
import { CliLoginApproval } from '@sssb/kit/components/cli-login/cli-login-approval'
import { useKitFetch } from '@sssb/kit/components/kit-fetch'

function Approval({ locale, simulated, team }: { locale: string; simulated: boolean; team: string }) {
    const search = useSearchParams().toString()
    const { run, dialog } = useStepUp({ simulated, locale })
    const kitFetch = useKitFetch()
    return (
        <>
            <CliLoginApproval
                team={team}
                search={search}
                onApprove={async (input) => {
                    const response = await run(() =>
                        kitFetch('/api/cli-login/approve', {
                            method: 'POST',
                            headers: { 'content-type': 'application/json' },
                            body: JSON.stringify(input),
                        }),
                    )
                    const body = (await response.json().catch(() => ({}))) as { error?: string; redirectTo?: string }
                    if (!response.ok || typeof body.redirectTo !== 'string') throw new Error(body.error ?? 'failed')
                    return body.redirectTo
                }}
            />
            {dialog}
        </>
    )
}

export function CliLoginGlue({ locale, simulated, team }: { locale: string; simulated: boolean; team: string }) {
    return (
        // The page's one landmark: SSSB's page screens bring their own `main`, and this card is not one of them.
        <Container component="main" size="sm" py="xl">
            <Suspense fallback={null}>
                <Approval locale={locale} simulated={simulated} team={team} />
            </Suspense>
        </Container>
    )
}
