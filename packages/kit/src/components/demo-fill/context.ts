'use client'

import { type ComponentType, createContext } from 'react'

/**
 * A secret a field asks the demo fill for: what the simulated person would type there.
 *
 * - `authenticator-code`: the code their authenticator app shows now.
 * - `backup-code`: a backup code they wrote down when it was issued, and have not spent.
 * - `setup-code`: the code their app shows for the secret they are setting up, which the set-up page shows.
 * - `password`: their password, where the simulated world gives them one.
 *
 * `person` is whose, by person id, when the field knows it and there is no session yet: a sign-in's code step, for the
 * person being signed in. Absent, it is the session's own person. A set-up is only ever the session's own.
 */
export type DemoSecret =
    { kind: 'authenticator-code' | 'backup-code' | 'password'; person?: string | undefined } | { kind: 'setup-code' }

export type DemoSecretKind = DemoSecret['kind']

/** What a field hands the demo fill: the secret it takes, and what to do with the value (put it in the field). */
export interface DemoFillProps {
    secret: DemoSecret
    onFill: (value: string) => void
}

/**
 * What a simulated host provides (`DemoFillProvider`, ./control.tsx): the control to render, and the kinds it has a
 * source for. INTERNAL: the published slot (../demo-fill.tsx) reads it, and nothing in a real build provides it.
 */
export interface DemoFillHost {
    Control: ComponentType<DemoFillProps>
    kinds: ReadonlySet<DemoSecretKind>
}

export const DemoFillContext = createContext<DemoFillHost | null>(null)
