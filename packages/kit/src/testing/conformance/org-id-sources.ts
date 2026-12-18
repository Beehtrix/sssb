import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { expect } from 'vitest'
import type { CheckContext, CheckImpl } from './types'

/**
 * `org-id-sources` (safeinsights/sssb#949): the org and tenant ids an app authorizes with come from the kit's lookups.
 *
 * `authorize(user, orgId, …)` accepts an org id only when a kit lookup (`tenantIdForSlug`, `orgIdForSlug`,
 * `orgIdentityForSlug`, `orgIdentityForId`, `orgsForSlugInEveryTenant`) read its row in the same process
 * (../../db/session-org.ts). An id read any other way passes while another request has read the same rows, so it works
 * in development and in tests and answers 403 on a fresh server instance. This check reads each script module of the
 * app's `src` and `config` with the TypeScript parser and names what would let such an id through:
 *
 * - **a query of its own on `organizations` or `tenants`**: a Kysely call that takes the table (`selectFrom`, a join,
 *   `insertInto`, `replaceInto`, `updateTable`, `deleteFrom`, `mergeInto`, and a chained builder's `from` or `using`;
 *   with an alias or the `public.` schema too), `sql.table`, `sql.id`, `sql.ref` or `db.dynamic.table` naming it, and
 *   any string or template (a `sql` template, a driver's query text) that holds a SQL verb and names either table
 *   right after `FROM`, `JOIN`, `UPDATE` or `INTO` (a comma join's second table, or `USING` in SQL text, is not read);
 * - **a cache that outlives the request** (`unstable_cache`, a `'use cache'` directive), in any module: what it wraps
 *   may resolve an id through another module, which a scan of one module cannot see;
 * - **module state beside a kit lookup**: a top-level `let` or `var`; a `Map`, `Set`, `WeakMap`, `WeakSet`, anything
 *   constructed with a name like a cache, an empty object or array, an object holding one of those, `Object.create`,
 *   or a memoiser's result (`memoize(…)`), as a top-level `const` or a static field of a top-level class declaration;
 *   and an assignment to a property of `globalThis` (or `global`). That counts in a module that loads a kit lookup,
 *   queries those tables itself, or loads such a module through the app's own modules (a relative path, the `@/` alias
 *   or the seam's `@sssb/app-config/`): a memo there can hand a later request an id no lookup of that request read. A
 *   type-only import loads nothing, and does not count.
 *
 * Left out: tests, specs, stories and declaration files; `src/app-config/db/` (migrations, RLS proofs, seed rows, which
 * the migrator, the proofs and the seeder run, never a request); and `src/demo-static/` (it runs in the browser).
 *
 * A module the app knows to be safe (a join that reads only another org's name, a cache of something else) is named
 * in the suite's `orgIdSources` option, by the kind of finding it excuses, with its reason: `{ 'src/domain/db/reports.ts':
 * { 'own-query': 'joins organizations for the name only; the org id comes from orgIdForSlug' } }`. Another kind of
 * finding in that module still fails, and an entry whose reason is empty, or for a kind the scan finds none of there,
 * fails, so the list cannot outlive what it excuses.
 *
 * A scan cannot follow a value: an id that reaches `authorize` from another table's row, a memo shape it does not know,
 * a module it does not read (a workspace package, a path alias other than `@/` and `@sssb/app-config/`). A route
 * test's `forgetSessionOrgFacts` (`@sssb/kit/testing/session-org`) finds what a request can reach.
 */

/** What the scan names a module for. */
export type OrgIdSourceKind = 'own-query' | 'cross-request-cache' | 'module-state'

const KINDS: readonly OrgIdSourceKind[] = ['own-query', 'cross-request-cache', 'module-state']

/**
 * The modules the check passes (`ConformanceOptions.orgIdSources`): by path relative to the app, then by kind of
 * finding, each with its reason. A kind the entry does not name still fails in that module, so a memo added beside an
 * excused join is caught.
 */
export type OrgIdSources = Readonly<Record<string, Readonly<Partial<Record<OrgIdSourceKind, string>>>>>

/** One thing the scan names: where, and what. */
export interface OrgIdSourceFinding {
    /** The module, relative to the app, with `/` separators. */
    file: string
    line: number
    kind: OrgIdSourceKind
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
    // An update's or a delete's second table: `updateTable('items').from('organizations')`, `.using('tenants')`.
    'from',
    'using',
])

/**
 * SQL that reads or writes one of the bound tables: a keyword that takes a table, then the table, quoted or not, with or
 * without the `public` schema. Each part is separated by a literal character or a keyword, so no two quantifiers can
 * share a run of input.
 */
const BOUND_TABLE_SQL = /\b(?:from|join|update|into)\s+(?:only\s+)?(?:"?public"?\.)?"?(organizations|tenants)\b/i

/** A name's words, by its camel case and underscores, lower-cased: `LRUCache` is `lru cache`, `pMemoize` `p memoize`. */
function words(name: string): string[] {
    return name
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .toLowerCase()
        .split(/[\s_$]+/)
}

/** A constructor whose instance is mutable module state: the collections, and a class named as a cache (`LRUCache`). */
const statefulConstructor = (name: string): boolean =>
    ['Map', 'Set', 'WeakMap', 'WeakSet'].includes(name) ||
    words(name).some((word) => word === 'cache' || word === 'lru')

/**
 * A function whose result keeps what it is given across calls: a memoiser (lodash's `memoize`, `p-memoize`, `moize`).
 * Not React's `memo` (a component) or `cache` (a value for one request).
 */
const memoisingCall = (name: string): boolean =>
    words(name).some((word) => word === 'memoize' || word === 'memoise' || word === 'moize')

/**
 * Text that is SQL rather than prose: a statement's verb or a join, besides a table after `FROM`, `JOIN`, `UPDATE` or
 * `INTO` ({@link BOUND_TABLE_SQL}). An error message that says "from organizations" has neither.
 */
const SQL_VERB = /\b(?:select|update|delete|insert|merge|with|join|returning)\b/i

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
function scannedModules(appDir: string): string[] {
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

/** Whether an import or export declaration loads nothing at run time (`import type`, every name `type`). */
function typeOnly(node: ts.ImportDeclaration | ts.ExportDeclaration): boolean {
    if (ts.isExportDeclaration(node)) {
        if (node.isTypeOnly) return true
        const clause = node.exportClause
        return (
            clause !== undefined &&
            ts.isNamedExports(clause) &&
            clause.elements.length > 0 &&
            clause.elements.every((e) => e.isTypeOnly)
        )
    }
    const clause = node.importClause
    if (!clause) return false
    if (clause.isTypeOnly) return true
    const named = clause.namedBindings
    return (
        clause.name === undefined &&
        named !== undefined &&
        ts.isNamedImports(named) &&
        named.elements.length > 0 &&
        named.elements.every((e) => e.isTypeOnly)
    )
}

/**
 * The specifiers a module loads at run time: its imports and re-exports that are not type-only, and its `import()`s and
 * `require`s of a literal specifier.
 */
function runtimeSpecifiers(source: ts.SourceFile): string[] {
    const found: string[] = []
    const visit = (node: ts.Node): void => {
        if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
            const specifier = literalText(node.moduleSpecifier)
            if (specifier !== null && !typeOnly(node)) found.push(specifier)
            return
        }
        // `import()`, `require(…)` and `import x = require(…)`.
        if (
            ts.isCallExpression(node) &&
            (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
                (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
        ) {
            const specifier = literalText(node.arguments[0])
            if (specifier !== null) found.push(specifier)
        }
        if (ts.isExternalModuleReference(node)) {
            const specifier = literalText(node.expression)
            if (specifier !== null) found.push(specifier)
        }
        ts.forEachChild(node, visit)
    }
    visit(source)
    return found
}

type ModuleFinding = Omit<OrgIdSourceFinding, 'file'>

/** One module's reading: what it holds that the check names, and what it loads. */
interface ModuleScan {
    /** Its own queries and its caches that outlive a request: named wherever they are. */
    findings: ModuleFinding[]
    /** Its module state: named only when the module is beside a kit lookup. */
    state: ModuleFinding[]
    /** Whether it loads one of the kit's lookups itself. */
    importsLookup: boolean
    /** The specifiers it loads at run time. */
    specifiers: string[]
}

/** Whether an expression, its type assertions dropped, is mutable state: a collection, a cache, an empty object or array, a memoiser's result. */
function statefulValue(node: ts.Expression, source: ts.SourceFile): string | null {
    const bare = unwrap(node)
    if (ts.isNewExpression(bare)) {
        const callee = bare.expression.getText(source)
        return statefulConstructor(callee.split('.').pop() ?? '') ? `new ${callee}` : null
    }
    if (ts.isObjectLiteralExpression(bare)) {
        if (bare.properties.length === 0) return '{}'
        // A holder: `{ ids: new Map() }`.
        for (const property of bare.properties) {
            if (ts.isPropertyAssignment(property) && statefulValue(property.initializer, source) !== null) {
                return `{ ${property.name.getText(source)}: ${statefulValue(property.initializer, source)} }`
            }
        }
        return null
    }
    if (ts.isArrayLiteralExpression(bare)) return bare.elements.length === 0 ? '[]' : null
    if (ts.isCallExpression(bare)) {
        const callee = bare.expression.getText(source)
        if (callee === 'Object.create') return 'Object.create(…)'
        const name = callee.split('.').pop() ?? ''
        return memoisingCall(name) ? `${callee}(…)` : null
    }
    return null
}

/** Whether an expression names the global object's property: `globalThis.x`, `global.x`, `(globalThis as any).x`. */
function onGlobal(node: ts.Expression): boolean {
    const bare = unwrap(node)
    if (!ts.isPropertyAccessExpression(bare) && !ts.isElementAccessExpression(bare)) return false
    const target = unwrap(bare.expression)
    return ts.isIdentifier(target) && (target.text === 'globalThis' || target.text === 'global')
}

/** Reads one module. */
function scanModule(file: string, text: string): ModuleScan {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file))
    const lineOf = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
    const findings: ModuleFinding[] = []
    const state: ModuleFinding[] = []

    const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
            const method = node.expression.name.text
            const first = node.arguments[0]
            // `from` and `using` are a builder's second table only on a chain (`updateTable('items').from(…)`), never
            // `Buffer.from('tenants')`.
            const chained = ts.isCallExpression(node.expression.expression)
            if (TABLE_METHODS.has(method) && first && ((method !== 'from' && method !== 'using') || chained)) {
                const references = ts.isArrayLiteralExpression(first)
                    ? first.elements.map(literalText)
                    : [literalText(first)]
                for (const reference of references) {
                    const table = reference === null ? null : tableOf(reference)
                    if (table !== null && BOUND_TABLES.has(table)) {
                        findings.push({
                            line: lineOf(node.expression.name),
                            kind: 'own-query',
                            detail: `${method}('${reference}')`,
                        })
                    }
                }
            }
            // `sql.table('tenants')`, `sql.id(…)`, `sql.ref('organizations.id')`, and Kysely's `db.dynamic.table(…)`.
            const receiver = node.expression.expression
            const onSql = ts.isIdentifier(receiver) && receiver.text === 'sql'
            const onDynamic = ts.isPropertyAccessExpression(receiver) && receiver.name.text === 'dynamic'
            if (
                ((method === 'table' || method === 'id' || method === 'ref') && onSql) ||
                (method === 'table' && onDynamic)
            ) {
                // `sql.id('public', 'organizations')` names its parts as arguments of their own.
                const parts = node.arguments.map(literalText).filter((part): part is string => part !== null)
                const reference = parts.join('.')
                const segments = reference.toLowerCase().replace(/"/g, '').split('.')
                if (segments.some((segment) => BOUND_TABLES.has(segment.split(/\s+/)[0] ?? ''))) {
                    findings.push({
                        line: lineOf(node.expression.name),
                        kind: 'own-query',
                        detail: `${receiver.getText(source)}.${method}('${reference}')`,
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
        const table = sqlText === null || !SQL_VERB.test(sqlText) ? null : BOUND_TABLE_SQL.exec(sqlText)?.[1]
        if (table) {
            findings.push({ line: lineOf(node), kind: 'own-query', detail: `SQL that names ${table.toLowerCase()}` })
        }
        if (ts.isIdentifier(node) && node.text === 'unstable_cache') {
            findings.push({ line: lineOf(node), kind: 'cross-request-cache', detail: 'unstable_cache' })
        }
        if (
            ts.isExpressionStatement(node) &&
            ts.isStringLiteral(node.expression) &&
            /^use cache\b/.test(node.expression.text)
        ) {
            findings.push({ line: lineOf(node), kind: 'cross-request-cache', detail: `'${node.expression.text}'` })
        }
        // State on the global object, wherever it is written: `globalThis.orgIds ??= new Map()`.
        if (
            ts.isBinaryExpression(node) &&
            node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
            node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
            onGlobal(node.left)
        ) {
            state.push({ line: lineOf(node), kind: 'module-state', detail: node.left.getText(source) })
        }
        // A template's spans are visited for their substitutions alone: its text was read above, as one.
        if (ts.isTemplateExpression(node)) {
            for (const span of node.templateSpans) visit(span.expression)
            return
        }
        ts.forEachChild(node, visit)
    }
    visit(source)

    for (const statement of source.statements) {
        if (ts.isVariableStatement(statement)) {
            const list = statement.declarationList
            const constant = (list.flags & ts.NodeFlags.Const) !== 0
            for (const declaration of list.declarations) {
                const name = declaration.name.getText(source)
                if (!constant) {
                    state.push({
                        line: lineOf(declaration),
                        kind: 'module-state',
                        detail: `top-level ${(list.flags & ts.NodeFlags.Let) !== 0 ? 'let' : 'var'} ${name}`,
                    })
                    continue
                }
                const value = declaration.initializer && statefulValue(declaration.initializer, source)
                if (value) state.push({ line: lineOf(declaration), kind: 'module-state', detail: `${name} = ${value}` })
            }
        } else if (ts.isClassDeclaration(statement)) {
            for (const member of statement.members) {
                const isStatic = ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static
                if (!isStatic || !ts.isPropertyDeclaration(member) || !member.initializer) continue
                const value = statefulValue(member.initializer, source)
                if (value) {
                    const owner = statement.name?.text ?? 'class'
                    state.push({
                        line: lineOf(member),
                        kind: 'module-state',
                        detail: `static ${owner}.${member.name.getText(source)} = ${value}`,
                    })
                }
            }
        }
    }

    const specifiers = runtimeSpecifiers(source)
    return {
        findings,
        state,
        importsLookup: specifiers.some((specifier) => LOOKUP_MODULES.has(specifier)),
        specifiers,
    }
}

/** Drops a repeat of a finding on the same line (`unstable_cache(unstable_cache)` names it once), in line order. */
function distinct(findings: readonly ModuleFinding[]): ModuleFinding[] {
    const seen = new Set<string>()
    return findings
        .filter((finding) => {
            const key = `${finding.line}\u0000${finding.kind}\u0000${finding.detail}`
            if (seen.has(key)) return false
            seen.add(key)
            return true
        })
        .sort((a, b) => a.line - b.line)
}

/**
 * What one module holds that the check names, by its line, read on its own: its state counts when it loads a kit
 * lookup or queries the tables itself. `besideLookup` overrides that, as the scan of a whole app does for a module that
 * reaches a lookup through modules of the app's own.
 */
export function moduleFindings(file: string, text: string, besideLookup?: boolean): ModuleFinding[] {
    const scan = scanModule(file, text)
    const beside = besideLookup ?? (scan.importsLookup || scan.findings.some((f) => f.kind === 'own-query'))
    return distinct([...scan.findings, ...(beside ? scan.state : [])])
}

/**
 * The seam's specifier prefix, an app's modules under `src/app-config/`. Spelled from the package's bare name, which the
 * kit's seam-specifier manifest test reads as a name, not as a module the kit imports.
 */
const SEAM_PREFIX = `${'@sssb/app-config'}/`

const EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']

/**
 * The module of the app a specifier names, when it is one the check reads: a relative path, the app's `@/` alias for
 * `src/`, or the seam's `@sssb/app-config/` for `src/app-config/`, with or without its extension (a `.js` naming the
 * `.ts` source too) or naming a directory's index, a query or a hash dropped. An app that maps `@/` elsewhere is read
 * by its relative and seam imports alone.
 */
function resolveLocal(appDir: string, from: string, specifier: string, modules: ReadonlySet<string>): string | null {
    const bare = specifier.replace(/[?#].*$/, '')
    const base = bare.startsWith('@/')
        ? path.join(appDir, 'src', bare.slice(2))
        : bare.startsWith(SEAM_PREFIX)
          ? path.join(appDir, 'src', 'app-config', bare.slice(SEAM_PREFIX.length))
          : bare.startsWith('.')
            ? path.resolve(path.dirname(from), bare)
            : null
    if (base === null) return null
    const stem = base.replace(/\.[cm]?jsx?$/, '')
    const candidates = [
        base,
        ...EXTENSIONS.map((extension) => stem + extension),
        ...EXTENSIONS.map((extension) => path.join(base, `index${extension}`)),
    ]
    return candidates.find((candidate) => modules.has(candidate)) ?? null
}

/**
 * Everything the check names in the app, module by module. A module is beside a kit lookup when it loads one, queries
 * the tables itself, or loads (through modules of the app's own, by a relative path, `@/` or `@sssb/app-config/`) a module that
 * is: a route that keeps a `Map` of what an app helper built on `orgIdForSlug` returned is named too.
 */
export function orgIdSourceFindings(appDir: string): OrgIdSourceFinding[] {
    const files = scannedModules(appDir)
    const modules = new Set(files)
    const scans = new Map(files.map((file) => [file, scanModule(file, readFileSync(file, 'utf8'))] as const))
    const beside = new Set(
        files.filter((file) => {
            const scan = scans.get(file)!
            return scan.importsLookup || scan.findings.some((f) => f.kind === 'own-query')
        }),
    )
    const loads = new Map(
        files.map((file) => [
            file,
            scans
                .get(file)!
                .specifiers.map((specifier) => resolveLocal(appDir, file, specifier, modules))
                .filter((target): target is string => target !== null),
        ]),
    )
    for (let grew = true; grew;) {
        grew = false
        for (const file of files) {
            if (!beside.has(file) && loads.get(file)!.some((target) => beside.has(target))) {
                beside.add(file)
                grew = true
            }
        }
    }
    return files.flatMap((file) => {
        const scan = scans.get(file)!
        return distinct([...scan.findings, ...(beside.has(file) ? scan.state : [])]).map((finding) => ({
            file: path.relative(appDir, file).split(path.sep).join('/'),
            ...finding,
        }))
    })
}

/** An initializer without the type assertions and parentheses around it (`new Map() as Map<…>`, `{} satisfies X`). */
function unwrap(node: ts.Expression): ts.Expression {
    let current = node
    while (
        ts.isAsExpression(current) ||
        ts.isSatisfiesExpression(current) ||
        ts.isParenthesizedExpression(current) ||
        ts.isTypeAssertionExpression(current) ||
        ts.isNonNullExpression(current)
    ) {
        current = current.expression
    }
    return current
}

const ADVICE: Record<OrgIdSourceKind, string> = {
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

/** The findings no `orgIdSources` entry excuses (by module and kind), one line each. */
export function unexcusedFindings(findings: readonly OrgIdSourceFinding[], allowed: OrgIdSources): string[] {
    return findings
        .filter(
            (finding) =>
                !(Object.hasOwn(allowed, finding.file) && Object.hasOwn(allowed[finding.file] ?? {}, finding.kind)),
        )
        .map((finding) => `${finding.file}:${finding.line}: ${finding.detail}: ${ADVICE[finding.kind]}`)
}

/**
 * What is wrong with the `orgIdSources` entries: one that is not an object of kinds, an unknown kind, an empty reason,
 * a path that is not a module the scan read, or a kind the module holds no finding of.
 */
export function allowlistProblems(
    appDir: string,
    findings: readonly OrgIdSourceFinding[],
    allowed: OrgIdSources,
): string[] {
    const problems: string[] = []
    const scanned = new Set(scannedModules(appDir).map((file) => path.relative(appDir, file).split(path.sep).join('/')))
    for (const [file, entry] of Object.entries(allowed)) {
        if (!scanned.has(file)) {
            const exists = existsSync(path.join(appDir, file)) && statSync(path.join(appDir, file)).isFile()
            problems.push(
                exists && !/^\.|\\/.test(file)
                    ? `${file}: not a module the check reads (only script modules under src and config are read, less tests, specs, stories, declaration files, src/app-config/db/ and src/demo-static/)`
                    : `${file}: no module the check reads at that path (a path relative to the app, with / separators and no leading ./)`,
            )
            continue
        }
        if (typeof entry !== 'object' || entry === null || Array.isArray(entry) || Object.keys(entry).length === 0) {
            problems.push(
                `${file}: an entry names the kinds it excuses, each with its reason: { '<kind>': '<why>' }, kinds ${KINDS.join(', ')}`,
            )
            continue
        }
        for (const [kind, reason] of Object.entries(entry)) {
            if (!(KINDS as readonly string[]).includes(kind)) {
                problems.push(`${file}: ${kind} is not a kind the check names (${KINDS.join(', ')})`)
            } else if (typeof reason !== 'string' || reason.trim() === '') {
                problems.push(`${file}: ${kind} needs a reason`)
            } else if (!findings.some((finding) => finding.file === file && finding.kind === kind)) {
                problems.push(`${file}: the check names no ${kind} in it, so the entry excuses nothing: remove it`)
            }
        }
    }
    return problems
}

const allowedOf = (context: CheckContext): OrgIdSources => context.orgIdSources ?? {}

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
