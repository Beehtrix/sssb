import { readdirSync } from 'node:fs'
import path from 'node:path'
import { expect } from 'vitest'
import { isDirectory, loadedSpecifiers, relativeTo, resolverFor } from './auth-provider'
import type { CheckImpl } from './types'

/**
 * `simulated-only`: nothing a real build loads reaches the simulated world's client code. SSSB's Simulator
 * (`@sssb/kit/components/simulator/*`), its static demo (`@sssb/kit/demo-static/*`, but for the slots made for a real
 * build, `REAL_BUILD_SLOTS`), and the demo fill's kinds of an
 * app's own (`@sssb/kit/components/demo-fill/app-kinds`, which every module that hands the hosts an app's demo sources
 * imports, since only its `defineDemoFillKinds` makes them) are loaded only behind `isSimulated`, with `import()`, as
 * the locale layout loads the host. A static import of one from code a real build loads would put the panel, the demo
 * fill's control or the app's simulated secrets in every page; it renders nothing there, which is why nothing else
 * shows it.
 *
 * How it reads the app: from the files a real build loads, every routing file under `src/app` (pages, layouts and the
 * rest of the rendering files, route handlers, metadata routes), `src/proxy`, `src/middleware` and
 * `src/instrumentation*`, and the seam modules SSSB's own real-build code loads (`seamRoots`), it
 * follows the app's own imports (a relative path, `@/` for `src/`, `@sssb/app-config/` for its seam) through import and
 * export declarations, `import x = require()` and `require()` of a literal, as the `real-auth-provider` check does, and
 * fails a file so reached that loads a simulated-only module. An `import()` is not followed: it is how a module is kept
 * to simulated mode. An `import type`, or one whose every name is a type, loads nothing and is not followed.
 *
 * What it cannot read, each of which can let a real leak pass: whether an `import()` sits behind `isSimulated` (a
 * client page's ungated `import()`, `next/dynamic` included, is in the real build), so write it there; a type import
 * written with only inline `type` names, which an app compiled under `verbatimModuleSyntax` still loads; a path alias
 * but `@/`; a workspace package of the app's; and a file behind a symbolic link. A type imported without `type` is
 * read as loading its module, which TypeScript would erase: mark it `type`.
 */

const SIMULATED_ONLY: readonly string[] = [
    '@sssb/kit/components/simulator/',
    '@sssb/kit/demo-static/',
    '@sssb/kit/components/demo-fill/',
]

/** The files Next loads under `src/app` in a real build: routing files, rendering and route handlers alike. */
const ROUTING =
    /^(page|layout|template|default|not-found|global-not-found|error|global-error|loading|forbidden|unauthorized|route|sitemap|robots|manifest|opengraph-image|twitter-image|icon|apple-icon)\.(tsx?|jsx?|mts|cts|mjs|cjs)$/
const SOURCE = /\.(tsx?|jsx?|mts|cts|mjs|cjs)$/
/** The files Next loads from `src` itself. */
const TOP_LEVEL = /^(proxy|middleware|instrumentation(-client)?)\.(tsx?|jsx?|mts|cts|mjs|cjs)$/

function routingFiles(dir: string, unreadable: Map<string, string>): string[] {
    let entries
    try {
        entries = readdirSync(dir, { withFileTypes: true })
    } catch (error) {
        unreadable.set(dir, (error as Error).message)
        return []
    }
    return entries.flatMap((entry) => {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) return routingFiles(full, unreadable)
        return entry.isFile() && ROUTING.test(entry.name) ? [full] : []
    })
}

/**
 * The app's seam modules as SSSB loads them, by `@sssb/app-config/<name>`: every module at the top of `src/app-config`
 * (less tests and stories), and `db/migrations`, `db/rls-proofs` and `db/schema`. SSSB's own real-build code loads them
 * (its adapters read the Simulator seam, its registry the rest), so each is in every real build whether or not a file
 * of the app's imports it. A file deeper in `src/app-config` is judged only if one of them, or another real-build file,
 * reaches it: a preset operation's static half (`presets/operations/<kind>/static.ts`), which only the static demo
 * loads, is not.
 */
function seamRoots(srcDir: string, unreadable: Map<string, string>): string[] {
    const seamDir = path.join(srcDir, 'app-config')
    if (!isDirectory(seamDir)) return []
    let entries
    try {
        entries = readdirSync(seamDir, { withFileTypes: true })
    } catch (error) {
        unreadable.set(seamDir, (error as Error).message)
        return []
    }
    const top = entries
        .filter((entry) => entry.isFile() && SOURCE.test(entry.name) && !/\.(test|stories)\.[a-z]+$/.test(entry.name))
        .map((entry) => path.join(seamDir, entry.name))
    const resolve = resolverFor(srcDir)
    const nested = ['db/migrations', 'db/rls-proofs', 'db/schema']
        .map((name) => resolve(`${SEAM_PACKAGE}/${name}`, path.join(srcDir, 'index.ts')))
        .filter((file): file is string => file !== undefined)
    return [...top, ...nested]
}

/** The seam's specifiers' package, spelled from parts, as `auth-provider.ts` does, so no literal seam path is written. */
const SEAM_PACKAGE = ['@sssb', 'app-config'].join('/')

function topLevelFiles(srcDir: string): string[] {
    try {
        return readdirSync(srcDir, { withFileTypes: true })
            .filter((entry) => entry.isFile() && TOP_LEVEL.test(entry.name))
            .map((entry) => path.join(srcDir, entry.name))
    } catch {
        return []
    }
}

/**
 * Under those prefixes, the modules made to sit in a real build: `start-tour`, the slot an app's own page starts a tour
 * from, which answers `false` and pulls in no part of the engine outside a simulated host, `running-tour`, which reads
 * the running tour (null there) on the same terms, and the contracts, which hold only types.
 */
const REAL_BUILD_SLOTS: ReadonlySet<string> = new Set([
    '@sssb/kit/demo-static/tour/start-tour',
    '@sssb/kit/demo-static/tour/running-tour',
    '@sssb/kit/demo-static/contracts',
    '@sssb/kit/demo-static/tour/contracts',
])

const simulatedOnly = (specifier: string) =>
    !REAL_BUILD_SLOTS.has(specifier) && SIMULATED_ONLY.some((prefix) => specifier.startsWith(prefix))

/**
 * What the check finds: how many entry files it walked, and each file a real build loads that loads a simulated-only
 * module, as `<file> loads <specifier> (from <entry file>)`.
 */
export function simulatedOnlyLeaks(appDir: string): { walked: number; leaks: string[]; unreadable: string[] } {
    const srcDir = path.join(appDir, 'src')
    const appRoot = path.join(srcDir, 'app')
    const unreadable = new Map<string, string>()
    if (!isDirectory(appRoot)) return { walked: 0, leaks: [], unreadable: [] }
    const loaded = [...routingFiles(appRoot, unreadable), ...topLevelFiles(srcDir)]
    const roots = [...loaded, ...seamRoots(srcDir, unreadable)]
    const resolve = resolverFor(srcDir)
    const rel = (file: string) => relativeTo(appDir, file)
    // Each file once, with the entry file it was first reached from.
    const from = new Map(roots.map((root) => [root, root]))
    const queue = [...roots]
    const leaks: string[] = []
    while (queue.length > 0) {
        const file = queue.shift() as string
        let specifiers: string[] = []
        try {
            specifiers = loadedSpecifiers(file, { dynamic: false })
        } catch (error) {
            unreadable.set(file, (error as Error).message)
        }
        for (const specifier of specifiers) {
            if (simulatedOnly(specifier)) {
                const root = from.get(file) as string
                leaks.push(`${rel(file)} loads ${specifier}${root === file ? '' : ` (from ${rel(root)})`}`)
            }
            const local = resolve(specifier, file)
            if (local === undefined || from.has(local)) continue
            from.set(local, from.get(file) as string)
            queue.push(local)
        }
    }
    return { walked: loaded.length, leaks, unreadable: [...unreadable].map(([file, why]) => `${rel(file)}: ${why}`) }
}

export const simulatedOnlyCheck: CheckImpl = {
    tests: {
        "the app's src/app is really walked": ({ appDir }) => {
            const { walked, unreadable } = simulatedOnlyLeaks(appDir)
            expect(walked, `no routing file found under ${path.join(appDir, 'src', 'app')}`).toBeGreaterThan(0)
            expect(unreadable, 'these files or directories could not be read').toEqual([])
        },
        'nothing a real build loads reaches a simulated-only module but through import()': ({ appDir }) => {
            const { leaks } = simulatedOnlyLeaks(appDir)
            expect(
                leaks,
                `these load ${SIMULATED_ONLY.map((prefix) => `${prefix}*`).join(', ')} statically from code a real ` +
                    "build loads. Load them with import() behind isSimulated, as the locale layout loads SSSB's " +
                    'SimulatorHost, from a module of their own',
            ).toEqual([])
        },
    },
}
