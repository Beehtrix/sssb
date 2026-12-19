// @vitest-environment node
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

/**
 * A real build holds none of the demo fill. Its control and its sources (./control.tsx, ./server-sources.ts) may be
 * reached by a value import only from the simulated hosts: SSSB's `SimulatorHost`, which an app's layout loads with
 * `import()` behind `isSimulated` (the Simulator's own rule), and the static demo (`demo-static/`), a simulated build.
 * This reads the kit's import graph: every value import, re-export, `import()` and `require()` of a shipped module (a
 * chunk split off is still in the build), never a type-only import, which the compiler drops. The published slot (../demo-fill.tsx), which SSSB's secret fields
 * and an app's render in every build, must not reach them, and nothing an `exports` entry names may either, but those
 * two hosts. An app cannot reach them by another path: they have no `exports` entry, and `sssb/no-path-into-kit` bars
 * a path into the package.
 */
const SRC = path.resolve(__dirname, '../..')
const IMPLEMENTATION = [
    'components/demo-fill/control.tsx',
    'components/demo-fill/server-sources.ts',
    'components/demo-fill/app-kinds.ts',
]
const SIMULATED_HOSTS = (file: string) =>
    file === 'components/simulator/simulator-host.tsx' || file.startsWith('demo-static/')

function sourceFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) return sourceFiles(full)
        if (
            !/\.(tsx?|[cm]?js)$/.test(entry.name) ||
            /\.(test|stories)\.[a-z]+$/.test(entry.name) ||
            entry.name.endsWith('.d.ts')
        )
            return []
        return [path.relative(SRC, full).split(path.sep).join('/')]
    })
}

const FILES = new Set(sourceFiles(SRC))

const EXPORTS = (
    JSON.parse(readFileSync(path.join(SRC, '../package.json'), 'utf8')) as { exports: Record<string, string> }
).exports

/**
 * The kit module a specifier names: a relative path, or the kit's own published name (`@sssb/kit/<subpath>`, through the
 * `exports` map); null for any other package. A relative path that names no module of the kit throws, unless it names a
 * file that is no module (a stylesheet, a catalog): a path the graph cannot follow is never read as no edge.
 */
function resolveSpecifier(from: string, specifier: string): string | null {
    if (specifier.startsWith('@sssb/kit/')) {
        const target = EXPORTS[`./${specifier.slice('@sssb/kit/'.length)}`]
        return target?.startsWith('./src/') ? target.slice('./src/'.length) : null
    }
    if (!specifier.startsWith('.')) return null
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier))
    const stem = base.replace(/\.(js|jsx|mjs)$/, '')
    for (const candidate of [base, stem, `${stem}.ts`, `${stem}.tsx`, `${stem}/index.ts`, `${stem}/index.tsx`]) {
        if (FILES.has(candidate)) return candidate
    }
    if (/\.(json|css|svg|png|md)$/.test(base) && existsSync(path.join(SRC, base))) return null
    throw new Error(`${from}: cannot follow '${specifier}' to a module of the kit`)
}

/** Whether an import declaration loads anything at run time: not `import type`, nor one whose every name is a type. */
function loadsValues(node: ts.ImportDeclaration): boolean {
    const clause = node.importClause
    if (!clause) return true // `import './x'`, for its effects
    if (clause.isTypeOnly) return false
    if (clause.name) return true
    const bindings = clause.namedBindings
    if (!bindings || ts.isNamespaceImport(bindings)) return true
    return bindings.elements.length === 0 || bindings.elements.some((element) => !element.isTypeOnly)
}

/**
 * The kit modules `file` can load: every value import and re-export, and every `import()` and `require()` too, since a
 * chunk a real build splits off is still in the build. Only a type-only import, which the compiler drops, is no edge.
 */
function loadedModules(file: string, text: string = readFileSync(path.join(SRC, file), 'utf8')): string[] {
    const source = ts.createSourceFile(
        file,
        text,
        ts.ScriptTarget.Latest,
        true,
        /\.[cm]?js$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TSX,
    )
    const found: string[] = []
    const add = (specifier: ts.Node | undefined) => {
        if (!specifier || !ts.isStringLiteralLike(specifier)) return
        const resolved = resolveSpecifier(file, specifier.text)
        if (resolved) found.push(resolved)
    }
    const visit = (node: ts.Node): void => {
        if (ts.isImportDeclaration(node) && loadsValues(node)) add(node.moduleSpecifier)
        if (ts.isExportDeclaration(node) && !node.isTypeOnly) add(node.moduleSpecifier)
        if (
            ts.isImportEqualsDeclaration(node) &&
            !node.isTypeOnly &&
            ts.isExternalModuleReference(node.moduleReference)
        )
            add(node.moduleReference.expression)
        if (ts.isCallExpression(node)) {
            const callee = node.expression
            if (callee.kind === ts.SyntaxKind.ImportKeyword) add(node.arguments[0])
            if (ts.isIdentifier(callee) && callee.text === 'require') add(node.arguments[0])
        }
        ts.forEachChild(node, visit)
    }
    visit(source)
    return found
}

/** Every shipped module that reaches one of `targets` by static imports, the targets included. */
function importersOf(targets: readonly string[], graph: Map<string, string[]>): Set<string> {
    const reached = new Set(targets)
    let grew = true
    while (grew) {
        grew = false
        for (const [file, imports] of graph) {
            if (!reached.has(file) && imports.some((imported) => reached.has(imported))) {
                reached.add(file)
                grew = true
            }
        }
    }
    return reached
}

const GRAPH = new Map([...FILES].map((file) => [file, loadedModules(file)]))
const EXPORTED = Object.values(EXPORTS)
    .filter((target) => target.startsWith('./src/'))
    .map((target) => target.slice('./src/'.length))

describe('the demo fill in a real build', () => {
    it('is loaded only by the simulated hosts', () => {
        const importers = [...importersOf(IMPLEMENTATION, GRAPH)].filter((file) => !IMPLEMENTATION.includes(file))
        expect(importers.length).toBeGreaterThan(0)
        expect(importers.filter((file) => !SIMULATED_HOSTS(file))).toEqual([])
    })

    it('is not reached from the published slot, nor from any published module but those hosts', () => {
        const importers = importersOf(IMPLEMENTATION, GRAPH)
        expect(importers.has('components/demo-fill.tsx')).toBe(false)
        expect(EXPORTED).toContain('components/demo-fill.tsx')
        // `app-kinds` is published on purpose, for an app's simulated-only modules: the conformance suite's
        // `simulated-only` check holds an app's real build to never loading it. So it may never load the control or
        // the server's sources itself, or an app that loads it would carry them.
        expect(
            EXPORTED.filter(
                (file) => importers.has(file) && !SIMULATED_HOSTS(file) && file !== 'components/demo-fill/app-kinds.ts',
            ),
        ).toEqual([])
        const loadersOfControl = importersOf(
            ['components/demo-fill/control.tsx', 'components/demo-fill/server-sources.ts'],
            GRAPH,
        )
        expect(loadersOfControl.has('components/demo-fill/app-kinds.ts')).toBe(false)
    })

    it('reads a value import, a re-export, an import() and a require() as edges, and a type-only import as none', () => {
        const from = 'components/auth/second-factor-step.tsx'
        const control = ['components/demo-fill/control.tsx']
        for (const text of [
            "import { DemoFillProvider } from '../demo-fill/control'",
            "export { DemoFillProvider } from '../demo-fill/control'",
            "export * from '../demo-fill/control.js'",
            "import '../demo-fill/control'",
            "const loaded = lazy(() => import('../demo-fill/control'))",
            "const loaded = require('../demo-fill/control')",
        ])
            expect(loadedModules(from, text)).toEqual(control)
        expect(
            loadedModules(
                from,
                [
                    "import type { DemoFillSources } from '../demo-fill/control'",
                    "import { type DemoFillSource } from '../demo-fill/control'",
                    "export type { DemoFillSources } from '../demo-fill/control'",
                ].join('\n'),
            ),
        ).toEqual([])
    })

    it("follows the kit's own published names, and refuses a path it cannot follow", () => {
        const from = 'components/auth/second-factor-step.tsx'
        expect(loadedModules(from, "import { DemoFill } from '@sssb/kit/components/demo-fill'")).toEqual([
            'components/demo-fill.tsx',
        ])
        expect(() => loadedModules(from, "import { x } from '../demo-fill/nowhere'")).toThrow(/cannot follow/)
    })
})
