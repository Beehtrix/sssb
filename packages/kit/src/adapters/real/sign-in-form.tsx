'use client'

import { useClerk, useSignIn } from '@clerk/nextjs'
import { Button, PasswordInput, Stack, Text, TextInput } from '@mantine/core'
import { useForm } from '@mantine/form'
import { useTranslations } from 'next-intl'
import { useEffect, useRef, useState } from 'react'

import { sameOriginPath } from '../../core/same-origin-path'
import { AttemptSecondFactorStep, stepFor, succeeds, type SignIn, type Step } from './sign-in-second-factor'

/**
 * Clerk-headless credential form (ADR-0003) using @clerk/nextjs v7's signals API: `signIn.password`, then `status`, then
 * `finalize`, with `signIn.mfa` between them when Clerk asks for a second step.
 *
 * Only `complete` finishes a sign-in: Clerk gives an attempt a session (`createdSessionId`, which `finalize` needs) at
 * no other status, and the form calls `finalize` at no other. Every other status goes one of three ways (`proceed`):
 *
 * - `needs_second_factor`, and `needs_client_trust` (Clerk's check of a device it does not know, verified by the same
 *   `signIn.mfa` calls), show the code step for the factors SSSB takes a code for, and the unsupported message when the
 *   account offers none of them (a passkey, an emailed link). The step and the mapping of Clerk's factors are
 *   ./sign-in-second-factor.tsx, which an invitation's ticket sign-in shares.
 * - `needs_identifier` and `needs_first_factor`: Clerk did not take the password. The generic error.
 * - Any other (`needs_new_password`, `needs_protect_check`, one a later Clerk adds): the unsupported message.
 *
 * AUTHORED — CUTOVER (`auth-dev`): run once against a Clerk development instance, in cutover row
 * `auth-second-factor`'s live run on 2026-12-06 (`needs_second_factor` with an app's code and with backup codes;
 * `needs_client_trust` is not reported); open until `auth-dev` closes.
 * Lives in packages/kit/src/adapters because it imports the vendor SDK; the SignInScreen renders it as a slot. The
 * password step's copy is the page's `labels`; what comes after it reads the framework's catalog itself (`auth`), so it
 * renders under `NextIntlClientProvider`, as `SignInScreen` does.
 *
 * `returnTo` usually comes from the URL, so the form goes there only when `sameOriginPath` accepts it, and to `/`
 * otherwise: a page that forgot to check it must not turn sign-in into an open redirect (`/\evil.example` and
 * `/<tab>/evil.example` pass a `startsWith('/')` check and leave the origin).
 *
 * Two edges (safeinsights/sssb#198):
 * - The password waits for clerk-js to load (`useClerk().loaded`; the button shows it is busy until then). Before
 *   load, `useSignIn` answers a placeholder that follows the hook's current attempt and reads every value as a
 *   default, so the form could not tell a dropped request from a taken one, and could act on an attempt the client
 *   already held: send its account a code, or finalize it.
 * - Once an attempt is complete (the password alone, or a code Clerk accepted), Clerk has created its session
 *   (`createdSessionId`), though `finalize` may then fail. The form keeps that session's id from the moment it sees it
 *   (`held`), rather than reading the attempt later, which a failed `finalize` may have changed. While it is held, going
 *   back from the step, or the sign-out button the password form then shows, signs it out with Clerk's `signOut`
 *   (`useClerk()`, by id, and only while `clerk.client.signedInSessions` still has it), and the form then resets itself
 *   to sign in again: it does not count on a reload, since under the app router Clerk navigates with the router's
 *   `push` (@clerk/nextjs's `useAwaitablePush`), which keeps the form. A reset alone is local, and would leave the next
 *   page load signed in for someone who believes they are not. A sign-out that fails, or leaves the session signed in,
 *   says so and can be tried again. While a session is held the password cannot be submitted: that session is ended
 *   first.
 */
export function RealSignInForm({ labels, returnTo }: { labels: SignInLabels; returnTo: string }) {
    const { signIn } = useSignIn()
    const clerk = useClerk()
    const t = useTranslations('auth')
    const [formError, setFormError] = useState<string | null>(null)
    // Not the hook's `fetchStatus`, which a code still being sent holds after the person has gone back from the step.
    const [busy, setBusy] = useState(false)
    const [step, setStep] = useState<Step | null>(null)
    const form = useForm({ initialValues: { email: '', password: '' } })

    // The session of an attempt this form saw complete and has not finished signing in (above), and whether the last try
    // to sign it out failed.
    const [held, setHeld] = useState<string | null>(null)
    const [signOutFailed, setSignOutFailed] = useState(false)

    /** Whether the client still holds `sessionId` signed in (active or pending). */
    const holds = (sessionId: string) => clerk.client?.signedInSessions.some((session) => session.id === sessionId)

    /**
     * Signs the held session out; a session the client no longer holds signed in is only forgotten. Clerk's redirect is
     * a soft navigation to this same page, which keeps the form's state, so the form resets itself once the sign-out
     * has answered: only when the client no longer holds the session, and otherwise says the sign-out failed.
     */
    async function endHeld(sessionId: string): Promise<void> {
        setBusy(true)
        setSignOutFailed(false)
        try {
            if (holds(sessionId)) await clerk.signOut({ sessionId, redirectUrl: window.location.href })
            if (holds(sessionId)) throw new Error('the client still holds the session')
            setHeld(null)
            setFormError(null)
        } catch {
            setSignOutFailed(true)
        } finally {
            setBusy(false)
        }
    }

    // Set once a sign-in has finished and the browser is on its way to `returnTo`: the form stays busy until it leaves.
    const [leaving, setLeaving] = useState(false)

    // Leaving the step puts focus back where the person types next.
    const password = useRef<HTMLInputElement>(null)
    const [leftStep, setLeftStep] = useState(false)
    useEffect(() => {
        if (leftStep) password.current?.focus()
    }, [leftStep])

    function leaveStep(error: string | null) {
        setLeftStep(step !== null)
        setStep(null)
        setFormError(error)
    }

    /** Acts on the attempt's status, and answers whether that moved it on from `from`, the step it is on. */
    async function proceed(attempt: SignIn, from: Step | null): Promise<boolean> {
        const { status } = attempt
        switch (status) {
            case 'complete': {
                // From here the session is on the browser's client, whether or not `finalize` succeeds.
                if (attempt.createdSessionId) setHeld(attempt.createdSessionId)
                const { error } = await attempt.finalize()
                if (error) return false
                // Signed in: the session is no longer one this form must offer to end.
                setHeld(null)
                setLeaving(true)
                window.location.assign(sameOriginPath(returnTo) ?? '/')
                return true
            }
            case 'needs_identifier':
            case 'needs_first_factor':
                return false
            case 'needs_second_factor':
            case 'needs_client_trust': {
                if (status === from?.status) return false
                const next = stepFor(attempt, status)
                if (next) {
                    form.setFieldValue('password', '')
                    setLeftStep(false)
                    setStep(next)
                } else {
                    leaveStep(t('signInUnsupported'))
                }
                return true
            }
            default:
                leaveStep(t('signInUnsupported'))
                return true
        }
    }

    const submit = form.onSubmit(async (values) => {
        // Held until clerk-js has loaded (above), and while a session is held: the button cannot be pressed then either.
        if (!clerk.loaded || held) return
        setFormError(null)
        setBusy(true)
        // A Clerk call that throws (the network, not a refused password) is shown as the same generic error, never left
        // as an unhandled rejection with nothing on screen.
        try {
            const taken = await succeeds(signIn, () =>
                signIn.password({ identifier: values.email, password: values.password }),
            )
            if (!taken || !(await proceed(signIn, null))) setFormError(labels.genericError)
        } catch {
            setFormError(labels.genericError)
        } finally {
            setBusy(false)
        }
    })

    if (step) {
        return (
            <AttemptSecondFactorStep
                key={step.status}
                step={step}
                proceed={proceed}
                onBack={() => {
                    leaveStep(null)
                    // A session Clerk created for this attempt is signed out (above).
                    if (held) {
                        void endHeld(held)
                        return
                    }
                    // Clerk's attempt is dropped too (local state only, no request). The next password starts a new one
                    // either way, so a reset that fails changes nothing.
                    void Promise.resolve()
                        .then(() => signIn.reset())
                        .catch(() => {})
                }}
            />
        )
    }

    return (
        <form onSubmit={submit}>
            <Stack>
                <TextInput label={labels.email} type="email" required {...form.getInputProps('email')} />
                <PasswordInput label={labels.password} required ref={password} {...form.getInputProps('password')} />
                <Button type="submit" loading={busy || leaving || !clerk.loaded} disabled={held !== null}>
                    {labels.submit}
                </Button>
                {signOutFailed || formError ? (
                    <Text c="red.8" role="alert">
                        {signOutFailed ? t('refusedSignOutError') : formError}
                    </Text>
                ) : null}
                {held ? (
                    <Button
                        variant="default"
                        loading={busy}
                        onClick={() => void endHeld(held)}
                        data-testid="sign-in-sign-out"
                    >
                        {t('signOut')}
                    </Button>
                ) : null}
            </Stack>
        </form>
    )
}

export interface SignInLabels {
    email: string
    password: string
    submit: string
    genericError: string
}
