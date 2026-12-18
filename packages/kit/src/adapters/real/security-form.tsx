'use client'

import { useReverification, useSession, useUser } from '@clerk/nextjs'
import { isClerkAPIResponseError } from '@clerk/nextjs/errors'
import { useEffect, useMemo, useRef } from 'react'
import { SecurityScreen, type SecurityScreenProps } from '../../components/auth/security-screen'
import { hasSecondFactor, secondFactorState, type SecondFactorState } from '../../core/second-factor'
import { useRealSignOut } from './sign-out'
import type {
    AuthenticatorKey,
    ProofNeeded,
    SecondFactorChallenge,
    SecondFactorClient,
    SecondFactorOutcome,
    SecondFactorProof,
} from '../../ports/second-factor'

/**
 * The security screen in real mode: `@sssb/kit/components/auth/security-screen` over a `SecondFactorClient` built from
 * Clerk's client (`useUser`, `useSession`, `useReverification`), acting on the signed-in person's own Clerk user and
 * nobody else's. Clerk's own UI never opens: `useReverification` is always given `onNeedsReverification`, and every
 * time Clerk wants the person to prove it is them, the screen's own confirm step asks.
 *
 * - **State** is the Clerk user's `totpEnabled`, a phone number reserved for second factor, and `backupCodeEnabled`,
 *   each only when exactly `true`, through `secondFactorState`.
 * - **Setting up** is `user.createTOTP()` (the secret and its `otpauth://` URI) and then `user.verifyTOTP({ code })`.
 *   A person who already holds a second factor (a phone, or backup codes Clerk still counts as one, `twoFactorEnabled`;
 *   read from the user reloaded, and a read that fails counts as one) is first asked for a fresh check at
 *   `second_factor`, whatever the session's age, as a removal is: a code Clerk texts to their phone
 *   (`prepareSecondFactorVerification`, `phone_code`), or an authenticator or backup code. Confirming takes only a secret
 *   this client's own set-up created, past that check where there was one, never one Clerk holds from elsewhere. So SSSB's page never adds
 *   an app on a session alone that a later step-up would take (safeinsights/sssb#448). It holds only in this page:
 *   someone holding the session who calls Clerk's API directly is stopped by Clerk's own reverification of
 *   `createTOTP`, if Clerk makes one (cutover row `auth-second-factor`).
 *   Clerk is expected to hand back backup codes from `verifyTOTP` only to a person who holds none, so whether the
 *   person holds codes is read from the user, reloaded, before the code is checked (a read that fails counts as
 *   holding them), and again after it when Clerk issued none. A person who holds codes (a set Clerk kept through an
 *   earlier removal) gets a new set from `user.createBackupCode()` at once: codes issued before a removal must not
 *   work after a new enrolment. If that replacement does not finish, the codes are owed: the next confirmation, or the
 *   same confirm step, replaces them after a fresh check, without checking the app's code again.
 * - **Removing** the authenticator and **replacing** the backup codes always begin with a fresh check the screen asks
 *   for (`SecondFactorChallenge`): `session.startVerification({ level: 'second_factor' })`, answered with a code from
 *   the app or a backup code and nothing else, and only then `user.disableTOTP()` / `user.createBackupCode()`. A session
 *   alone never removes a factor or renews the codes, however recently it signed in. When the removal leaves no second
 *   factor and Clerk still holds codes it no longer counts as one (`twoFactorEnabled` not `true`), they are replaced by a
 *   set nobody sees, so a printed set stops working.
 * - **Clerk's reverification** (`onNeedsReverification`) becomes a further `confirm`. Its level says what is asked for
 *   (`first_factor` a password, `second_factor` a code, `multi_factor` both, read from the verification the adapter
 *   starts at that level). A call that throws Clerk's `session_reverification_required` arrives with no level at all in
 *   `@clerk/shared` 4.50.0 (`resolveResult` in its `dist/react/index.mjs`), and is checked at `second_factor`, the
 *   default its type for Clerk's own verification UI documents (`__internal_UserVerificationProps.level`); a person with
 *   no second factor is then asked for their password, if Clerk answers that check with its first factor. Clerk's
 *   `complete()` then retries the call once; cancelling the step calls Clerk's `cancel()`.
 *
 * Every `confirm` takes repeated calls until it succeeds or is cancelled: after a wrong proof the screen stays on the
 * step and calls the same one again, and the proof is tried on the same verification. A change that then does not
 * happen leaves no passed check behind: the next try needs a fresh proof. Each check is bound to the person signed in
 * when it began. A Clerk call can answer without doing anything (clerk-js drops a failed request where it takes the
 * browser to be offline, as ./sign-in-form.tsx records), so each change is checked on what Clerk answered and, for a
 * removal, on the user read again (`user.reload()`). Nothing here logs a code, a password or a secret.
 *
 * Limits: a check is answered with a password or a code from the app or a backup code, and a set-up's (its own, and
 * Clerk's reverification of `createTOTP`) with a texted code too. An account Clerk would check only another way (an
 * emailed code, a passkey) is refused (`failed`), never shown Clerk's own modal. A removal, a replacement of the codes
 * and a step-up take no texted code: the step-up's server check reads the session's second factor, which a phone gives
 * too, but SSSB's step-up asks only for an app's code or a backup code (`requireRecentSecondFactor`'s `enrol`). Codes owed from a
 * set-up live in this screen's memory: a person who leaves the page before they are replaced keeps the old set, unless
 * the removal before already replaced it (above) or Clerk dropped it (cutover row `auth-dev` checks).
 *
 * AUTHORED — CUTOVER (`auth-dev`): run once against a Clerk development instance, in cutover row
 * `auth-second-factor`'s live run on 2026-12-06 (an authenticator set up and removed, backup codes used); open until
 * `auth-dev` closes. Lives in packages/kit/src/adapters because it imports the vendor SDK; mount it under
 * `RealAuthProviders`, which provides Clerk's hooks.
 */
export function RealSecurityScreen({
    initial,
    onChanged,
    ...screen
}: {
    /** The signed-in user's `secondFactor`; left out, the screen opens on no factor (`SecurityScreen`). */
    initial?: SecondFactorState | undefined
    onChanged?: () => void
} & Omit<SecurityScreenProps, 'client' | 'initial' | 'onChanged'>) {
    const client = useRealSecondFactorClient()
    return <SecurityScreen client={client} initial={initial} {...(onChanged ? { onChanged } : {})} {...screen} />
}

/**
 * Renders nothing, and hands `onClient` the signed-in person's client over Clerk once it is built (null when it goes):
 * for a component that loads this adapter with `import()` and cannot call a hook of it, as an app's step-up glue does.
 * `onSignOut`, when given, gets the way to sign this session out through Clerk's client and land on a URL
 * (`useRealSignOut`, ./sign-out.ts; null when it goes): the step-up's "sign out and sign in again"
 * (safeinsights/sssb#956). Mount it under `RealAuthProviders`.
 */
export function RealSecondFactorClientBridge({
    onClient,
    onSignOut,
}: {
    onClient: (client: SecondFactorClient | null) => void
    onSignOut?: ((signOut: ((redirectUrl: string) => Promise<boolean>) | null) => void) | undefined
}) {
    const client = useRealSecondFactorClient()
    const signOut = useRealSignOut()
    useEffect(() => {
        onClient(client)
        return () => onClient(null)
    }, [client, onClient])
    useEffect(() => {
        onSignOut?.(signOut)
        return () => onSignOut?.(null)
    }, [signOut, onSignOut])
    return null
}

/**
 * The person's own second-factor client over Clerk (`SecondFactorClient`), for a component of the app's: the security
 * screen's, and a step-up's (`useSecondFactorStepUp`, `verify`) before a sensitive action. Clerk's request to prove it is
 * them again is answered by SSSB's own confirm step, never Clerk's modal. One client for the component's life, built
 * once it has mounted: a call before then is refused with an error. Mount it under `RealAuthProviders`.
 *
 * AUTHORED — CUTOVER (`auth-dev`): run once against a Clerk development instance, in cutover row
 * `auth-second-factor`'s live run on 2026-12-06 (step-ups before a sensitive action and a command-line sign-in's
 * approval passed); open until `auth-dev` closes.
 */
export function useRealSecondFactorClient(): SecondFactorClient {
    const { user } = useUser()
    const { session } = useSession()
    /** The newest user and session, read when a call is made rather than when the client was built. */
    const latest = useRef<{ user: ClerkUser | null; session: ClerkSession | null }>({ user: null, session: null })
    useEffect(() => {
        latest.current = { user: user ?? null, session: session ?? null }
    }, [user, session])

    /** Where Clerk's request for reverification goes: the run that is waiting for it, or nobody. */
    const asked = useRef<((params: NeedsReverification) => void) | null>(null)
    const reverify = useReverification((call: () => Promise<unknown>) => call(), {
        onNeedsReverification: (params) => {
            const listener = asked.current
            // No run is waiting for it: drop it, so Clerk neither retries the call nor shows its own UI.
            if (listener) listener(params)
            else params.cancel()
        },
    })

    const run = useRef(reverify)
    useEffect(() => {
        run.current = reverify
    }, [reverify])

    // One client for the screen's whole life (it remembers codes still owed from a set-up), built once the component
    // has mounted; its calls read the newest user, session and reverification above. A call before then is a failure.
    const impl = useRef<SecondFactorClient | null>(null)
    useEffect(() => {
        impl.current ??= realClient({
            user: () => latest.current.user,
            session: () => latest.current.session,
            run: (call, listen) => {
                asked.current = listen
                return (run.current(call) as Promise<never>).finally(() => {
                    if (asked.current === listen) asked.current = null
                })
            },
        })
    }, [])
    const client = useMemo<SecondFactorClient>(() => {
        const ready = () => {
            if (!impl.current) throw new Error('the second-factor client is not ready')
            return impl.current
        }
        return {
            read: () => ready().read(),
            startAuthenticator: () => ready().startAuthenticator(),
            confirmAuthenticator: (code) => ready().confirmAuthenticator(code),
            removeAuthenticator: () => ready().removeAuthenticator(),
            regenerateBackupCodes: () => ready().regenerateBackupCodes(),
            verify: () => ready().verify(),
        }
    }, [])
    return client
}

type ClerkUser = NonNullable<ReturnType<typeof useUser>['user']>
type ClerkSession = NonNullable<ReturnType<typeof useSession>['session']>
type Verification = Awaited<ReturnType<ClerkSession['startVerification']>>
type Level = 'first_factor' | 'second_factor' | 'multi_factor'
type Refusal = Extract<SecondFactorOutcome<never>, { status: 'refused' }>['reason']
type Refused = { status: 'refused'; reason: Refusal }
type Confirm<T> = Extract<SecondFactorOutcome<T>, { status: 'confirm' }>

/** The statuses of a session verification this adapter acts on. */
const KNOWN_STATUS: ReadonlySet<unknown> = new Set(['needs_first_factor', 'needs_second_factor', 'complete'])

/** What `useReverification` hands `onNeedsReverification`. */
export interface NeedsReverification {
    level: Level | undefined
    complete: () => void
    cancel: () => void
}

/** What the client needs from the component: Clerk's current user and session, and a call run through reverification. */
export interface ClerkAccess {
    user: () => ClerkUser | null
    session: () => ClerkSession | null
    /**
     * Runs `call` through `useReverification`. When Clerk wants the person to prove it is them, `listen` is told (and the
     * returned promise waits until Clerk is told `complete` or `cancel`).
     */
    run: <T>(call: () => Promise<T>, listen: (params: NeedsReverification) => void) => Promise<T>
}

const refused = (reason: Refusal): Refused => ({ status: 'refused', reason })

/** A code or a password Clerk did not take. */
const WRONG_PROOF = new Set(['form_code_incorrect', 'form_password_incorrect', 'form_param_format_invalid'])
/** Clerk refusing because there have been too many tries. */
const TOO_MANY = new Set(['user_locked', 'too_many_requests'])

/** What a Clerk error means to the person: a wrong code or password, too many tries, or anything else. */
function refusalFor(error: unknown): Refusal {
    if (!isClerkAPIResponseError(error)) return 'failed'
    const codes = error.errors.map((entry) => entry.code)
    if (error.status === 429 || codes.some((code) => TOO_MANY.has(code))) return 'too-many-attempts'
    if (codes.some((code) => WRONG_PROOF.has(code))) return 'invalid-code'
    return 'failed'
}

/** The second factors the person has, from Clerk's user: only a literal `true` counts. */
function stateOf(user: ClerkUser): SecondFactorState {
    const phones: unknown = user.phoneNumbers
    return secondFactorState({
        authenticator: user.totpEnabled === true,
        phone:
            Array.isArray(phones) &&
            phones.some(
                (phone: { reservedForSecondFactor?: unknown } | null) => phone?.reservedForSecondFactor === true,
            ),
        backupCodes: user.backupCodeEnabled === true,
    })
}

/** A non-empty list of non-empty strings, or null: what Clerk must have answered for a set of codes to count. */
function codesFrom(value: unknown): string[] | null {
    if (!Array.isArray(value) || value.length === 0) return null
    return value.every((code) => typeof code === 'string' && code !== '') ? (value as string[]) : null
}

/** Reads the user again, for what is shown next; a read that fails changes nothing that was already done. */
async function reloaded(user: ClerkUser): Promise<ClerkUser | null> {
    try {
        return await user.reload()
    } catch {
        return null
    }
}

/**
 * What a verification still needs, in the screen's terms, or null when it is one this adapter cannot answer (it is
 * already complete, or Clerk offers no password or no authenticator or backup code for the step it is on). At the
 * first step of a `multi_factor` check both are asked for at once. With `phone`, a second step Clerk would also take a
 * texted code for asks for one (`phone-code`, first, so the screen offers it first): a check before setting up an
 * authenticator, which a person whose only factor is their phone must be able to pass (safeinsights/sssb#448).
 */
function needsOf(
    verification: Verification,
    { phone = false }: { phone?: boolean } = {},
): readonly ProofNeeded[] | null {
    const first = verification.supportedFirstFactors ?? []
    const second = verification.supportedSecondFactors ?? []
    const takesPassword = first.some((factor) => factor.strategy === 'password')
    const takesCode = second.some((factor) => factor.strategy === 'totp' || factor.strategy === 'backup_code')
    const takesPhone = phone && phoneFactorOf(verification) !== null
    switch (verification.status) {
        case 'needs_first_factor':
            if (!takesPassword) return null
            if (verification.level !== 'multi_factor') return ['password']
            // A phone check of a person with no app: the password first, then the code texted once it is taken.
            return takesCode ? ['password', 'code'] : takesPhone ? ['password'] : null
        case 'needs_second_factor': {
            const needs: ProofNeeded[] = [
                ...(takesPhone ? (['phone-code'] as const) : []),
                ...(takesCode ? (['code'] as const) : []),
            ]
            return needs.length > 0 ? needs : null
        }
        default:
            return null
    }
}

/** The phone number Clerk would text a code to for the second step of `verification`, or null when it offers none. */
function phoneFactorOf(verification: Verification): { phoneNumberId: string } | null {
    for (const factor of verification.supportedSecondFactors ?? []) {
        if (factor.strategy === 'phone_code' && typeof factor.phoneNumberId === 'string' && factor.phoneNumberId !== '')
            return { phoneNumberId: factor.phoneNumberId }
    }
    return null
}

/**
 * A fresh check of the person on Clerk's session, at `level`, carried through as many tries as it takes. `attempt`
 * answers `complete`, the next step's needs (a password was taken and Clerk now wants a code), or a refusal. It is bound
 * to the person signed in when it was made: a try made once the signed-in user or the session's user is someone else
 * (another session became active) is refused. `complete` is answered only when this try's own proof moved the check to
 * it, never for a verification that came back complete with nothing tried. After a refusal that is not a wrong proof the
 * next try starts a new verification, since Clerk may have ended the old one; `reset` does the same on demand. A new
 * verification that wants more than the proof carries (a password before the code) answers with what it needs.
 * `codeOnly` (a removal's, a replacement's) refuses any verification that is not waiting for a code. `phone` (a
 * set-up's) also takes the code Clerk texts to the person's phone: each new verification that waits for a second step
 * Clerk would take one for has the text sent as it starts, or as a password moves it there, and a proof of kind `phone`
 * is tried as that code. A verification started again after a refusal texts again, whatever kind the person was using.
 */
function sessionCheck(
    access: ClerkAccess,
    level: Level,
    { codeOnly = false, phone = false }: { codeOnly?: boolean; phone?: boolean } = {},
) {
    const owner = access.user()?.id ?? null
    let current: Verification | null = null

    /** Keeps a verification only while its status is one this adapter knows; a dropped call's answer is not kept. */
    function keep(verification: Verification): Verification {
        current = KNOWN_STATUS.has(verification?.status) ? verification : null
        return verification
    }

    /** The session to check on, while it and the signed-in user are still the person this check was made for. */
    function ownSession(): ClerkSession | null {
        const session = access.session()
        if (!session || owner === null) return null
        return access.user()?.id === owner && session.user?.id === owner ? session : null
    }

    async function start(): Promise<Verification> {
        const session = ownSession()
        if (!session) throw new Error('not the person this check was made for')
        const verification = keep(await session.startVerification({ level }))
        const texted = phone && verification.status === 'needs_second_factor' ? phoneFactorOf(verification) : null
        if (!texted) return verification
        // Sends the text now, so the code is on its way while the screen asks for it.
        return keep(
            await session.prepareSecondFactorVerification({
                strategy: 'phone_code',
                phoneNumberId: texted.phoneNumberId,
            }),
        )
    }

    return {
        start,
        /** What `verification` asks for, in this check's terms (with a texted code where it takes one). */
        needsOf: (verification: Verification) => needsOf(verification, { phone }),
        reset() {
            current = null
        },
        async attempt(
            proof: SecondFactorProof,
        ): Promise<{ status: 'complete' } | { status: 'needs'; needs: readonly ProofNeeded[] } | Refused> {
            const session = ownSession()
            if (!session) return refused('failed')
            try {
                let verification = current
                if (!verification) {
                    verification = await start()
                    const needs = needsOf(verification, { phone })
                    // A new verification that asks for nothing this step can give (or nothing at all) is not passed, and
                    // a code-only check (a removal's, a replacement's) is answered with a code and nothing else.
                    if (!needs || (codeOnly && verification.status !== 'needs_second_factor')) {
                        current = null
                        return refused('failed')
                    }
                    // It may want more than the step on screen asked for (a password before the code): ask for it.
                    if (needs.some((need) => (need === 'password' ? !proof.password : !proof.code)))
                        return { status: 'needs', needs }
                }
                let moved = false
                if (verification.status === 'needs_first_factor') {
                    if (!proof.password) return refused('failed')
                    verification = keep(
                        await session.attemptFirstFactorVerification({
                            strategy: 'password',
                            password: proof.password,
                        }),
                    )
                    // A wrong password throws; one that answers without moving the check was never taken.
                    if (verification.status === 'needs_first_factor') return refused('failed')
                    moved = true
                }
                if (verification.status === 'needs_second_factor') {
                    if (!proof.code) {
                        // The password just moved the check here: a phone check has the code texted now, as `start`
                        // does for a check that begins at this step.
                        const texted = moved && phone ? phoneFactorOf(verification) : null
                        if (texted)
                            verification = keep(
                                await session.prepareSecondFactorVerification({
                                    strategy: 'phone_code',
                                    phoneNumberId: texted.phoneNumberId,
                                }),
                            )
                        const needs = needsOf(verification, { phone })
                        return needs ? { status: 'needs', needs } : refused('failed')
                    }
                    // A texted code only where this check takes one.
                    if (proof.kind === 'phone' && !phone) return refused('failed')
                    verification = keep(
                        await session.attemptSecondFactorVerification({
                            strategy:
                                proof.kind === 'phone'
                                    ? 'phone_code'
                                    : proof.kind === 'backup'
                                      ? 'backup_code'
                                      : 'totp',
                            code: proof.code,
                        }),
                    )
                    moved = true
                }
                return moved && verification.status === 'complete' ? { status: 'complete' } : refused('failed')
            } catch (error) {
                const reason = refusalFor(error)
                if (reason !== 'invalid-code') current = null
                return refused(reason)
            }
        },
    }
}

/**
 * The step that asks for `needs`, checks the proof with `check`, and then runs `then`. It takes repeated calls: a wrong
 * proof is tried again on the same check. A change that did not happen (`then` refused) leaves no passed check behind:
 * the next try needs a fresh proof on a new verification. A step it hands on to (the code after a password) shares its
 * cancellation, and a cancel that arrives while a proof is being tried stops the change from running; after `cancel`
 * every call answers `failed`.
 */
function confirmStep<T>(
    needs: readonly ProofNeeded[],
    check: ReturnType<typeof sessionCheck>,
    then: () => Promise<SecondFactorOutcome<T>>,
    onCancel: () => void = () => {},
    chain: { cancelled: boolean } = { cancelled: false },
    /** True once nothing a proof could carry on is left (the step is spent): it then answers `failed` and checks nothing. */
    spent: () => boolean = () => false,
): Confirm<T> {
    let passed = false
    return {
        status: 'confirm',
        needs,
        async confirm(proof) {
            if (chain.cancelled || spent()) return refused('failed')
            if (!passed) {
                const result = await check.attempt(proof)
                if (chain.cancelled) return refused('failed')
                if (result.status === 'refused') return result
                if (result.status === 'needs') return confirmStep(result.needs, check, then, onCancel, chain, spent)
                passed = true
            }
            let outcome: SecondFactorOutcome<T>
            try {
                outcome = await then()
            } catch {
                outcome = refused('failed')
            }
            if (outcome.status === 'refused') {
                passed = false
                check.reset()
            }
            return outcome
        },
        cancel() {
            if (chain.cancelled) return
            chain.cancelled = true
            onCancel()
        },
    }
}

/**
 * Runs `call` through Clerk's reverification and hands its value to `finish`. If Clerk asks the person to prove it is
 * them, the answer is a `confirm` instead: the proof is checked at the level Clerk named (`second_factor` when it names
 * none), then Clerk's `complete()` retries the call, whose answer comes back from that `confirm`. Cancelling it calls
 * Clerk's `cancel()`. A `confirm` called again after its call was already retried and refused runs the whole thing again
 * from the start, after a fresh proof, unless `rerun` says otherwise (a call that carries what the person typed for it,
 * such as a set-up code, which by then has likely expired): with nothing to run, the step is spent and answers `failed`
 * to every try, checking nothing, until the person cancels it.
 */
function reverified<T, R>(
    access: ClerkAccess,
    call: () => Promise<T>,
    finish: (value: T) => Promise<SecondFactorOutcome<R>>,
    {
        rerun = true,
        afterProof: firstAfterProof = false,
        phone = false,
    }: {
        /**
         * What a `confirm` runs after the call was retried and refused: the call again from the start (`true`), nothing
         * (`false`), or what this function hands back, read when it is needed (nothing when it hands back null).
         */
        rerun?: boolean | (() => (() => Promise<SecondFactorOutcome<R>>) | null)
        afterProof?: boolean
        /** Whether Clerk's request may be answered with a code texted to the person's phone (`sessionCheck`'s `phone`). */
        phone?: boolean
    } = {},
): Promise<SecondFactorOutcome<R>> {
    type Event =
        { kind: 'value'; value: T } | { kind: 'error'; error: unknown } | { kind: 'asked'; params: NeedsReverification }
    const queued: Event[] = []
    let waiting: ((event: Event) => void) | null = null
    const push = (event: Event) => {
        if (waiting) {
            const deliver = waiting
            waiting = null
            deliver(event)
        } else {
            queued.push(event)
        }
    }
    const next = () => new Promise<Event>((resolve) => (queued.length ? resolve(queued.shift()!) : (waiting = resolve)))

    access
        .run(call, (params) => push({ kind: 'asked', params }))
        .then(
            (value) => push({ kind: 'value', value }),
            (error: unknown) => push({ kind: 'error', error }),
        )

    /** `afterProof`: the call has already been retried after a proof, so its refusal is not the proof's. */
    async function follow(afterProof = firstAfterProof): Promise<SecondFactorOutcome<R>> {
        const event = await next()
        if (event.kind === 'value') return finish(event.value)
        // An error is a refusal. A wrong code after the retry is the call's own (a set-up code typed before the check,
        // expired since), never the proof just given.
        if (event.kind === 'error') {
            const reason = refusalFor(event.error)
            return refused(afterProof && reason === 'invalid-code' ? 'failed' : reason)
        }
        const { params } = event
        // @clerk/shared 4.50.0 hands no level for the error a clerk-js resource call throws
        // (`session_reverification_required`: `resolveResult` answers a hint with no config), so a missing level is
        // `second_factor`, the default the type of Clerk's own verification UI documents (module header); a level it does
        // name must be one this adapter knows.
        const level = params.level ?? 'second_factor'
        if (level !== 'first_factor' && level !== 'second_factor' && level !== 'multi_factor') {
            params.cancel()
            return refused('failed')
        }
        const check = sessionCheck(access, level, { phone })
        let needs: readonly ProofNeeded[] | null
        try {
            needs = check.needsOf(await check.start())
        } catch (error) {
            params.cancel()
            return refused(refusalFor(error))
        }
        if (!needs) {
            params.cancel()
            return refused('failed')
        }
        let retried = false
        const again = (): (() => Promise<SecondFactorOutcome<R>>) | null =>
            typeof rerun === 'function'
                ? rerun()
                : rerun
                  ? () => reverified(access, call, finish, { rerun, afterProof: true, phone })
                  : null
        return confirmStep(
            needs,
            check,
            () => {
                if (retried) return again()?.() ?? Promise.resolve(refused('failed'))
                retried = true
                params.complete()
                return follow(true)
            },
            () => {
                if (!retried) params.cancel()
            },
            undefined,
            () => retried && again() === null,
        )
    }

    return follow()
}

/** The client over Clerk: see `RealSecurityScreen`. Exported for its tests, which fake Clerk's hooks. */
export function realClient(access: ClerkAccess): SecondFactorClient {
    /**
     * The person whose set-up Clerk took but whose new backup codes are still owed (they already had codes, and replacing
     * them did not finish), or null. The next confirmation for that same person replaces them, after a fresh check: the
     * app's code is not checked again (Clerk has taken it), and the session alone never renews the codes.
     */
    let owedFor: string | null = null
    /**
     * The person a secret was created for by this client's own `startAuthenticator` (past its check, for a person who
     * held a factor), and not yet confirmed, or null. `confirmAuthenticator` confirms only such a secret: never one Clerk holds from elsewhere (an
     * earlier page, or a call that skipped the page), which no check of this page stood behind.
     */
    let startedFor: string | null = null

    const signedIn = () => {
        const user = access.user()
        if (!user) throw new Error('not signed in')
        return user
    }

    /** Replaces the backup codes and answers with the new set, through reverification. */
    function newCodes(user: ClerkUser): Promise<SecondFactorOutcome<{ backupCodes: readonly string[] }>> {
        return reverified(
            access,
            () => user.createBackupCode(),
            async (created) => {
                const codes = codesFrom(created?.codes)
                if (!codes) return refused('failed')
                // Whatever set the person held before is gone now: nothing is owed any more.
                owedFor = null
                // The codes are the person's only copy: a read that fails afterwards must not lose them.
                await reloaded(user)
                return { status: 'done', value: { backupCodes: codes } }
            },
        )
    }

    /**
     * A change that begins with a fresh second-factor check, whatever the session's age: a code from the app or a backup
     * code, and nothing else (a check Clerk would answer with a password alone is refused). With `phone` (a set-up's), a
     * code texted to the person's phone as well.
     */
    async function challenge<T>(
        run: () => Promise<SecondFactorOutcome<T>>,
        { phone = false }: { phone?: boolean } = {},
    ): Promise<SecondFactorChallenge<T>> {
        const check = sessionCheck(access, 'second_factor', { codeOnly: true, phone })
        try {
            const needs = check.needsOf(await check.start())
            const codes =
                needs !== null && needs.length > 0 && needs.every((need) => need === 'code' || need === 'phone-code')
            return codes ? confirmStep(needs, check, run) : refused('failed')
        } catch (error) {
            return refused(refusalFor(error))
        }
    }

    return {
        async read() {
            const user = signedIn()
            const fresh = await user.reload()
            return stateOf(fresh)
        },

        /**
         * A person who holds a second factor (their phone, or codes Clerk counts as one) proves it first, every time, whatever the session's age: a
         * code texted to it now, or an authenticator or backup code (safeinsights/sssb#448). A session alone never adds an
         * app that a later step-up would take. A person who holds none has nothing more to prove than the session. A
         * read of the user that fails counts as holding one. Clerk's own request to reverify `createTOTP`, if it makes
         * one, may be answered with a texted code too, so a person whose only factor is a phone is never left without a
         * way to set up an app.
         */
        async startAuthenticator() {
            const user = access.user()
            if (!user) return refused('failed')
            const create = () =>
                reverified(
                    access,
                    () => user.createTOTP(),
                    async (totp): Promise<SecondFactorOutcome<AuthenticatorKey>> => {
                        const secret = totp?.secret
                        const uri = totp?.uri
                        if (typeof secret !== 'string' || !secret || typeof uri !== 'string' || !uri)
                            return refused('failed')
                        // A new secret is a new set-up: whether codes are owed is decided again when it is confirmed.
                        owedFor = null
                        startedFor = user.id
                        return { status: 'done', value: { secret, uri } }
                    },
                    { phone: true },
                )
            const fresh = await reloaded(user)
            // Still the person this began for: a session that switched while the user was read is refused.
            if (access.user()?.id !== user.id) return refused('failed')
            // A factor, or anything Clerk still counts as one (`twoFactorEnabled`: backup codes it kept through a removal,
            // with which a sign-in passes a second step), or a read that failed: a check first. Kept codes Clerk no
            // longer counts pass no second step, so they ask for nothing.
            const holdsFactor =
                fresh === null || hasSecondFactor({ secondFactor: stateOf(fresh) }) || fresh.twoFactorEnabled === true
            return holdsFactor ? challenge(create, { phone: true }) : create()
        },

        async confirmAuthenticator(code) {
            const user = access.user()
            if (!user) return refused('failed')
            if (owedFor !== null && owedFor === user.id) return challenge(() => newCodes(user))
            // Only a secret this client's own set-up created (past its check, for a person who held a factor).
            if (startedFor !== user.id) return refused('failed')
            // Read again before the code is checked, since Clerk's answer says nothing of codes the person already held.
            // A read that fails counts as holding codes: replacing a set is safe, leaving an old one alive is not.
            const fresh = await reloaded(user)
            // Still the person this began for: a session that switched while the user was read is refused.
            if (access.user()?.id !== user.id) return refused('failed')
            const hadCodes = fresh ? fresh.backupCodeEnabled === true : true
            return reverified(
                access,
                () => user.verifyTOTP({ code }),
                async (totp) => {
                    if (totp?.verified !== true) return refused('failed')
                    // The secret is the person's now: a further confirmation needs a new set-up.
                    startedFor = null
                    const issued = codesFrom(totp.backupCodes)
                    if (!hadCodes) {
                        const after = await reloaded(user)
                        // Clerk issued a set, or the person, read again, has none at all (an instance with backup codes
                        // off). A read that fails counts as holding codes, as above.
                        if (issued || (after !== null && after.backupCodeEnabled !== true))
                            return { status: 'done', value: { backupCodes: issued ?? [] } }
                        // Clerk issued none, yet the person holds codes: a set from before, which is replaced below.
                    }
                    owedFor = user.id
                    return newCodes(user)
                },
                // The set-up code is not tried again (by then it has likely expired); codes still owed are replaced. Clerk's
                // request to reverify the confirmation may be answered by text, as the set-up's may.
                { rerun: () => (owedFor === user.id ? () => newCodes(user) : null), phone: true },
            )
        },

        async removeAuthenticator() {
            const user = access.user()
            if (!user) return refused('failed')
            return challenge(() =>
                reverified(
                    access,
                    () => user.disableTOTP(),
                    async (deleted): Promise<SecondFactorOutcome<void>> => {
                        const fresh = await reloaded(user)
                        // The user read again says; without it, Clerk's own answer that the secret is gone.
                        const gone = fresh ? fresh.totpEnabled === false : deleted?.deleted === true
                        if (!gone) return refused('failed')
                        // Codes go with the last factor. Clerk may keep the set; if so it is replaced by one nobody sees,
                        // so a set the person printed never works again, even if a later set-up cannot replace it.
                        // Not while Clerk still counts the codes as a second factor (`twoFactorEnabled`): then they are the
                        // person's way to finish signing in, and a set nobody has seen would lock them out.
                        if (
                            fresh &&
                            !hasSecondFactor({ secondFactor: stateOf(fresh) }) &&
                            fresh.backupCodeEnabled === true &&
                            fresh.twoFactorEnabled !== true
                        )
                            await fresh.createBackupCode().then(
                                () => reloaded(user),
                                () => {},
                            )
                        return { status: 'done', value: undefined }
                    },
                ),
            )
        },

        async regenerateBackupCodes() {
            const user = access.user()
            if (!user) return refused('failed')
            return challenge(() => newCodes(user))
        },

        /**
         * A step-up: the same code-only check, on Clerk's session at `second_factor`, then a fresh session token, so the
         * server reads the new verification (`fva`) on the next request rather than in up to a minute, when Clerk would
         * renew the token itself. The check passing is what counts: a token that cannot be renewed is refused, since the
         * caller would retry against the old one.
         */
        async verify() {
            if (!access.user()) return refused('failed')
            return challenge(async (): Promise<SecondFactorOutcome<void>> => {
                const session = access.session()
                if (!session) return refused('failed')
                try {
                    await session.getToken({ skipCache: true })
                } catch {
                    return refused('failed')
                }
                return { status: 'done', value: undefined }
            })
        },
    }
}
