'use client'

import { useAuth, useClerk, useSignIn, useSignUp } from '@clerk/nextjs'
import { Stack, Text } from '@mantine/core'
import { useTranslations } from 'next-intl'
import { useEffect, useRef, useState } from 'react'

import { sameOriginPath } from '../../core/same-origin-path'
import { AttemptSecondFactorStep, isSecondFactorStatus, stepFor, type SignIn, type Step } from './sign-in-second-factor'

/**
 * Clerk ticket-strategy acceptance (ADR-0003): the invitation mail carries Clerk's invitation URL (./auth.ts
 * `createInvite`), and Clerk sends the invitee on to this page with `__clerk_ticket` and `__clerk_status` query
 * params, where the fake's link carries `?invite=<id>`. Clerk's guide to accepting organization invitations: a status
 * of `sign_in` means the invitee already has an account, and takes a ticket sign-in; `sign_up` (or none), a ticket
 * sign-up; `complete`, that Clerk accepted it already, so the form only redirects; any other is shown as the error.
 * sign-in-form.tsx is the reference for the v7 signals API (signIn.password() → status → finalize()); here it is
 * signIn.ticket() or signUp.ticket() → status → finalize(), per @clerk/shared's SignInFutureResource and
 * SignUpFutureResource.
 *
 * AUTHORED — CUTOVER (`auth-dev`): never run against a real Clerk instance. Verify the full
 * ticket round-trip once a dev Clerk instance issues real invitation tickets (see
 * docs/cutover-checklist.md, `auth-dev` row).
 *
 * `redirectTo` is followed only when `sameOriginPath` accepts it, and `/` otherwise, as RealSignInForm does with its
 * `returnTo`: the form trusts no caller to have checked it.
 *
 * An existing account Clerk asks for a second step (safeinsights/sssb#194): after the ticket sign-in, `needs_second_factor`
 * and `needs_client_trust` open the sign-in form's code step (./sign-in-second-factor.tsx) on the same attempt, and the
 * invitation finishes when a code completes it. The ticket is never submitted again, whatever the step answers: it is
 * single-use, and the attempt already holds it. An account that offers no factor SSSB takes a code for gets the
 * sign-in form's unsupported message, and so does a code that moves the attempt to a status no step can finish. The step's back button goes to `signInHref`, since a spent ticket cannot be tried
 * again here; a session Clerk created for the attempt (a `finalize` that failed) is signed out first. The step's copy
 * reads the framework's catalog (`auth`), so the form renders under `NextIntlClientProvider`, as the locale layout gives.
 *
 * Lives in packages/kit/src/adapters because it imports the vendor SDK; the AcceptInviteShell renders it as a
 * slot, and all copy arrives via `labels` from the page's next-intl lookup (same contract as
 * RealSignInForm — one auth UI, no vendor-side strings).
 */
export function RealAcceptInviteForm({
    ticket,
    status = null,
    redirectTo,
    signInHref = '/signin',
    labels,
}: {
    ticket: string | null
    /**
     * Clerk's `__clerk_status` from the page's URL: `sign_in` for an invitee who already has an account, `sign_up` for
     * one who has none, `complete` when Clerk accepted the invitation itself (the invitee was already signed in).
     */
    status?: string | null
    redirectTo: string
    /** Where the second step's back button goes: the sign-in page. */
    signInHref?: string
    labels: AcceptInviteTicketLabels
}) {
    const { isLoaded } = useAuth()
    const clerk = useClerk()
    const t = useTranslations('auth')
    const [step, setStep] = useState<Step | null>(null)
    // The session of an attempt this form saw complete and has not finished signing in (a `finalize` that failed).
    const held = useRef<string | null>(null)
    const { signUp, fetchStatus: signUpFetch } = useSignUp()
    const { signIn, fetchStatus: signInFetch } = useSignIn()
    const [error, setError] = useState<string | null>(null)
    const [accepted, setAccepted] = useState(false)
    const plan = planFor(status)
    const fetchStatus = plan === 'sign-in' ? signInFetch : signUpFetch

    // A ticket is single-use, so it is submitted once. The resources change identity as Clerk loads, so the effect
    // reads the current ones through a ref rather than depending on them (a dependency would run it again), starts
    // only once Clerk has loaded, and remembers what it started.
    const flows = useRef({ signIn, signUp })
    useEffect(() => {
        flows.current = { signIn, signUp }
    })
    const started = useRef<string | null>(null)

    /**
     * Acts on a ticket sign-in's status, and answers whether that moved it on from `from`, the step it is on: `complete`
     * finishes, a second step opens the code step, and any other status is not taken. Read by the effect through a ref,
     * as the resources are.
     */
    async function proceed(attempt: SignIn, from: Step | null): Promise<boolean> {
        const { status } = attempt
        if (status === 'complete') {
            if (attempt.createdSessionId) held.current = attempt.createdSessionId
            const finalized = await attempt.finalize()
            if (finalized.error) return false
            held.current = null
            setAccepted(true)
            window.location.assign(sameOriginPath(redirectTo) ?? '/')
            return true
        }
        if (isSecondFactorStatus(status)) {
            if (status === from?.status) return false
            const next = stepFor(attempt, status)
            if (next) {
                setStep(next)
            } else {
                setStep(null)
                setError(t('signInUnsupported'))
            }
            return true
        }
        // From the code step, a status no step here can finish (`needs_new_password`, one a later Clerk adds) leaves the
        // step for the unsupported message, as the sign-in form does, rather than ask again for a code Clerk has spent.
        if (from) {
            setStep(null)
            setError(t('signInUnsupported'))
            return true
        }
        return false
    }
    const proceedRef = useRef(proceed)
    useEffect(() => {
        proceedRef.current = proceed
    })

    /** The step's back button: the ticket is spent, so to the sign-in page, signing out a session the attempt left first. */
    async function back(): Promise<void> {
        const sessionId = held.current
        try {
            if (sessionId && clerk.client?.signedInSessions.some((session) => session.id === sessionId)) {
                await clerk.signOut({ sessionId, redirectUrl: signInHref })
                return
            }
        } catch {
            // Signing out failed: the sign-in page says who is signed in, and offers to sign out there.
        }
        window.location.assign(signInHref)
    }

    useEffect(() => {
        if (!isLoaded || (plan !== 'accepted' && !ticket)) return
        const key = `${plan}:${ticket ?? ''}`
        if (started.current === key) return
        started.current = key
        // Driving an external SDK call on mount (Clerk's ticket strategy) is the
        // legitimate "sync with an external system" case the set-state-in-effect rule guards —
        // same as the Simulator glue's fetch-on-mount effects.
        void (async () => {
            if (plan === 'accepted') {
                setAccepted(true)
                window.location.assign(sameOriginPath(redirectTo) ?? '/')
                return
            }
            if (plan === 'unknown' || !ticket) {
                setError(labels.genericError)
                return
            }
            const { signIn: currentSignIn, signUp: currentSignUp } = flows.current
            const flow = plan === 'sign-in' ? currentSignIn : currentSignUp
            setError(null) // a retry after a thrown call starts with no error on screen
            try {
                const { error: ticketError } =
                    plan === 'sign-in' ? await currentSignIn.ticket({ ticket }) : await currentSignUp.ticket({ ticket })
                if (ticketError) {
                    setError(labels.genericError)
                    return
                }
                // An existing account: `complete`, or a second step for the code step (above).
                if (plan === 'sign-in') {
                    if (!(await proceedRef.current(currentSignIn, null))) setError(labels.genericError)
                    return
                }
                if (flow.status === 'complete') {
                    const finalized = await flow.finalize()
                    if (finalized.error) {
                        setError(labels.genericError)
                        return
                    }
                    setAccepted(true)
                    window.location.assign(sameOriginPath(redirectTo) ?? '/')
                } else {
                    setError(labels.genericError)
                }
            } catch {
                // A call that THREW (the network) is not Clerk refusing the ticket: show the error, and forget that this
                // ticket was started, so the effect's next run (Clerk reloading, the page remounting) submits it again.
                // A refusal above is not retried: Clerk has answered, and a ticket is single-use.
                started.current = null
                setError(labels.genericError)
            }
        })()
    }, [isLoaded, plan, ticket, redirectTo, labels.genericError])

    if (!ticket && plan !== 'accepted') return <Text c="gray.7">{labels.missingTicket}</Text>

    if (step) {
        return (
            <AttemptSecondFactorStep
                key={step.status}
                step={step}
                after="invitation"
                proceed={proceed}
                onBack={() => void back()}
            />
        )
    }

    return (
        <Stack gap="sm">
            {!accepted && !error ? (
                <Text c="gray.7">{fetchStatus === 'fetching' ? labels.accepting : labels.oneMoment}</Text>
            ) : null}
            {error ? (
                <Text c="red.8" role="alert">
                    {error}
                </Text>
            ) : null}
        </Stack>
    )
}

type Plan = 'sign-in' | 'sign-up' | 'accepted' | 'unknown'

/** What Clerk's `__clerk_status` asks of the form. A missing status is a sign-up, as before the status was read. */
function planFor(status: string | null): Plan {
    if (status === 'complete') return 'accepted'
    if (status === 'sign_in') return 'sign-in'
    if (status === null || status === 'sign_up') return 'sign-up'
    return 'unknown'
}

export interface AcceptInviteTicketLabels {
    missingTicket: string
    accepting: string
    oneMoment: string
    genericError: string
}
