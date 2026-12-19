// EVERY sssb/* RULE, app-side and SSSB-internal alike (ADR-0014, part 4). Flat config throws `Cannot redefine
// plugin "sssb"` when two blocks matching one file bind `sssb` to different objects, and SSSB's own repository
// binds it both in its internal blocks and through the app preset, so there is one plugin object and it carries
// every rule; the preset enables only the app-side ones.
//
// No rule reads a file when this module loads. The internal rules that need SSSB's repository (the package's
// manifest, the repo root) take it as an option and read it when they run, so importing the plugin works in any
// adopter's config.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import reactPlugin from 'eslint-plugin-react'
import {
    declarationImportBan,
    declarationlessImportBan,
    declarationlessVisitors,
    isRequireLike,
    declarationVisitors,
    literalSpecifier,
    matchesPatterns,
    syntaxBan,
} from './import-ban.js'
import {
    a11yLiteralSelector,
    REQUEST_ORIGIN_MESSAGE,
    visitorHeaderSelector,
    appCodePatterns,
    appRealAdapterDynamicSelector,
    appRealAdapterPattern,
    appRealAdapterStaticPattern,
    coreFrameworkPattern,
    getDbComputedSelector,
    getDbDestructureSelector,
    getDbSelector,
    getDbStringSelector,
    kitRealAdapterPattern,
    nextFontPattern,
    nodeModulesPathPattern,
    processEnvSelector,
    runModeEnvDestructureSelector,
    runModeEnvSelector,
    vendorEntrySource,
    vendorSdkPattern,
} from './patterns.js'
import { requestUrlVisitors } from './request-origin.js'
import { cutQueryOrHash } from './specifier-text.js'

// ---------------------------------------------------------------------------------------------------------------
// THE APP-SIDE FENCES. Each was a no-restricted-imports pattern or a no-restricted-syntax selector until
// ADR-0014's P6, and is now a rule of its own, so a later block that sets either core rule cannot drop it.

// The vendor list is SSSB's, and an app adds its own adapters' SDKs to it in its package.json (`sssb.vendors`), which
// the preset passes to both halves as this option. SSSB's list is always part of the group, and the schema admits only
// the shapes both halves read alike (vendorEntrySource, the same test loadAppVendors makes), which leaves out a leading
// `!` (a gitignore negation), so the option adds patterns and cannot remove one of SSSB's. `sssb check-fences` still
// compares it exactly with the app's package.json, so a later block cannot swap the app's list for another.
const vendorsOption = {
    type: 'object',
    properties: { vendors: { type: 'array', items: { type: 'string', pattern: vendorEntrySource } } },
    additionalProperties: false,
}
// A bare package name is anchored (`/stripe`) so that, as in the list above, it never bans a local `./stripe`.
const anchorBare = (entry) => (entry.includes('/') ? entry : `/${entry}`)
const vendorGroupOf = (context) => [...vendorSdkPattern.group, ...(context.options[0]?.vendors ?? []).map(anchorBare)]
// One rule module per distinct vendor list, built once: `build(group)` makes the rule that fences that group.
const withAppVendors = (build) => {
    const built = new Map()
    const ruleFor = (group) => {
        const key = JSON.stringify(group)
        if (!built.has(key)) built.set(key, build(group))
        return built.get(key)
    }
    const { meta } = ruleFor(vendorSdkPattern.group)
    return {
        meta: { ...meta, schema: [vendorsOption] },
        create: (context) => ruleFor(vendorGroupOf(context)).create(context),
    }
}

const vendorStatic = withAppVendors((group) =>
    declarationImportBan({
        description: 'Vendor SDKs are imported only inside an adapters directory.',
        patterns: [{ ...vendorSdkPattern, group }],
    }),
)

const vendorDeclarationlessRule =
    "Vendor SDKs live only in packages/kit/src/adapters/ (SSSB's ports) or apps/<app>/src/adapters/real/ " +
    "(a port the app owns) — code against the port instead (SSSB's guide, topic `vendors-and-environment`)."
const vendorDynamic = withAppVendors((group) =>
    declarationlessImportBan({
        description: 'Vendor SDKs are not imported dynamically outside an adapters directory.',
        what: 'a vendor SDK',
        // The same list through the same matcher as the declaration half: the two cannot read it differently.
        matches: matchesPatterns([{ group, message: vendorDeclarationlessRule }]),
    }),
)

const nextFontGoogle = declarationImportBan({
    description: 'next/font/google phones home at build; dev stays hermetic.',
    patterns: [nextFontPattern],
})
const realAdapterViaRegistry = declarationImportBan({
    description: 'An app reaches its real adapters through its registry, never by a static import.',
    patterns: [appRealAdapterPattern],
})
const staticRealAdapterInAdapters = declarationImportBan({
    description: "Inside an app's adapters directory, real/ is loaded only with import().",
    patterns: [appRealAdapterStaticPattern],
})
const kitRealAdapterInAdapters = declarationImportBan({
    description: "Outside an app's own real adapters, SSSB's real adapters are loaded only with import().",
    patterns: [kitRealAdapterPattern],
    // What the fence guards is the vendor SDK LOADING, and a type-only declaration loads nothing.
    allowTypeOnly: true,
})
const dynamicRealAdapter = syntaxBan({
    description: "Only an app's registry loads real/.",
    selectors: { dynamic: appRealAdapterDynamicSelector },
})
const processEnv = syntaxBan({
    description: 'process.env is read only inside an adapters directory.',
    selectors: { env: processEnvSelector },
})
const runModeEnv = syntaxBan({
    description: "An app's real adapter never reads the run mode itself.",
    selectors: { member: runModeEnvSelector, destructure: runModeEnvDestructureSelector },
})
const RAW_REQUEST_ORIGIN =
    "The visitor's origin and address come from @sssb/kit/adapters/edge-headers, never the raw request."
const rawRequestHeader = syntaxBan({
    description: RAW_REQUEST_ORIGIN,
    selectors: { header: visitorHeaderSelector },
})
// One rule, two halves: the header half is a selector (./patterns.js), the URL half a visitor that follows the
// request's URL to where it goes (./request-origin.js), which knows the app's proxy, where Next relativizes a redirect.
/** @type {import('eslint').Rule.RuleModule} */
const rawRequestOrigin = {
    meta: {
        ...rawRequestHeader.meta,
        messages: { ...rawRequestHeader.meta.messages, origin: REQUEST_ORIGIN_MESSAGE },
    },
    create: (context) => ({ ...rawRequestHeader.create(context), ...requestUrlVisitors(context) }),
}
const a11yLiteral = syntaxBan({
    description: 'Accessible names, placeholders, titles and alt text come from the catalog, never a literal.',
    selectors: { literal: a11yLiteralSelector },
})

// THE i18n LITERAL BAN (ADR-0008) under an id of its own: eslint-plugin-react's jsx-no-literals with the options
// SSSB requires, fixed. It was `react/jsx-no-literals` with those options in the repo's config, and an adopter's own
// block that configured that rule for their own reasons (or turned it off for a directory) replaced them. This rule
// takes no options; it runs react's rule with these.
const JSX_NO_LITERALS_OPTIONS = [{ noStrings: true, ignoreProps: true, allowedStrings: [] }]
const reactJsxNoLiterals = reactPlugin.rules['jsx-no-literals']
// Taken when the plugin loads: the rule object is eslint-plugin-react's, which an app's config can reach and rewrite.
const reactJsxNoLiteralsCreate = reactJsxNoLiterals.create
/** @type {import('eslint').Rule.RuleModule} */
const jsxLiterals = {
    meta: {
        type: 'problem',
        docs: {
            description:
                "UI code holds no hard-coded strings: all copy goes through next-intl (SSSB's guide, topic `ui`).",
        },
        schema: [],
        // react's own messages, each ended with the fix and where the rule is written, since an app's agent reads them.
        messages: Object.fromEntries(
            Object.entries(reactJsxNoLiterals.meta.messages ?? {}).map(([id, message]) => [
                id,
                `${message}. Put the copy in the app's catalog and render it with next-intl's t() (SSSB's guide, topic \`ui\`).`,
            ]),
        ),
    },
    create(context) {
        // Every other property (report, sourceCode, filename, …) is the real context's, through the prototype.
        return reactJsxNoLiteralsCreate(Object.create(context, { options: { value: JSX_NO_LITERALS_OPTIONS } }))
    },
}

// ---------------------------------------------------------------------------------------------------------------
// THE TENANCY BAN (ADR-0004): the getDb selectors, each with its message.
/** @type {import('eslint').Rule.RuleModule} */
const rawDbHandle = {
    meta: {
        type: 'problem',
        docs: { description: "App code and SSSB's screens reach the database through db.withTenant()." },
        schema: [],
        messages: {
            member: getDbSelector.message,
            computed: getDbComputedSelector.message,
            destructure: getDbDestructureSelector.message,
            string: getDbStringSelector.message,
        },
    },
    create(context) {
        const report = (messageId) => (node) => context.report({ node, messageId })
        // A spy's key in a test file is the one string left alone outside the selector (see getDbStringSelector).
        const inTestFile = /\.test\.tsx?$/.test(context.filename)
        const isSpyKey = (node) =>
            node.parent?.type === 'CallExpression' &&
            node.parent.arguments.includes(node) &&
            node.parent.callee.type === 'MemberExpression' &&
            /^(vi|jest)$/.test(node.parent.callee.object.name ?? '') &&
            node.parent.callee.property.name === 'spyOn'
        return {
            [getDbSelector.selector]: report('member'),
            [getDbComputedSelector.selector]: report('computed'),
            [getDbDestructureSelector.selector]: report('destructure'),
            [getDbStringSelector.selector]: (node) => {
                if (inTestFile && isSpyKey(node)) return
                report('string')(node)
            },
        }
    },
}

// NO RAW mkdtemp IN TESTS. A test that calls `mkdtemp`/`mkdtempSync` itself leaves the directory behind on every
// run, and enough runs filled a dev machine's temp filesystem past 100GB. Tests make scratch directories through
// makeTestTmpDir() from @sssb/tools/testing/tmp-dir (the framework's own tests through its copy in
// packages/kit/src/testing/tmp-dir.ts), which queues the removal. Deliberately narrow: it matches the call by the NAME it is made under
// — bare `mkdtempSync(…)`, `fs.mkdtempSync(…)`, `fsp.mkdtemp(…)`, `await mkdtemp(…)` — and not a renamed import
// (`import { mkdtemp as m }`) or a computed key. `sssb check-tmpdir-leak`'s per-run TMPDIR sweep is what bounds the damage
// if one slips by.
/** @type {import('eslint').Rule.RuleModule} */
const directMkdtemp = {
    meta: {
        type: 'problem',
        docs: { description: 'Tests make scratch directories through makeTestTmpDir(), never a raw mkdtemp.' },
        schema: [],
        messages: {
            direct:
                '`{{name}}()` leaves its directory behind on every test run. Use makeTestTmpDir() / ' +
                'makeTestTmpDirAsync() from @sssb/tools/testing/tmp-dir (in the framework, makeTestTmpDir() from ' +
                'packages/kit/src/testing/tmp-dir.ts), which removes the directory when the test file finishes — ' +
                'or, in a Playwright spec, testInfo.outputPath(), which Playwright ' +
                "clears at the start of every run (SSSB's guide, topic `tests-and-dev-loop`).",
        },
    },
    create(context) {
        const report = (node, name) => context.report({ node, messageId: 'direct', data: { name } })
        return {
            'CallExpression[callee.type="Identifier"][callee.name=/^mkdtemp(Sync)?$/]': (node) =>
                report(node, node.callee.name),
            'CallExpression[callee.type="MemberExpression"][callee.computed=false][callee.property.name=/^mkdtemp(Sync)?$/]':
                (node) => report(node, node.callee.property.name),
        }
    },
}

// AN AUDIT-LIST CHECK IS AWAITED (safeinsights/sssb#1012). `canReadAuditList(user)` from `@sssb/kit/server-lib/audit-list`
// answers with a promise, since the server seam it judges is loaded with `import()`. TypeScript flags a promise
// tested bare (`if (canReadAuditList(user))`, a ternary, `&&`: TS2801) and a stored one tested bare (`const ok = …; if (ok)`), but not under `!`
// (`!canReadAuditList(user)`, `!ok`) or as a stored value's ternary, and a promise is always truthy, so a page
// written `if (!canReadAuditList(user)) redirect(…)` never redirects and shows a screen that then fails. The type
// cannot be made to refuse `!`, and the preset has no type-aware linting, so this rule reads the call: it must be
// awaited or returned, directly or through a `then`/`catch`/`finally` chain or a Promise.all/allSettled/race/any of it,
// or read with React's `use` (imported from `react`). Started early in a `const`, it passes when every read of the
// `const` is consumed so (`const p = canReadAuditList(u); …; return (await p) && other`), and fails when any read
// tests it as a value or none reads it.
//
// The callee is followed to its import (a scope lookup, so a local of the same name is no finding): the named import
// under any local name, or the member of a namespace import. Deliberately narrow, like sssb/no-direct-mkdtemp: a call
// through a destructured `import()`, a re-export of the helper under another module, a function the helper was
// assigned to, and what a caller does with a promise it was returned (a `.filter` callback's, say) are outside its
// reach. The guide's rule that every route authorizes on its own path is what keeps this a usability bug, never a bypass.
const ASYNC_CHECKS = new Map([['@sssb/kit/server-lib/audit-list', new Set(['canReadAuditList'])]])
const PROMISE_COMBINATORS = new Set(['all', 'allSettled', 'race', 'any'])
const PROMISE_CHAIN = new Set(['then', 'catch', 'finally'])
const TS_WRAPPERS = new Set(['TSNonNullExpression', 'TSAsExpression', 'TSSatisfiesExpression', 'TSTypeAssertion'])

/** The import binding `name` resolves to at `node`, or null for a local, a global or an unresolved name. */
function importBindingOf(sourceCode, node, name) {
    for (let scope = sourceCode.getScope(node); scope; scope = scope.upper) {
        const variable = scope.set.get(name)
        if (variable) {
            const def = variable.defs[0]
            return def?.type === 'ImportBinding' ? def.node : null
        }
    }
    return null
}

/** Whether `callee` is React's `use`: the named import from `react`, or `use` on its namespace or default import. */
function isReactUse(sourceCode, callee, call) {
    if (callee.type === 'Identifier') {
        const binding = importBindingOf(sourceCode, call, callee.name)
        if (binding?.type !== 'ImportSpecifier' || binding.parent.source.value !== 'react') return false
        return (binding.imported.name ?? binding.imported.value) === 'use'
    }
    if (callee.type === 'MemberExpression' && !callee.computed && callee.object.type === 'Identifier') {
        if (callee.property.name !== 'use') return false
        const binding = importBindingOf(sourceCode, call, callee.object.name)
        return (
            (binding?.type === 'ImportNamespaceSpecifier' || binding?.type === 'ImportDefaultSpecifier') &&
            binding.parent.source.value === 'react'
        )
    }
    return false
}

/**
 * Whether a promise-returning expression at `node` is consumed as one: awaited, returned, an arrow's body, or React's
 * `use`'s argument. A `then`/`catch`/`finally` call, and a `Promise.all/allSettled/race/any` of it, make another
 * promise, so that one is judged in its turn (`!check(u).catch(f)` is as truthy as `!check(u)`). A value passed through
 * a conditional, a logical operator's right side or a sequence's last expression, or an optional call, is judged where
 * it ends up; one stored in a `const`, at each read of the `const` (every one consumed, and at least one).
 */
function isConsumedAsPromise(node, sourceCode, followed = new Set()) {
    let child = node
    for (;;) {
        const parent = child.parent
        if (TS_WRAPPERS.has(parent?.type) || parent?.type === 'ChainExpression') {
            child = parent
        } else if (parent?.type === 'ConditionalExpression' && parent.test !== child) {
            child = parent
        } else if (parent?.type === 'LogicalExpression' && parent.right === child) {
            child = parent
        } else if (parent?.type === 'SequenceExpression' && parent.expressions.at(-1) === child) {
            child = parent
        } else break
    }
    const parent = child.parent
    switch (parent?.type) {
        case 'AwaitExpression':
        case 'ReturnStatement':
            return true
        case 'ArrowFunctionExpression':
            return parent.body === child
        case 'CallExpression':
            return parent.arguments[0] === child && isReactUse(sourceCode, parent.callee, parent)
        case 'VariableDeclarator': {
            if (parent.init !== child || parent.id.type !== 'Identifier' || parent.parent?.kind !== 'const')
                return false
            // A `const` read in its own initializer leads back here: that read is no consumption, and is not followed.
            if (followed.has(parent)) return false
            followed.add(parent)
            const reads = sourceCode
                .getDeclaredVariables(parent)
                .flatMap((variable) => variable.references)
                .filter((reference) => reference.isRead())
            return (
                reads.length > 0 &&
                reads.every((reference) => isConsumedAsPromise(reference.identifier, sourceCode, followed))
            )
        }
        case 'MemberExpression':
            return (
                parent.object === child &&
                !parent.computed &&
                PROMISE_CHAIN.has(parent.property.name) &&
                parent.parent?.type === 'CallExpression' &&
                parent.parent.callee === parent &&
                isConsumedAsPromise(parent.parent, sourceCode, followed)
            )
        case 'ArrayExpression': {
            const call = parent.parent
            return (
                call?.type === 'CallExpression' &&
                call.arguments[0] === parent &&
                call.callee.type === 'MemberExpression' &&
                !call.callee.computed &&
                call.callee.object.type === 'Identifier' &&
                call.callee.object.name === 'Promise' &&
                PROMISE_COMBINATORS.has(call.callee.property.name) &&
                isConsumedAsPromise(call, sourceCode, followed)
            )
        }
        default:
            return false
    }
}

/** @type {import('eslint').Rule.RuleModule} */
const awaitAuditListCheck = {
    meta: {
        type: 'problem',
        docs: { description: 'canReadAuditList(user) answers with a promise: await it.' },
        schema: [],
        messages: {
            unawaited:
                '`{{name}}()` answers with a promise, which is always truthy: a page that tests it un-awaited ' +
                "(`if (!{{name}}(user))`) never redirects. Write `await {{name}}(user)` (SSSB's guide, topic `teams-and-audit`).",
        },
    },
    create(context) {
        const { sourceCode } = context
        /** The helper's name when the call is to one of the async checks, else null. */
        const checkOf = (callee, call) => {
            const named = (module, name) => ASYNC_CHECKS.get(module)?.has(name)
            if (callee.type === 'Identifier') {
                const binding = importBindingOf(sourceCode, call, callee.name)
                if (binding?.type !== 'ImportSpecifier') return null
                const imported = binding.imported.name ?? binding.imported.value
                return named(binding.parent.source.value, imported) ? imported : null
            }
            if (callee.type === 'MemberExpression' && !callee.computed && callee.object.type === 'Identifier') {
                const binding = importBindingOf(sourceCode, call, callee.object.name)
                if (binding?.type !== 'ImportNamespaceSpecifier') return null
                return named(binding.parent.source.value, callee.property.name) ? callee.property.name : null
            }
            return null
        }
        return {
            CallExpression(node) {
                const name = checkOf(node.callee, node)
                if (name !== null && !isConsumedAsPromise(node, sourceCode))
                    context.report({ node, messageId: 'unawaited', data: { name } })
            },
        }
    },
}

// ---------------------------------------------------------------------------------------------------------------
// SSSB-INTERNAL FENCES: rules SSSB's own repository enables over packages/kit. They ship in the same object (see
// the top of this file); no preset enables them.

// THE FRAMEWORK/APP FENCE and @sssb/kit/core's framework ban, in declarations and outside them.
const appImport = declarationImportBan({
    description: 'Framework code reaches app content only through the @sssb/app-config/* seam.',
    patterns: appCodePatterns,
})
const appImportDynamic = declarationlessImportBan({
    description: 'Framework code does not reach app content by import(), require() or a type import().',
    what: 'app content',
    matches: matchesPatterns(appCodePatterns),
})
const coreFrameworkImport = declarationImportBan({
    description: '@sssb/kit/core imports no framework.',
    patterns: [coreFrameworkPattern],
})
const coreFrameworkMatches = matchesPatterns([coreFrameworkPattern])
const coreFrameworkImportDynamicBan = declarationlessImportBan({
    description:
        '@sssb/kit/core does not reach a framework by import(), require(), a type import() or a ' +
        '`/// <reference types>`.',
    what: 'a framework',
    matches: coreFrameworkMatches,
})
// `/// <reference types="react" />` pulls React's global types into the pure-TypeScript core with no import at all,
// so a `types=` that names a package is judged as a specifier too.
/** @type {import('eslint').Rule.RuleModule} */
const coreFrameworkImportDynamic = {
    meta: {
        ...coreFrameworkImportDynamicBan.meta,
        messages: {
            ...coreFrameworkImportDynamicBan.meta.messages,
            reference:
                '`{{specifier}}` is a framework, and `/// <reference types="{{specifier}}" />` loads its types into ' +
                '@sssb/kit/core as an import would. {{rule}}',
        },
    },
    create(context) {
        const visitors = coreFrameworkImportDynamicBan.create(context)
        return {
            ...visitors,
            Program: () => {
                for (const { loc, kind, value } of referenceDirectives(context)) {
                    if (kind !== 'types') continue
                    for (const rule of coreFrameworkMatches(value.trim())) {
                        context.report({ loc, messageId: 'reference', data: { specifier: value.trim(), rule } })
                    }
                }
            },
        }
    },
}

// JSX in @sssb/kit/core is a framework import nobody writes: with `"jsx": "react-jsx"` every element compiles to an
// import of `react/jsx-runtime`. Neither half of core's ban can see an import that is not in the source, so the JSX
// itself is the finding: each outermost element or fragment.
/** @type {import('eslint').Rule.RuleModule} */
const jsxInCore = {
    meta: {
        type: 'problem',
        docs: { description: '@sssb/kit/core holds no JSX: it compiles to an import of react/jsx-runtime.' },
        schema: [],
        messages: {
            jsx: `JSX compiles to an import of react/jsx-runtime ("jsx": "react-jsx" in tsconfig.json). ${coreFrameworkPattern.message}`,
        },
    },
    create(context) {
        // Each OUTERMOST element or fragment, so nested JSX is one finding and a disable comment on one element does
        // not hide another.
        const report = (node) => {
            for (let up = node.parent; up; up = up.parent) {
                if (up.type === 'JSXElement' || up.type === 'JSXFragment') return
            }
            context.report({ node, messageId: 'jsx' })
        }
        return { JSXElement: report, JSXFragment: report }
    },
}

// Options naming a directory of SSSB's repository: absolute, so they never depend on where ESLint was started.
const rootOption = {
    type: 'object',
    properties: { root: { type: 'string' } },
    required: ['root'],
    additionalProperties: false,
}
const optionsOf = (context, rule) => {
    const [options] = context.options
    if (!options?.root || !/^([\\/]|[A-Za-z]:[\\/])/.test(options.root)) {
        throw new Error(`sssb/${rule} needs { root }: the absolute path of SSSB's repository root`)
    }
    return options
}
// A JSON file read when a rule runs, kept until the file changes, so an editor's lint server sees an edit.
const jsonCache = new Map()
const readJson = (file) => {
    const { mtimeMs } = statSync(file)
    const cached = jsonCache.get(file)
    if (cached?.mtimeMs === mtimeMs) return cached.value
    const value = JSON.parse(readFileSync(file, 'utf8'))
    jsonCache.set(file, { mtimeMs, value })
    return value
}
const realRootOf = (root) => realpathSync(root).toLowerCase()

// NO BARE @sssb/kit IN ANY OTHER SSSB PACKAGE (ADR-0014, rule 4; P4). @sssb/tools (and every SSSB package after it
// but the framework) has no dependency on @sssb/kit, so a bare `@sssb/kit/…` resolved from the package's own location
// finds whichever copy pnpm hoisted into `.pnpm/node_modules`: in a workspace with two apps, the other app's
// instance on the other app's seam. ADR-0014's independent review reproduced exactly that. Those packages reach the
// framework only through the shared resolver (packages/tools/src/kit.js), which resolves from the APP's directory
// and checks the real path, and whose specifiers are built at run time, never written as a literal. It sees a
// declaration, `export … from`, import(), a type import('…'), require() under any name ./import-ban.js knows,
// `import x = require(…)`, any `.resolve('…')`
// call (require.resolve, createRequire(…).resolve, import.meta.resolve), and vitest's loaders: every way the slip can
// be written with a literal.
const isBareKitSpecifier = (specifier) => typeof specifier === 'string' && /^@sssb\/kit(\/|$)/.test(specifier.trim())
/** @type {import('eslint').Rule.RuleModule} */
const bareKitImport = {
    meta: {
        type: 'problem',
        docs: { description: 'SSSB packages other than the framework never name @sssb/kit by a bare specifier.' },
        schema: [],
        messages: {
            bare:
                '`{{specifier}}` names the framework by a bare specifier, which resolves from this package, not from ' +
                "the app, and can load another app's @sssb/kit (ADR-0014, rule 4). Reach it through the shared resolver " +
                '(packages/tools/src/kit.js: resolveAppsKit(appDir, subpath)).',
        },
    },
    create(context) {
        const check = (node) => {
            const specifier = literalSpecifier(node)
            if (isBareKitSpecifier(specifier)) context.report({ node, messageId: 'bare', data: { specifier } })
        }
        return {
            ...declarationlessVisitors(check, context),
            ...declarationVisitors((_node, source) => check(source)),
            'CallExpression[callee.type="MemberExpression"][callee.property.name="resolve"]': (node) =>
                check(node.arguments[0]),
            'CallExpression[callee.object.name=/^(vi|jest)$/][callee.property.name=/^(mock|doMock|unmock)$/]': (node) =>
                check(node.arguments[0]),
        }
    },
}

// SSSB's PUBLIC SURFACE (ADR-0012). packages/kit/package.json's `exports` map names the subpaths an app may import;
// the rest of the package is internal, reachable only by relative import inside packages/kit. SSSB's repository
// ALIASES `@sssb/kit` to source in tsconfig paths, both vitest configs and each app's vite build, and an alias
// bypasses the exports map entirely — so on its own the map is a comment, not a boundary. This rule is the
// boundary: it reads the SAME map (`{ root }/packages/kit/package.json`, when it runs) and fails any
// `@sssb/kit/<subpath>` specifier the map does not publish. An adopter does not need it: TypeScript's resolution
// already refuses an unpublished subpath of a real installed package (ADR-0014, part 4).
const KIT_MANIFEST = 'packages/kit/package.json'
const publicSurfaceOf = (manifest) => {
    const subpaths = new Set()
    const patterns = []
    for (const [key, target] of Object.entries(readJson(manifest).exports ?? {})) {
        // `null` targets are explicit denials, and `.`/`./package.json` are not module subpaths.
        if (target === null || key === '.' || key === './package.json') continue
        const subpath = key.replace(/^\.\//, '')
        if (subpath.includes('*')) {
            const [prefix, suffix] = subpath.split('*')
            patterns.push({ prefix, suffix })
        } else {
            subpaths.add(subpath)
        }
    }
    return (specifier) => {
        const subpath = specifier.slice('@sssb/kit/'.length)
        if (subpaths.has(subpath)) return true
        return patterns.some(
            ({ prefix, suffix }) =>
                subpath.length >= prefix.length + suffix.length &&
                subpath.startsWith(prefix) &&
                subpath.endsWith(suffix),
        )
    }
}
/** @type {import('eslint').Rule.RuleModule} */
const publicSurface = {
    meta: {
        type: 'problem',
        docs: {
            description: "Only SSSB's published subpaths (packages/kit/package.json `exports`) may be imported.",
        },
        schema: [rootOption],
        messages: {
            private:
                "`{{specifier}}` is not part of SSSB's public surface — it is an internal of packages/kit, " +
                'reachable only by relative import inside the package. Import a published subpath ' +
                '(packages/kit/package.json `exports`) instead, or promote this module by adding it there ' +
                'if it is genuinely part of the contract (SSSB\'s guide, "The seam").',
        },
    },
    create(context) {
        const isPublic = publicSurfaceOf(join(optionsOf(context, 'public-surface').root, KIT_MANIFEST))
        // Every place an import fence reads a specifier (./import-ban.js), so a template literal, a type-position
        // import('…'), `import x = require('…')`, vi.requireActual and a specifier with spaces around it are read as
        // an import declaration is: each compiles and runs against the internal module through the source alias.
        const check = (node) => {
            const value = literalSpecifier(node)?.trim()
            if (typeof value !== 'string' || !value.startsWith('@sssb/kit/')) return
            if (isPublic(value)) return
            context.report({ node, messageId: 'private', data: { specifier: value } })
        }
        return {
            ...declarationVisitors((_declaration, source) => check(source)),
            ...declarationlessVisitors(check, context),
            // vitest/jest mock a module by specifier, which resolves exactly like an import.
            'CallExpression[callee.object.name=/^(vi|jest)$/][callee.property.name=/^(mock|doMock|unmock)$/]': (node) =>
                check(node.arguments[0]),
        }
    },
}

// THE FENCE BY PATH. A relative or absolute specifier, or a `file:` URL, names a FILE, so what matters is where it
// lands, not how it is spelled: `../../../../apps/showcase/src/domain/tickets` from SSSB's server-lib, the same with
// `//` or `\` separators, or `../../../../packages/seed/src/index`. Each names app content with no alias for a
// pattern to see. sssb/no-path-to-app-code resolves the path against the importing file and reports it if it lands
// in an app (`apps/`) or the app's seed package (`packages/seed/`, which `@app/seed` names); any other path out of
// packages/kit is sssb/no-path-out-of-package's finding. Matching ignores case, as macOS's file system does, and
// follows symlinks: the path is judged by where it really lands, so neither a symlink into app code nor a checkout
// opened through a symlinked directory (an editor's workspace, say) moves it out of reach. A specifier that is not a
// path is the pattern fence's, and so is a path through node_modules, which these rules leave alone: one finding,
// not two.
const APP_CODE_DIRS = ['apps', 'packages/seed']
const throughNodeModules = new RegExp(nodeModulesPathPattern.regex, 'iu')
// Where `target` really is: symlinks resolved through its deepest existing ancestor, because a specifier names a
// module without its extension, or one that does not exist yet.
const RESOLVED_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.d.ts', '.js', '.jsx', '.mjs', '.cjs']
// A `.js` specifier names its TypeScript source to the compiler and the bundlers (`./roles.js` for `roles.ts`).
const TYPESCRIPT_TWINS = {
    '.js': ['.ts', '.tsx', '.d.ts'],
    '.jsx': ['.tsx'],
    '.mjs': ['.mts', '.d.mts'],
    '.cjs': ['.cts', '.d.cts'],
}
const isFileAt = (file) => {
    try {
        return statSync(file).isFile()
    } catch {
        return false
    }
}
const isDirectoryAt = (file) => {
    try {
        return statSync(file).isDirectory()
    } catch {
        return false
    }
}
// Where `target` really is when nothing of it is a file to follow: symlinks resolved through its deepest existing
// ancestor, because a specifier can name a module that does not exist yet.
const realPathThroughAncestors = (target) => {
    const missing = []
    let existing = target
    while (!existsSync(existing) && dirname(existing) !== existing) {
        missing.unshift(basename(existing))
        existing = dirname(existing)
    }
    return join(realpathSync(existing), ...missing)
}
/**
 * EVERY file a resolver could load for `target`, real paths, in the order resolvers try them: the file itself; the name
 * with each extension (a module is named without one, and a resolver prefers `zz.ts` to a directory `zz/`); a
 * directory's `index` with each extension; a missing `.js` name's TypeScript twin (`roles.js` for `roles.ts`). The
 * extension a probe added to the name is taken off again, so a landing reads as the specifier did. When none exists,
 * the target itself, through its deepest existing ancestor. A path rule judges every one: resolvers differ in which
 * they pick, and a symlink at any of them (`zz.ts` beside a real `zz/`, `yy/index.ts`, `zzkit.ts` named `zzkit.js`)
 * would otherwise go unseen.
 * @param {string} target
 * @returns {string[]}
 */
const landingsOf = (target) => {
    if (isFileAt(target)) return [realpathSync(target)]
    /** @type {string[]} */
    const landings = []
    for (const ext of RESOLVED_EXTENSIONS) {
        if (!isFileAt(`${target}${ext}`)) continue
        const real = realpathSync(`${target}${ext}`)
        landings.push(real.endsWith(ext) ? real.slice(0, -ext.length) : real)
    }
    if (isDirectoryAt(target)) {
        for (const ext of RESOLVED_EXTENSIONS) {
            const index = join(target, `index${ext}`)
            if (isFileAt(index)) landings.push(realpathSync(index))
        }
    } else {
        const ext = /\.[cm]?jsx?$/.exec(target)?.[0]
        for (const twin of (ext && TYPESCRIPT_TWINS[ext]) ?? []) {
            const file = `${target.slice(0, -ext.length)}${twin}`
            if (isFileAt(file)) landings.push(realpathSync(file))
        }
    }
    landings.push(realPathThroughAncestors(target))
    return [...new Set(landings)]
}
/** The first of landingsOf(target): the file a resolver loads, for a rule that judges one landing. */
const realPathOf = (target) => landingsOf(target)[0]
// The file a path specifier names: a `file:` URL's (Node loads one as the absolute path it names), or a relative or
// absolute path resolved against the importer. Anything else is not a path.
const pathTarget = (filename, specifier) => {
    if (/^file:/i.test(specifier)) {
        try {
            return fileURLToPath(specifier)
        } catch {
            return undefined // a remote host, an encoded slash or a malformed URL: Node loads no file from it
        }
    }
    if (!/^(\.{1,2}([\\/]|$)|[\\/])/.test(specifier)) return undefined
    return resolve(dirname(filename), specifier.replaceAll('\\', '/'))
}
// Where a path specifier really lands, relative to the repo root and `/`-separated; undefined for a specifier that
// is not a path, or a path through node_modules (the pattern fence's).
const landingOfPath = (repoRoot, filename, specifier) => {
    const target = throughNodeModules.test(specifier) ? undefined : pathTarget(filename, specifier)
    if (!target) return undefined
    return relative(repoRoot, realPathOf(target).toLowerCase()).replaceAll('\\', '/')
}
const isUnder = (fromRoot, dir) => fromRoot === dir || fromRoot.startsWith(`${dir}/`)
// Both readings of a path specifier: as written, and cut at its first `?` or `#` (by index: `/[?#].*$/` retried from
// every `?` in a long run, which a linted file controls, and took time quadratic in it). Vite and Vitest load the file a
// relative path's query or hash is cut from; the compiler reads it as written. A `file:` URL's are URL syntax, which
// fileURLToPath reads, so it has one reading. Both path rules judge both readings, so neither can hand the other a
// specifier whose second reading lands somewhere only the other rule would have looked.
const readingsOf = (specifier) => {
    const cut = /^file:/i.test(specifier) ? -1 : specifier.search(/[?#]/)
    return cut < 0 ? [specifier] : [specifier, specifier.slice(0, cut)]
}
// A triple-slash `path=` or `types=` reference, in any case and with its attributes in any order: the compiler loads
// what it names just as an import does. A `types=` that names a package is not a path, and pathTarget leaves it alone.
const REFERENCE_DIRECTIVE = /^\/\s*<reference\s[^>]*?\b(path|types)\s*=\s*(["'])(.+?)\2/i
/** Each `/// <reference path|types="…" />` in the file: `{ loc, kind, value }`. */
const referenceDirectives = (context) =>
    context.sourceCode.getAllComments().flatMap((comment) => {
        const match = comment.type === 'Line' ? REFERENCE_DIRECTIVE.exec(comment.value) : null
        return match ? [{ loc: comment.loc, kind: match[1].toLowerCase(), value: match[3] }] : []
    })

/** @type {import('eslint').Rule.RuleModule} */
const pathToAppCode = {
    meta: {
        type: 'problem',
        docs: { description: 'Framework code does not reach app content by a relative or absolute path.' },
        schema: [rootOption],
        messages: {
            path:
                '`{{specifier}}` is a path into {{dir}}/: app content under another name. Framework code ' +
                '(packages/kit) reaches app content only through the @sssb/app-config/* seam (ADR-0012).',
        },
    },
    create(context) {
        const repoRoot = realRootOf(optionsOf(context, 'no-path-to-app-code').root)
        // The app directory either reading of the specifier lands in, or undefined.
        const appDirOf = (specifier) => {
            for (const reading of readingsOf(specifier.trim())) {
                const fromRoot = landingOfPath(repoRoot, context.filename, reading)
                const dir = fromRoot === undefined ? undefined : APP_CODE_DIRS.find((d) => isUnder(fromRoot, d))
                if (dir) return dir
            }
            return undefined
        }
        const report = (loc, specifier) => {
            const dir = appDirOf(specifier)
            if (dir) context.report({ ...loc, messageId: 'path', data: { specifier, dir } })
        }
        const check = (node) => {
            const specifier = literalSpecifier(node)
            if (typeof specifier === 'string') report({ node }, specifier)
        }
        return {
            ...declarationVisitors((_node, source) => check(source)),
            ...declarationlessVisitors(check, context),
            // `/// <reference path="…" />` makes the compiler load a file just as an import does.
            Program: () => {
                for (const { loc, value } of referenceDirectives(context)) report({ loc }, value)
            },
        }
    },
}

// THE PACKAGE'S EDGE (ADR-0014 P3). @sssb/kit is installed from a tarball of packages/kit's `files` alone, so a path
// to anything else names a file an adopter does not have: until P3, 23 of SSSB's tests and one shipped conformance
// suite reached the repo's tests/support/tmp-dir.ts that way, and the suite could not run from the tarball. A path is
// judged where it really lands, exactly as sssb/no-path-to-app-code judges one, and a landing in app code is that
// rule's finding, not this one's. This rule reports, from any file in packages/kit (fixture included):
//  - a path that lands outside packages/kit;
//  - an absolute path or a `file:` URL, wherever it lands: it names this checkout, which an adopter's machine has not;
//  - from a SHIPPED file, a path to a file the tarball leaves out (a test, a story, the fixture, a config), which
//    exists here, so it typechecks and runs here and fails only once installed.
// "Shipped" reads packages/kit/package.json's `files` when the rule runs: `src`, minus every test and story, plus the
// files it names back, and package.json and LICENSE, which ship whatever `files` says. A `/// <reference path=…>` or
// relative `types=…` counts as a path too.
const KIT_DIR = 'packages/kit'
const SCRIPT_EXT = /\.[cm]?[jt]sx?$/
const TEST_OR_STORY = /\.(test|stories)(\.[cm]?[jt]sx?)?$/
// npm and pnpm ship a package's own package.json (and its LICENSE) whatever `files` says.
const ALWAYS_SHIPPED = new Set([`${KIT_DIR}/package.json`, `${KIT_DIR}/license`])
const shippedKitFiles = (manifest) => {
    const reincluded = new Set(
        (readJson(manifest).files ?? [])
            .filter((entry) => !entry.startsWith('!') && entry !== 'src')
            .map((entry) => `${KIT_DIR}/${entry}`.toLowerCase()),
    )
    // A suite named back is shipped by its exact name, or by its name less the extension when a specifier omits it.
    const isReincluded = (fromRoot) =>
        reincluded.has(fromRoot) ||
        (!SCRIPT_EXT.test(fromRoot) && [...reincluded].some((file) => file.replace(SCRIPT_EXT, '') === fromRoot))
    return (fromRoot) =>
        ALWAYS_SHIPPED.has(fromRoot) ||
        (isUnder(fromRoot, `${KIT_DIR}/src`) && (!TEST_OR_STORY.test(fromRoot) || isReincluded(fromRoot)))
}
const isAbsoluteSpecifier = (specifier) => /^file:/i.test(specifier) || /^[\\/]/.test(specifier)
/** @type {import('eslint').Rule.RuleModule} */
const pathOutOfPackage = {
    meta: {
        type: 'problem',
        docs: {
            description: "Framework code reaches only what @sssb/kit's tarball holds, and only by a relative path.",
        },
        schema: [rootOption],
        messages: {
            outside:
                '`{{specifier}}` leaves packages/kit (it lands in {{landing}}): @sssb/kit is installed from a ' +
                'tarball of packages/kit alone, so an adopter has nothing there. Move what it needs into the ' +
                'package (ADR-0014 P3).',
            absolute:
                '`{{specifier}}` is an absolute path or a `file:` URL: it names this checkout ({{landing}}), which ' +
                "an adopter's machine does not have. Use a relative path (ADR-0014 P3).",
            unshipped:
                "`{{specifier}}` reaches {{landing}}, which packages/kit/package.json's `files` leaves out of the " +
                'tarball, from a file that ships: it resolves here and fails once installed. Ship it, or move ' +
                'what this file needs into shipped source (ADR-0014 P3).',
        },
    },
    create(context) {
        const { root } = optionsOf(context, 'no-path-out-of-package')
        const repoRoot = realRootOf(root)
        const isShipped = shippedKitFiles(join(root, KIT_DIR, 'package.json'))
        // The message id and landing for a specifier that crosses the package's edge, or undefined when it does not.
        // Each reading is judged (readingsOf): as written, and with a relative path's `?query` or `#hash` cut off.
        const finding = (rawSpecifier) => {
            for (const reading of readingsOf(rawSpecifier)) {
                const found = findingOf(reading)
                if (found) return found
            }
            return undefined
        }
        const findingOf = (specifier) => {
            const landing = landingOfPath(repoRoot, context.filename, specifier)
            if (landing === undefined || APP_CODE_DIRS.some((dir) => isUnder(landing, dir))) return undefined
            if (!isUnder(landing, KIT_DIR)) return { messageId: 'outside', landing: landing || '.' }
            if (isAbsoluteSpecifier(specifier)) return { messageId: 'absolute', landing }
            const importer = relative(repoRoot, realPathOf(context.filename).toLowerCase()).replaceAll('\\', '/')
            if (isShipped(importer) && !isShipped(landing)) return { messageId: 'unshipped', landing }
            return undefined
        }
        const report = (loc, specifier) => {
            const found = finding(specifier.trim())
            if (found)
                context.report({ ...loc, messageId: found.messageId, data: { specifier, landing: found.landing } })
        }
        const check = (node) => {
            const specifier = literalSpecifier(node)
            if (typeof specifier === 'string') report({ node }, specifier)
        }
        return {
            ...declarationVisitors((_node, source) => check(source)),
            ...declarationlessVisitors(check, context),
            // `/// <reference path="…" />` makes the compiler load a file just as an import does.
            Program: () => {
                for (const { loc, value } of referenceDirectives(context)) report({ loc }, value)
            },
        }
    },
}

// THE KIT BY PATH (an app-side fence; `sssb/public-surface` judges `@sssb/kit/…` specifiers only). @sssb/kit ships
// its source, so `../node_modules/@sssb/kit/src/testing/conformance/suite` from an adopter's app, or
// `../../../packages/kit/src/…` in SSSB's own repository, reaches any internal of the framework past its exports map,
// and compiles and runs. A relative or absolute path, or a `file:` URL, is judged where it really lands (symlinks
// resolved, both readings of a `?`/`#` specifier): inside the package whose nearest package.json names `@sssb/kit` it
// is a finding, unless the importing file is inside that package too (the kit's own files and its fixture). Any
// specifier with a `node_modules` segment is a finding of its own, wherever it lands: a package is imported by its
// name. One finding per node.
const NODE_MODULES_SEGMENT = /(^|[\\/])node_modules([\\/]|$)/i
/** @type {import('eslint').Rule.RuleModule} */
const pathIntoKit = {
    meta: {
        type: 'problem',
        docs: { description: '@sssb/kit is imported by a published subpath, never by a path into the package.' },
        schema: [],
        messages: {
            kit:
                '`{{specifier}}` is a path into @sssb/kit ({{landing}}), past its exports map. Import `@sssb/kit` by ' +
                'a published subpath (its package.json `exports`) instead (SSSB\'s guide, "The seam").',
            nodeModules:
                '`{{specifier}}` is a path through node_modules. Import a package by its name, and `@sssb/kit` by a ' +
                'published subpath (its package.json `exports`) instead (SSSB\'s guide, "The seam").',
        },
    },
    create(context) {
        /** @type {Map<string, string | null>} the kit package's root a directory is inside, or null */
        const kitRootOf = new Map()
        /** @param {string} dir */
        const kitRootAbove = (dir) => {
            if (kitRootOf.has(dir)) return kitRootOf.get(dir) ?? null
            const manifest = join(dir, 'package.json')
            let found = null
            if (existsSync(manifest)) {
                let name
                try {
                    name = readJson(manifest)?.name
                } catch {
                    name = undefined // a manifest that does not parse names no package
                }
                found = name === '@sssb/kit' ? dir : null
            } else if (dirname(dir) !== dir) {
                found = kitRootAbove(dirname(dir))
            }
            kitRootOf.set(dir, found)
            return found
        }
        const importer = realPathOf(resolve(context.filename))
        const isUnderDir = (file, dir) => file === dir || file.startsWith(`${dir}/`) || file.startsWith(`${dir}\\`)
        // The app's `@/` alias is `src/` of the app (the generator writes `"@/*": ["src/*"]`, and the guide says so):
        // the nearest directory above the importing file with a package.json and a `src/` beside it. A path spelled
        // through it is judged as that path (`@/../../../packages/kit/…`, or a symlink under src/ into the kit).
        const appSrc = (() => {
            for (let dir = dirname(resolve(context.filename)); ; dir = dirname(dir)) {
                if (existsSync(join(dir, 'package.json')) && existsSync(join(dir, 'src'))) return join(dir, 'src')
                if (dirname(dir) === dir) return undefined
            }
        })()
        /** @param {string} reading */
        const targetOf = (reading) => {
            if (reading.startsWith('@/')) return appSrc === undefined ? undefined : resolve(appSrc, reading.slice(2))
            return pathTarget(context.filename, reading)
        }
        /** @type {Map<string, string[]>} each target's landings, for this file: every relative specifier is probed */
        const landingsCache = new Map()
        const landingsFor = (target) => {
            if (!landingsCache.has(target)) landingsCache.set(target, landingsOf(target))
            return /** @type {string[]} */ (landingsCache.get(target))
        }
        const finding = (specifier) => {
            if (NODE_MODULES_SEGMENT.test(specifier)) return { messageId: 'nodeModules', landing: '' }
            for (const reading of readingsOf(specifier)) {
                const target = targetOf(reading)
                if (!target) continue
                for (const landing of landingsFor(target)) {
                    const kitRoot = kitRootAbove(dirname(landing))
                    if (kitRoot && !isUnderDir(importer, kitRoot)) return { messageId: 'kit', landing }
                }
            }
            return undefined
        }
        const report = (loc, rawSpecifier) => {
            const specifier = rawSpecifier.trim()
            const found = finding(specifier)
            if (found)
                context.report({ ...loc, messageId: found.messageId, data: { specifier, landing: found.landing } })
        }
        const check = (node) => {
            const specifier = literalSpecifier(node)
            if (typeof specifier === 'string') report({ node }, specifier)
        }
        // A module resolver's `.resolve`: `require.resolve`, `import.meta.resolve`, `createRequire(…).resolve` (also
        // `module.createRequire(…).resolve`), and the `.resolve` of a require under another name
        // (`const load = createRequire(import.meta.url); load.resolve('…')`: isRequireLike).
        const isModuleResolver = (callee) => {
            const object = callee.object
            if (object.type === 'MetaProperty') return object.meta.name === 'import' && object.property.name === 'meta'
            return isRequireLike(context, object)
        }
        return {
            ...declarationVisitors((_declaration, source) => check(source)),
            ...declarationlessVisitors(check, context),
            // vitest/jest mock a module by specifier, which resolves exactly like an import.
            'CallExpression[callee.object.name=/^(vi|jest)$/][callee.property.name=/^(mock|doMock|unmock)$/]': (node) =>
                check(node.arguments[0]),
            // `require.resolve('…')`, `createRequire(…).resolve('…')`, `import.meta.resolve('…')`: a module the caller
            // then reads or loads. Any other `.resolve(…)` (`path.resolve`, `Promise.resolve`) is not judged at all: its
            // string need not be a module, and `path.resolve` reads it against the working directory, not this file.
            'CallExpression[callee.type="MemberExpression"][callee.property.name="resolve"]': (node) => {
                if (isModuleResolver(node.callee)) check(node.arguments[0])
            },
            // `/// <reference path="…" />` makes the compiler load the file just as an import does.
            Program: () => {
                for (const { loc, value } of referenceDirectives(context)) report({ loc }, value)
            },
        }
    },
}

// THE FENCES' EDGE (safeinsights/sssb#336). The app's fences on the raw db handle, process.env and the request's own
// origin hold in src/ and config/, and the vendor and real-adapter bans spare the infra/ and tests/contract/
// carve-outs. None of that holds if a module in src/ loads code the fences do not lint: a `lib/` beside src/, a file
// under infra/ or tests/, a root tool config, a directory beside the app, or a test, a story or one of Next's
// instrumentation hooks under src/ (which the fences exempt). So a module in src/ or config/ (its tests, stories, hooks
// and `.d.ts` files aside, which no request runs) loads none, by a declaration, a re-export, import(), require() under
// any name the import fences know (`createRequire(…)(…)`, a `const` bound to it or to `require`, `module.require(…)`:
// ./import-ban.js) or `import m = require(…)`. A specifier is judged as written out, folded as a bundler would
// (a `+` or a template of strings, a `const` bound to one, a TypeScript `as` or `!`); one chosen when the code runs
// (a variable, a template with a dynamic part, a ternary, `require.context(…)`, `import.meta.webpackContext(…)`,
// `import.meta.glob(…)`) is refused, since no fence can judge what it loads, unless it can load only data files: a
// template or glob of a data extension (`../messages/${locale}.json`) over a directory a path names, in which no code
// file answers to that extension and nothing is a link. Left alone: a type-only import (`import type`, or every
// specifier `type` unless the app compiles with verbatimModuleSyntax), which loads nothing; a data file (a catalog's
// `.json`, a stylesheet, an image, a font, a video) that no code file shadows (`raw.json` is code where `raw.json.ts`
// exists); anything installed under node_modules; and a package or alias that resolves out of the app (a workspace
// package of the adopter's own, which the package preset fences in its own right, safeinsights/sssb#560; `@sssb/kit`
// through SSSB's own `paths`). A path (relative, absolute or a `file:` URL) is judged where it really lands, inside the app
// or out of it: both readings of the specifier (readingsOf) and every file a resolver could load (landingsOf). Any
// other specifier is resolved with the app's own TypeScript and tsconfig (its `paths`, `baseUrl` and package.json
// `imports`), and the app's `@/` alias is its src/ where that does not resolve. The app is the nearest directory above
// the file with a package.json and a src/ beside it. With `{ scope: 'package' }` (the package preset) the module is
// in a workspace package, the workspace member it is in (memberOf), and the whole package is fenced but for its tests,
// stories and tool configs, and its `dist/` and `coverage/`: a path beside the package or into those, a relay, and a
// name or alias that lands where no fence holds (unfencedMember) are the findings.
const FENCED_APP_DIRS = ['src', 'config']
const NOT_CODE =
    /\.(?:json|css|scss|sass|less|svg|png|jpe?g|gif|webp|avif|ico|bmp|woff2?|ttf|otf|eot|txt|ya?ml|csv|xml|pdf|mp[34]|webm|ogg|wav|m4a|mov)$/i
const RELAY = /\.(?:test(?:\.tsx?)?|stories(?:\.[jt]sx?)?)$/i
const INSTRUMENTATION = /^instrumentation(?:-client)?(?:\.(?:ts|tsx|js|jsx))?$/
const DATA_CONTEXT_LIMIT = 2000
// A WORKSPACE PACKAGE'S EDGES (`{ scope: 'package' }`, safeinsights/sssb#560). The package preset ignores its root's
// build and test output, and spares its root's tool configs (`vitest.config.ts`) the process.env fence, so a module of the
// package loads neither: the one is beside the package's fences, the other relays what they spare.
const PACKAGE_OUTPUT_DIRS = ['dist', 'coverage']
const PACKAGE_TOOL_CONFIG = /^[^/\\]*\.config(?:\.[cm]?[jt]s)?$/
/** The directory above `dir` holding pnpm-workspace.yaml, or undefined. */
const workspaceRootAbove = (dir) => {
    for (let at = dir; ; at = dirname(at)) {
        if (existsSync(join(at, 'pnpm-workspace.yaml'))) return at
        if (dirname(at) === at) return undefined
    }
}
/**
 * The workspace members the root's package.json names as unfenced (`"sssb": { "unfencedPackages": { "<dir>": "<reason>" } }`):
 * real directories. `sssb check-fences --packages` leaves them out and refuses an entry with no reason or no package.
 */
const unfencedPackagesOf = (root) => {
    const manifest = join(root, 'package.json')
    if (!existsSync(manifest)) return []
    const listed = readJson(manifest)?.sssb?.unfencedPackages
    if (!listed || typeof listed !== 'object') return []
    return Object.keys(listed).flatMap((dir) => {
        try {
            return [realpathSync.native(resolve(root, dir))]
        } catch {
            return []
        }
    })
}
const manifestAt = (dir) => {
    const manifest = join(dir, 'package.json')
    if (!existsSync(manifest)) return undefined
    try {
        return readJson(manifest) ?? {}
    } catch {
        return {}
    }
}
/**
 * The workspace member `at` is in: the OUTERMOST directory with a package.json above it and below the workspace root,
 * so a nested manifest (a `{ "type": "module" }` marker, a fixture's) does not split a package, and a member with no
 * `name` is still one. Undefined for the workspace root's own files.
 */
const memberOf = (at, root) => {
    let member
    for (let dir = dirname(at); dir !== root && dirname(dir) !== dir; dir = dirname(dir)) {
        if (existsSync(join(dir, 'package.json'))) member = dir
    }
    return member
}
/**
 * What `at` is at the edge of the workspace member `member`, judged against every directory with a package.json
 * between them (a member nested in another keeps its own edges): `'toolConfig'` for a `<name>.config.<ext>` beside a
 * package.json, `'dist'` or `'coverage'` inside one's output directory, else undefined.
 */
const packageEdgeOf = (at, member) => {
    const bare = cutQueryOrHash(at)
    for (let dir = dirname(bare); ; dir = dirname(dir)) {
        if (existsSync(join(dir, 'package.json'))) {
            if (dirname(bare) === dir && PACKAGE_TOOL_CONFIG.test(basename(bare))) return 'toolConfig'
            const output = PACKAGE_OUTPUT_DIRS.find((out) => {
                const outDir = join(dir, out)
                return bare === outDir || bare.startsWith(`${outDir}/`) || bare.startsWith(`${outDir}\\`)
            })
            if (output) return output
        }
        if (dir === member || dirname(dir) === dir) return undefined
    }
}
/**
 * Whether `dir` is an app of the workspace at `root`, as `sssb check-fences --packages` reads it: one the root's
 * `sssb.apps` lists (or, with no list, an `apps/<name>` package), or one that takes @sssb/kit and has a
 * `src/app-config`, as `sssb doctor` finds apps.
 */
const isAppAt = (dir, root) => {
    const manifest = manifestAt(dir)
    if (manifest === undefined) return false
    const listed = manifestAt(root)?.sssb?.apps
    if (Array.isArray(listed)) {
        if (listed.some((app) => typeof app === 'string' && resolve(root, app) === dir)) return true
    } else if (dirname(dir) === join(root, 'apps')) {
        return true
    }
    const takesKit = ['dependencies', 'devDependencies'].some((field) =>
        Object.hasOwn(manifest[field] ?? {}, '@sssb/kit'),
    )
    return takesKit && isDirectoryAt(join(dir, 'src', 'app-config'))
}
/** The app's TypeScript and compiler options, by app directory and tsconfig mtime; null where either is missing. */
const appResolutionCache = new Map()
const mtimeOf = (file) => {
    try {
        return statSync(file).mtimeMs
    } catch {
        return -1
    }
}
const appResolution = (appDir, configDir = appDir) => {
    const tsconfig = join(configDir, 'tsconfig.json')
    const mtimeMs = mtimeOf(tsconfig)
    // The manifest too: its `imports` are aliases. (A changed `extends` base is read again only by a new process.)
    const stamp = `${mtimeMs}:${mtimeOf(join(appDir, 'package.json'))}`
    const key = `${appDir}\0${configDir}`
    const cached = appResolutionCache.get(key)
    if (cached && cached.stamp === stamp) return cached.value
    let value
    try {
        // The importer's own TypeScript, else the one beside this plugin: a workspace package need not install one, and
        // without any every bare specifier would go unjudged.
        let ts
        try {
            ts = createRequire(join(appDir, 'package.json'))('typescript')
        } catch {
            ts = createRequire(import.meta.url)('typescript')
        }
        const options =
            mtimeMs < 0
                ? { moduleResolution: ts.ModuleResolutionKind.Bundler, module: ts.ModuleKind.ESNext }
                : ts.parseJsonConfigFileContent(
                      ts.readConfigFile(tsconfig, ts.sys.readFile).config ?? {},
                      ts.sys,
                      configDir,
                  ).options
        value = { ts, options: { ...options, allowJs: true } }
    } catch {
        value = null
    }
    appResolutionCache.set(key, { stamp, value })
    return value
}
/** @type {import('eslint').Rule.RuleModule} */
const unfencedImport = {
    meta: {
        type: 'problem',
        docs: {
            description:
                "A module in an app's src/ or config/ loads no code the fences do not lint: none of the app's from " +
                'outside them, none beside the app, and no test or story.',
        },
        // `{ scope: 'package' }` (the package preset, ./package-config.js): the fenced module is in a workspace package
        // of the adopter's own, the workspace member it is in (memberOf).
        schema: [
            {
                type: 'object',
                properties: { scope: { enum: ['app', 'package'] } },
                additionalProperties: false,
            },
        ],
        messages: {
            unfencedMember:
                '`{{specifier}}` loads {{landing}}, which no fence holds: {{why}}. What it does would reach this module ' +
                "unchecked: load code the fences hold instead (another workspace package, or a module of your own) (SSSB's guide, topic `vendors-and-environment`).",
            unresolvedAlias:
                "`{{specifier}}`: this package's tsconfig `paths` do not map `@/*`, so `@/` is no alias of the package's " +
                "own, and a bundler would read it through an app's `paths`, landing where no fence can see. Map `@/*` " +
                "in the package's tsconfig, or import by a relative path (SSSB's guide, topic `vendors-and-environment`).",
            outsidePackage:
                '`{{specifier}}` loads {{landing}}, code beside this workspace package. The fences hold in the ' +
                "package and in each app's src/ and config/, not beside them, so what it does reaches this module " +
                'unchecked. Move it into the package, or into a package of its own and import that by its name' +
                " (SSSB's guide, topic `vendors-and-environment`).",
            outside:
                "`{{specifier}}` loads {{landing}}, code outside the app's src/ and config/. The app's fences (the raw " +
                "db handle, process.env, the request's own origin, vendor SDKs and SSSB's real adapters) do not hold " +
                'there, so what it does reaches this module unchecked. Move it under src/ (or config/)' +
                " (SSSB's guide, topic `vendors-and-environment`).",
            dynamic:
                '`{{specifier}}` loads a module chosen when it runs, which no fence can judge. A module in src/ or ' +
                'config/ loads code only by a specifier written out in full; one chosen at run time may load only ' +
                "data files (a template of a catalog's `.json` names) (SSSB's guide, topic `vendors-and-environment`).",
            relay:
                '`{{specifier}}` loads {{landing}}, a test, a story, an instrumentation hook or a package tool config, which the fences ' +
                'exempt: what it does reaches ' +
                'this module unchecked. Move what this module needs into a module of its own' +
                " (SSSB's guide, topic `vendors-and-environment`).",
        },
    },
    create(context) {
        const filename = resolve(context.filename)
        if (/\.d\.[cm]?ts$/i.test(filename)) return {}
        // Real paths on the file system's own spelling (realpathSync.native), compared as they are: on a case-sensitive
        // file system `Src/` is not `src/`, and the preset's globs do not lint it.
        const native = (file) => {
            const missing = []
            let existing = file
            while (!existsSync(existing) && dirname(existing) !== existing) {
                missing.unshift(basename(existing))
                existing = dirname(existing)
            }
            try {
                return join(realpathSync.native(existing), ...missing)
            } catch {
                return file
            }
        }
        const isUnderDir = (file, dir) => file === dir || file.startsWith(`${dir}/`) || file.startsWith(`${dir}\\`)
        const inPackage = context.options[0]?.scope === 'package'
        const isApp = (dir) => existsSync(join(dir, 'package.json')) && isDirectoryAt(join(dir, 'src'))
        const workspace = workspaceRootAbove(dirname(filename))
        const workspaceReal = workspace === undefined ? undefined : native(workspace)
        // In a package, the workspace member the file is in (memberOf), or the nearest package.json outside a
        // workspace. In an app, the nearest one: a nested package with a src/ of its own inside an app's src/ is an app
        // here, and the app's own code around it is then beside it, which a path is refused as.
        const member = inPackage && workspace !== undefined ? memberOf(filename, workspace) : undefined
        const app = (() => {
            if (member !== undefined) return { dir: member, real: native(member) }
            for (let dir = dirname(filename); ; dir = dirname(dir)) {
                if (inPackage ? existsSync(join(dir, 'package.json')) : isApp(dir)) return { dir, real: native(dir) }
                if (isApp(dir)) return { dir, real: native(dir) }
                if (dirname(dir) === dir) return undefined
            }
        })()
        if (app === undefined) return {}
        // In a workspace package the whole package is fenced (its tests, stories and tool configs aside), so only a landing beside
        // it, or a relay, is a finding.
        const fenced = inPackage ? [app.real] : FENCED_APP_DIRS.map((dir) => join(app.real, dir))
        // ...but for its build and test output, which the preset ignores, and its tool configs (packageEdgeOf).
        // Next's instrumentation hooks are an app's; in a package `src/instrumentation.ts` is a module like any other.
        const isHook = (file) =>
            !inPackage && dirname(file) === join(app.real, 'src') && INSTRUMENTATION.test(basename(file))
        const isToolConfig = (file) =>
            inPackage && isUnderDir(file, app.real) && packageEdgeOf(file, app.real) === 'toolConfig'
        // A tool config is never loaded by a module (below), so what it loads is the tool's business, as a test's is.
        const importerIsRelay = RELAY.test(filename) || isHook(native(filename)) || isToolConfig(native(filename))
        // What resolves a name or an alias: the package's own tsconfig, else the nearest one above it in the workspace
        // (a root tsconfig whose `paths` the package's files would be bundled under).
        const tsconfigDir = (() => {
            if (!inPackage || workspace === undefined) return app.dir
            for (let dir = app.dir; isUnderDir(dir, workspace); dir = dirname(dir)) {
                if (existsSync(join(dir, 'tsconfig.json'))) return dir
                if (dir === workspace) break
            }
            return app.dir
        })()
        /**
         * Why a module loaded by a name or an alias, outside the importer's own package or app, is held by no fence, or
         * undefined. From an app or a package: a member the workspace root names unfenced (`sssb.unfencedPackages`), a
         * package's `coverage/`, and a package's tool config. From a package, also anything in an app (its src/ too,
         * whose carve-outs the package preset does not know) and the workspace root's own files. A landing outside the
         * workspace is an installed package's (node_modules never reaches here).
         */
        const unfencedMember = (at) => {
            if (workspaceReal === undefined || !isUnderDir(at, workspaceReal)) return undefined
            const unfenced = unfencedPackagesOf(workspaceReal)
            let appDir
            for (let dir = dirname(at); dir !== workspaceReal && isUnderDir(dir, workspaceReal); dir = dirname(dir)) {
                if (unfenced.includes(dir)) {
                    return 'the workspace root names its package unfenced (sssb.unfencedPackages)'
                }
                if (appDir === undefined && isAppAt(dir, workspaceReal)) appDir = dir
            }
            // Any of an app's code: its src/ too, whose carve-outs (instrumentation hooks, real adapters, the files its
            // lint-exceptions.mjs names) the package preset does not know.
            if (appDir !== undefined)
                return inPackage ? 'it is in an app, whose fences are not the package preset' : undefined
            const owner = memberOf(at, workspaceReal)
            if (owner === undefined) return inPackage ? "it is the workspace root's own code" : undefined
            const edge = packageEdgeOf(at, owner)
            if (edge === 'coverage') return "it is in a package's coverage/, which no fence lints"
            // A tool config beside a package.json, which the package preset spares the process.env fence.
            if (edge === 'toolConfig') return "it is a package's tool config, which the process.env fence spares"
            return undefined
        }
        // A landing that is not code: a data file no code file shadows. A landing a probed extension was taken off
        // (`lib/raw` for `lib/raw.ts`), a directory, and a data name a code file answers to (`raw.json.ts`) are code.
        const isCode = (landing) => {
            const bare = cutQueryOrHash(landing)
            return !NOT_CODE.test(bare) || RESOLVED_EXTENSIONS.some((ext) => isFileAt(`${bare}${ext}`))
        }
        /** The finding for one landing (a real path), or undefined. `outOfApp`: a path, judged outside the app too. */
        const judge = (landing, outOfApp) => {
            const at = native(landing)
            const inApp = isUnderDir(at, app.real)
            const rel = relative(inApp ? app.real : dirname(app.real), at).replaceAll('\\', '/') || '.'
            if (NODE_MODULES_SEGMENT.test(rel)) return undefined
            const bare = cutQueryOrHash(at)
            // Next's instrumentation hooks may read process.env, so they relay it as a test or a story would; so does a
            // package's root tool config.
            if ((RELAY.test(bare) || isHook(bare) || isToolConfig(bare)) && !importerIsRelay) {
                return { messageId: 'relay', landing: rel }
            }
            const edge = inPackage && isUnderDir(at, app.real) ? packageEdgeOf(at, app.real) : undefined
            const output = edge === 'dist' || edge === 'coverage'
            if (inApp && !output && fenced.some((dir) => isUnderDir(at, dir))) return undefined
            if (!inApp && !outOfApp) {
                const why = isCode(at) ? unfencedMember(at) : undefined
                return why ? { messageId: 'unfencedMember', landing: rel, why } : undefined
            }
            if (!isCode(at)) return undefined
            if (output) return { messageId: 'outsidePackage', landing: `${rel} (the package's build output)` }
            if (inPackage) return { messageId: 'outsidePackage', landing: `${rel} (beside the package)` }
            return { messageId: 'outside', landing: inApp ? rel : `${rel} (beside the app)` }
        }
        /**
         * The app's own resolution of a bare specifier or alias, the real file it lands on, or undefined: kept for this
         * file only, so a file created or moved is seen by the next lint.
         */
        const resolutions = new Map()
        const resolved = (specifier) => {
            const resolution = appResolution(app.dir, tsconfigDir)
            if (!resolution) return undefined
            const key = specifier
            if (!resolutions.has(key)) {
                const found = resolution.ts.resolveModuleName(
                    specifier,
                    filename,
                    resolution.options,
                    resolution.ts.sys,
                )
                resolutions.set(key, found.resolvedModule?.resolvedFileName)
            }
            return resolutions.get(key)
        }
        /** The directory a package's tsconfig maps `@/*` to (its first target ending in `/*`), or undefined. */
        const packageAtAlias = () => {
            const options = appResolution(app.dir, tsconfigDir)?.options
            const target = options?.paths?.['@/*']?.find((entry) => typeof entry === 'string' && entry.endsWith('/*'))
            if (target === undefined) return undefined
            return resolve(options.pathsBasePath ?? options.baseUrl ?? tsconfigDir, target.slice(0, -2))
        }
        const finding = (specifier) => {
            if (NODE_MODULES_SEGMENT.test(specifier)) return undefined
            for (const reading of readingsOf(specifier)) {
                const target = pathTarget(filename, reading)
                if (target) {
                    for (const landing of landingsOf(target)) {
                        const found = judge(landing, true)
                        if (found) return found
                    }
                    continue
                }
                const file = resolved(reading)
                if (file) {
                    const found = judge(file, false)
                    if (found) return found
                } else if (reading.startsWith('@/')) {
                    // In a package, `@/` is what its tsconfig's `paths` make it (a data file TypeScript does not
                    // resolve, `@/a.css`, included), and nothing where they do not name it.
                    const base = inPackage ? packageAtAlias() : join(app.dir, 'src')
                    if (base === undefined) return { messageId: 'unresolvedAlias', landing: '' }
                    for (const landing of landingsOf(resolve(base, reading.slice(2)))) {
                        const found = judge(landing, false)
                        if (found) return found
                    }
                }
            }
            return undefined
        }
        const report = (node, specifier) => {
            const found = finding(specifier)
            if (found) {
                const data = { specifier, landing: found.landing, why: found.why ?? '' }
                context.report({ node, messageId: found.messageId, data })
            }
        }
        /**
         * What a specifier expression is made of, folded as a bundler would: `{ text, whole }` where `text` is its static
         * start (all of it when `whole`), and `tail` the static text after its last dynamic part. Literals, templates,
         * `+` of strings and a `const` bound to one are followed, each binding once (`seen`), so a cycle ends.
         */
        const staticOf = (node, seen = new Set()) => {
            while (node && /^TS(As|Satisfies|NonNull|TypeAssertion)Expression$/.test(node.type)) node = node.expression
            const literal = literalSpecifier(node)
            if (typeof literal === 'string') return { text: literal, whole: true, tail: literal }
            if (node?.type === 'TemplateLiteral') {
                let text = ''
                for (let k = 0; k < node.quasis.length; k++) {
                    text += node.quasis[k].value.cooked ?? ''
                    if (k === node.expressions.length) return { text, whole: true, tail: text }
                    const part = staticOf(node.expressions[k], seen)
                    text += part.text
                    if (!part.whole) return { text, whole: false, tail: node.quasis.at(-1).value.cooked ?? '' }
                }
            }
            if (node?.type === 'BinaryExpression' && node.operator === '+') {
                const left = staticOf(node.left, seen)
                if (!left.whole) return { ...left, tail: staticOf(node.right, seen).tail }
                const right = staticOf(node.right, seen)
                return { text: left.text + right.text, whole: right.whole, tail: right.tail }
            }
            if (node?.type === 'Identifier') {
                const variable = context.sourceCode
                    .getScope(node)
                    .references.find((r) => r.identifier === node)?.resolved
                const def = variable?.defs.length === 1 ? variable.defs[0] : undefined
                if (
                    def?.type === 'Variable' &&
                    def.parent?.kind === 'const' &&
                    def.node.id.type === 'Identifier' &&
                    !seen.has(def.node)
                ) {
                    seen.add(def.node)
                    return staticOf(def.node.init, seen)
                }
            }
            return { text: '', whole: false, tail: '' }
        }
        /**
         * Whether everything a context over `dir` could load is data: no code file whose name ends in `suffix` and a
         * code extension, no symlink (which a bundler follows), and no more than DATA_CONTEXT_LIMIT entries walked (dot
         * directories and node_modules skipped). Anything it cannot read, or that runs past the limit, is not data.
         */
        const onlyDataUnder = (dir, suffix) => {
            let budget = DATA_CONTEXT_LIMIT
            const walk = (at) => {
                let entries
                try {
                    entries = readdirSync(at, { withFileTypes: true })
                } catch {
                    return false
                }
                for (const entry of entries) {
                    if (--budget < 0 || entry.isSymbolicLink()) return false
                    if (entry.isDirectory()) {
                        if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
                        if (!walk(join(at, entry.name))) return false
                    } else if (RESOLVED_EXTENSIONS.some((ext) => entry.name.endsWith(`${suffix}${ext}`))) return false
                }
                return true
            }
            return isDirectoryAt(dir) && walk(dir)
        }
        /**
         * What a load's specifier is: `{ specifier }` when it is written out (folded as a bundler folds it), `{ data }`
         * when it is chosen at run time but can load only data files (a template of a catalog's `.json` names, under a
         * directory a path names, in which nothing but data answers to that suffix), and `{ dynamic }` otherwise.
         */
        const specifierOf = (node) => {
            const { text, whole, tail } = staticOf(node)
            if (whole) return { specifier: text.trim() }
            const dir = text.includes('/') ? text.slice(0, text.lastIndexOf('/') + 1).trim() : ''
            const end = /\.[^./]+$/.exec(cutQueryOrHash(tail))?.[0] ?? ''
            const target = dir ? pathTarget(filename, dir) : undefined
            if (NOT_CODE.test(end) && target && onlyDataUnder(target, end)) return { data: true }
            return { dynamic: true }
        }
        const dynamic = (node, specifier) =>
            context.report({ node, messageId: 'dynamic', data: { specifier: specifier || '…' } })
        const check = (node, source) => {
            if (source === undefined || source === null) return
            const found = specifierOf(source)
            if (found.specifier) report(node, found.specifier)
            else if (found.dynamic) dynamic(node, context.sourceCode.getText(source))
        }
        // A glob's static directory: what comes before its first wildcard, cut at the last `/`.
        const globDirectory = (pattern) => {
            const cut = pattern.search(/[*?{[]/)
            const head = cut < 0 ? pattern : pattern.slice(0, cut)
            return head.includes('/') ? head.slice(0, head.lastIndexOf('/') + 1) : undefined
        }
        // Every specifier `type` is erased whole, unless the app compiles with verbatimModuleSyntax, which keeps the
        // import (`import {} from …`) and so runs the module.
        const verbatim = appResolution(app.dir, tsconfigDir)?.options.verbatimModuleSyntax === true
        const typeOnly = (node) =>
            node.importKind === 'type' ||
            node.exportKind === 'type' ||
            (!verbatim &&
                node.specifiers?.length > 0 &&
                node.specifiers.every((s) => s.importKind === 'type' || s.exportKind === 'type'))
        // A type-position `import('…')` loads nothing, like `import type`.
        const loads = declarationlessVisitors((source) => check(source, source), context)
        delete loads.TSImportType
        return {
            ...declarationVisitors((declaration, source) => typeOnly(declaration) || check(declaration, source)),
            ...loads,
            // A context loads whatever its filter matches under a directory, chosen when it runs: never judged.
            'CallExpression[callee.object.name="require"][callee.property.name="context"]': (node) =>
                dynamic(node, 'require.context(…)'),
            'CallExpression[callee.object.type="MetaProperty"][callee.property.name="webpackContext"]': (node) =>
                dynamic(node, 'import.meta.webpackContext(…)'),
            // Vite's `import.meta.glob('…')` (or a list of patterns): only a glob of data files passes, as a template.
            'CallExpression[callee.object.type="MetaProperty"][callee.property.name=/^glob(Eager)?$/]': (node) => {
                const [first] = node.arguments
                const patterns = first?.type === 'ArrayExpression' ? first.elements : [first]
                for (const pattern of patterns) {
                    const text = literalSpecifier(pattern)
                    const glob = typeof text === 'string' ? cutQueryOrHash(text.trim()) : ''
                    const dir = glob && !glob.startsWith('!') ? globDirectory(glob) : undefined
                    const end = /\.[^./*}]+$/.exec(glob)?.[0] ?? ''
                    const target = dir === undefined ? undefined : pathTarget(filename, dir)
                    if (!(NOT_CODE.test(end) && target && onlyDataUnder(target, end))) {
                        dynamic(node, typeof text === 'string' ? text : 'import.meta.glob(…)')
                    }
                }
            },
        }
    },
}

/** Every sssb/* rule, by its id without the prefix. */
export const rules = {
    // app-side: the preset enables these (./app-config.js)
    'no-vendor-import': vendorStatic,
    'no-dynamic-vendor-import': vendorDynamic,
    'no-next-font-google': nextFontGoogle,
    'no-real-adapter-import': realAdapterViaRegistry,
    'no-static-real-adapter-import': staticRealAdapterInAdapters,
    'no-kit-real-adapter-import': kitRealAdapterInAdapters,
    'no-dynamic-real-adapter-import': dynamicRealAdapter,
    'no-process-env': processEnv,
    'no-run-mode-env': runModeEnv,
    'no-literal-a11y-copy': a11yLiteral,
    'no-raw-request-origin': rawRequestOrigin,
    'no-jsx-literals': jsxLiterals,
    'no-raw-db-handle': rawDbHandle,
    'no-direct-mkdtemp': directMkdtemp,
    'await-audit-list-check': awaitAuditListCheck,
    'no-path-into-kit': pathIntoKit,
    'no-unfenced-import': unfencedImport,
    // SSSB-internal: SSSB's own repository enables these over packages/kit
    'no-app-import': appImport,
    'no-dynamic-app-import': appImportDynamic,
    'no-path-to-app-code': pathToAppCode,
    'no-path-out-of-package': pathOutOfPackage,
    'no-framework-import-in-core': coreFrameworkImport,
    'no-dynamic-framework-import-in-core': coreFrameworkImportDynamic,
    'no-jsx-in-core': jsxInCore,
    'no-bare-kit-import': bareKitImport,
    'public-surface': publicSurface,
}
