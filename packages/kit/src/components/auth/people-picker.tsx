'use client'

import { Button, Stack, Text } from '@mantine/core'
import { useTranslations } from 'next-intl'
import { useRef, useState } from 'react'
import { type SecondFactor, type SecondFactorKind, SecondFactorStep } from './second-factor-step'

export interface PickerPerson {
    id: string
    name: string
    role: string
    tenantName: string
}

/** What `onPick` may answer: the person has a second factor, and the sign-in needs a code from one of these. */
export interface PickerChallenge {
    secondFactor: readonly SecondFactor[]
}

/** What `onVerify` answers: taken (the page navigates), refused, or refused because of too many wrong codes. */
export type PickerVerifyResult = boolean | 'too-many-attempts'

type Factors = readonly [SecondFactor, ...SecondFactor[]]

/**
 * The challenge in a simulated sign-in's refusal, `{ status: 'needs-second-factor', factors }` (what `devSignIn` from
 * `@sssb/kit/adapters/fake/auth` answers, as an app's dev sign-in route passes it on), for `onPick` to resolve; `null`
 * for any other answer. Only the factors the picker takes a code for are kept: the authenticator and backup codes.
 */
export function pickerChallenge(body: unknown): PickerChallenge | null {
    if (typeof body !== 'object' || body === null) return null
    const { status, factors } = body as { status?: unknown; factors?: unknown }
    if (status !== 'needs-second-factor' || !Array.isArray(factors)) return null
    const secondFactor = factors
        .filter((kind): kind is 'authenticator' | 'backup' => kind === 'authenticator' || kind === 'backup')
        .map((kind) => ({ kind }))
    return secondFactor.length > 0 ? { secondFactor } : null
}

/** The factors a challenge offers, when it offers any; `null` for anything else `onPick` answered. */
function challengeFactors(outcome: unknown): Factors | null {
    if (typeof outcome !== 'object' || outcome === null) return null
    const factors: unknown = (outcome as { secondFactor?: unknown }).secondFactor
    if (!Array.isArray(factors) || factors.length === 0) return null
    return factors as unknown as Factors
}

/**
 * Simulated-mode sign-in: the same card layout the real credential form uses, listing seeded
 * people. One auth UI in every mode (ADR-0003).
 *
 * `onPick` may answer a promise: one that resolves `false` or rejects (the sign-in was refused, the dev server is
 * down) clears the spinner so the person can pick again; anything else (`true`, or nothing, as an `async` handler
 * that returns no value resolves) keeps it while the page navigates.
 *
 * A person with a second factor: `onPick` resolves `{ secondFactor }`, the factors the sign-in can take a code from,
 * and the picker shows the second step (`SecondFactorStep`) for that person, as the real form does after a password.
 * Its code goes to `onVerify(personId, kind, code)`: `true` keeps the step's spinner while the page navigates, `false`
 * (or a rejection) says the code did not work, and `'too-many-attempts'` returns to the list and says the person must
 * wait. The step's back button returns to the list. Without `onVerify`, a challenge is a refused sign-in. One person
 * is picked at a time: while a pick is in flight the other people cannot be picked, since its sign-in may still land.
 */
export function PeoplePicker({
    people,
    onPick,
    onVerify,
}: {
    people: PickerPerson[]
    onPick: (id: string) => void | Promise<boolean | void | PickerChallenge>
    onVerify?: ((personId: string, kind: SecondFactorKind, code: string) => Promise<PickerVerifyResult>) | undefined
}) {
    const t = useTranslations('auth')
    const [busy, setBusy] = useState<string | null>(null)
    const [challenge, setChallenge] = useState<{ personId: string; factors: Factors } | null>(null)
    const [lockedOut, setLockedOut] = useState(false)
    /** The latest pick: an answer to an earlier one, arriving late, is dropped, so it cannot open a step for its person. */
    const latestPick = useRef(0)

    function backToList() {
        setChallenge(null)
        setBusy(null)
    }

    if (challenge && onVerify) {
        return (
            <SecondFactorStep
                key={challenge.personId}
                factors={challenge.factors}
                // Whose code the demo fill types: the person being signed in, who has no session yet.
                person={challenge.personId}
                // The simulated world offers an authenticator and backup codes, neither of which is sent.
                onSend={() => Promise.resolve(false)}
                onVerify={async (kind, code) => {
                    const result = await onVerify(challenge.personId, kind, code)
                    if (result !== 'too-many-attempts') return result
                    backToList()
                    setLockedOut(true)
                    // Taken from here: the step is gone, so it shows no error of its own.
                    return true
                }}
                onBack={backToList}
            />
        )
    }

    return (
        <Stack gap="sm">
            <Text size="sm" c="gray.7">
                {t('personHint')}
            </Text>
            {lockedOut ? (
                <Text size="sm" c="red.8" role="alert" data-testid="picker-too-many-attempts">
                    {t('pickerTooManyAttempts')}
                </Text>
            ) : null}
            {people.map((person) => (
                <Button
                    key={person.id}
                    variant="light"
                    justify="space-between"
                    fullWidth
                    loading={busy === person.id}
                    // One pick at a time: a second one would race the first's sign-in, which may still land.
                    disabled={busy !== null && busy !== person.id}
                    data-testid={`person-${person.id}`}
                    rightSection={
                        <Text size="xs" c="gray.7">
                            {t('personMeta', { role: person.role, tenant: person.tenantName })}
                        </Text>
                    }
                    onClick={() => {
                        if (busy !== null) return
                        const pick = ++latestPick.current
                        setBusy(person.id)
                        setLockedOut(false)
                        const result = onPick(person.id)
                        if (result) {
                            result.then(
                                (outcome) => {
                                    if (pick !== latestPick.current) return
                                    if (outcome === false) setBusy(null)
                                    if (typeof outcome !== 'object' || outcome === null) return
                                    const factors = challengeFactors(outcome)
                                    // A challenge the picker cannot answer is a refused sign-in.
                                    if (factors && onVerify) setChallenge({ personId: person.id, factors })
                                    else setBusy(null)
                                },
                                () => {
                                    if (pick === latestPick.current) setBusy(null)
                                },
                            )
                        }
                    }}
                >
                    {person.name}
                </Button>
            ))}
        </Stack>
    )
}
