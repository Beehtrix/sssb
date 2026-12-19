import * as identitySeam from '@sssb/app-config/identity'

/**
 * SSSB's optional ports and the choices an app declares for each in `params.ports` (`config/params.ts`), the first
 * choice being the default a port left out takes. The same table as the deployment's switches
 * (`../adapters/real/optional-ports.ts`, which a test holds to this one) and as `@sssb/cdk`'s `PORT_SWITCHES`.
 */
export const APP_PORT_CHOICES = {
    llm: ['anthropic', 'none'],
    email: ['mailgun', 'none'],
    inboundEmail: ['mailgun', 'none'],
    jobs: ['codebuild', 'in-process', 'none'],
    storage: ['s3', 's3-compatible', 'none'],
} as const

export type AppPortName = keyof typeof APP_PORT_CHOICES
/** An app's `params.ports`: each optional port's choice, a port left out taking its default. */
export type AppPorts = { readonly [P in AppPortName]?: (typeof APP_PORT_CHOICES)[P][number] }
/** {@link AppPorts} with every port's choice, defaults filled in. */
export type DeclaredPorts = { readonly [P in AppPortName]: (typeof APP_PORT_CHOICES)[P][number] }

/**
 * `value` read as an app's port declaration: undefined declares nothing (every port its default), and anything else
 * must be an object naming only known ports, each with a choice SSSB knows. Throws naming what is wrong, and `where`
 * says whose declaration it is, since a typo would otherwise leave a port on that the deployment has off.
 */
export function parseAppPorts(value: unknown, where: string): DeclaredPorts {
    if (value !== undefined && (typeof value !== 'object' || value === null || Array.isArray(value))) {
        throw new Error(`SSSB ports: ${where} must be an object (got ${JSON.stringify(value)})`)
    }
    const given = (value ?? {}) as Record<string, unknown>
    for (const port of Object.keys(given)) {
        if (!(port in APP_PORT_CHOICES)) {
            throw new Error(
                `SSSB ports: ${where} names ${JSON.stringify(port)}, which is not one of SSSB's optional ports ` +
                    `(${Object.keys(APP_PORT_CHOICES).join(', ')})`,
            )
        }
    }
    const declared: Record<string, string> = {}
    for (const port of Object.keys(APP_PORT_CHOICES) as AppPortName[]) {
        const choices: readonly string[] = APP_PORT_CHOICES[port]
        const choice = given[port] ?? choices[0]
        if (typeof choice !== 'string' || !choices.includes(choice)) {
            throw new Error(
                `SSSB ports: ${where}.${port} must be one of ${choices.join(', ')} (got ${JSON.stringify(choice)})`,
            )
        }
        declared[port] = choice
    }
    return declared as DeclaredPorts
}

/** Where an app declares its ports for the simulated world: the identity seam's optional `ports` export. */
export const SEAM_PORTS_WHERE = "the identity seam's `ports` (src/app-config/identity.ts)"

/**
 * The optional ports the app declares, as the identity seam's optional `ports` export says (`params.ports`, which an app
 * keeps in `config/ports.ts` so the browser bundle can import it without the rest of its parameters; the conformance
 * suite's `simulated-ports` check holds the two equal). Read by the simulated world, the server's and the static demo's
 * alike, so it offers what the deployment will: a deployment reads its switches from its environment instead
 * (`../adapters/real/optional-ports.ts`). With no export, every port is in use, as before the export existed.
 *
 * Looked up rather than imported by name, and asked with `in` first, as the locales are (./locale.ts): a test's mock
 * of the seam throws on reading a key it does not return.
 */
export function declaredPorts(): DeclaredPorts {
    return parseAppPorts(
        'ports' in identitySeam ? (identitySeam as Record<string, unknown>)['ports'] : undefined,
        SEAM_PORTS_WHERE,
    )
}
