import type { AppSecretKind, DemoFillKeeper, DemoFillSource } from './context'

export type { AppSecretKind, DemoFillSource } from './context'

declare const appKindsBrand: unique symbol

/**
 * An app's own kinds of secret for the demo fill, as `defineDemoFillKinds` made them: nothing else makes one short of
 * a cast (which the provider guards against too), so a module that hands the hosts app kinds imports it, and the
 * conformance suite's `simulated-only` check can see that module is one no real build may load.
 */
export interface DemoFillAppKinds {
    readonly [appKindsBrand]: true
    readonly kinds: Readonly<Record<AppSecretKind, DemoFillSource>>
}

const NAME = /^app:[a-z0-9][a-z0-9-]*$/
const KEEPERS: readonly DemoFillKeeper[] = ['authenticator-app', 'password-manager']

/**
 * The app's own secrets, which its demo fill answers from the app's simulated world, keyed `app:<name>` (lower case,
 * digits and hyphens): for each, the keeper a real person would hold it in, `entry` (what the person holds now: the
 * session's own person, or `secret.person`), and, to offer to keep a secret the person was just given, `save`.
 *
 *     export const demoFillKinds = defineDemoFillKinds({
 *         'app:encryption-key': { keeper: 'password-manager', entry: async () => …, save: async (_secret, key) => … },
 *     })
 *
 * SIMULATED WORLDS ONLY: hand the result to the hosts, from modules a real build never loads, and nowhere else.
 * - On a server, to SSSB's `SimulatorHost` as `demoFill`, from a `'use client'` glue the locale layout loads with
 *   `import()` behind `isSimulated`, as an app's own Simulator tab is handed over (`extraTabs`). The entry asks a route
 *   of the app's own under `src/app/api/simulator/`, which answers 404 outside a simulated world.
 * - In the static demo, to `DemoShell` as `demoFill`, its entry reading the app's in-memory world.
 *
 * A field of the app's names the kind (`<DemoFill secret={{ kind: 'app:encryption-key' }} onFill={…} />`, from
 * `@sssb/kit/components/demo-fill`). Throws on a name that is not `app:<name>`, a keeper SSSB does not name, or an
 * `entry` or `save` that is not a function.
 */
export function defineDemoFillKinds(kinds: Record<AppSecretKind, DemoFillSource>): DemoFillAppKinds {
    for (const [name, source] of Object.entries(kinds)) {
        if (!NAME.test(name)) throw new Error(`defineDemoFillKinds: '${name}' is not app:<lower-case name>`)
        if (!KEEPERS.includes(source.keeper))
            throw new Error(`defineDemoFillKinds: ${name}'s keeper must be one of ${KEEPERS.join(', ')}`)
        if (typeof source.entry !== 'function') throw new Error(`defineDemoFillKinds: ${name} has no entry function`)
        if (source.save !== undefined && typeof source.save !== 'function')
            throw new Error(`defineDemoFillKinds: ${name}'s save is not a function`)
    }
    return { kinds: { ...kinds } } as DemoFillAppKinds
}
