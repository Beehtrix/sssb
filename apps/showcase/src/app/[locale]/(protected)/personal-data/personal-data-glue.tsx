'use client'

import { useCallback, useEffect, useState } from 'react'
import { PersonalDataRequestsScreen } from '@sssb/kit/components/personal-data/requests-screen'
import type {
    PersonalDataAcceptanceHit,
    PersonalDataOperatorRow,
    PersonalDataPersonFound,
} from '@sssb/kit/core/personal-data-view'
import { useStepUp } from '@sssb/kit/components/auth/step-up'

type Run = (call: () => Promise<Response>) => Promise<Response>

/**
 * One POST with a JSON body, through the step-up (a recent second factor is asked for where the deployment requires one);
 * a refusal rejects, so the screen keeps its state and shows its error. A 404 is an answer for a lookup (nobody has that
 * address), and a refusal for anything that starts or moves a request.
 */
async function post(run: Run, path: string, body: unknown = {}, notFoundIsAnswer = false): Promise<Response> {
    const response = await run(() =>
        fetch(path, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
        }),
    )
    if (!response.ok && !(notFoundIsAnswer && response.status === 404)) {
        throw new Error(`POST ${path} answered ${response.status}`)
    }
    return response
}

/** The operators' personal-data page: what the screen shows is read from the app's routes, which authorize each call. */
export function PersonalDataGlue({ simulated, locale }: { simulated: boolean; locale: string }) {
    const { run, dialog } = useStepUp({ simulated, locale })
    const [requests, setRequests] = useState<PersonalDataOperatorRow[]>([])
    const [found, setFound] = useState<PersonalDataPersonFound | null | 'not-found'>(null)
    const [acceptanceHits, setAcceptanceHits] = useState<PersonalDataAcceptanceHit[] | null>(null)
    // The address last looked up, to read the person again after something is started for them.
    const [looked, setLooked] = useState<string | null>(null)

    const refresh = useCallback(async () => {
        const response = await fetch('/api/personal-data/requests')
        if (!response.ok) return
        setRequests(((await response.json()) as { requests: PersonalDataOperatorRow[] }).requests)
    }, [])

    useEffect(() => {
        // Sets state only once the response lands: the "sync with an external system" case.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        void refresh()
    }, [refresh])

    /**
     * Looks a person up by address: a 404 is "nobody has it", the one answer on which the screen offers to erase the
     * address without an account; any other refusal (two accounts share it, 409) rejects, and the screen says so.
     * A failed lookup clears the last person's card.
     */
    const find = async (email: string) => {
        setFound(null)
        setLooked(email)
        const response = await post(run, '/api/personal-data/find', { email }, true)
        setFound(response.ok ? ((await response.json()) as { found: PersonalDataPersonFound }).found : 'not-found')
    }

    /**
     * After something was started for a person: the list and the person's card again. The start has happened, so a refresh
     * that fails is not an error of it (the next poll or lookup corrects the screen).
     */
    const afterStart = async () => {
        await Promise.allSettled([refresh(), looked ? find(looked) : Promise.resolve()])
    }

    /** A move of one request, then the list again. */
    const move = async (requestId: string, action: string, body: unknown = {}) => {
        const response = await post(run, `/api/personal-data/requests/${requestId}/${action}`, body)
        if (!response.ok) throw new Error(`${action} answered ${response.status}`)
        await refresh()
    }

    return (
        <>
            {dialog}
            <PersonalDataRequestsScreen
                requests={requests}
                found={found}
                acceptanceHits={acceptanceHits}
                onFind={find}
                onApprove={(requestId) => move(requestId, 'approve')}
                onPause={(requestId, reason) => move(requestId, 'pause', { reason })}
                onResume={(requestId) => move(requestId, 'resume')}
                onCancel={(requestId) => move(requestId, 'cancel')}
                onRequestExportFor={async (userId) => {
                    await post(run, '/api/personal-data/people/export', { userId })
                    await afterStart()
                }}
                onRequestEraseFor={async (userId) => {
                    await post(run, '/api/personal-data/people/erase', { userId })
                    await afterStart()
                }}
                onRequestEraseWithoutAccount={async (email, reason) => {
                    await post(run, '/api/personal-data/people/erase-without-account', { email, reason })
                    await afterStart()
                }}
                onFindAcceptances={async (email) => {
                    const response = await post(run, '/api/personal-data/acceptances', { email }, true)
                    setAcceptanceHits(
                        response.ok ? ((await response.json()) as { hits: PersonalDataAcceptanceHit[] }).hits : [],
                    )
                }}
            />
        </>
    )
}
