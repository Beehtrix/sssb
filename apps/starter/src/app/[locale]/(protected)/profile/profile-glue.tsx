'use client'

import { useCallback, useEffect, useState } from 'react'
import { YourDataSection } from '@sssb/kit/components/personal-data/your-data-section'
import type { PersonalDataSelfView } from '@sssb/kit/core/personal-data-view'
import { ProfileScreen } from '@/components/profile-screen'
import { useStepUp } from '@sssb/kit/components/auth/step-up'
import { useKitFetch } from '@sssb/kit/components/kit-fetch'

type Run = (call: () => Promise<Response>) => Promise<Response>
type FetchJson = ReturnType<typeof useKitFetch>

/**
 * One POST with an empty or given JSON body, through the step-up (a recent second factor is asked for where the
 * deployment requires one); a refusal rejects, so the section keeps its state and shows its error.
 */
async function post(run: Run, fetchJson: FetchJson, path: string, body: unknown = {}): Promise<void> {
    const response = await run(() =>
        fetchJson(path, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
        }),
    )
    if (!response.ok) throw new Error(`POST ${path} answered ${response.status}`)
}

/** Reads the person's own "Your data" view; null when it could not be read (a flaky network is a page that waits). */
async function fetchView(fetchJson: FetchJson): Promise<PersonalDataSelfView | null> {
    try {
        const response = await fetchJson('/api/personal-data')
        return response.ok ? ((await response.json()) as PersonalDataSelfView) : null
    } catch {
        return null
    }
}

/** How often the page asks again, in milliseconds: a copy being made, or an erasure held, moves on without the person. */
const REFRESH_MS = 10_000

export function ProfileGlue({ simulated, locale }: { simulated: boolean; locale: string }) {
    const { run, dialog } = useStepUp({ simulated, locale })
    // `fetch` that rides out a waking database and sends a refused session to sign in (`@sssb/kit/components/kit-fetch`).
    const fetchJson = useKitFetch()
    const [view, setView] = useState<PersonalDataSelfView | null>(null)

    const refresh = useCallback(async () => {
        const next = await fetchView(fetchJson)
        if (next) setView(next)
    }, [fetchJson])

    useEffect(() => {
        // Sets state only once the response lands: the "sync with an external system" case.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        void refresh()
        const timer = setInterval(() => void refresh(), REFRESH_MS)
        return () => clearInterval(timer)
    }, [refresh])

    if (!view) return <ProfileScreen>{null}</ProfileScreen>
    return (
        <ProfileScreen>
            {dialog}
            <YourDataSection
                view={view}
                onRequestExport={async () => {
                    await post(run, fetchJson, '/api/personal-data/export')
                    await refresh()
                }}
                onDownload={async () => {
                    if (!view.export) return
                    // A download is a navigation, which can show no dialog: checked first, with the step-up.
                    const url = `/api/personal-data/export/${view.export.requestId}/download`
                    const checked = await run(() => fetchJson(`${url}?check`, { cache: 'no-store' }))
                    if (checked.status !== 204) throw new Error(`GET ${url}?check answered ${checked.status}`)
                    window.location.assign(url)
                }}
                onRequestErase={async (confirm) => {
                    await post(run, fetchJson, '/api/personal-data/erase', { confirm })
                    await refresh()
                }}
                onCancelErase={async () => {
                    if (!view.erase) return
                    await post(run, fetchJson, `/api/personal-data/requests/${view.erase.requestId}/cancel`)
                    await refresh()
                }}
            />
        </ProfileScreen>
    )
}
