'use client'

import { useContext } from 'react'
import { DemoFillContext, type DemoFillProps } from './demo-fill/context'

export type { DemoFillParts, DemoFillProps, DemoSecret } from './demo-fill/context'

/**
 * A demo's stand-in for the product a person keeps a secret in, beside a secret field: in a simulated world
 * (`pnpm dev`, a hosted demo, the static demo), a small panel headed "In Ana's authenticator app" (or "password
 * manager") that says plainly it is the demo's stand-in, outside this app, and holds what the simulated person keeps
 * there. It renders NOTHING anywhere else: in a real build nothing provides it, and this module holds no control, no
 * copy and no source, only the slot. The control and its sources are loaded only beside the Simulator: by SSSB's
 * `SimulatorHost`, which an app's layout loads with `import()` behind `isSimulated`, and by the static demo's
 * `DemoShell`. A real build ships none of them.
 *
 * Two modes:
 * - **fill**, beside a field: the entry, masked, with Show, Copy and Fill, which hands the value to `onFill`;
 *
 *       <DemoFill secret={{ kind: 'authenticator-code' }} onFill={(value) => setCode(value)} />
 *
 * - **save**, beside a secret the person was just given: an offer to keep it, which a later fill in the same visit finds;
 *
 *       <DemoFill secret={{ kind: 'app:encryption-key' }} offerToSave={createdKey} />
 *
 * SSSB's own secret fields render it (the sign-in's code step, the confirm-identity step, the security screen's set-up).
 * An app's own field renders it for SSSB's kinds or for its own (`app:<name>`, which the app's world answers:
 * `defineDemoFillKinds`, `@sssb/kit/components/demo-fill/app-kinds`). `frame` draws it in the app's own frame instead
 * of SSSB's, from its parts (`DemoFillParts`): keep the heading and the stand-in line, which say what plays the keeper.
 *
 * It renders nothing for a kind its host has no source for, nor offers to save a kind its source cannot keep, or an
 * empty value. A new secret, or a person the field names, starts the control afresh, and a new value to save is offered
 * again. `onFill`
 * gets the value once per press; focus the field there if the person should go on typing or press Enter.
 */
export function DemoFill(props: DemoFillProps) {
    const host = useContext(DemoFillContext)
    const kind = props.secret.kind
    if (!host || !host.kinds.has(kind)) return null
    if (props.offerToSave !== undefined && (props.offerToSave === '' || !host.saving.has(kind))) return null
    const { Control } = host
    // A new secret or person is a new control: nothing it showed about the last one stays. A new value to save keeps
    // the control (and any save in flight), which offers Save again for it.
    const person = 'person' in props.secret ? (props.secret.person ?? '') : ''
    return <Control key={`${kind}\u0000${person}`} {...props} />
}
