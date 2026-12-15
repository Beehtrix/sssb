// THE PACKAGE PRESET: `await sssb.configs.package({ root })` (safeinsights/sssb#560). A workspace package of the
// adopter's own (`packages/shared`, imported by an app as `@acme/shared`) is on the app's module graph as surely as the
// app's src/ is, and `sssb/no-unfenced-import` lets an app import one by its name. So the package gets the fences an
// app's src/ has, from the workspace root's eslint.config.mjs:
//
//     import { join } from 'node:path'
//     import sssb from '@sssb/eslint-plugin'
//     export default [...myRootBlocks, ...(await sssb.configs.package({ root: join(import.meta.dirname, 'packages/*') }))]
//
// `root` is read as the app preset reads it (./app-config.js, resolveRoot): an ABSOLUTE path, one package's directory
// or, with a last segment of `*`, every package in a directory. Every block carries `basePath`, and its globs are
// relative to the package.
//
// What differs from an app, and why:
//  - EVERY file of the package is fenced, not a src/ and a config/: an app is reached through Next's routes, under
//    src/, but a package is reached through its `main` or `exports`, which may name any of its files. Its tests
//    (`*.test.{ts,tsx}`, what Vitest picks up) and stories are spared what an app's are spared, and so are its root's
//    tool configs (`vitest.config.ts`) the process.env fence. A module of the package that loads one of those is
//    refused (`sssb/no-unfenced-import`, `{ scope: 'package' }`), as is a path beside the package or into a `dist/` or
//    `coverage/` beside one of its package.json files (its root's are ignored), and a name or alias that lands where no
//    fence holds (anywhere in an app, the workspace root's files, a member the root names in `sssb.unfencedPackages`,
//    a package's `coverage/` or tool config).
//  - NO real adapters: the vendor ban holds in every file, `src/adapters/real/` included. A vendor SDK is wrapped by
//    an app's own adapter, behind the app's registry, which picks the fake in simulated mode; a package has no run
//    mode of its own to pick with. A shared package holds the port (the interface) and the fakes, never the SDK.
//    (Conservative: allowing a carve-out later loosens nothing anyone relies on; taking one away would break them.)
//  - NO exceptions: the raw db handle is refused in every module of a package, and a package's `lint-exceptions.mjs`
//    is refused by name rather than silently ignored. What truly needs the raw client stays in an app, named in the
//    app's own lint-exceptions.mjs.
//  - The copy rules (sssb/no-jsx-literals, sssb/no-literal-a11y-copy) and Next's rules are an app's: a package is
//    fenced for what reaches a request (the database, the environment, the visitor's origin, vendors, SSSB's real
//    adapters), not for how its UI is written.
// A package's own vendors go in its own package.json, `"sssb": { "vendors": [...] }`, as an app's do.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import js from '@eslint/js'
import prettierConfig from 'eslint-config-prettier'
import typescriptEslint from 'typescript-eslint'
import { loadAppVendors, resolveRoot } from './app-config.js'
import { SRC_EXT, STORY_FILES, TEST_FILES } from './patterns.js'

/**
 * @param {import('eslint').ESLint.Plugin} plugin the one plugin object (./index.js)
 * @param {{ root: string }} options
 * @returns {Promise<import('eslint').Linter.Config[]>}
 */
export async function packageConfig(plugin, options = /** @type {any} */ ({})) {
    const { root, ...rest } = options
    if (Object.keys(rest).length > 0) {
        throw new Error(
            `@sssb/eslint-plugin: configs.package takes { root } and nothing else, not ${Object.keys(rest).join(', ')}: ` +
                'a package\'s own vendor SDKs go in its package.json, as "sssb": { "vendors": [...] }',
        )
    }
    const { basePath, prefix: P, apps: packages } = resolveRoot(root, 'package')
    for (const pkg of packages) {
        const exceptions = join(pkg.dir, 'lint-exceptions.mjs')
        if (existsSync(exceptions)) {
            throw new Error(
                `${exceptions}: a workspace package takes no lint exceptions. Keep what needs the raw db handle in an ` +
                    "app, named in the app's own lint-exceptions.mjs.",
            )
        }
    }
    const all = [`${P}**/*.${SRC_EXT}`]
    // A tool config at a package's root: `vitest.config.ts`, and any other `<name>.config.<ext>` there.
    const TOOL_CONFIGS = `${P}*.config.{ts,mts,cts,js,mjs,cjs}`
    const sssb = { sssb: plugin }
    /** @type {(name: string, block: import('eslint').Linter.Config) => import('eslint').Linter.Config} */
    const at = (name, block) => ({ ...block, name: `sssb/package/${name}`, basePath })

    return [
        at('ignores', {
            // Build and test output, at the package's root only, as for an app.
            ignores: ['**/node_modules/**', `${P}dist/**`, `${P}coverage/**`],
        }),

        // ---- the base config: what parses a package's files ---------------------------------------------------
        at('js', js.configs.recommended),
        // The raw plugin's configs, as the app preset reads them (./app-config.js says why).
        ...typescriptEslint.plugin.configs['flat/recommended'].map((block, i) => at(`typescript-${i}`, block)),
        at('typescript-root', { languageOptions: { parserOptions: { tsconfigRootDir: basePath } } }),
        at('commonjs', {
            files: ['**/*.cjs'],
            languageOptions: {
                sourceType: 'commonjs',
                globals: { module: 'writable', require: 'readonly', __dirname: 'readonly', process: 'readonly' },
            },
        }),

        // ---- the fences: every file of the package --------------------------------------------------------------
        // The raw db handle, process.env and the visitor's own origin, as in an app's src/ (./app-config.js), with no
        // named exceptions and no instrumentation hooks. Tests are spared, as an app's are.
        at('tenancy', {
            files: all,
            ignores: [TEST_FILES],
            plugins: sssb,
            rules: { 'sssb/no-raw-db-handle': 'error' },
        }),
        // A tool config at the package's root (`vitest.config.ts`) may read it, as an app's root tool configs may; no
        // module of the package loads one (sssb/no-unfenced-import), so it reaches no request.
        at('process-env', {
            files: all,
            ignores: [TEST_FILES, TOOL_CONFIGS],
            plugins: sssb,
            rules: { 'sssb/no-process-env': 'error' },
        }),
        at('request-origin', {
            files: all,
            ignores: [TEST_FILES],
            plugins: sssb,
            rules: { 'sssb/no-raw-request-origin': 'error' },
        }),
        // THE FENCES' EDGE: no module of the package loads code beside it by a path, a test, story or tool config of its
        // own, or by a name or alias that lands where no fence holds. A workspace package it imports by name is fenced in its own
        // right.
        at('unfenced-import', {
            files: all,
            ignores: [TEST_FILES, STORY_FILES, TOOL_CONFIGS],
            plugins: sssb,
            rules: { 'sssb/no-unfenced-import': ['error', { scope: 'package' }] },
        }),
        // Vendor SDKs: in no file of the package, its tests and an `adapters/real/` included (the header says why).
        at('vendor', {
            files: all,
            plugins: sssb,
            rules: { 'sssb/no-vendor-import': 'error', 'sssb/no-dynamic-vendor-import': 'error' },
        }),
        ...packages.flatMap((pkg) => {
            const vendors = loadAppVendors(pkg.dir)
            if (vendors.length === 0) return []
            const ban = ['error', { vendors }]
            return [
                at(`vendor/${pkg.prefix ? pkg.prefix.slice(0, -1) : 'package'}`, {
                    files: [`${pkg.prefix}**/*.${SRC_EXT}`],
                    plugins: sssb,
                    rules: { 'sssb/no-vendor-import': ban, 'sssb/no-dynamic-vendor-import': ban },
                }),
            ]
        }),
        at('next-font', { files: all, plugins: sssb, rules: { 'sssb/no-next-font-google': 'error' } }),
        // SSSB's real adapters load their vendor SDK: reached only by import(), when !isSimulated, as in an app.
        at('kit-real-adapters-by-import', {
            files: all,
            plugins: sssb,
            rules: { 'sssb/no-kit-real-adapter-import': 'error' },
        }),
        at('no-path-into-kit', { files: all, plugins: sssb, rules: { 'sssb/no-path-into-kit': 'error' } }),
        at('no-direct-mkdtemp', {
            files: [`${P}${TEST_FILES}`, `${P}tests/**/*.${SRC_EXT}`],
            plugins: sssb,
            rules: { 'sssb/no-direct-mkdtemp': 'error' },
        }),

        at('prettier', prettierConfig),
    ]
}
