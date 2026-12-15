'use client'

import { Anchor, Button, Card, Group, Stack, Text, Title } from '@mantine/core'
import { useTranslations } from 'next-intl'
import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { hasSecondFactor, NO_SECOND_FACTOR, secondFactorState, type SecondFactorState } from '../../core/second-factor'
import type {
    AuthenticatorKey,
    ProofNeeded,
    SecondFactorChallenge,
    SecondFactorClient,
    SecondFactorOutcome,
    SecondFactorProof,
} from '../../ports/second-factor'
import { ScreenRoot, useScreenParts, type ScreenLayoutProps } from '../parts'
import { AuthenticatorSetup, type SetupError } from './authenticator-setup'
import { BackupCodesPanel } from './backup-codes-panel'
import { ConfirmIdentityStep, type ConfirmIdentityError } from './confirm-identity-step'

type Refusal = Extract<SecondFactorOutcome<never>, { status: 'refused' }>['reason']

type View =
    | { name: 'overview' }
    | { name: 'setup'; key: AuthenticatorKey; error: SetupError | null }
    /** The person is asked to prove it is them. `submit` carries the client's own continuation on. */
    | {
          name: 'confirm'
          id: number
          needs: readonly ProofNeeded[]
          error: ConfirmIdentityError | null
          submit: (proof: SecondFactorProof) => Promise<void>
          cancel: () => void
      }
    | { name: 'remove' }
    /** New backup codes, shown once. They live here and nowhere else, and are dropped when the person is done. */
    | { name: 'codes'; codes: readonly string[] }

/** What the overview says after a change or a refusal. */
type Notice = 'removed' | Refusal | null

/** A client call that rejects is a call that failed: the screen never lets a rejection out. */
async function attempt<T>(call: () => Promise<T>): Promise<T | { status: 'refused'; reason: 'failed' }> {
    try {
        return await call()
    } catch {
        return { status: 'refused', reason: 'failed' }
    }
}

/** Ends a challenge without letting a client's own failure to drop it get in the way. */
function dropChallenge(outcome: { cancel(): void }) {
    try {
        outcome.cancel()
    } catch {
        // The client has nothing more to tell us: the step is left either way.
    }
}

/** Whether two states say the same: the same factors, in order, and the same answer on backup codes. */
const sameState = (a: SecondFactorState, b: SecondFactorState) =>
    a.backupCodes === b.backupCodes &&
    a.factors.length === b.factors.length &&
    a.factors.every((f, i) => f === b.factors[i])

/** What the screen shows after a change it knows the result of, until the client has been read again. */
const withAuthenticator = (state: SecondFactorState, authenticator: boolean) =>
    secondFactorState({
        authenticator,
        phone: state.factors.includes('phone'),
        // Backup codes go with the last factor, and an app just set up comes with a set.
        backupCodes: authenticator || state.backupCodes,
    })

/**
 * A person whose session lacks the second factor the deployment requires (`AuthPort.pendingSecondFactor`): the screen
 * is the one page they have, so it says so, and offers the way on once a factor is set up.
 */
export interface SecurityPending {
    /** Where the person was going, a path on this origin: the Continue link, once the session counts. */
    returnTo: string
    /**
     * Ends this session and goes to sign-in, which then asks for the second factor. `false` (or a rejection) says it
     * did not happen, and the screen offers it again; anything else keeps the spinner while the page leaves.
     */
    signInAgain: () => void | Promise<boolean | void>
}

/** What a page around the screen may add to it. */
export interface SecurityScreenExtras {
    pending?: SecurityPending | undefined
    /** Where a person who is signed in goes back to the app: a link of the screen's own, framed or not. */
    homeHref?: string | undefined
    /**
     * Where a person who is signed in and no longer pending was going, a path on this origin: the screen offers
     * Continue to it, as it does once a pending person's session counts. It is for a screen that mounts again after
     * that (a page framed once the session counts, or a reload), which no longer holds `pending`'s `returnTo`. The host
     * checks that it is a path on this origin before it passes it.
     */
    continueTo?: string | undefined
}

/** `SecurityScreen`'s props: its own, the extras, and the layout keys (`ScreenLayout`) with `headingId`. */
export interface SecurityScreenProps extends SecurityScreenExtras, ScreenLayoutProps {
    client: SecondFactorClient
    initial?: SecondFactorState | undefined
    onChanged?: () => void
}

/**
 * The same extras as the screen's props, for a host that renders the screen through a component it cannot pass them
 * through (`@sssb/kit/adapters/real/pending-security-screen`). A prop wins over the context.
 */
export const SecurityScreenContext = createContext<SecurityScreenExtras>({})

/** A view's heading takes focus: the app's own where it heads the page (`headingId`), else the view's own in `root`. */
function focusHeading(root: HTMLElement | null, headingId: string | undefined) {
    const heading =
        headingId !== undefined
            ? document.getElementById(headingId)
            : root?.querySelector<HTMLElement>('[data-view-heading]')
    heading?.focus()
}

/**
 * The person's own second factor: whether an authenticator app and backup codes are set up, and the ways to change
 * them: set up an app (a QR code, its secret, a code that proves the app has it, then backup codes shown once),
 * remove it, and replace the backup codes. It is vendor-free: everything it does goes through `client`, and it
 * decides nothing about proof. When the client asks the person to prove it is them (`confirm`), the screen shows
 * `ConfirmIdentityStep` for what it `needs` and calls `confirm(proof)` with what they typed, and only that: it never
 * answers a challenge by itself, never calls `confirm` twice at once, and cancels a challenge it is leaving or that
 * arrives after it has been left.
 *
 * `initial` is the state when the screen opens (pass the signed-in user's `secondFactor`). Left out, as it is for a user
 * whose auth adapter does not say, the screen opens on no factor, the reading `hasSecondFactor` gives an absent field
 * (SSSB's own adapters always set it). After every change the screen reads the client again. `onChanged` is
 * called once a change is complete: for new backup codes that is when the person is done with them, never while they
 * are on screen, so a caller that refreshes its page in answer cannot take them away unseen.
 *
 * `pending` is for a person whose session lacks a required second factor. The screen says one is required, and offers
 * a way on: sign out while nothing is set up; once an authenticator app is, a code now (`client.verify()`, the check a
 * step-up makes), with "sign in again to finish" beside it as the fallback; and only "sign in again" for a person whose
 * one factor is a phone, which `verify` cannot ask for. After a change or a code the host asks the server again
 * (`onChanged`); when `pending` is then gone, the session counts and the screen offers Continue to where the person was
 * going. All of it stays out of the way while a step is open, backup codes above all, since leaving would lose them.
 *
 * `continueTo` offers the same Continue to a person who is signed in and not pending, for a screen that mounts after
 * the session came to count (the page is framed then, or reloaded) and so never held `pending`'s `returnTo`.
 *
 * Embedded (`ScreenLayout`'s `embedded`, or the prop) it renders no `main`; with `headingId` it renders no `h1`, and
 * focuses the app's heading where it would focus its own.
 *
 * The backup codes are held in this component's state while they are shown and dropped when the person presses Done
 * (or leaves). They are never put in a URL, a log, storage or an attribute.
 */
export function SecurityScreen({
    client,
    initial,
    onChanged,
    pending: pendingProp,
    homeHref: homeHrefProp,
    continueTo: continueToProp,
    headingId,
    ...layout
}: SecurityScreenProps) {
    const t = useTranslations('auth')
    const parts = useScreenParts(layout)
    const extras = useContext(SecurityScreenContext)
    const pending = pendingProp ?? extras.pending
    const homeHref = homeHrefProp ?? extras.homeHref
    const continueTo = continueToProp ?? extras.continueTo
    // Where a person who was pending was going, kept once the server says they no longer are.
    const [returnTo, setReturnTo] = useState(pending?.returnTo)
    if (pending && pending.returnTo !== returnTo) setReturnTo(pending.returnTo)
    const [leaving, setLeaving] = useState(false)
    const [leaveFailed, setLeaveFailed] = useState(false)
    /** A pending person's code was taken: while the server still says pending, the screen says so and offers sign-in. */
    const [codeTaken, setCodeTaken] = useState(false)
    const [state, setState] = useState(initial ?? NO_SECOND_FACTOR)
    const [view, setView] = useState<View>({ name: 'overview' })
    const [busy, setBusy] = useState(false)
    const [notice, setNotice] = useState<Notice>(null)
    const [readFailed, setReadFailed] = useState(false)
    const root = useRef<HTMLDivElement>(null)
    /** One thing at a time: a second press while a call is out does nothing, whatever React has rendered yet. */
    const locked = useRef(false)
    const alive = useRef(true)
    /** The challenge being shown, so leaving the screen cancels it. */
    const openChallenge = useRef<(() => void) | null>(null)
    const confirmCount = useRef(0)

    useEffect(() => {
        alive.current = true
        return () => {
            alive.current = false
            if (openChallenge.current) dropChallenge({ cancel: openChallenge.current })
            openChallenge.current = null
        }
    }, [])

    // A new view takes focus to its heading, so a screen reader hears the change and the pressed button's loss is not
    // the end of the keyboard's place. The setup and confirm steps focus their own first field. The overview's heading
    // is the app's own when it heads the page (`headingId`).
    const shown = useRef(view.name)
    useEffect(() => {
        if (shown.current === view.name) return
        shown.current = view.name
        if (view.name === 'setup' || view.name === 'confirm') return
        focusHeading(root.current, view.name === 'overview' ? headingId : undefined)
    }, [view.name, headingId])
    // A screen that mounts with the way on and no pending state replaces the one the person was using: the page was
    // framed, or reloaded, once their session came to count. Its heading takes the focus the old screen held, once.
    const arrivedWithWayOn = useRef(continueTo !== undefined && pending === undefined)
    useEffect(() => {
        if (!arrivedWithWayOn.current) return
        arrivedWithWayOn.current = false
        focusHeading(root.current, headingId)
    }, [headingId])

    /** Reads can overlap (a change, then Try again): only the newest one's answer is shown. */
    const reads = useRef(0)
    /** The state on screen, for comparing with a read. */
    const shownState = useRef(state)
    useEffect(() => {
        shownState.current = state
    }, [state])
    /** The state read, when it was read and is the newest read's answer; `null` otherwise. */
    async function refresh(): Promise<SecondFactorState | null> {
        const read = ++reads.current
        const next = await attempt(() => client.read())
        if (!alive.current || read !== reads.current) return null
        if ('status' in next) {
            setReadFailed(true)
            return null
        }
        setReadFailed(false)
        setState(next)
        return next
    }

    /**
     * Carries an outcome on. `done` and a refusal on the first answer go to `then`; a `confirm` shows the step, whose
     * every answer comes back here: done goes to `then`, another `confirm` is a new step, and a refusal stays on the
     * step with its reason (the person tries again or cancels). A `confirm` asking for anything but a password and a
     * code, or arriving after the screen was left, is cancelled and never shown (`then.refused('failed')` while the
     * screen is still here).
     */
    function settle<T>(
        outcome: SecondFactorOutcome<T> | SecondFactorChallenge<T>,
        then: { done: (value: T) => void | Promise<void>; refused: (reason: Refusal) => void },
    ) {
        if (outcome.status === 'confirm') {
            // A challenge that names nothing this screen can ask for cannot be answered: fail closed.
            const known =
                outcome.needs.length > 0 &&
                outcome.needs.every((need) => need === 'password' || need === 'code' || need === 'phone-code')
            if (!alive.current || !known) {
                dropChallenge(outcome)
                openChallenge.current = null
                if (alive.current) then.refused('failed')
                return
            }
        }
        if (!alive.current) return
        if (outcome.status === 'done') {
            openChallenge.current = null
            void then.done(outcome.value)
        } else if (outcome.status === 'refused') {
            openChallenge.current = null
            then.refused(outcome.reason)
        } else {
            const id = ++confirmCount.current
            const cancel = () => dropChallenge(outcome)
            openChallenge.current = cancel
            setView({
                name: 'confirm',
                id,
                needs: outcome.needs,
                error: null,
                cancel: () => {
                    openChallenge.current = null
                    cancel()
                    setView({ name: 'overview' })
                    // What the call that asked behind this step did before it asked (a set-up whose code was taken and
                    // whose backup codes then wanted a proof) shows now, not at the next reload, and the caller hears of
                    // it when the state is not what it was.
                    const before = shownState.current
                    void refresh().then((next) => {
                        if (next && alive.current && !sameState(before, next)) onChanged?.()
                    })
                },
                submit: async (proof) => {
                    if (locked.current) return
                    locked.current = true
                    setBusy(true)
                    const next = await attempt(() => outcome.confirm(proof))
                    locked.current = false
                    setBusy(false)
                    if (!alive.current) {
                        // The person left while it was out: a further challenge is dropped, never left open.
                        if (next.status === 'confirm') dropChallenge(next)
                        return
                    }
                    if (next.status === 'refused') {
                        setView((current) =>
                            current.name === 'confirm' && current.id === id
                                ? { ...current, error: next.reason }
                                : current,
                        )
                    } else {
                        // Only a challenge it cannot show comes back here as a refusal, and the step it came from is spent.
                        settle(next, {
                            done: then.done,
                            refused: (reason) => {
                                setView({ name: 'overview' })
                                setNotice(reason)
                            },
                        })
                    }
                },
            })
        }
    }

    /** Runs a call the person started, with the overview's buttons held until it has answered. */
    async function run<T>(
        call: () => Promise<SecondFactorOutcome<T> | SecondFactorChallenge<T>>,
        then: { done: (value: T) => void | Promise<void>; refused?: (reason: Refusal) => void },
    ) {
        if (locked.current) return
        locked.current = true
        setBusy(true)
        setNotice(null)
        const outcome = await attempt(call)
        locked.current = false
        setBusy(false)
        settle(outcome, {
            done: then.done,
            refused:
                then.refused ??
                ((reason) => {
                    setView({ name: 'overview' })
                    setNotice(reason)
                }),
        })
    }

    /** A change is complete: read the state again, and tell the caller. */
    async function changed() {
        await refresh()
        if (alive.current) onChanged?.()
    }

    const showCodes = (value: { backupCodes: readonly string[] }) => {
        setView({ name: 'codes', codes: value.backupCodes })
        // The state behind the codes is read now; the caller hears of it once they are dropped.
        setState((current) => withAuthenticator(current, true))
        void refresh()
    }

    function startSetup() {
        void run(() => client.startAuthenticator(), {
            done: (key) => setView({ name: 'setup', key, error: null }),
        })
    }

    function confirmSetup(code: string): Promise<void> {
        if (locked.current) return Promise.resolve()
        locked.current = true
        setBusy(true)
        return (async () => {
            const outcome = await attempt(() => client.confirmAuthenticator(code))
            locked.current = false
            setBusy(false)
            if (!alive.current) {
                if (outcome.status === 'confirm') dropChallenge(outcome)
                return
            }
            if (outcome.status === 'refused') {
                setView((current) => (current.name === 'setup' ? { ...current, error: outcome.reason } : current))
            } else {
                settle(outcome, {
                    done: showCodes,
                    refused: (reason) =>
                        setView((current) => (current.name === 'setup' ? { ...current, error: reason } : current)),
                })
            }
        })()
    }

    function removeAuthenticator() {
        void run(() => client.removeAuthenticator(), {
            done: async () => {
                setView({ name: 'overview' })
                setNotice('removed')
                setCodeTaken(false)
                setState((current) => withAuthenticator(current, false))
                await changed()
            },
        })
    }

    function newBackupCodes() {
        void run(() => client.regenerateBackupCodes(), { done: showCodes })
    }

    /**
     * The pending person's way on, once they hold an authenticator app: a code now (`client.verify()`, the step-up's
     * check), after which the host asks the server again (`onChanged`). Where it then counts the session, `pending` is
     * gone and the screen offers Continue; where it does not, "sign in again" is still there.
     */
    function verifyToContinue() {
        void run(() => client.verify(), {
            done: async () => {
                setView({ name: 'overview' })
                setCodeTaken(true)
                await changed()
            },
        })
    }

    function codesDone() {
        // The codes are dropped before anything else happens: from here on nothing in the page holds them.
        setView({ name: 'overview' })
        if (alive.current) onChanged?.()
    }

    /** The pending person's way out: signing out, to sign in again. */
    async function leave(signInAgain: SecurityPending['signInAgain']) {
        setLeaving(true)
        setLeaveFailed(false)
        // A rejection is a sign-out that did not happen, as `false` is.
        const left = await Promise.resolve()
            .then(signInAgain)
            .catch(() => false)
        if (left === false && alive.current) {
            setLeaving(false)
            setLeaveFailed(true)
        }
    }

    const hasAuthenticator = state.factors.includes('authenticator')
    const hasPhone = state.factors.includes('phone')
    const hasFactor = hasSecondFactor({ secondFactor: state })
    /** "Sign in again" is the pending person's way on (filled, the primary button) once a code cannot be. */
    const signInAgainLeads = hasFactor && (!hasAuthenticator || codeTaken)
    /** Continue goes where a pending person was going, or where the host says a person now signed in was. */
    const continueHref = returnTo ?? continueTo

    return (
        <ScreenRoot parts={parts} size="sm" ref={root} testId="security-screen">
            <Stack gap="lg">
                {headingId !== undefined ? null : view.name === 'overview' ? (
                    <Title order={1} tabIndex={-1} data-view-heading {...parts.part('heading')}>
                        {t('securityTitle')}
                    </Title>
                ) : (
                    <Title order={1} {...parts.part('heading')}>
                        {t('securityTitle')}
                    </Title>
                )}
                {/* Always mounted, so a screen reader hears the text arrive: a region inserted already filled is not read. */}
                <Text role="status" size="sm" c="gray.7" data-testid="security-notice">
                    {view.name === 'overview' && notice === 'removed' ? t('securityRemoved') : null}
                </Text>
                {pending ? <Text data-testid="security-pending-lead">{t('securityPendingLead')}</Text> : null}
                <Card {...parts.card()}>
                    {view.name === 'overview' ? (
                        <Stack>
                            <Group justify="space-between" wrap="wrap" gap="sm">
                                <div>
                                    <Text fw={500}>{t('securityAuthenticatorLabel')}</Text>
                                    <Text size="sm" c="gray.7" data-testid="security-authenticator-status">
                                        {t(hasAuthenticator ? 'securityAuthenticatorOn' : 'securityAuthenticatorOff')}
                                    </Text>
                                </div>
                                {hasAuthenticator ? (
                                    <Button
                                        variant="default"
                                        disabled={busy}
                                        onClick={() => setView({ name: 'remove' })}
                                        data-testid="security-remove"
                                        {...parts.button('secondary')}
                                    >
                                        {t('securityRemove')}
                                    </Button>
                                ) : (
                                    <Button
                                        loading={busy}
                                        onClick={startSetup}
                                        data-testid="security-set-up"
                                        {...parts.button('primary')}
                                    >
                                        {t('securitySetUp')}
                                    </Button>
                                )}
                            </Group>
                            {hasPhone ? (
                                <div>
                                    <Text fw={500}>{t('securityPhoneLabel')}</Text>
                                    <Text size="sm" c="gray.7" data-testid="security-phone-status">
                                        {t('securityPhoneOn')}
                                    </Text>
                                </div>
                            ) : null}
                            {hasFactor ? (
                                <Group justify="space-between" wrap="wrap" gap="sm">
                                    <div>
                                        <Text fw={500}>{t('securityBackupLabel')}</Text>
                                        <Text size="sm" c="gray.7" data-testid="security-backup-status">
                                            {t(state.backupCodes ? 'securityBackupOn' : 'securityBackupOff')}
                                        </Text>
                                    </div>
                                    {hasAuthenticator ? (
                                        <Button
                                            variant="default"
                                            disabled={busy}
                                            onClick={newBackupCodes}
                                            data-testid="security-new-codes"
                                            {...parts.button('secondary')}
                                        >
                                            {t('securityNewBackupCodes')}
                                        </Button>
                                    ) : null}
                                </Group>
                            ) : null}
                            {notice !== null && notice !== 'removed' ? (
                                <Text c="red.8" role="alert" data-testid="security-error">
                                    {t(
                                        notice === 'too-many-attempts'
                                            ? 'securityTooManyAttempts'
                                            : 'securityActionFailed',
                                    )}
                                </Text>
                            ) : null}
                            {readFailed ? (
                                <>
                                    <Text c="red.8" role="alert" data-testid="security-read-error">
                                        {t('securityReadError')}
                                    </Text>
                                    <Button
                                        variant="default"
                                        onClick={() => void refresh()}
                                        data-testid="security-retry"
                                        {...parts.button('secondary', { alignSelf: 'start' })}
                                    >
                                        {t('securityRetry')}
                                    </Button>
                                </>
                            ) : null}
                        </Stack>
                    ) : null}
                    {view.name === 'setup' ? (
                        <AuthenticatorSetup
                            secretKey={view.key}
                            error={view.error}
                            busy={busy}
                            onConfirm={confirmSetup}
                            onCancel={() => setView({ name: 'overview' })}
                        />
                    ) : null}
                    {view.name === 'confirm' ? (
                        <ConfirmIdentityStep
                            // A new challenge is a new step: its fields start empty and take focus again.
                            key={view.id}
                            needs={view.needs}
                            error={view.error}
                            busy={busy}
                            onSubmit={view.submit}
                            onCancel={view.cancel}
                        />
                    ) : null}
                    {view.name === 'remove' ? (
                        <Stack>
                            <Title order={2} size="h3" tabIndex={-1} data-view-heading>
                                {t('securityRemoveTitle')}
                            </Title>
                            <Text size="sm" data-testid="security-remove-body">
                                {t(hasPhone ? 'securityRemoveBodyKeep' : 'securityRemoveBodyLast')}
                            </Text>
                            <Button
                                color="red.8"
                                loading={busy}
                                onClick={removeAuthenticator}
                                data-testid="security-remove-confirm"
                                {...parts.button('danger')}
                            >
                                {t('securityRemoveConfirm')}
                            </Button>
                            <Button
                                variant="subtle"
                                disabled={busy}
                                onClick={() => setView({ name: 'overview' })}
                                data-testid="security-cancel"
                                {...parts.button('secondary')}
                            >
                                {t('securityCancel')}
                            </Button>
                        </Stack>
                    ) : null}
                    {view.name === 'codes' ? <BackupCodesPanel codes={view.codes} onDone={codesDone} /> : null}
                </Card>
                {view.name !== 'overview' ? null : pending ? (
                    <Stack gap="sm" align="flex-start">
                        {hasFactor ? (
                            <Text size="sm" data-testid="security-pending-finish">
                                {t(
                                    codeTaken
                                        ? 'securityPendingCodeTaken'
                                        : hasAuthenticator
                                          ? 'securityPendingVerifyLead'
                                          : 'securityPendingFinish',
                                )}
                            </Text>
                        ) : null}
                        {leaveFailed ? (
                            <Text c="red.8" role="alert">
                                {t('refusedSignOutError')}
                            </Text>
                        ) : null}
                        {/* Once a code was taken and the session still does not count, another code would not help. */}
                        {hasAuthenticator && !codeTaken ? (
                            <Button
                                disabled={busy || leaving}
                                onClick={verifyToContinue}
                                data-testid="security-verify"
                                {...parts.button('primary')}
                            >
                                {t('securityPendingVerify')}
                            </Button>
                        ) : null}
                        <Button
                            variant={signInAgainLeads ? 'filled' : 'default'}
                            disabled={busy}
                            loading={leaving}
                            onClick={() => void leave(pending.signInAgain)}
                            data-testid={hasFactor ? 'security-sign-in-again' : 'security-sign-out'}
                            {...parts.button(signInAgainLeads ? 'primary' : 'secondary')}
                        >
                            {t(hasFactor ? 'securitySignInAgain' : 'signOut')}
                        </Button>
                    </Stack>
                ) : continueHref !== undefined ? (
                    <Stack gap="sm" align="flex-start">
                        {/* Said only to the person this screen saw pending: `continueTo` alone proves no second factor. */}
                        {returnTo !== undefined ? <Text size="sm">{t('securityPendingDone')}</Text> : null}
                        <Anchor href={continueHref} data-testid="security-continue">
                            {t('securityContinue')}
                        </Anchor>
                    </Stack>
                ) : homeHref !== undefined ? (
                    <Anchor href={homeHref} data-testid="security-home" style={{ alignSelf: 'flex-start' }}>
                        {t('securityBackToApp')}
                    </Anchor>
                ) : null}
            </Stack>
        </ScreenRoot>
    )
}
