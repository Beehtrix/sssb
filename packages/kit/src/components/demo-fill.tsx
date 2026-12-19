'use client'

import { useContext } from 'react'
import { DemoFillContext, type DemoFillProps } from './demo-fill/context'

export type { DemoFillProps, DemoSecret } from './demo-fill/context'

/**
 * A demo's "fill it in" control for a secret field: in a simulated world (`pnpm dev`, a hosted demo, the static demo),
 * one button beside the field that types what the simulated person would type there (their authenticator's current
 * code, a backup code they wrote down, the code their app shows while they set it up), labelled as the demo's. It
 * renders NOTHING anywhere else: in a real build nothing provides it, and this module holds no control, no copy and no
 * source, only the slot. The control and its sources are loaded only beside the Simulator: by SSSB's `SimulatorHost`,
 * which an app's layout loads with `import()` behind `isSimulated`, and by the static demo's `DemoShell`. A real build
 * ships none of them.
 *
 * SSSB's own secret fields render it (the sign-in's code step, the confirm-identity step, the security screen's set-up).
 * An app's own secret field renders it beside its input the same way:
 *
 *     <DemoFill secret={{ kind: 'authenticator-code' }} onFill={(value) => setCode(value)} />
 *
 * It renders nothing for a kind its host has no source for. `onFill` gets the value once per press; focus the field
 * there if the person should go on typing or press Enter.
 */
export function DemoFill(props: DemoFillProps) {
    const host = useContext(DemoFillContext)
    if (!host || !host.kinds.has(props.secret.kind)) return null
    const { Control } = host
    return <Control {...props} />
}
