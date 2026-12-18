'use client'

import type { useSignIn } from '@clerk/nextjs'
import { useState } from 'react'

import { SecondFactorStep, type SecondFactor, type SecondFactorKind } from '../../components/auth/second-factor-step'

/**
 * The second step of a Clerk sign-in attempt, shared by SSSB's two real forms that sign a person in: the password form
 * (./sign-in-form.tsx) and an invitation's ticket sign-in for an existing account (./accept-invite-form.tsx,
 * safeinsights/sssb#194). It maps Clerk's statuses and factors to SSSB's `SecondFactorStep`, which knows no provider:
 * what the account offers, which `signIn.mfa` call sends and verifies each, and whether Clerk took a call.
 *
 * `needs_second_factor`, and `needs_client_trust` (Clerk's check of a device it does not know, verified by the same
 * `signIn.mfa` calls), open the step for the factors SSSB takes a code for; an account that offers none of them (a
 * passkey, an emailed link) gets no step (`stepFor` answers null). Each form decides what follows a code (`proceed`).
 */
export type SignIn = ReturnType<typeof useSignIn>['signIn']

/** The statuses the step answers. */
export type SecondFactorStatus = 'needs_second_factor' | 'needs_client_trust'

export function isSecondFactorStatus(status: unknown): status is SecondFactorStatus {
    return status === 'needs_second_factor' || status === 'needs_client_trust'
}

/** What the code step answers, and the factors the account offered for it when the step opened. */
export interface Step {
    /**
     * The attempt every call of the step is made on, kept from when it opened rather than read from the hook's current
     * `signIn`, which a client update can replace: another tab's attempt, a code sent before the person went back, or the
     * empty attempt `finalize` can leave when it fails half-way.
     */
    attempt: SignIn
    status: SecondFactorStatus
    factors: [SecondFactor, ...SecondFactor[]]
}

/** The step for `attempt` at `status`, or null when the account offers no factor SSSB takes a code for. */
export function stepFor(attempt: SignIn, status: SecondFactorStatus): Step | null {
    const factors = supportedFactors(attempt)
    return factors ? { attempt, status, factors } : null
}

/**
 * `SecondFactorStep` on a Clerk attempt. Once Clerk takes a code, `proceed` acts on the attempt and answers whether that
 * moved it on from `step` (`SecondFactorStep`'s `onVerify`). That Clerk accepted the code is kept for a `proceed` that
 * fails after it (a `finalize` that fails): a code is spent once verified, so trying again proceeds on the same attempt,
 * while it is still complete, and verifies nothing. Render it with `key={step.status}`, so a new step starts afresh.
 */
export function AttemptSecondFactorStep({
    step,
    after,
    proceed,
    onBack,
}: {
    step: Step
    /** What came before the step, which its lead and its back button name: the password (the default) or an invitation. */
    after?: 'password' | 'invitation'
    proceed: (attempt: SignIn, from: Step) => Promise<boolean>
    onBack: () => void
}) {
    const [accepted, setAccepted] = useState(false)
    const { attempt } = step
    return (
        <SecondFactorStep
            factors={step.factors}
            newDevice={step.status === 'needs_client_trust'}
            {...(after ? { after } : {})}
            onSend={(kind) =>
                succeeds(attempt, () => (kind === 'phone' ? attempt.mfa.sendPhoneCode() : attempt.mfa.sendEmailCode()))
            }
            // A throw (the network) is the step's to show, as a code Clerk refused is.
            onVerify={async (kind, code) => {
                if (!accepted || attempt.status !== 'complete') {
                    const { error } = await verifyCode(attempt, kind, code)
                    if (error) return false
                    setAccepted(true)
                }
                return proceed(attempt, step)
            }}
            onBack={onBack}
        />
    )
}

/**
 * Whether Clerk took a call. Where clerk-js takes the browser to be offline (its test includes the user agent), it drops a
 * failed request and answers no error, with the attempt as it was: an accepted password, or a code sent, that never
 * left. So a call is taken when it answers no error and anything about the attempt has changed. A password moves its
 * status or, posted to Clerk's collection of attempts, is answered with another id, so no password depends on the
 * verification alone; a sent code moves neither, and there the verification says (clerk-js rebuilds it from every
 * success). The form makes no call before clerk-js has loaded, when every read is a default (safeinsights/sssb#198).
 */
export async function succeeds(attempt: SignIn, call: () => Promise<{ error: unknown }>): Promise<boolean> {
    const before = fingerprint(attempt)
    const { error } = await call()
    const after = fingerprint(attempt)
    return !error && after.some((value, index) => !Object.is(value, before[index]))
}

/** What a Clerk answer changes about an attempt. */
function fingerprint(attempt: SignIn): unknown[] {
    const { id, status, secondFactorVerification: verification } = attempt
    return [
        id,
        status,
        verification,
        // Its values too, for one updated in place, read so that nothing a build answers can throw and break the password.
        verification?.status,
        verification?.strategy,
        Number(verification?.expireAt),
    ]
}

/**
 * The account's factors SSSB takes a code for, in Clerk's order with backup codes last, or null when there is none.
 * One per kind, Clerk's first: `signIn.mfa.sendPhoneCode` and `sendEmailCode` take no address, and send to the first
 * number or address the attempt lists, so that is the one to name.
 */
function supportedFactors(signIn: SignIn): [SecondFactor, ...SecondFactor[]] | null {
    const found = new Map<SecondFactorKind, SecondFactor>()
    for (const offered of signIn.supportedSecondFactors) {
        const factor = toFactor(offered)
        if (factor && !found.has(factor.kind)) found.set(factor.kind, factor)
    }
    const factors = [...found.values()]
    const [first, ...rest] = [
        ...factors.filter(({ kind }) => kind !== 'backup'),
        ...factors.filter(({ kind }) => kind === 'backup'),
    ]
    return first ? [first, ...rest] : null
}

function toFactor(offered: SignIn['supportedSecondFactors'][number]): SecondFactor | null {
    switch (offered.strategy) {
        case 'totp':
            return { kind: 'authenticator' }
        case 'backup_code':
            return { kind: 'backup' }
        case 'phone_code':
            return { kind: 'phone', destination: offered.safeIdentifier }
        case 'email_code':
            return { kind: 'email', destination: offered.safeIdentifier }
        default:
            return null
    }
}

function verifyCode(signIn: SignIn, kind: SecondFactorKind, code: string) {
    switch (kind) {
        case 'authenticator':
            return signIn.mfa.verifyTOTP({ code })
        case 'backup':
            return signIn.mfa.verifyBackupCode({ code })
        case 'phone':
            return signIn.mfa.verifyPhoneCode({ code })
        case 'email':
            return signIn.mfa.verifyEmailCode({ code })
    }
}
