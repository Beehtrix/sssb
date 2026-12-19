// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

/**
 * A real build holds none of the demo fill. Its control and its sources (./control.tsx, ./server-sources.ts) may be
 * reached by a value import only from the simulated hosts: SSSB's `SimulatorHost`, which an app's layout loads with
 * `import()` behind `isSimulated` (the Simulator's own rule), and the static demo (`demo-static/`), a simulated build.
 * This reads the kit's static import graph: every value import and re-export of a shipped module, never an `import()`
 * nor a type-only import, which the compiler drops. The published slot (./demo-fill.tsx), which SSSB's secret fields
 * and an app's render in every build, must not reach them, and nothing an `exports` entry names may either, but those
 * two hosts. An app cannot reach them by another path: they have no `exports` entry, and `sssb/no-path-into-kit` bars
 * a path into the package.
 */
const SRC = path.resolve(__dirname, '../..')
const IMPLEMENTATION = ['components/demo-fill/control.tsx', 'components/demo-fill/server-sources.ts']
const SIMULATED_HOSTS = (file: string) =>
    file === 'components/simulator/simulator-host.tsx' || file.startsWith('demo-static/')

function sourceFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) return sourceFiles(full)
        if (!/\.tsx?$/.test(entry.name) || /\.(test|stories)\.tsx?$/.test(entry.name) || entry.name.endsWith('.d.ts'))
            return []
        return [path.relative(SRC, full).split(path.sep).join('/')]
    })
}

const FILES = new Set(sourceFiles(SRC))

/** The kit module a relative specifier names, or null for a package or an alias (outside the kit's own graph). */
function resolveRelative(from: string, specifier: string): string | null {
    if (!specifier.startsWith('.')) return null
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier))
    for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) {
        if (FILES.has(candidate)) return candidate
    }
    return null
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

/** The kit modules `file` imports or re-exports values from, statically. */
function staticImports(file: string, text: string = readFileSync(path.join(SRC, file), 'utf8')): string[] {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX)
    const found: string[] = []
    for (const statement of source.statements) {
        let specifier: ts.Expression | undefined
        if (ts.isImportDeclaration(statement) && loadsValues(statement)) specifier = statement.moduleSpecifier
        if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) specifier = statement.moduleSpecifier
        if (specifier && ts.isStringLiteral(specifier)) {
            const resolved = resolveRelative(file, specifier.text)
            if (resolved) found.push(resolved)
        }
    }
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

const GRAPH = new Map([...FILES].map((file) => [file, staticImports(file)]))
const EXPORTED = Object.values(
    (JSON.parse(readFileSync(path.join(SRC, '../package.json'), 'utf8')) as { exports: Record<string, string> })
        .exports,
)
    .filter((target) => target.startsWith('./src/'))
    .map((target) => target.slice('./src/'.length))

describe('the demo fill in a real build', () => {
    it('is reached by value imports only from the simulated hosts', () => {
        const importers = [...importersOf(IMPLEMENTATION, GRAPH)].filter((file) => !IMPLEMENTATION.includes(file))
        expect(importers.length).toBeGreaterThan(0)
        expect(importers.filter((file) => !SIMULATED_HOSTS(file))).toEqual([])
    })

    it('is not reached from the published slot, nor from any published module but those hosts', () => {
        const importers = importersOf(IMPLEMENTATION, GRAPH)
        expect(importers.has('components/demo-fill/demo-fill.tsx')).toBe(false)
        expect(EXPORTED).toContain('components/demo-fill/demo-fill.tsx')
        expect(EXPORTED.filter((file) => importers.has(file) && !SIMULATED_HOSTS(file))).toEqual([])
    })

    it('reads a value import as a path into the graph, and an import() or a type-only import as none', () => {
        const from = 'components/auth/second-factor-step.tsx'
        expect(staticImports(from, "import { DemoFillProvider } from '../demo-fill/control'")).toEqual([
            'components/demo-fill/control.tsx',
        ])
        expect(staticImports(from, "export { DemoFillProvider } from '../demo-fill/control'")).toEqual([
            'components/demo-fill/control.tsx',
        ])
        expect(
            staticImports(
                from,
                [
                    "import type { DemoFillSources } from '../demo-fill/control'",
                    "import { type DemoFillSource } from '../demo-fill/control'",
                    "const loaded = () => import('../demo-fill/control')",
                ].join('\n'),
            ),
        ).toEqual([])
    })
})
