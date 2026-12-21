// @ts-check
// `sssb check-real-env`: the `dev:real` preflight. Prints exactly which cutover items the real adapters' environment
// still lacks, instead of letting the server crash on its first request. After a pass it prints the framework's
// `realEnvNotices()` too, advisory lines on optional settings (a `notice:` each), which never change the exit code.
// Nothing leaves the machine, unless `--network` asks: then, after a pass, the Clerk instance is asked what only it
// knows (../clerk-preflight.js), and a required second factor it cannot enrol fails the command.
//
// THROUGH esbuild, NOT tsx OR NODE (ADR-0014 part 2). @sssb/kit ships TypeScript source, and Node refuses to strip
// types from a file under node_modules, so the framework is bundled first. The bundle holds the framework and every
// file outside node_modules: the app's own source (its seam, and what the seam imports through the app's `@/` alias)
// and any workspace package the seam reaches, which is TypeScript source too and may itself import the framework.
// Every package under node_modules stays EXTERNAL, imported by the absolute path esbuild resolved it to from the file
// that imports it, so a framework dependency loads from the framework's own node_modules as it would in the app.
//
// THE FRAMEWORK IS THE APP'S (rule 4). The entry imports the framework by the real paths the shared resolver
// returns from the app's directory; every bare `@sssb/kit` specifier is resolved and checked the same way; and every
// bundled input and every external that is framework source (its nearest package.json is `@sssb/kit`, wherever it
// sits, a copy of the framework's tree included) must be the app's own instance. The seam is
// passed explicitly (`@sssb/app-config` aliased to the app's `src/app-config`), as every SSSB builder passes it:
// in an adopter's app that is redundant with the seam link, and in SSSB's repository it is the only way, since there
// the fallback would be the repo's tsconfig mapping to the framework's test fixture (ADR-0014 part 1).
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { takeAppDir, takeFlag, UsageError } from '../app.js'
import { assertAppsKitFile, assertNoForeignFramework, isFrameworkFile, resolveAppsKit } from '../kit.js'

const NODE_MODULES = `${path.sep}node_modules${path.sep}`
/**
 * esbuild's loader for a source file, by its extension.
 * @param {string} file
 * @returns {'ts' | 'tsx' | 'js' | 'jsx'}
 */
function loaderFor(file) {
    const ext = path.extname(file).replace(/^\.[cm]?/, '.')
    return ext === '.tsx' ? 'tsx' : ext === '.ts' ? 'ts' : ext === '.jsx' ? 'jsx' : 'js'
}

/** The app's server-only seam module (`src/app-config/server.ts`), which the check replaces with an empty one. */
const SERVER_SEAM = /^@sssb\/app-config\/server$/
const SERVER_SEAM_NS = 'sssb-empty-server-seam'

/** The in-memory entry's name, as the metafile lists it. */
const ENTRY = 'sssb-check-real-env.ts'

/**
 * What `--network` adds to the bundle's entry: its imports and the code that runs after a pass. The host is derived,
 * and reverification read, by the app's own framework, from the module the real auth adapter reads them with. The
 * second factor counts as required by the environment or by the app's `config/params.ts`.
 * @param {string} appDir
 * @param {string} realIndex
 */
function networkEntry(appDir, realIndex) {
    const reverification = path.join(path.dirname(realIndex), 'clerk-reverification.ts')
    if (!existsSync(reverification))
        throw new UsageError(
            'sssb check-real-env --network: this @sssb/kit has no adapters/real/clerk-reverification.ts to read the ' +
                'Clerk instance with: upgrade @sssb/kit and @sssb/tools together',
        )
    const params = path.join(appDir, 'config', 'params.ts')
    const preflight = fileURLToPath(new URL('../clerk-preflight.js', import.meta.url))
    return {
        imports: [
            `import { frontendApiOf, reverificationIn } from ${JSON.stringify(assertAppsKitFile(appDir, reverification))}`,
            `import { clerkPreflight, secondFactorRequired } from ${JSON.stringify(preflight)}`,
            existsSync(params)
                ? `import * as config from ${JSON.stringify(params)}`
                : 'const config: Record<string, any> = {}',
        ],
        // CommonJS has no top-level await, so the verdict sets the exit code when it arrives.
        after: [
            // Failed until the verdict says otherwise: a process that ends with the read unanswered has not passed.
            '    process.exitCode = 1',
            '    void clerkPreflight({',
            "        host: frontendApiOf(process.env['NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY']),",
            '        required: secondFactorRequired(',
            "            process.env['AUTH_SECOND_FACTOR'],",
            "            (config as Record<string, any>)['params']?.auth?.secondFactor,",
            '        ),',
            '        fetch: globalThis.fetch,',
            '        reverificationIn,',
            '    }).then(({ passed, notices, failures }) => {',
            "        for (const line of passed) console.log('clerk: ' + line)",
            "        for (const line of notices) console.log('notice: ' + line)",
            "        for (const line of failures) console.error('clerk: ' + line)",
            '        process.exitCode = failures.length > 0 ? 1 : 0',
            '    })',
        ],
    }
}

/** @param {string[]} args */
export async function run(args) {
    const appDir = realpathSync(takeAppDir(args))
    const network = takeFlag(args, '--network')
    if (args.length > 0) throw new UsageError('usage: sssb check-real-env [--app <dir>] [--network]')
    const seam = path.join(appDir, 'src', 'app-config')
    if (!existsSync(seam)) throw new UsageError(`sssb check-real-env: ${appDir} has no seam at src/app-config`)
    const realIndex = resolveAppsKit(appDir, 'adapters/real/index')
    const errors = resolveAppsKit(appDir, 'ports/errors')
    const asked = network ? networkEntry(appDir, realIndex) : null

    const { build, transform } = await import('esbuild')
    const outDir = mkdtempSync(path.join(tmpdir(), 'sssb-check-real-env-'))
    try {
        const outfile = path.join(outDir, 'preflight.cjs')
        const tsconfig = path.join(appDir, 'tsconfig.json')
        const result = await build({
            stdin: {
                contents: [
                    `import * as real from ${JSON.stringify(realIndex)}`,
                    `import { CutoverPendingError } from ${JSON.stringify(errors)}`,
                    ...(asked?.imports ?? []),
                    'try {',
                    '    real.assertRealEnv()',
                    // `--network` is not the run before `dev:real`, and may yet fail.
                    `    console.log('real-mode env complete${asked ? '' : ': starting dev:real'}')`,
                    // Advisory lines the framework may offer (safeinsights/sssb#192), after a pass and never a failure.
                    // A framework without `realEnvNotices` (the packages move in one version group, but a guard costs
                    // one line) offers none. The lookup is by name, at run time: esbuild warns about any static
                    // mention of an export the framework lacks, `in` guard or not.
                    "    const offered = Object.entries(real).find(([name]) => name === 'realEnvNotices')?.[1]",
                    '    try {',
                    "        const notices = typeof offered === 'function' ? offered() : []",
                    "        for (const notice of notices) console.log('notice: ' + notice)",
                    '    } catch (error) {',
                    // Advice that fails is advice missed, not a failed check.
                    "        console.log('notice: the notices could not be read: ' + (error && error.message))",
                    '    }',
                    ...(asked?.after ?? []),
                    '} catch (error) {',
                    '    if (!(error instanceof CutoverPendingError)) throw error',
                    "    console.error('\\ndev:real is not available yet.\\n')",
                    '    console.error(error.message)',
                    "    console.error('\\nEach item is a row in the cutover checklist, with what unlocks it.\\n')",
                    '    process.exit(1)',
                    '}',
                ].join('\n'),
                resolveDir: appDir,
                sourcefile: ENTRY,
                loader: 'ts',
            },
            absWorkingDir: appDir,
            bundle: true,
            platform: 'node',
            // CommonJS, so every external is a require() with esbuild's interop: the packages left external are
            // loaded by their CommonJS builds where they have one (below), and Node 24 requires an ES-only one.
            format: 'cjs',
            target: 'node22',
            outfile,
            metafile: true,
            logLevel: 'warning',
            ...(existsSync(tsconfig) ? { tsconfig } : {}),
            alias: { '@sssb/app-config': seam },
            plugins: [
                {
                    // The app's server-only seam module holds answers the framework asks for while serving, never
                    // during this check, and it may import the framework's registry, whose top-level await a CommonJS
                    // bundle cannot hold. The framework loads it with `import()`, which esbuild bundles all the same,
                    // so the check gets an empty module in its place.
                    name: 'sssb-no-server-seam',
                    setup(build) {
                        build.onResolve({ filter: SERVER_SEAM }, () => ({ path: 'server', namespace: SERVER_SEAM_NS }))
                        build.onLoad({ filter: /.*/, namespace: SERVER_SEAM_NS }, () => ({
                            contents: 'export {}',
                            loader: 'js',
                        }))
                    },
                },
                {
                    name: 'sssb-bundle-only-the-framework-and-the-app',
                    setup(build) {
                        // The bundle is CommonJS, where `import.meta` is empty, so a bundled file (the framework, the
                        // app, a workspace package) that finds a file beside it with `new URL('./x', import.meta.url)`
                        // or `import.meta.dirname` would break or look in the bundle's temp directory. Each such file is
                        // first transformed with `import.meta` defined as an object holding its own location. A define
                        // replaces expressions, never text inside a string, and covers `import.meta.url`, `.dirname`,
                        // `.filename` and a destructured or bare `import.meta`; `.resolve` and `.env` stay undefined.
                        // TypeScript is stripped here and JSX kept, so the bundle still compiles JSX with the app's
                        // tsconfig.
                        build.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, async (args) => {
                            if (args.path.includes(NODE_MODULES) && !isFrameworkFile(args.path)) return undefined
                            const text = readFileSync(args.path, 'utf8')
                            if (!text.includes('import.meta')) return undefined
                            const loader = loaderFor(args.path)
                            const meta = {
                                url: pathToFileURL(args.path).href,
                                dirname: path.dirname(args.path),
                                filename: args.path,
                            }
                            const { code } = await transform(text, {
                                loader,
                                format: 'esm',
                                jsx: 'preserve',
                                sourcefile: args.path,
                                define: { 'import.meta': JSON.stringify(meta) },
                                logLevel: 'silent',
                            })
                            return { contents: code, loader: loader === 'tsx' || loader === 'jsx' ? 'jsx' : 'js' }
                        })
                        build.onResolve({ filter: /^[^./]/ }, async (args) => {
                            if (args.pluginData === 'sssb-inner') return undefined
                            const resolved = await build.resolve(args.path, {
                                kind: args.kind,
                                importer: args.importer,
                                resolveDir: args.resolveDir,
                                pluginData: 'sssb-inner',
                            })
                            if (resolved.errors.length > 0) return { errors: resolved.errors }
                            if (resolved.external) return { path: resolved.path, external: true }
                            if (args.path === '@sssb/kit' || args.path.startsWith('@sssb/kit/')) {
                                return { path: assertAppsKitFile(appDir, resolved.path) }
                            }
                            const real = realpathSync(resolved.path)
                            if (!real.includes(NODE_MODULES)) return { path: real }
                            // An external package is loaded by plain Node, so it gets the entry Node can load: the
                            // `require` build where the package has one. Some packages' ES builds are written for
                            // bundlers only (@clerk/nextjs's imports directories, which Node refuses), and a CommonJS
                            // build resolves its own dependencies with Node's resolver from where it sits.
                            const required = await build.resolve(args.path, {
                                kind: 'require-call',
                                importer: args.importer,
                                resolveDir: args.resolveDir,
                                pluginData: 'sssb-inner',
                            })
                            const loadable = realpathSync(
                                required.errors.length === 0 && !required.external ? required.path : real,
                            )
                            assertNoForeignFramework(appDir, loadable)
                            return { path: loadable, external: true }
                        })
                    },
                },
            ],
        })
        // Every bundled input that is framework source is the app's own instance: nothing reached another copy by a
        // relative path, an alias or a workspace package the plugin above never saw as a bare `@sssb/kit`.
        for (const input of Object.keys(result.metafile.inputs)) {
            if (input !== ENTRY && !input.startsWith(`${SERVER_SEAM_NS}:`)) {
                assertNoForeignFramework(appDir, path.resolve(appDir, input))
            }
        }
        const run = spawnSync(process.execPath, [outfile], { stdio: 'inherit', env: process.env, cwd: appDir })
        if (run.error) throw run.error
        return run.status ?? 1
    } finally {
        rmSync(outDir, { recursive: true, force: true })
    }
}
