'use client'

import { useTranslations } from 'next-intl'
import { useState, type ReactNode } from 'react'
import { AcceptInviteScreen, AcceptInviteShell, type AcceptInviteState } from './accept-invite-screen'
import { pickerChallenge } from './people-picker'
import { type SecondFactor, SecondFactorStep } from './second-factor-step'

/** POSTs an acceptance to the app's accept route: the invitation, the name and locale, and a code when one was asked. */
function accept(body: Record<string, string>): Promise<Response> {
    return fetch('/api/auth/accept-invite', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
    })
}

/**
 * The simulated world's accept-invitation screen, wired to the app's accept route (`/api/auth/accept-invite`): the
 * name, and the locale the page is in, so the new person starts life in the language they accepted in. Accepting signs
 * them in, and the page moves to the dashboard. Rendered by `AcceptInvitationPage`
 * (`@sssb/kit/server-lib/accept-invite-page`) in simulated mode.
 *
 * An invited address that is an existing account with a second factor is a sign-in as that account, so the route
 * answers that it needs a code (`acceptInvitePOST`), and the screen opens the sign-in's code step after the invitation,
 * as the identity provider's ticket form does in real mode (`@sssb/kit/adapters/real/accept-invite-form`,
 * safeinsights/sssb#194). Its back button goes to the sign-in page. A code not taken stays on the step; too many wrong
 * codes, or any other refusal, return to the form, which says which.
 */
export function AcceptInviteGlue({
    locale,
    state,
    legal,
}: {
    locale: string
    state: AcceptInviteState
    legal?: ReactNode
}) {
    const t = useTranslations('acceptInvite')
    const [error, setError] = useState<string | null>(null)
    const [challenge, setChallenge] = useState<{
        body: Record<string, string>
        factors: readonly [SecondFactor, ...SecondFactor[]]
        /** The account the invitation signs in, whose code the demo fill types: no session is theirs yet. */
        person: string | undefined
    } | null>(null)

    function land(): true {
        window.location.assign(`/${locale}/dashboard`)
        return true
    }

    async function handleAccept(values: { name: string }) {
        if (state.kind !== 'valid') return
        setError(null)
        const body = { inviteId: state.inviteId, name: values.name, locale }
        const response = await accept(body)
        if (response.ok) {
            land()
            return
        }
        const answer: unknown = response.status === 401 ? await response.json().catch(() => null) : null
        const [first, ...rest] = pickerChallenge(answer)?.secondFactor ?? []
        if (first) {
            const personId = (answer as { personId?: unknown }).personId
            setChallenge({
                body,
                factors: [first, ...rest],
                person: typeof personId === 'string' ? personId : undefined,
            })
            return
        }
        setError(t('acceptError'))
    }

    if (challenge) {
        return (
            <AcceptInviteShell
                title={state.kind === 'valid' ? t('title', { org: state.orgName }) : t('invalidTitle')}
                legal={legal}
                body={
                    <SecondFactorStep
                        factors={challenge.factors}
                        after="invitation"
                        person={challenge.person}
                        // The simulated world offers an authenticator and backup codes, neither of which is sent.
                        onSend={() => Promise.resolve(false)}
                        onVerify={async (kind, code) => {
                            const response = await accept({ ...challenge.body, code, kind })
                            if (response.ok) return land()
                            // A code that was not taken is the step's to say; anything else (the invitation revoked
                            // meanwhile, a bad request) is not the code's fault, and the form says so.
                            if (response.status === 401) return false
                            setChallenge(null)
                            setError(t(response.status === 429 ? 'tooManyAttempts' : 'acceptError'))
                            // Taken from here: the step is gone, so it shows no error of its own.
                            return true
                        }}
                        onBack={() => window.location.assign(`/${locale}/signin`)}
                    />
                }
            />
        )
    }

    return (
        <AcceptInviteScreen
            state={state}
            error={error}
            onAccept={handleAccept}
            onSignIn={() => window.location.assign(`/${locale}/signin`)}
            legal={legal}
        />
    )
}
