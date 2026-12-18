import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { expect } from 'vitest'
import type { CheckContext, CheckImpl } from './types'

/**
 * `org-id-sources` (safeinsights/sssb#949): the org and tenant ids an app authorizes with come from the kit's lookups.
 *
 * `authorize(user, orgId, …)` accepts an org id only when a kit lookup (`tenantIdForSlug`, `orgIdForSlug`,
 * `orgIdentityForSlug`, `orgIdentityForId`) read its row in the same process (../../db/session-org.ts). An id read any
 * other way passes while another request has read the same rows, so it works in development and in tests and answers
 * 403 on a fresh server instance. This check reads each script module of the app's `src` and `config` with the
 * TypeScript parser and names what would let such an id through:
 *
 * - **a query of its own on `organizations` or `tenants`**: a Kysely call that takes the table (`selectFrom`, a join,
 *   `insertInto`, `updateTable`, `deleteFrom`, `mergeInto`; with an alias or the `public.` schema too), `sql.table` or
 *   `sql.id` naming it, and any string or template (a `sql` template, a driver's query text) whose SQL reads or
 *   writes it;
 * - **a cache that outlives the request** (`unstable_cache`, a `'use cache'` directive), in any module: what it wraps
 *   may resolve an id through another module, which a scan of one module cannot see;
 * - **module state beside a kit lookup**: a top-level `let` or `var`, a `Map`, `Set`, `WeakMap`, `WeakSet` or a
 *   constructor named like a cache, or an empty object or array, in a module that imports a kit lookup or queries those
 *   tables itself: a memo there can hand a later request an id no lookup of that request read.
 *
 * Left out: tests, specs, stories and declaration files; `src/app-config/db/` (migrations, RLS proofs, seed rows, which
 * the migrator, the proofs and the seeder run, never a request); and `src/demo-static/` (it runs in the browser).
 *
 * A module the app knows to be safe (a join that reads only another org's name, a cache of something else) is named,
 * with its reason, in the suite's `orgIdSources` option: `{ 'src/domain/db/reports.ts': 'joins organizations for the
 * name only; the org id comes from orgIdForSlug' }`. An entry whose reason is empty, or that names a module the scan
 * does not flag, fails, so the list cannot outlive what it excuses.
 *
 * A scan reads one module at a time: an id read in one module and memoised by a caller in another is the runtime
 * half's, `forgetSessionOrgFacts` (`@sssb/kit/testing/session-org`), in a route test.
 */

/** One thing the scan names: where, and what. */
export interface OrgIdSourceFinding {
    /** The module, relative to the app, with `/` separators. */
    file: string
    line: number
    kind: 'own-query' | 'cross-request-cache' | 'module-state'
    detail: string
}

/** The kit's modules whose lookups note the rows `authorize` checks an org id against. */
const LOOKUP_MODULES = new Set(['@sssb/kit/db/org-lookup', '@sssb/kit/db/tenant-lookup'])

/** The tables whose ids the kit binds to a session. */
const BOUND_TABLES = new Set(['organizations', 'tenants'])

/** Kysely's methods whose first argument names a table (or several, as an array). */
const TABLE_METHODS = new Set([
    'selectFrom',
    'insertInto',
    'replaceInto',
    'updateTable',
    'deleteFrom',
    'mergeInto',
    'innerJoin',
    'leftJoin',
    'rightJoin',
    'fullJoin',
    'crossJoin',
    'innerJoinLateral',
    'leftJoinLateral',
    'crossJoinLateral',
])

/**
 * SQL that reads or writes one of the bound tables: a keyword that takes a table, then the table, quoted or not, with or
 * without the `public` schema. Each part is separated by a literal character or a keyword, so no two quantifiers can
 * share a run of input.
 */
const BOUND_TABLE_SQL = /\b(?:from|join|update|into)\s+(?:"?public"?\.)?"?(organizations|tenants)\b/i

/** A constructor whose instance is mutable module state: the collections, and anything named like a cache. */
const STATEFUL_CONSTRUCTOR = /^(?:Map|Set|WeakMap|WeakSet)$|cache|memo|lru/i

/** The directories, relative to the app, whose modules never run on a request. */
const SKIPPED_DIRS = ['src/app-config/db', 'src/demo-static']

/** The script modules under `dir` that ship: not a test, a spec, a story or a declaration file. */
function shippedModules(appDir: string, dir: string): string[] {
    if (!existsSync(dir)) return []
    const found: string[] = []
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
            const relative = path.relative(appDir, full).split(path.sep).join('/')
            if (entry.name !== 'node_modules' && !SKIPPED_DIRS.includes(relative)) {
                found.push(...shippedModules(appDir, full))
            }
        } else if (
            /\.[cm]?[jt]sx?$/.test(entry.name) &&
            !/\.(test|spec|stories)\.[cm]?[jt]sx?$/.test(entry.name) &&
            !/\.d\.[cm]?ts$/.test(entry.name)
        ) {
            found.push(full)
        }
    }
    return found
}

/** The modules the check reads, absolute. */
export function scannedModules(appDir: string): string[] {
    return [...shippedModules(appDir, path.join(appDir, 'src')), ...shippedModules(appDir, path.join(appDir, 'config'))]
}

function scriptKind(file: string): ts.ScriptKind {
    if (file.endsWith('.tsx')) return ts.ScriptKind.TSX
    if (file.endsWith('.jsx')) return ts.ScriptKind.JSX
    return /\.[cm]?js$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS
}

/** A string argument's text: a string literal or a template with no substitutions. */
function literalText(node: ts.Node | undefined): string | null {
    if (node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))) return node.text
    return null
}

/** The table a Kysely table argument names, without its alias or `public.` schema, lower-cased. */
function tableOf(reference: string): string {
    const [name = ''] = reference.trim().split(/\s+as\s+/i)
    return name
        .replace(/^"?public"?\./i, '')
        .replace(/"/g, '')
        .toLowerCase()
}

/** A template's text, its substitutions dropped. */
function templateText(node: ts.TemplateLiteral): string {
    if (ts.isNoSubstitutionTemplateLiteral(node)) return node.text
    return [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(' ')
}

/** Whether the module imports (or re-exports, or loads with `import()`) one of the kit's lookups. */
function importsLookup(source: ts.SourceFile): boolean {
    let found = false
    const visit = (node: ts.Node): void => {
        if (found) return
        const specifier =
            (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier
                ? literalText(node.moduleSpecifier)
                : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
                  ? literalText(node.arguments[0])
                  : null
        if (specifier !== null && LOOKUP_MODULES.has(specifier)) found = true
        else ts.forEachChild(node, visit)
    }
    visit(source)
    return found
}

/** What one module holds that the check names, by its line. */
export function moduleFindings(file: string, text: string): Omit<OrgIdSourceFinding, 'file'>[] {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file))
    const lineOf = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
    const queries: Omit<OrgIdSourceFinding, 'file'>[] = []
    const caches: Omit<OrgIdSourceFinding, 'file'>[] = []

    const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
            const method = node.expression.name.text
            const first = node.arguments[0]
            if (TABLE_METHODS.has(method) && first) {
                const references =
                    first && ts.isArrayLiteralExpression(first) ? first.elements.map(literalText) : [literalText(first)]
                for (const reference of references) {
                    const table = reference === null ? null : tableOf(reference)
                    if (table !== null && BOUND_TABLES.has(table)) {
                        queries.push({
                            line: lineOf(node.expression.name),
                            kind: 'own-query',
                            detail: `${method}('${reference}')`,
                        })
                    }
                }
            }
            const receiver = node.expression.expression
            if ((method === 'table' || method === 'id') && ts.isIdentifier(receiver) && receiver.text === 'sql') {
                const table = literalText(first)
                if (table !== null && BOUND_TABLES.has(tableOf(table))) {
                    queries.push({
                        line: lineOf(node.expression.name),
                        kind: 'own-query',
                        detail: `sql.${method}('${table}')`,
                    })
                }
            }
        }
        // Any SQL text, wherever it is: a `sql` template, `sql.raw(…)`, a driver's `query('SELECT … FROM tenants …')`.
        // An import's or export's module specifier is a path, not SQL.
        const inSpecifier =
            node.parent !== undefined &&
            (ts.isImportDeclaration(node.parent) ||
                ts.isExportDeclaration(node.parent) ||
                ts.isExternalModuleReference(node.parent))
        const sqlText =
            ts.isStringLiteral(node) && !inSpecifier
                ? node.text
                : ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)
                  ? templateText(node)
                  : null
        const table = sqlText === null ? null : BOUND_TABLE_SQL.exec(sqlText)?.[1]
        if (table) {
            queries.push({ line: lineOf(node), kind: 'own-query', detail: `SQL that names ${table.toLowerCase()}` })
        }
        if (ts.isIdentifier(node) && node.text === 'unstable_cache') {
            caches.push({ line: lineOf(node), kind: 'cross-request-cache', detail: 'unstable_cache' })
        }
        if (
            ts.isExpressionStatement(node) &&
            ts.isStringLiteral(node.expression) &&
            /^use cache\b/.test(node.expression.text)
        ) {
            caches.push({ line: lineOf(node), kind: 'cross-request-cache', detail: `'${node.expression.text}'` })
        }
        // A template's spans are visited for their substitutions alone: its text was read above, as one.
        if (ts.isTemplateExpression(node)) {
            for (const span of node.templateSpans) visit(span.expression)
            return
        }
        ts.forEachChild(node, visit)
    }
    visit(source)

    // `unstable_cache` imported and then called names it twice: once per line is enough.
    const seen = new Set<string>()
    const unique = (finding: Omit<OrgIdSourceFinding, 'file'>) => {
        const key = `${finding.line}\u0000${finding.kind}\u0000${finding.detail}`
        if (seen.has(key)) return false
        seen.add(key)
        return true
    }

    const state: Omit<OrgIdSourceFinding, 'file'>[] = []
    if (queries.length > 0 || importsLookup(source)) {
        for (const statement of source.statements) {
            if (!ts.isVariableStatement(statement)) continue
            const list = statement.declarationList
            const constant = (list.flags & ts.NodeFlags.Const) !== 0
            for (const declaration of list.declarations) {
                const name = declaration.name.getText(source)
                const init = declaration.initializer
                if (!constant) {
                    state.push({
                        line: lineOf(declaration),
                        kind: 'module-state',
                        detail: `top-level ${(list.flags & ts.NodeFlags.Let) !== 0 ? 'let' : 'var'} ${name}`,
                    })
                    continue
                }
                const bare = init && unwrap(init)
                if (bare && ts.isNewExpression(bare)) {
                    const callee = bare.expression.getText(source)
                    if (STATEFUL_CONSTRUCTOR.test(callee.split('.').pop() ?? '')) {
                        state.push({
                            line: lineOf(declaration),
                            kind: 'module-state',
                            detail: `${name} = new ${callee}`,
                        })
                    }
                } else if (
                    bare &&
                    ((ts.isObjectLiteralExpression(bare) && bare.properties.length === 0) ||
                        (ts.isArrayLiteralExpression(bare) && bare.elements.length === 0))
                ) {
                    state.push({
                        line: lineOf(declaration),
                        kind: 'module-state',
                        detail: `${name} = ${bare.getText(source)}`,
                    })
                }
            }
        }
    }
    return [...queries, ...caches, ...state].filter(unique).sort((a, b) => a.line - b.line)
}

/** An initializer without the type assertions and parentheses around it (`new Map() as Map<…>`, `{} satisfies X`). */
function unwrap(node: ts.Expression): ts.Expression {
    let current = node
    while (
        ts.isAsExpression(current) ||
        ts.isSatisfiesExpression(current) ||
        ts.isParenthesizedExpression(current) ||
        ts.isTypeAssertionExpression(current)
    ) {
        current = current.expression
    }
    return current
}

/** Everything the check names in the app, module by module. */
export function orgIdSourceFindings(appDir: string): OrgIdSourceFinding[] {
    return scannedModules(appDir).flatMap((file) =>
        moduleFindings(file, readFileSync(file, 'utf8')).map((finding) => ({
            file: path.relative(appDir, file).split(path.sep).join('/'),
            ...finding,
        })),
    )
}

const ADVICE: Record<OrgIdSourceFinding['kind'], string> = {
    'own-query':
        "take the session's org and tenant ids from the kit's lookups (orgIdForSlug, tenantIdForSlug, " +
        'orgIdentityForSlug), on each request',
    'cross-request-cache':
        "a cache that outlives the request never runs the kit's lookups on a fresh instance: resolve org and tenant " +
        'ids outside it',
    'module-state':
        'a memo beside a kit lookup can hand a later request an id no lookup of that request read: look the id up on ' +
        'each request',
}

/** The findings no `orgIdSources` entry excuses, one line each. */
export function unexcusedFindings(
    findings: readonly OrgIdSourceFinding[],
    allowed: Readonly<Record<string, string>>,
): string[] {
    return findings
        .filter((finding) => !Object.hasOwn(allowed, finding.file))
        .map((finding) => `${finding.file}:${finding.line}: ${finding.detail}: ${ADVICE[finding.kind]}`)
}

/** What is wrong with the `orgIdSources` entries: an empty reason, a path that is not one module the scan read, or one with nothing to excuse. */
export function allowlistProblems(
    appDir: string,
    findings: readonly OrgIdSourceFinding[],
    allowed: Readonly<Record<string, string>>,
): string[] {
    const problems: string[] = []
    const scanned = new Set(scannedModules(appDir).map((file) => path.relative(appDir, file).split(path.sep).join('/')))
    for (const [file, reason] of Object.entries(allowed)) {
        if (typeof reason !== 'string' || reason.trim() === '') {
            problems.push(`${file}: needs a reason`)
        } else if (!scanned.has(file)) {
            const exists = existsSync(path.join(appDir, file)) && statSync(path.join(appDir, file)).isFile()
            problems.push(
                exists
                    ? `${file}: not a module the check reads (a test, a story, src/app-config/db/ or src/demo-static/)`
                    : `${file}: no such module (a path relative to the app, with / separators)`,
            )
        } else if (!findings.some((finding) => finding.file === file)) {
            problems.push(`${file}: the check names nothing in it, so the entry excuses nothing: remove it`)
        }
    }
    return problems
}

const allowedOf = (context: CheckContext): Readonly<Record<string, string>> => context.orgIdSources ?? {}

export const orgIdSources: CheckImpl = {
    tests: {
        "the app's src is really walked": ({ appDir }) => {
            expect(
                scannedModules(appDir).some((file) => file.startsWith(path.join(appDir, 'src') + path.sep)),
                `no script module under ${path.join(appDir, 'src')}: the check would pass without reading anything`,
            ).toBe(true)
        },
        "no module reads an org or tenant id past the kit's lookups, but those orgIdSources names": (context) => {
            const unexcused = unexcusedFindings(orgIdSourceFindings(context.appDir), allowedOf(context))
            expect(
                unexcused,
                'an org or tenant id read this way passes in development and answers 403 on a fresh server ' +
                    "instance; a module you know hands authorize no such id goes in the suite's orgIdSources " +
                    `option, with the reason:\n${unexcused.join('\n')}`,
            ).toEqual([])
        },
        'every orgIdSources entry names a module the check flags, with a reason': (context) => {
            const problems = allowlistProblems(context.appDir, orgIdSourceFindings(context.appDir), allowedOf(context))
            expect(problems, `orgIdSources:\n${problems.join('\n')}`).toEqual([])
        },
    },
}
