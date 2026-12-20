import type { SimulatorAuthenticatorCode, SimulatorCodeKind } from '../../server-lib/simulator-api'
import type { DemoFillSources } from './context'

/**
 * The demo fill's sources on a simulated server: the Simulator's `second-factor/code` route, the one the People tab's
 * readout asks (`@sssb/kit/server-lib/simulator-api`). A secret that names a person (a sign-in's code step) asks for
 * that person, as the People tab does; any other asks for the session's own. INTERNAL, simulated-only: `SimulatorHost`
 * imports it.
 */
export function serverDemoFillSources(api: string = '/api/simulator'): DemoFillSources {
    async function ask(kind: SimulatorCodeKind, person?: string): Promise<string | null> {
        const query = new URLSearchParams({ kind })
        if (person !== undefined) query.set('person', `person:${person}`)
        const response = await fetch(`${api}/second-factor/code?${query.toString()}`)
        if (!response.ok) return null
        const body = (await response.json().catch(() => null)) as SimulatorAuthenticatorCode | null
        return typeof body?.code === 'string' ? body.code : null
    }
    return {
        'authenticator-code': {
            keeper: 'authenticator-app',
            entry: (secret) => ask('authenticator', 'person' in secret ? secret.person : undefined),
        },
        'backup-code': {
            // Where a person keeps the backup codes they were shown.
            keeper: 'password-manager',
            entry: (secret) => ask('backup', 'person' in secret ? secret.person : undefined),
        },
        'setup-code': { keeper: 'authenticator-app', entry: () => ask('setup') },
        // The session's own account's simulated password, for the reverification step before a set-up.
        password: { keeper: 'password-manager', entry: () => ask('password') },
    }
}
