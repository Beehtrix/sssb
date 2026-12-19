// THE APP PRESET: `await sssb.configs.app({ root })` (ADR-0014, part 4). An app's own `eslint.config.mjs` composes
// it with whatever else it wants:
//
//     import sssb from '@sssb/eslint-plugin'
//     export default [...(await sssb.configs.app({ root: import.meta.dirname })), ...myOwnBlocks]
//
// `root` is the app's directory, as an ABSOLUTE path: a relative one would be relative to wherever ESLint was
// started, so the preset refuses it. Every block it returns carries `basePath` (`root` itself, or its parent
// directory when `root`'s last segment is `*`), and its globs are relative to the app (`src/**`), so the same preset works from the app's own config, from a workspace-root config that passes
// `join(import.meta.dirname, 'apps/console')`, and whether ESLint runs from the app or from the workspace root. A
// root whose last segment is `*` (`join(import.meta.dirname, 'apps/*')`) means every app in that directory; SSSB's
// own repository lints both of its apps that way.
//
// It returns the base config an app needs (JavaScript, TypeScript, React, hooks, a11y and Next, with the carve-outs
// for CommonJS files and migrations, and Prettier's turn-offs last) and every app-side fence, each a rule with an id
// of its own, so nothing an adopter writes after it in an ordinary `no-restricted-imports` or
// `no-restricted-syntax` block can replace a fence. What CAN change one (turning an sssb/* rule off, a later block's
// `ignores`, a nested config file) is what `sssb check-fences` compares against this preset.
//
// It is async because it reads the app's own `lint-exceptions.mjs` (below), an ES module. It also reads the app's
// `package.json` for the vendor SDKs the app's own adapters wrap (`"sssb": { "vendors": [...] }`, below).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import js from '@eslint/js'
import nextPlugin from '@next/eslint-plugin-next'
import prettierConfig from 'eslint-config-prettier'
import jsxA11y from 'eslint-plugin-jsx-a11y'
import reactPlugin from 'eslint-plugin-react'
import reactHooksPlugin from 'eslint-plugin-react-hooks'
import typescriptEslint from 'typescript-eslint'
import { SRC_EXT, STORY_FILES, TEST_FILES, vendorEntryShapes, vendorEntrySource } from './patterns.js'

const VENDOR_ENTRY = new RegExp(vendorEntrySource)

// APP-OWNED LINT EXCEPTIONS. A fence that takes named exceptions should not make an adopter edit SSSB's config, so
// each app lists its own in `lint-exceptions.mjs` at its root, by path relative to the app, and the preset reads it.
// The file's default export maps a rule id to entries of `{ file, reason }`; only the rules in APP_EXCEPTION_RULES
// take one.
//
// Each entry names ONE existing file under the app's src/ and says why. Anything else fails the config load, naming
// the app's file and the entry: a glob, a directory, a path out of the app, a missing reason, a rule that takes no
// exceptions, or a file that no longer exists. So an exception cannot quietly widen or outlive the file it names (one
// that outlives its NEED is still the app's to delete). The path is matched literally (a Next route's `[locale]` is
// not a glob).
const APP_EXCEPTION_RULES = ['sssb/no-raw-db-handle']
// The backslash is a glob special too: it escapes the character after it, so a literal one must be escaped itself,
// or a name holding one would match a different path (a directory read from disk may have one on POSIX).
const GLOB_SPECIALS = /[\\*?[\]{}()!+@#]/g

/**
 * One app's exceptions, as `ignores` entries relative to the app (glob specials escaped), by rule id.
 * @param {string} appDir
 * @returns {Promise<Record<string, string[]>>}
 */
export async function loadAppLintExceptions(appDir) {
    const ignoresByRule = Object.fromEntries(APP_EXCEPTION_RULES.map((rule) => [rule, []]))
    const source = join(appDir, 'lint-exceptions.mjs')
    if (!existsSync(source)) return ignoresByRule
    const fail = (why) => {
        throw new Error(`${source}: ${why}`)
    }
    // Keyed by the file's mtime, so when a config runs again in one process it reads the file as it is now, not the
    // module it cached the first time. ESLint re-runs a config only when the config file itself changes, so an
    // editor's lint server still needs a restart to see an edit to lint-exceptions.mjs.
    const { default: exceptions } = await import(`${pathToFileURL(source).href}?mtime=${statSync(source).mtimeMs}`)
    if (!exceptions || typeof exceptions !== 'object' || Array.isArray(exceptions)) {
        fail('its default export must be an object mapping a rule id to its entries')
    }
    for (const [rule, entries] of Object.entries(exceptions)) {
        if (!APP_EXCEPTION_RULES.includes(rule)) {
            fail(`\`${rule}\` takes no app exceptions (only ${APP_EXCEPTION_RULES.join(', ')} does)`)
        }
        if (!Array.isArray(entries)) fail(`\`${rule}\` must map to an array of { file, reason } entries`)
        for (const entry of entries) {
            const { file, reason } = entry ?? {}
            if (typeof file !== 'string' || file.trim() === '') fail(`an entry under \`${rule}\` names no file`)
            if (/[*?]/.test(file)) fail(`\`${file}\` is a glob: an exception names one file`)
            if (!file.startsWith('src/') || file.includes('\\') || file.split('/').includes('..')) {
                fail(`\`${file}\` must be a path under the app's src/, relative to the app, with / separators`)
            }
            const target = join(appDir, file)
            if (!existsSync(target) || !statSync(target).isFile()) {
                fail(`\`${file}\` names no file: an exception names one existing file, never a directory`)
            }
            if (typeof reason !== 'string' || reason.trim() === '') fail(`\`${file}\` needs a reason`)
            ignoresByRule[rule].push(file.replace(GLOB_SPECIALS, '\\$&'))
        }
    }
    return ignoresByRule
}

// THE APP'S OWN VENDORS. An adapter the app owns (docs/recipes/app-owned-adapter.md) wraps a vendor SDK SSSB's list
// does not name, and the app adds it to the ban in its own package.json: `"sssb": { "vendors": ["stripe", "stripe/*"] }`,
// each entry a package name, one followed by `/*`, or a whole scope (vendorEntrySource, the shapes both halves of the
// ban read alike; the rules' schema makes the same test). A file, not a `configs.app` option, so `sssb check-fences`
// reads the same list the preset does and compares the rules' options EXACTLY: a later block that sets the vendor
// rules' options for some directory, replacing the app's list there, shows up as options the preset does not set. A
// pattern that starts with `!` is refused by name: in gitignore syntax it is a negation, and it would take a vendor OFF
// SSSB's list.
/**
 * The app's own vendor patterns, from its package.json's `sssb.vendors`; [] when it names none.
 * @param {string} appDir
 * @returns {string[]}
 */
export function loadAppVendors(appDir) {
    const manifest = join(appDir, 'package.json')
    if (!existsSync(manifest)) return []
    const vendors = JSON.parse(readFileSync(manifest, 'utf8')).sssb?.vendors
    if (vendors === undefined) return []
    const fail = (why) => {
        throw new Error(`${manifest}: sssb.vendors ${why}`)
    }
    if (!Array.isArray(vendors)) fail('must be a list of package patterns, such as ["stripe", "stripe/*"]')
    for (const vendor of vendors) {
        if (typeof vendor !== 'string' || vendor.trim() === '' || vendor !== vendor.trim()) {
            fail(`holds ${JSON.stringify(vendor)}: each entry is a package pattern, such as "stripe" or "stripe/*"`)
        }
        if (vendor.startsWith('!')) {
            fail(
                `holds ${JSON.stringify(vendor)}: a leading ! un-bans a vendor, and the app's list only adds to SSSB's`,
            )
        }
        if (!VENDOR_ENTRY.test(vendor)) {
            fail(
                `holds ${JSON.stringify(vendor)}: each entry is ${vendorEntryShapes}, the shapes import() is fenced ` +
                    'by as well as an import declaration',
            )
        }
    }
    return vendors
}

/**
 * Where the preset's blocks are anchored, and the apps under it: `{ basePath, prefix, apps }`, where `prefix` is
 * prepended to every app-relative glob and `apps` lists each app's directory and its prefix. The package preset
 * (./package-config.js) reads its root the same way, `what` naming it in the error.
 * @param {string} root
 * @param {'app' | 'package'} [what]
 */
export function resolveRoot(root, what = 'app') {
    if (typeof root !== 'string' || !isAbsolute(root)) {
        const anchor =
            what === 'app'
                ? "(import.meta.dirname from the app's eslint.config.mjs)"
                : "(join(import.meta.dirname, 'packages/*') from the workspace root's eslint.config.mjs)"
        throw new Error(
            `@sssb/eslint-plugin: configs.${what}({ root }) takes the ${what}'s directory as an ABSOLUTE path ` +
                `${anchor}, not ${JSON.stringify(root)}: a relative root would be relative to wherever ESLint was ` +
                'started.',
        )
    }
    if (basename(root) !== '*') return { basePath: root, prefix: '', apps: [{ dir: root, prefix: '' }] }
    const parent = dirname(root)
    if (parent.includes('*')) throw new Error(`@sssb/eslint-plugin: only a last segment of \`*\` is a glob (${root})`)
    const apps = existsSync(parent)
        ? readdirSync(parent, { withFileTypes: true })
              .filter((entry) => entry.isDirectory())
              .map((entry) => entry.name)
              .sort()
              .map((name) => ({
                  dir: join(parent, name),
                  // The directory's name is matched literally, as an exception's file is.
                  prefix: `${name.replace(GLOB_SPECIALS, '\\$&')}/`,
              }))
        : []
    return { basePath: parent, prefix: '*/', apps }
}

/**
 * `dir` as a glob Next's `settings.next.rootDir` matches to exactly that directory. Next replaces every backslash with
 * a slash before fast-glob reads it, so a backslash escape becomes a path separator; a one-character class (`[(]`)
 * survives. `!` stays as it is: `[!]` would be a negated class, and a `!` past the start of a pattern is literal.
 * @param {string} dir
 */
const nextRootDir = (dir) => dir.replace(/[*?{}()+@#[\]]/g, (char) => `[${char}]`)

// Next loads its config from these four names and no other (CONFIG_FILES in next's shared/lib/constants).
const NEXT_CONFIG = 'next.config.{ts,mts,js,mjs}'
// The files that legitimately reach a vendor directly, under an app prefix: Next's config, the contract tests, and the
// app's deployment (`infra/`, a CDK project of its own beside the app, never on its module graph; ADR-0014, D8).
const carveOuts = (prefix) => [`${prefix}${NEXT_CONFIG}`, `${prefix}tests/contract/**`, `${prefix}infra/**`]

/**
 * @param {import('eslint').ESLint.Plugin} plugin the one plugin object (./index.js)
 * @param {{ root: string }} options
 * @returns {Promise<import('eslint').Linter.Config[]>}
 */
export async function appConfig(plugin, options = /** @type {any} */ ({})) {
    const { root, ...rest } = options
    if (Object.keys(rest).length > 0) {
        throw new Error(
            `@sssb/eslint-plugin: configs.app takes { root } and nothing else, not ${Object.keys(rest).join(', ')}: ` +
                'an app\'s own vendor SDKs go in its package.json, as "sssb": { "vendors": [...] }',
        )
    }
    const { basePath, prefix: P, apps } = resolveRoot(root)
    const exceptions = { 'sssb/no-raw-db-handle': [] }
    for (const app of apps) {
        const loaded = await loadAppLintExceptions(app.dir)
        for (const [rule, files] of Object.entries(loaded)) {
            exceptions[rule].push(...files.map((file) => `${app.prefix}${file}`))
        }
    }
    const src = (dir) => `${P}src/${dir}`
    // Every file under each app-relative directory, every extension; '' is the whole app.
    const files = (...dirs) => dirs.map((dir) => `${P}${dir ? `${dir}/` : ''}**/*.${SRC_EXT}`)
    const sssb = { sssb: plugin }
    /** @type {(name: string, block: import('eslint').Linter.Config) => import('eslint').Linter.Config} */
    const at = (name, block) => ({ ...block, name: `sssb/app/${name}`, basePath })

    return [
        at('ignores', {
            // Build and test output, at the app's root only: the same names deeper in the app (`src/coverage/`) are
            // source a route can import, and fenced like any other.
            ignores: [
                '**/node_modules/**',
                `${P}.next/**`,
                `${P}.data/**`,
                `${P}next-env.d.ts`,
                `${P}.ladle/dist/**`,
                `${P}dist-demo/**`,
                `${P}test-results/**`,
                `${P}playwright-report/**`,
                `${P}coverage/**`,
                `${P}infra/cdk.out/**`,
                // What Panda 2's codegen writes there (`.js` and `.d.ts`, its default `outExtension`): a hand-written
                // `.ts`, `.mjs` or any other extension in that directory is fenced like any other module. A
                // hand-written `.js` is not, since it has the extension of Panda's own output.
                `${src('styles/generated')}/**/*.{js,d.ts}`,
            ],
        }),

        // ---- the base config ---------------------------------------------------------------------------------
        at('js', js.configs.recommended),
        // typescript-eslint's `configs.recommended` is a getter that records the calling config file's directory as a
        // candidate tsconfigRootDir, and its parser refuses to guess once there are two (a workspace-root config and an
        // app's own, loaded by one ESLint run). So the preset reads the same objects from the raw plugin, which records
        // nothing, and names the root itself.
        ...typescriptEslint.plugin.configs['flat/recommended'].map((block, i) => at(`typescript-${i}`, block)),
        at('typescript-root', { languageOptions: { parserOptions: { tsconfigRootDir: basePath } } }),
        at('commonjs', {
            files: ['**/*.cjs'],
            languageOptions: {
                sourceType: 'commonjs',
                globals: { module: 'writable', require: 'readonly', __dirname: 'readonly', process: 'readonly' },
            },
        }),
        // Kysely migrations are conventionally typed Kysely<any> (the schema evolves under them).
        at('migrations', { files: ['**/migrations/**/*.ts'], rules: { '@typescript-eslint/no-explicit-any': 'off' } }),
        // Every extension: sssb/no-jsx-literals runs react's rule, and a `.mjs` screen renders copy too.
        at('react', {
            files: [`**/*.${SRC_EXT}`],
            plugins: { react: reactPlugin, 'react-hooks': reactHooksPlugin, 'jsx-a11y': jsxA11y },
            rules: {
                ...reactPlugin.configs.recommended.rules,
                ...reactPlugin.configs['jsx-runtime'].rules,
                ...reactHooksPlugin.configs.recommended.rules,
                ...jsxA11y.configs.recommended.rules,
                'react/prop-types': 'off',
            },
            // Explicit version: eslint-plugin-react's 'detect' path uses context.getFilename, which ESLint 10
            // removed. Bump alongside React upgrades.
            settings: { react: { version: '19.2' } },
        }),
        at('next', {
            files: files('src'),
            plugins: { '@next/next': nextPlugin },
            rules: nextPlugin.configs.recommended.rules,
            // Where Next's rules look for each app's `app/` and `pages/` (`no-html-link-for-pages`): the apps, not the
            // directory ESLint runs from, which from the workspace root has neither, and warns "Pages directory cannot
            // be found". Each is a glob to Next (fast-glob), which turns every backslash into a slash first, so a
            // special character in a path is escaped as a one-character class instead (nextRootDir).
            settings: { next: { rootDir: apps.map((app) => nextRootDir(app.dir)) } },
        }),

        // ---- the fences ----------------------------------------------------------------------------------------
        // THE TENANCY BAN (ADR-0004), deny-by-default: no module in the app's src/ or config/ takes the raw db handle,
        // so every tenant-scoped query goes through withTenant and RLS tenant context is always set. A directory nobody
        // has thought of yet is inside, and what needs the raw client is a named exception in the app's
        // lint-exceptions.mjs, with a reason. config/ is on the module graph too (src/ imports it), and nothing outside
        // the two is (sssb/no-unfenced-import, below). Tests are exempt (a test resolving seed ids by slug to arrange a case
        // is not a request path), except a route's or a screen's, which drives the code a request runs (the next
        // block).
        at('tenancy', {
            files: files('src', 'config'),
            ignores: [TEST_FILES, ...exceptions['sssb/no-raw-db-handle']],
            plugins: sssb,
            rules: { 'sssb/no-raw-db-handle': 'error' },
        }),
        at('tenancy-in-screen-tests', {
            files: ['app', 'components', 'demo-static'].map((dir) => `${src(dir)}/${TEST_FILES}`),
            ignores: exceptions['sssb/no-raw-db-handle'],
            plugins: sssb,
            rules: { 'sssb/no-raw-db-handle': 'error' },
        }),
        // PARAMS CENTRALIZATION: process.env is read ONLY inside an app's own real adapters (and SSSB's). Every other
        // module imports the resolved value: the app's config/params.ts for deployment params, isSimulated/isDemoMode
        // from @sssb/kit/adapters for the run mode. config/ too: params.ts records names and placeholders and never
        // reads the environment, and without it the directory beside src/ was the obvious place for a helper that
        // hands the registry its own reading of APP_MODE. Exempt: real/, Next's two instrumentation hooks under the
        // default pageExtensions (NEXT_PUBLIC_* needs literal inlining; `instrumentation-helpers.ts` is an ordinary
        // module), and tests (which set APP_DATA_DIR for isolation). The app-root tool configs (Playwright, Vite,
        // Ladle) may read it.
        at('process-env', {
            files: files('src', 'config'),
            ignores: [`${src('adapters/real')}/**`, `${src('instrumentation{,-client}')}.{ts,tsx,js,jsx}`, TEST_FILES],
            plugins: sssb,
            rules: { 'sssb/no-process-env': 'error' },
        }),
        // The visitor's origin and address (safeinsights/sssb#131, #132): through @sssb/kit/adapters/edge-headers, never
        // `request.url`'s origin or a forwarded header, in every module of src/ but its tests, which build the requests
        // they send. Behind SssbApp the one names the server's own bind address and the other holds what the visitor
        // wrote. config/ too, as for the tenancy ban.
        at('request-origin', {
            files: files('src', 'config'),
            ignores: [TEST_FILES],
            plugins: sssb,
            rules: { 'sssb/no-raw-request-origin': 'error' },
        }),
        // THE FENCES' EDGE (safeinsights/sssb#336): the three fences above hold in src/ and config/, and the vendor and
        // real-adapter bans spare infra/ and tests/contract/. A module in src/ or config/ imports no code of the app from
        // outside the two, so nothing unfenced (a `lib/`, infra/, tests/, a root tool config) can do what they forbid and
        // hand the result to a route. Tests and stories are not on a request's path and may import their helpers.
        at('unfenced-import', {
            files: files('src', 'config'),
            ignores: [TEST_FILES, STORY_FILES],
            plugins: sssb,
            rules: { 'sssb/no-unfenced-import': 'error' },
        }),
        // An app's REAL adapters read their own configuration from process.env, but never the run mode.
        at('run-mode', {
            files: files('src/adapters/real'),
            ignores: [TEST_FILES],
            plugins: sssb,
            rules: { 'sssb/no-run-mode-env': 'error' },
        }),
        // Accessible names, placeholders, titles and alt text are copy (ADR-0008). Routes, screens and the adapters
        // directory, where a real-mode-only component (a vendor widget) or a fake renders copy. Stories render
        // fixtures, not shipped copy.
        at('a11y-copy', {
            files: files('src/app', 'src/components', 'src/adapters'),
            ignores: [TEST_FILES, STORY_FILES],
            plugins: sssb,
            rules: { 'sssb/no-literal-a11y-copy': 'error' },
        }),
        // i18n: UI code holds no hard-coded strings (ADR-0008). demo-static is included: the `file://` shell and the
        // app's static twin are user-visible UI that ships to whoever is handed dist-demo/index.html.
        at('jsx-literals', {
            files: files('src/app', 'src/components', 'src/demo-static', 'src/adapters'),
            plugins: sssb,
            rules: { 'sssb/no-jsx-literals': 'error' },
        }),
        // THE PORTS BOUNDARY: vendor SDKs only in the app's real adapters (ADR-0012, addendum 2026-11-16), in every
        // file of the app, not only src/: `config/app.ts` is on the runtime module graph and `config/params.ts` is
        // imported by `next.config.ts`. The three carve-outs (carveOuts) are the only files that legitimately reach a
        // vendor directly, and all three are outside the request path: `next.config.*` composes the Sentry BUILD plugin
        // (`withSentryConfig`), a bundler wrapper rather than an SDK call (ADR-0010); `tests/contract/**` drives real
        // Postgres through `pg` on purpose, which IS the anti-drift proof; `infra/**` is the app's deployment, a CDK
        // project that runs at synth. The registry and fakes are NOT carved out:
        // they are what keep `pnpm dev` hermetic, so they keep the ban.
        //
        // SSSB's list holds for every app, an app directory not yet created included. An app that names its own vendors
        // (loadAppVendors) gets a second block after it, over that app's files alone, whose options carry the app's list:
        // a later block's options replace an earlier one's for the files both match.
        at('vendor', {
            files: files(''),
            ignores: [`${src('adapters/real')}/**`, ...carveOuts(P)],
            plugins: sssb,
            rules: { 'sssb/no-vendor-import': 'error', 'sssb/no-dynamic-vendor-import': 'error' },
        }),
        ...apps.flatMap((app) => {
            const vendors = loadAppVendors(app.dir)
            if (vendors.length === 0) return []
            const A = app.prefix
            const ban = ['error', { vendors }]
            return [
                at(`vendor/${A ? A.slice(0, -1) : 'app'}`, {
                    files: [`${A}**/*.${SRC_EXT}`],
                    ignores: [`${A}src/adapters/real/**`, ...carveOuts(A)],
                    plugins: sssb,
                    rules: { 'sssb/no-vendor-import': ban, 'sssb/no-dynamic-vendor-import': ban },
                }),
            ]
        }),
        // Hermetic dev, everywhere in the app but its deployment, which is not app source.
        at('next-font', {
            files: files(''),
            ignores: [`${P}infra/**`],
            plugins: sssb,
            rules: { 'sssb/no-next-font-google': 'error' },
        }),
        // Outside the adapters directory, the app's real adapters are reached through its registry. The same three
        // carve-outs as the vendor ban.
        at('real-adapters-via-registry', {
            files: files(''),
            ignores: [`${src('adapters')}/**`, ...carveOuts(P)],
            plugins: sssb,
            rules: { 'sssb/no-real-adapter-import': 'error' },
        }),
        // SSSB's real adapters load their vendor SDK, so they are reached only by import(), deny-by-default over every
        // file of the app, tests and stories included: a module outside src/ (a `lib/`, a test helper, a script) could
        // otherwise re-export one into src/ with every check green. Ignored where the vendor ban is: the app's own real
        // adapters, which may build on one as they import a vendor, and the three carve-outs.
        at('kit-real-adapters-by-import', {
            files: files(''),
            ignores: [`${src('adapters/real')}/**`, ...carveOuts(P)],
            plugins: sssb,
            rules: { 'sssb/no-kit-real-adapter-import': 'error' },
        }),
        // Inside it, the registry and the fakes: no static import of real/ (the registry's import() is the only way
        // in).
        at('registry-and-fakes', {
            files: files('src/adapters'),
            ignores: [`${src('adapters/real')}/**`],
            plugins: sssb,
            rules: { 'sssb/no-static-real-adapter-import': 'error' },
        }),
        // ...and only the registry loads real/ dynamically. The registry is `index.ts` and nothing else, as the
        // recipe names it: an `index.mjs` beside it is one more module that may not load real/. Stories keep it: a
        // fake's story that did `import('../real/kv')` would put the vendor SDK in the workshop.
        at('only-the-registry-loads-real', {
            files: files('src/adapters'),
            ignores: [`${src('adapters/real')}/**`, `${src('adapters')}/index.ts`, TEST_FILES],
            plugins: sssb,
            rules: { 'sssb/no-dynamic-real-adapter-import': 'error' },
        }),
        // @sssb/kit ships its source, so a path into the package (`../node_modules/@sssb/kit/src/…`) reaches any of its
        // internals past the exports map, and so does any path through node_modules. Every file of the app: a test or a
        // script is as able to reach one as a route.
        at('no-path-into-kit', {
            files: files(''),
            plugins: sssb,
            rules: { 'sssb/no-path-into-kit': 'error' },
        }),
        // An audit-list check is awaited (safeinsights/sssb#1012): `canReadAuditList(user)` answers with a promise, which
        // `!` and a callback's return test as truthy without a word from the compiler. Every module of src/ and config/.
        at('await-audit-list-check', {
            files: files('src', 'config'),
            // Tests are exempt: one that forgets the await asserts on a promise and fails, and `await
            // expect(check(user)).resolves.toBe(true)` is the idiom.
            ignores: [TEST_FILES],
            plugins: sssb,
            rules: { 'sssb/await-audit-list-check': 'error' },
        }),
        // No raw mkdtemp in tests: every unit test, and everything under tests/ (Playwright's default testMatch picks
        // up `.spec.mjs` and `.test.js`, and a support helper can be either).
        at('no-direct-mkdtemp', {
            files: [`${P}${TEST_FILES}`, ...files('tests')],
            plugins: sssb,
            rules: { 'sssb/no-direct-mkdtemp': 'error' },
        }),

        at('prettier', prettierConfig),
    ]
}
