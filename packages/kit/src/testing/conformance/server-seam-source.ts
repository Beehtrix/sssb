import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

/*
 * Reading the server-only seam's source (`src/app-config/server.ts`) when it cannot load under Vitest, as an app's
 * that imports its registry, and so `server-only`, cannot: what the `audit-seam` and `sms-channel` checks fall back on.
 */

/**
 * Where an app keeps its server-only seam, or the fixture's: every file `@sssb/app-config/server` can resolve to, as a
 * module or a directory's index, in each extension Vite resolves by default, and the CommonJS ones (`.cjs`, `.cts`) a
 * config that lists them resolves too (the alias points at `src/app-config`, or at the fixture's `app-config`).
 */
const SERVER_SEAM_FILES = ['src/app-config', 'app-config'].flatMap((root) =>
    ['server', 'server/index'].flatMap((name) =>
        ['.mjs', '.js', '.cjs', '.mts', '.ts', '.cts', '.jsx', '.tsx'].map(
            (extension) => `${root}/${name}${extension}`,
        ),
    ),
)

/**
 * Whether the server seam's source, parsed with TypeScript, surely exports a value named `exportName`, judged strictly
 * so an export that may be missing does not count: an `export { … }` clause (a re-export included, not `export type`)
 * naming it, an exported function declaration of that name, or an exported `const` of that name with an initialiser.
 * Nothing else counts: an `export * from '…'`, a destructured binding, a `let`, and the CommonJS forms may or may not
 * carry it. The value it names is not read. Every file the module can resolve to is read.
 */
export function serverSeamSurelyExports(appDir: string, exportName: string): boolean {
    return SERVER_SEAM_FILES.filter((relative) => existsSync(path.join(appDir, relative))).some((relative) => {
        const file = path.join(appDir, relative)
        const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
        return source.statements.some((statement) => {
            if (ts.isExportDeclaration(statement)) {
                const clause = statement.exportClause
                return (
                    !statement.isTypeOnly &&
                    clause !== undefined &&
                    ts.isNamedExports(clause) &&
                    clause.elements.some((e) => !e.isTypeOnly && e.name.text === exportName)
                )
            }
            const exported =
                ts.canHaveModifiers(statement) &&
                ts.getModifiers(statement)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
            if (!exported) return false
            if (ts.isFunctionDeclaration(statement)) return statement.name?.text === exportName
            if (!ts.isVariableStatement(statement)) return false
            if ((statement.declarationList.flags & ts.NodeFlags.Const) === 0) return false
            return statement.declarationList.declarations.some(
                (d) => ts.isIdentifier(d.name) && d.name.text === exportName && d.initializer !== undefined,
            )
        })
    })
}

/**
 * Whether the server seam's source, parsed with TypeScript, may export `name`, judged conservatively so an export
 * cannot go unjudged: a top-level `export` declaring it, an `export { … }` clause naming it (a re-export from
 * another module included), an `export * from '…'` (which may carry it; `export * as ns` does not), and a destructured
 * binding in an exported variable statement (its names are not read). A module that exports the CommonJS way may
 * export anything, so any use of it counts too: `export =`, `module.exports` (or `module['exports']`), and the free
 * name `exports` anywhere (`exports.<name> = …`, `Object.assign(exports, …)`). A comment or a string that
 * mentions the name does not count. Every file the module can resolve to is read.
 */
export function serverSeamMayExport(appDir: string, exportName: string): boolean {
    return SERVER_SEAM_FILES.filter((relative) => existsSync(path.join(appDir, relative))).some((relative) => {
        const file = path.join(appDir, relative)
        const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
        if (exportsTheCommonJsWay(source)) return true
        return source.statements.some((statement) => {
            if (ts.isExportDeclaration(statement)) {
                const clause = statement.exportClause
                if (clause === undefined) return true
                return ts.isNamedExports(clause) && clause.elements.some((e) => e.name.text === exportName)
            }
            const exported =
                ts.canHaveModifiers(statement) &&
                ts.getModifiers(statement)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
            if (!exported) return false
            if (ts.isVariableStatement(statement)) {
                return statement.declarationList.declarations.some(
                    (d) => !ts.isIdentifier(d.name) || d.name.text === exportName,
                )
            }
            return (
                (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) &&
                statement.name?.text === exportName
            )
        })
    })
}

/**
 * Whether a module exports the CommonJS way, which no named-export reading can see through: an `export =` assignment,
 * `module.exports` or `module['exports']`, or the name `exports` read or written anywhere but as a property's own name
 * (`config.exports` is another object's property). A local binding that happens to be named `exports` counts too, which
 * errs toward judging the seam.
 */
function exportsTheCommonJsWay(source: ts.SourceFile): boolean {
    const visit = (node: ts.Node): boolean => {
        if (ts.isExportAssignment(node) && node.isExportEquals === true) return true
        if (ts.isIdentifier(node) && node.text === 'exports' && !namesAProperty(node)) return true
        if (
            ts.isElementAccessExpression(node) &&
            ts.isIdentifier(node.expression) &&
            node.expression.text === 'module' &&
            ts.isStringLiteralLike(node.argumentExpression) &&
            node.argumentExpression.text === 'exports'
        ) {
            return true
        }
        return ts.forEachChild(node, visit) ?? false
    }
    return visit(source)
}

/**
 * Whether an identifier is a property's own name rather than a reference: the name after a dot (but `module.exports`,
 * which is the module's), a property's key in an object literal, or a member's name in a class or an interface.
 */
function namesAProperty(node: ts.Identifier): boolean {
    const parent = node.parent
    if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
        return !(ts.isIdentifier(parent.expression) && parent.expression.text === 'module')
    }
    return (
        (ts.isPropertyAssignment(parent) ||
            ts.isPropertyDeclaration(parent) ||
            ts.isPropertySignature(parent) ||
            ts.isMethodDeclaration(parent) ||
            ts.isMethodSignature(parent)) &&
        parent.name === node
    )
}
