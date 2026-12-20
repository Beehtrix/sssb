import { existsSync } from 'node:fs'
import path from 'node:path'
import { expect, vi } from 'vitest'
import { APP_PORT_CHOICES, declaredPorts, parseAppPorts, SEAM_PORTS_WHERE } from '../../core/app-ports'
import type { CheckImpl } from './types'

/**
 * `simulated-ports`: the simulated world (`pnpm dev`, the e2e builds, a hosted demo, the static demo) leaves out every
 * optional port the app declares `none`, as its deployment does, so it never offers what production will not: a copy of
 * a person's data, an erasure log and the token restore guard without storage; mail, a model call or a job through a
 * port the deployment has off. A deployment reads its switches, which `SssbApp` sets from `params.ports`
 * (`config/params.ts`); the simulated world reads the identity seam's `ports` (`@sssb/kit/core/app-ports`), which the
 * browser bundle may import. So the check holds the two to one declaration, and then loads SSSB's adapter registry
 * (`@sssb/kit/adapters/index`) in simulated mode and finds each `none` port absent there. An app that declares neither
 * passes: every port is in use.
 */
export const simulatedPorts: CheckImpl = {
    tests: {
        "params.ports and the identity seam's ports agree": async ({ appDir }) => {
            const file = path.join(appDir, 'config/params.ts')
            const loaded = existsSync(file) ? ((await import(/* @vite-ignore */ file)) as ParamsModule) : {}
            const fromParams = parseAppPorts(loaded.params?.ports, "config/params.ts's params.ports")
            expect(
                declaredPorts(),
                "config/params.ts's params.ports and the ports export of src/app-config/identity.ts differ: the " +
                    'deployment runs the first, and the simulated world (pnpm dev, the static demo) the second. Keep ' +
                    "the declaration in config/ports.ts, and have both import it (SSSB's guide, topic `vendors-and-environment`)",
            ).toEqual(fromParams)
        },
        'the simulated registry leaves out every port the app declares none': async () => {
            const declared = declaredPorts()
            // The registry is `server-only`, which throws outside a React Server Component, so the check loads it as the
            // server would, and puts that module back for whatever the suite loads after it. And the actual module:
            // the suite's `demo-presets` check mocks the registry for the whole file, and this check judges SSSB's own.
            vi.doMock('server-only', () => ({}))
            let registry: typeof import('../../adapters/index')
            try {
                registry = await vi.importActual<typeof import('../../adapters/index')>('../../adapters/index')
            } finally {
                vi.doUnmock('server-only')
            }
            expect(registry.appMode, 'the check reads the simulated world: run the suite without APP_MODE=real').toBe(
                'simulated',
            )
            const absent = async (port: string, call: () => Promise<unknown>) => {
                const error = await call().then(
                    () => undefined,
                    (thrown: unknown) => thrown,
                )
                expect(
                    error instanceof Error ? error.name : error,
                    `${SEAM_PORTS_WHERE} declares ${port} 'none', and the simulated world serves it anyway: its ` +
                        'deployment will not, so pnpm dev must not either',
                ).toBe('AbsentPortError')
            }
            if (declared.storage === 'none') {
                expect(registry.storageInUse, 'storage is `none`: the simulated world keeps no storage').toBeNull()
                expect(registry.erasureLog, 'storage is `none`: the simulated world keeps no erasure log').toBeNull()
                await absent('storage', () => registry.storage.head('simulated-ports-check'))
            } else {
                expect(
                    registry.storageInUse,
                    `storage is '${declared.storage}': the simulated world keeps storage`,
                ).not.toBeNull()
                expect(
                    registry.erasureLog,
                    `storage is '${declared.storage}': the simulated world keeps an erasure log`,
                ).not.toBeNull()
            }
            if (declared.llm === 'none') {
                await absent('llm', () => registry.llm.complete({ purpose: 'simulated-ports-check', messages: [] }))
            }
            if (declared.email === 'none') {
                await absent('email', () =>
                    registry.email.send({
                        to: 'nobody@example.test',
                        subject: 'simulated-ports-check',
                        html: '',
                        text: '',
                    }),
                )
            }
            if (declared.jobs === 'none') {
                await absent('jobs', () => registry.jobs.start({} as never))
            }
            // Every port the check knows: one SSSB adds to the table must be judged here too.
            expect(Object.keys(APP_PORT_CHOICES).sort()).toEqual(['email', 'inboundEmail', 'jobs', 'llm', 'storage'])
        },
    },
}

interface ParamsModule {
    params?: { ports?: unknown }
}
