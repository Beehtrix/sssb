// @ts-check
// THE API INDEX (safeinsights/sssb#854): writes `dist/api-index.md`, which ships with the package (`dist` is in the
// `files` allowlist). For every published subpath, a key of `package.json`'s `exports` map but `.` and `./package.json`,
// it lists the names the module exports (re-exports followed through relative specifiers) with the first sentence of
// each one's JSDoc, so an adopter's agent reads one file for signatures' whereabouts instead of grepping the sources.
//
//   node packages/kit/scripts/api-index.mjs                write dist/api-index.md
//   node packages/kit/scripts/api-index.mjs --out <file>   write it there instead
//
// The package's `prepack` runs it (after build-testing-e2e.mjs, which empties `dist/`), so the index is built from the
// sources it ships beside and is never committed: no drift to gate, and no generated file for parallel changes to
// conflict on. `pnpm api-index` writes one locally; `tests/tooling/api-index.test.ts` builds one and reads it.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_OUT = path.join(KIT, 'dist/api-index.md')
const MAX_LINE = 130

/** The compiled subpath the package builds on pack, described from its source. */
/** @type {Record<string, string>} */
const BUILT_FROM = { './dist/testing/e2e.js': './src/testing/e2e.ts' }

/** @type {Map<string, ts.SourceFile>} */
const parsed = new Map()
/** @param {string} file */
function parse(file) {
    let source = parsed.get(file)
    if (!source) {
        const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
        source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true, kind)
        parsed.set(file, source)
    }
    return source
}

/** The first sentence of a JSDoc's text, one line, markdown-safe, at most MAX_LINE characters. @param {string} text */
export function firstSentence(text) {
    let flat = text
        .replace(/\{@(?:link|linkcode|linkplain)\s+([^}|\s]+)[^}]*\}/g, '$1')
        .replace(/\s+/g, ' ')
        .trim()
    let end = flat.length
    for (const m of flat.matchAll(/[.!?](?=\s|$)/g)) {
        const upto = flat.slice(0, m.index + 1)
        if (/(?:\be\.g|\bi\.e|\betc|\bvs|\bcf)\.$/.test(upto)) continue
        end = m.index + 1
        break
    }
    flat = flat.slice(0, end)
    if (flat.length > MAX_LINE) flat = `${flat.slice(0, MAX_LINE - 3).replace(/\s+\S*$/, '')}...`
    if ((flat.match(/`/g) ?? []).length % 2) flat += '`'
    // Angle brackets are escaped outside code spans only: CommonMark shows a code span's text as written, so an
    // entity there would read `&lt;` and spoil a grep for the real text.
    return flat
        .split('`')
        .map((part, i) => (i % 2 ? part : part.replace(/</g, '&lt;').replace(/>/g, '&gt;')))
        .join('`')
}

/** @param {ts.Node} node */
function docOf(node) {
    const docs = /** @type {{ jsDoc?: ts.JSDoc[] }} */ (node).jsDoc
    const doc = docs?.at(-1)
    const text = doc ? ts.getTextOfJSDocComment(doc.comment) : undefined
    return text ? firstSentence(text) : ''
}

/** The module's own top-of-file JSDoc, when it is not the first export's. @param {ts.SourceFile} source */
function moduleDoc(source) {
    const text = source.text
    const ranges = ts.getLeadingCommentRanges(text, text.startsWith('#!') ? text.indexOf('\n') + 1 : 0) ?? []
    for (const range of ranges) {
        const body = text.slice(range.pos, range.end)
        if (!body.startsWith('/**')) continue
        const first = source.statements[0]
        const between = text.slice(range.end, first ? first.getStart(source) : text.length)
        if (!first || ts.isImportDeclaration(first) || ts.isExpressionStatement(first) || /\n\s*\n/.test(between)) {
            const inner = body
                .replace(/^\/\*\*+/, '')
                .replace(/\*+\/$/, '')
                .split('\n')
                .map((l) => l.replace(/^\s*\*? ?/, ''))
                .join('\n')
            return firstSentence(inner)
        }
        return ''
    }
    return ''
}

/** @param {ts.Node} node */
const exported = (node) =>
    ts.canHaveModifiers(node) && !!ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
/** @param {ts.Node} node */
const isDefault = (node) =>
    ts.canHaveModifiers(node) && !!ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)

/** @param {ts.BindingName} name @param {string[]} into */
function bindingNames(name, into) {
    if (ts.isIdentifier(name)) into.push(name.text)
    else for (const el of name.elements) if (ts.isBindingElement(el)) bindingNames(el.name, into)
}

/** @param {string} from @param {string} spec */
function resolveRelative(from, spec) {
    const base = path.resolve(path.dirname(from), spec)
    for (const c of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts'), path.join(base, 'index.tsx')])
        if (/\.tsx?$/.test(c) && existsSync(c)) return c
    return undefined
}

/**
 * The names a module exports.
 * @typedef {{ name: string, kind: string, doc: string }} Entry
 * @param {string} file
 * @returns {{ entries: Map<string, Entry>, notes: string[] }}
 */
function exportsOf(file) {
    const done = exportsCache.get(file)
    if (done) return done
    /** @type {Map<string, Entry>} */
    const entries = new Map()
    /** @type {string[]} */
    const notes = []
    // A cycle of re-exports reaches this file again before it is done: it adds nothing the first visit does not.
    if (inProgress.has(file)) return { entries, notes }
    inProgress.add(file)
    const source = parse(file)
    /** Names this module imports from a relative module, by local name. @type {Map<string, { target: string | undefined, name: string, typeOnly: boolean }>} */
    const imports = new Map()
    /** @type {Map<string, { kind: string, doc: string }>} */
    const locals = new Map()
    /** @param {string} name @param {string} kind @param {string} doc */
    const add = (name, kind, doc) => {
        const had = entries.get(name)
        if (!had) entries.set(name, { name, kind, doc })
        else if (!had.doc && doc) had.doc = doc
    }
    for (const st of source.statements) {
        if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier) && st.importClause) {
            const spec = st.moduleSpecifier.text
            const target = spec.startsWith('.') ? resolveRelative(file, spec) : undefined
            const clauseTypeOnly = st.importClause.isTypeOnly
            const bindings = st.importClause.namedBindings
            if (bindings && ts.isNamedImports(bindings))
                for (const el of bindings.elements)
                    imports.set(el.name.text, {
                        target,
                        name: (el.propertyName ?? el.name).text,
                        typeOnly: clauseTypeOnly || el.isTypeOnly,
                    })
            continue
        }
        /** @type {{ name: string, kind: string }[]} */
        const declared = []
        if (ts.isFunctionDeclaration(st) && st.name) declared.push({ name: st.name.text, kind: 'function' })
        else if (ts.isClassDeclaration(st) && st.name) declared.push({ name: st.name.text, kind: 'class' })
        else if (ts.isInterfaceDeclaration(st)) declared.push({ name: st.name.text, kind: 'interface' })
        else if (ts.isTypeAliasDeclaration(st)) declared.push({ name: st.name.text, kind: 'type' })
        else if (ts.isEnumDeclaration(st)) declared.push({ name: st.name.text, kind: 'enum' })
        else if (ts.isModuleDeclaration(st) && ts.isIdentifier(st.name))
            declared.push({ name: st.name.text, kind: 'namespace' })
        else if (ts.isVariableStatement(st)) {
            /** @type {string[]} */
            const names = []
            for (const d of st.declarationList.declarations) bindingNames(d.name, names)
            for (const name of names) declared.push({ name, kind: 'const' })
        }
        if (declared.length) {
            const doc = docOf(st)
            for (const d of declared) {
                locals.set(d.name, { kind: d.kind, doc })
                if (exported(st)) add(isDefault(st) ? 'default' : d.name, d.kind, doc)
            }
        } else if (ts.isExportAssignment(st) && !st.isExportEquals) add('default', 'default', docOf(st))
        else if (ts.isExportDeclaration(st)) {
            const spec =
                st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier) ? st.moduleSpecifier.text : undefined
            const target = spec?.startsWith('.') ? resolveRelative(file, spec) : undefined
            const inner = target ? exportsOf(target) : undefined
            if (!st.exportClause) {
                if (inner)
                    for (const e of inner.entries.values())
                        if (e.name !== 'default') add(e.name, e.kind, e.doc)
                        else notes.push(`re-exports everything from \`${spec}\``)
            } else if (ts.isNamedExports(st.exportClause)) {
                for (const el of st.exportClause.elements) {
                    const local = (el.propertyName ?? el.name).text
                    // A local export of an imported name (`import type { X } from './x'; export type { X }`) is
                    // described from the module it was imported from.
                    const imported = spec ? undefined : imports.get(local)
                    const there = spec
                        ? inner?.entries.get(local)
                        : (locals.get(local) ??
                          (imported?.target ? exportsOf(imported.target).entries.get(imported.name) : undefined))
                    const typeOnly = st.isTypeOnly || el.isTypeOnly || !!imported?.typeOnly
                    const fallback = typeOnly ? 'type' : spec || imported ? 're-export' : 'const'
                    add(el.name.text, there?.kind ?? fallback, there?.doc ?? '')
                }
            } else notes.push(`re-exports \`${st.exportClause.name.text}\` as a namespace from \`${spec}\``)
        }
    }
    inProgress.delete(file)
    const result = { entries, notes }
    exportsCache.set(file, result)
    return result
}

/** @type {Map<string, { entries: Map<string, Entry>, notes: string[] }>} */
const exportsCache = new Map()
/** @type {Set<string>} */
const inProgress = new Set()

/** One line of what a non-TypeScript target is. @param {string} target */
function describeData(target) {
    if (target.endsWith('.json')) return 'JSON data file (a message catalog or registry); import it as JSON.'
    if (target.endsWith('.md')) return 'Markdown document, read as text.'
    if (target.endsWith('.css')) return 'Stylesheet.'
    return 'Data file.'
}

/** The whole file's text. */
export function buildIndex() {
    const manifest = JSON.parse(readFileSync(path.join(KIT, 'package.json'), 'utf8'))
    const subpaths = Object.keys(manifest.exports)
        .filter((k) => k !== '.' && k !== './package.json')
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    const out = [
        '# @sssb/kit API index',
        '',
        `Generated when \`@sssb/kit\` is packed (its \`scripts/api-index.mjs\`), from the package's \`exports\` map and its JSDoc; do not edit. ${subpaths.length} published subpaths, each a key of \`exports\`, imported as \`@sssb/kit/<subpath>\`; nothing else in the package is surface.`,
        'Each section lists what the module exports with the first sentence of its JSDoc, names alphabetically. Search it from the app directory (`grep -n "notifyMember" node_modules/@sssb/kit/dist/api-index.md`) before opening a source file, then open the one module named.',
        '',
    ]
    for (const key of subpaths) {
        const given = manifest.exports[key]
        const target = typeof given === 'string' ? given : JSON.stringify(given)
        const built = BUILT_FROM[target]
        const rel = built ?? target
        const file = path.join(KIT, rel)
        out.push(`## \`@sssb/kit/${key.slice(2)}\``, '')
        if (!/\.tsx?$/.test(rel)) {
            out.push(describeData(rel), '')
            continue
        }
        const source = parse(file)
        const head = moduleDoc(source)
        if (built)
            out.push(
                `Built to \`${target.slice(2)}\` when the package is packed; described from \`${built.slice(2)}\`.`,
            )
        if (head) out.push(head)
        if (head || built) out.push('')
        const { entries, notes } = exportsOf(file)
        const names = [...entries.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
        for (const e of names) out.push(`- \`${e.name}\` (${e.kind})${e.doc ? `: ${e.doc}` : ''}`)
        for (const n of notes) out.push(`- ${n}`)
        if (!names.length && !notes.length) out.push('Exports nothing by name (a side-effect or type-only module).')
        out.push('')
    }
    return `${out.join('\n').trimEnd()}\n`
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const at = process.argv.indexOf('--out')
    const out = at === -1 ? DEFAULT_OUT : path.resolve(process.argv[at + 1] ?? '')
    if (at !== -1 && !process.argv[at + 1]) {
        process.stderr.write('usage: api-index.mjs [--out <file>]\n')
        process.exit(2)
    }
    const next = buildIndex()
    mkdirSync(path.dirname(out), { recursive: true })
    writeFileSync(out, next)
    process.stdout.write(`wrote ${path.relative(process.cwd(), out)} (${next.length} bytes)\n`)
}
