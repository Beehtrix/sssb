'use client'

import { Anchor, Button, Modal, Stack, Text } from '@mantine/core'
import { useTranslations } from 'next-intl'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { SecondFactorChallenge, SecondFactorClient, SecondFactorProof } from '../../ports/second-factor'
import { ConfirmIdentityStep, type ConfirmIdentityError } from './confirm-identity-step'

/** How long a check may take to start before the dialog says it could not be checked. */
const VERIFY_TIMEOUT_MS = 30_000

/**
 * A step-up before a sensitive action, on SSSB's own screen (safeinsights/sssb#421). A route that needs a recent second
 * factor (`requireRecentSecondFactor`, `@sssb/kit/server-lib/second-factor`) answers 403 with
 * `{ error: 'second-factor-step-up', maxAgeMinutes, enrol, signInAgain? }`, once the app's route mapper names the error. `run(call)`
 * makes the call, and on that answer:
 * - asks the person for a code over `client.verify()` (`SecondFactorClient`) in a dialog (`ConfirmIdentityStep`), and
 *   once it is taken makes the call ONCE more and answers with that second answer, whatever it is, so a server that still
 *   refuses is never looped on;
 * - with `enrol` (the person has no authenticator app: nothing set up, or a phone alone), shows a link to the security
 *   page (`securityHref`) instead, and answers with the 403;
 * - with `signInAgain` (the session began before a second factor now on the account was added, safeinsights/sssb#806),
 *   asks for no code, which the server would refuse whatever it is, and says to sign out and sign in again, then
 *   answers with the 403; given `options.signInAgain`, it offers that as a button (safeinsights/sssb#956), which signs
 *   the session out and brings the person back to this screen once they have signed in again;
 * - on a cancel, a refusal it cannot get past, or a body it cannot read, answers with the 403 as it came.
 * Any other answer passes through untouched. Render `dialog` once in the component that calls `run`.
 *
 * It decides nothing itself: the server's check is the only one, so a person who gets past this dialog without a fresh
 * second factor is refused again by the retried call.
 */
export function useSecondFactorStepUp(
    client: Pick<SecondFactorClient, 'verify'>,
    {
        securityHref,
        signInAgain,
    }: {
        securityHref: string
        /**
         * Signs this session out and sends the person to sign in again, returning to this screen; `false` (or a
         * rejection) when it could not, and the dialog offers it again. Without it the dialog only says to.
         */
        signInAgain?: (() => Promise<boolean | void>) | undefined
    },
): { run: (call: () => Promise<Response>) => Promise<Response>; dialog: ReactNode } {
    const t = useTranslations('auth')
    const [view, setView] = useState<
        | null
        | { kind: 'enrol' }
        | { kind: 'sign-in-again' }
        | { kind: 'failed' }
        | { kind: 'confirm'; challenge: Extract<SecondFactorChallenge<void>, { status: 'confirm' }> }
    >(null)
    const [error, setError] = useState<ConfirmIdentityError | null>(null)
    const [busy, setBusy] = useState(false)
    /** How the dialog open now ends: `true` once a code was taken (retry), `false` when it is closed without one. */
    const settle = useRef<((taken: boolean) => void) | null>(null)

    // Unmounted with a dialog open: the call it holds ends with its refusal, never hangs.
    useEffect(
        () => () => {
            const done = settle.current
            settle.current = null
            done?.(false)
        },
        [],
    )

    const close = useCallback((taken: boolean) => {
        const done = settle.current
        settle.current = null
        setView(null)
        setError(null)
        setBusy(false)
        done?.(taken)
    }, [])

    const run = useCallback(
        async (call: () => Promise<Response>): Promise<Response> => {
            const response = await call()
            const asked = await stepUpOf(response)
            if (!asked || settle.current) return response
            const ended = new Promise<boolean>((resolve) => {
                settle.current = resolve
            })
            if (asked.enrol) {
                setView({ kind: 'enrol' })
            } else if (asked.signInAgain) {
                setView({ kind: 'sign-in-again' })
            } else {
                let challenge: SecondFactorChallenge<void>
                try {
                    // A check that never starts (a provider that does not answer) is a failure, not a dialog that
                    // never opens, which would hold every later call's step-up.
                    challenge = await Promise.race([
                        client.verify(),
                        new Promise<SecondFactorChallenge<void>>((resolve) =>
                            setTimeout(() => resolve({ status: 'refused', reason: 'failed' }), VERIFY_TIMEOUT_MS),
                        ),
                    ])
                } catch {
                    challenge = { status: 'refused', reason: 'failed' }
                }
                if (settle.current === null) return response
                setView(challenge.status === 'confirm' ? { kind: 'confirm', challenge } : { kind: 'failed' })
            }
            return (await ended) ? call() : response
        },
        [client],
    )

    const submit = useCallback(
        async (proof: SecondFactorProof) => {
            if (view?.kind !== 'confirm') return
            // The dialog this code was typed into: an answer that arrives after it closed (cancelled while the code was
            // checked) touches nothing, never a dialog a later call opened.
            const mine = settle.current
            const current = () => mine !== null && settle.current === mine
            setBusy(true)
            setError(null)
            try {
                const outcome = await view.challenge.confirm(proof)
                if (!current()) return
                if (outcome.status === 'done') return close(true)
                if (outcome.status === 'confirm') {
                    setView({ kind: 'confirm', challenge: outcome })
                    return
                }
                setError(outcome.reason)
            } catch {
                if (current()) setError('failed')
            } finally {
                if (current()) setBusy(false)
            }
        },
        [view, close],
    )

    const signOutAndBack = useCallback(async () => {
        if (!signInAgain) return
        setBusy(true)
        // On success the page is leaving: the button keeps its spinner until it has gone.
        const left = await signInAgain().catch(() => false)
        if (left === false) setBusy(false)
    }, [signInAgain])

    const cancel = useCallback(() => {
        if (view?.kind === 'confirm') view.challenge.cancel()
        close(false)
    }, [view, close])

    const dialog = (
        <Modal
            opened={view !== null}
            onClose={cancel}
            title={t('stepUpTitle')}
            closeButtonProps={{ 'aria-label': t('stepUpClose') }}
            data-testid="second-factor-step-up"
        >
            {view?.kind === 'confirm' && (
                <ConfirmIdentityStep
                    needs={view.challenge.needs}
                    error={error}
                    busy={busy}
                    onSubmit={submit}
                    onCancel={cancel}
                />
            )}
            {view?.kind === 'enrol' && (
                <Stack>
                    <Text size="sm">{t('stepUpEnrolLead')}</Text>
                    <Anchor href={securityHref} data-testid="second-factor-step-up-enrol">
                        {t('stepUpEnrolLink')}
                    </Anchor>
                    <Button variant="subtle" onClick={cancel}>
                        {t('stepUpClose')}
                    </Button>
                </Stack>
            )}
            {view?.kind === 'sign-in-again' && (
                <Stack>
                    <Text size="sm" data-testid="second-factor-step-up-sign-in-again">
                        {t('stepUpSignInAgainLead')}
                    </Text>
                    {signInAgain ? (
                        <Button
                            onClick={() => void signOutAndBack()}
                            loading={busy}
                            data-testid="second-factor-step-up-sign-in-again-action"
                        >
                            {t('stepUpSignInAgainAction')}
                        </Button>
                    ) : null}
                    <Button variant="subtle" onClick={cancel}>
                        {t('stepUpClose')}
                    </Button>
                </Stack>
            )}
            {view?.kind === 'failed' && (
                <Stack>
                    <Text size="sm" role="alert" data-testid="second-factor-step-up-failed">
                        {t('stepUpFailed')}
                    </Text>
                    <Button variant="subtle" onClick={cancel}>
                        {t('stepUpClose')}
                    </Button>
                </Stack>
            )}
        </Modal>
    )

    return { run, dialog }
}

/** The step-up a 403 asks for, from its body: `{ enrol, signInAgain }`, or null for any other answer. */
export async function stepUpOf(response: Response): Promise<{ enrol: boolean; signInAgain: boolean } | null> {
    if (response.status !== 403) return null
    const body: unknown = await response
        .clone()
        .json()
        .catch(() => null)
    if (typeof body !== 'object' || body === null) return null
    const { error, enrol, signInAgain } = body as { error?: unknown; enrol?: unknown; signInAgain?: unknown }
    return error === 'second-factor-step-up' ? { enrol: enrol === true, signInAgain: signInAgain === true } : null
}
