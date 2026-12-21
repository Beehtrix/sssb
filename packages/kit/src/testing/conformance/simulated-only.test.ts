import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeTestTmpDir } from '../tmp-dir'
import { simulatedOnlyCheck, simulatedOnlyLeaks } from './simulated-only'

/** The `simulated-only` check on scratch apps: each case writes a small `src` tree. */

function app(files: Record<string, string>): string {
    const appDir = makeTestTmpDir('simulated-only-')
    for (const [rel, body] of Object.entries(files)) {
        const file = path.join(appDir, 'src', rel)
        mkdirSync(path.dirname(file), { recursive: true })
        writeFileSync(file, body)
    }
    return appDir
}

/** The layout every scratch app has: the host loaded as SSSB's starter loads it, with import() behind isSimulated. */
const LAYOUT = `
import { isSimulated } from '@sssb/kit/adapters/index'
async function Chrome({ children }) {
    if (!isSimulated) return children
    const { SimulatorGlue } = await import('./simulator-glue')
    return <SimulatorGlue>{children}</SimulatorGlue>
}
export default function Layout({ children }) { return <Chrome>{children}</Chrome> }
`
/** The app's glue, which hands SSSB's host the app's own kinds: simulated-only, and loaded only through import(). */
const GLUE = `
'use client'
import { SimulatorHost } from '@sssb/kit/components/simulator/simulator-host'
import { demoFillKinds } from '@/demo/fill-kinds'
export function SimulatorGlue({ children }) { return <SimulatorHost demoFill={demoFillKinds}>{children}</SimulatorHost> }
`
const KINDS = `
import { defineDemoFillKinds } from '@sssb/kit/components/demo-fill/app-kinds'
export const demoFillKinds = defineDemoFillKinds({ 'app:key': { keeper: 'password-manager', entry: async () => null } })
`
/** A page with a field that renders the slot, which is made for a real build. */
const PAGE = `
import { DemoFill } from '@sssb/kit/components/demo-fill'
import type { DemoFillAppKinds } from '@sssb/kit/components/demo-fill/app-kinds'
import { startTour } from '@sssb/kit/demo-static/tour/start-tour'
import { useRunningTour } from '@sssb/kit/demo-static/tour/running-tour'
export default function Page() { return <DemoFill secret={{ kind: 'app:key' }} onFill={() => undefined} /> }
`

const check =
    simulatedOnlyCheck.tests['nothing a real build loads reaches a simulated-only module but through import()']!
const walked = simulatedOnlyCheck.tests["the app's src/app is really walked"]!

describe('simulated-only', () => {
    it('passes an app that loads its host and its kinds only through import(), and renders the slot', () => {
        const appDir = app({
            'app/[locale]/layout.tsx': LAYOUT,
            'app/[locale]/simulator-glue.tsx': GLUE,
            'demo/fill-kinds.ts': KINDS,
            'app/[locale]/keys/page.tsx': PAGE,
        })
        expect(simulatedOnlyLeaks(appDir)).toEqual({ walked: 2, leaks: [], unreadable: [] })
        expect(() => check({ appDir })).not.toThrow()
        expect(() => walked({ appDir })).not.toThrow()
    })

    it('fails a layout that loads the host statically', () => {
        const appDir = app({
            'app/[locale]/layout.tsx': `import { SimulatorHost } from '@sssb/kit/components/simulator/simulator-host'
export default function Layout({ children }) { return <SimulatorHost>{children}</SimulatorHost> }`,
        })
        expect(simulatedOnlyLeaks(appDir).leaks).toEqual([
            'src/app/[locale]/layout.tsx loads @sssb/kit/components/simulator/simulator-host',
        ])
        expect(() => check({ appDir })).toThrow(/import\(\) behind isSimulated/)
    })

    it("fails a page that reaches an app's demo kinds through its own modules, naming the page", () => {
        const appDir = app({
            'app/[locale]/layout.tsx': LAYOUT,
            'app/[locale]/simulator-glue.tsx': GLUE,
            'demo/fill-kinds.ts': KINDS,
            'components/keys.tsx': `export { demoFillKinds } from '../demo/fill-kinds'\nexport const Keys = () => null\n`,
            'app/[locale]/keys/page.tsx': `import { Keys } from '@/components/keys'\nexport default Keys\n`,
        })
        expect(simulatedOnlyLeaks(appDir).leaks).toEqual([
            'src/demo/fill-kinds.ts loads @sssb/kit/components/demo-fill/app-kinds (from src/app/[locale]/keys/page.tsx)',
        ])
    })

    it('reads the seam modules, which SSSB itself loads in every real build', () => {
        const appDir = app({
            'app/page.tsx': 'export default function Page() { return null }\n',
            'demo/fill-kinds.ts': KINDS,
            // The Simulator seam is read by SSSB's own adapters, whether or not a file of the app's imports it.
            'app-config/simulator.ts': `export const flags = []\nexport { demoFillKinds } from '../demo/fill-kinds'\n`,
        })
        expect(simulatedOnlyLeaks(appDir).leaks).toEqual([
            'src/demo/fill-kinds.ts loads @sssb/kit/components/demo-fill/app-kinds (from src/app-config/simulator.ts)',
        ])
    })

    it("leaves a preset operation's static half, which only the static demo loads, to the static demo", () => {
        const appDir = app({
            'app/page.tsx': 'export default function Page() { return null }\n',
            'app-config/preset-operations.ts': `export const presetOperations = []\n`,
            // Where SSSB's own command puts a static half: only the static composition root imports it.
            'app-config/presets/operations/assign/static.ts': `import { matchHashRoute } from '@sssb/kit/demo-static/hash-route'\nexport const run = matchHashRoute\n`,
            'demo-static/operations.ts': `export { run } from '@/app-config/presets/operations/assign/static'\n`,
        })
        expect(simulatedOnlyLeaks(appDir).leaks).toEqual([])
    })

    it('reads route handlers, the proxy and instrumentation as files a real build loads, and the static demo as not', () => {
        const appDir = app({
            'app/api/x/route.ts': `export { world } from '@sssb/kit/demo-static/world'\n`,
            'proxy.ts': `import '@sssb/kit/demo-static/shell'\n`,
            'instrumentation.ts': `const x = require('@sssb/kit/components/simulator/simulator-panel')\n`,
            // The static demo's entry is no file a real build loads.
            'demo-static/main.tsx': `import { DemoShell } from '@sssb/kit/demo-static/shell'\n`,
        })
        expect(simulatedOnlyLeaks(appDir).leaks.sort()).toEqual([
            'src/app/api/x/route.ts loads @sssb/kit/demo-static/world',
            'src/instrumentation.ts loads @sssb/kit/components/simulator/simulator-panel',
            'src/proxy.ts loads @sssb/kit/demo-static/shell',
        ])
    })

    it('says so when it finds no src/app to walk', () => {
        expect(() => walked({ appDir: app({ 'lib.ts': '' }) })).toThrow(/no routing file found/)
    })
})
