// THE FENCES AS COMPOSED (ADR-0014, part 3): what `sssb check-fences` runs. An adopter's config composes the preset
// with blocks of its own, and nothing about that composition is visible from inside a rule. So this asks ESLint
// itself, through the app's real config, four questions:
//
//  1. For every source file the app has, is every sssb/* rule the preset enables there still enabled, at `error`,
//     with the preset's options, under the preset's parser, language and no processor? It compares
//     `calculateConfigForFile` through the app's config with the same call through the preset alone. A later block
//     that turns a rule off or down, swaps the app's vendor list, adds a processor or a parser for one directory, a
//     later `ignores`, a global ignore, a nested config file that takes over a directory: each shows up here.
//  2. Does every fence still REPORT? The probes (./probes.js) are linted as virtual files at paths in the app, one
//     pair per entry of the app's own vendor list among them.
//  3. Does each `lint-exceptions.mjs` entry exempt exactly the file it names? The named file must pass the tenancy
//     ban and a sibling beside it must not.
//  4. Does a fence's finding in the app's own files get through? The app's files are linted twice through its
//     config, once as they are and once with inline configuration off, and ESLint itself reads every directive. For the
//     rules the preset enables on each file, a finding at any severity (an inline comment that turns a fence down to a
//     warning, a suppressions file the ESLint CLI applies and this API does not), one an `eslint-disable` suppressed,
//     or one only the second run reports (an inline `/* eslint sssb/…: off */`) is reported. An app's exceptions
//     belong in lint-exceptions.mjs, named and reasoned. A directive over code that breaks no fence hides nothing yet.
//
// A WORKSPACE PACKAGE of the adopter's own (checkPackageFences, safeinsights/sssb#560) is asked the same questions,
// through the config that lints it (the workspace root's, unless the package has its own) against
// `configs.package({ root })`, with the package's probes and no exceptions, since a package takes none.
//
// What it cannot see: config code written to deceive (it behaves differently when it detects which tool loaded it,
// a parser borrows another's name, the preset's blocks are rebound to a look-alike plugin, a module the rules read is
// rewritten; see safeinsights/sssb#154); the app's lint command's own flags, except
// that any fence finding in the app's files is reported here whatever the command does with it.
// Reported instead: a symlinked directory holding a file the preset lints (ESLint does not enter it). Typed linting
// (parserOptions.project or projectService) cannot parse the probe files, which are not in the app's TypeScript
// project, and is reported as such.
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, extname, join, relative, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { pathToFileURL } from 'node:url'
import { loadAppLintExceptions, loadAppVendors } from './app-config.js'
import plugin from './index.js'
import { EXCEPTION_PROBE_CODE, PACKAGE_PROBES, PROBE, PROBES, vendorProbes } from './probes.js'

/**
 * @typedef {{ problems: string[], files: number, probes: number, unfenced: boolean, notComposed: string[] }} FenceResult
 */

const LINTED = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'])
// Never walked, anywhere: where a package manager or git puts files.
const NEVER_WALKED = new Set(['node_modules', '.git'])
// Not walked at the APP'S ROOT, where the preset ignores them (build and test output). The same names deeper in the
// app (`src/coverage/`) are source like any other, and walked.
const ROOT_OUTPUTS = new Set(['.next', '.data', 'dist-demo', 'coverage', 'test-results', 'playwright-report'])
// A workspace package's, as the package preset ignores them.
const PACKAGE_ROOT_OUTPUTS = new Set(['dist', 'coverage'])
const SEVERITY = { off: 0, warn: 1, error: 2 }
const severityOf = (entry) => {
    const level = Array.isArray(entry) ? entry[0] : entry
    return typeof level === 'number' ? level : (SEVERITY[level] ?? 0)
}
const optionsOf = (entry) => (Array.isArray(entry) ? entry.slice(1) : [])
// A parser by what it calls itself, without its version: an app that spreads its own copy of typescript-eslint after
// the preset, at another version, parses the same way. (A parser that borrows another's `meta` is code written to
// deceive, the residual this file's header names.)
const parserName = (parser) =>
    parser === undefined ? 'none' : (parser.meta?.name ?? parser.name ?? 'an unnamed parser')

/**
 * ESLint as the app's directory finds it: the copy the app's lint script runs. WALKED up the app's `node_modules`
 * chain rather than `require.resolve`d, because Node's resolver falls back to NODE_PATH, which `pnpm exec` sets to the
 * workspace's hoisted `.pnpm/node_modules`.
 */
async function eslintOf(appDir) {
    let found
    for (let dir = appDir; !found; dir = dirname(dir)) {
        if (existsSync(join(dir, 'node_modules', 'eslint', 'package.json'))) found = join(dir, 'node_modules', 'eslint')
        else if (dirname(dir) === dir) throw new Error(`@sssb/eslint-plugin: ${appDir} does not install eslint`)
    }
    const resolved = createRequire(join(found, 'package.json')).resolve('eslint')
    return /** @type {typeof import('eslint').ESLint} */ ((await import(pathToFileURL(resolved).href)).ESLint)
}

/**
 * Every file ESLint would lint under `dir`, a symlinked file included (ESLint lints one); `linkedDirs` collects the
 * symlinked directories, which ESLint does not enter, so a fence never sees their files.
 * @param {string} dir
 * @param {string[]} linkedDirs
 * @param {ReadonlySet<string>} outputs what is not walked at the root
 * @param {boolean} atRoot
 * @returns {Generator<string>}
 */
function* sourceFiles(dir, linkedDirs, outputs, atRoot = true) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name)
        const skipped = NEVER_WALKED.has(entry.name) || (atRoot && outputs.has(entry.name))
        if (entry.isDirectory()) {
            if (!skipped) yield* sourceFiles(full, linkedDirs, outputs, false)
        } else if (entry.isSymbolicLink()) {
            const target = existsSync(full) ? statSync(full) : undefined
            if (target?.isDirectory()) {
                if (!skipped) linkedDirs.push(full)
            } else if (target?.isFile() && LINTED.has(extname(entry.name))) yield full
        } else if (entry.isFile() && LINTED.has(extname(entry.name))) {
            yield full
        }
    }
}

/**
 * Whether a symlinked directory holds a file the preset would lint, read through the link's own path (as ESLint would
 * name it, had it entered). Each real directory is read once, so a link cycle ends.
 * @param {string} dir
 * @param {import('eslint').ESLint} preset
 * @param {Set<string>} seen
 * @returns {Promise<boolean>}
 */
async function holdsLintedFiles(dir, preset, seen = new Set()) {
    const real = realpathSync(dir)
    if (seen.has(real)) return false
    seen.add(real)
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (NEVER_WALKED.has(entry.name)) continue
        const full = join(dir, entry.name)
        const target = entry.isSymbolicLink() ? (existsSync(full) ? statSync(full) : undefined) : entry
        if (target?.isDirectory()) {
            if (await holdsLintedFiles(full, preset, seen)) return true
        } else if (target?.isFile() && LINTED.has(extname(entry.name)) && !(await preset.isPathIgnored(full))) {
            return true
        }
    }
    return false
}

/**
 * Probe an app's composed lint config. Resolves ESLint from the app's directory unless one is passed.
 * @param {{ appDir: string, ESLint?: typeof import('eslint').ESLint }} options
 * @returns {Promise<FenceResult>}
 */
export async function checkFences({ appDir: given, ESLint: passed }) {
    const appDir = realpathSync.native(resolve(given))
    return checkComposed({
        dir: appDir,
        ESLint: passed ?? (await eslintOf(appDir)),
        presetConfig: await plugin.configs.app({ root: appDir }),
        probes: [...PROBES, ...vendorProbes(loadAppVendors(appDir))],
        exceptions: await loadAppLintExceptions(appDir),
        whose: "the app's",
        outputs: ROOT_OUTPUTS,
    })
}

/**
 * Probe the config that lints a workspace package of the adopter's own (the workspace root's, unless the package has
 * one of its own) against `configs.package({ root: packageDir })`: the same four questions, with the package's probes
 * and no exceptions (a package takes none). Resolves ESLint from the package's directory unless one is passed.
 * @param {{ packageDir: string, ESLint?: typeof import('eslint').ESLint }} options
 * @returns {Promise<FenceResult>}
 */
export async function checkPackageFences({ packageDir: given, ESLint: passed }) {
    const packageDir = realpathSync.native(resolve(given))
    const ESLint = passed ?? (await eslintOf(packageDir))
    const presetConfig = await plugin.configs.package({ root: packageDir })
    const result = await checkComposed({
        dir: packageDir,
        ESLint,
        presetConfig,
        probes: [...PACKAGE_PROBES, ...vendorProbes(loadAppVendors(packageDir))],
        exceptions: {},
        whose: "the package's",
        outputs: PACKAGE_ROOT_OUTPUTS,
    })
    const preset = new ESLint({ cwd: packageDir, overrideConfigFile: true, overrideConfig: presetConfig })
    result.problems.push(...(await outputProblems(packageDir, preset)))
    return result
}

/** A type declaration (`.d.ts`, `.d.mts`, `.d.cts`), which holds no code. */
const DECLARATION = /\.d\.[cm]?ts$/

/**
 * The code files under a package's root build output (`dist/`, `coverage/`: what the preset ignores), relative to the
 * package: what an app may load from the package, by its `main`, its `exports` or a path under its name, that no fence
 * reads. And what keeps that from being read: an output directory that is a symbolic link (where it points, the
 * package cannot say).
 * @param {string} packageDir
 * @returns {{ files: string[], problems: string[] }}
 */
function builtFiles(packageDir) {
    const files = []
    const problems = []
    const walk = (dir) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const full = join(dir, entry.name)
            if (entry.isDirectory()) walk(full)
            else if (LINTED.has(extname(entry.name)) && !DECLARATION.test(entry.name)) {
                files.push(relative(packageDir, full))
            }
        }
    }
    for (const name of PACKAGE_ROOT_OUTPUTS) {
        const dir = join(packageDir, name)
        const stat = existsSync(dir) || lstatExists(dir) ? lstatSync(dir) : undefined
        if (stat?.isSymbolicLink()) {
            problems.push(
                `${name}/: a symbolic link, where the package preset lints nothing: an app may load code through it ` +
                    'that no fence reads. Build it in place from the package’s fenced source',
            )
        } else if (stat?.isDirectory()) walk(dir)
    }
    return { files, problems }
}

/** Whether a path exists as a link, even a dangling one. */
const lstatExists = (/** @type {string} */ file) => {
    try {
        lstatSync(file)
        return true
    } catch {
        return false
    }
}

/**
 * Which of `files` (relative to the package) git tracks under the package's output directories, and what git says it
 * cannot answer. A package in no git repository has nothing tracked; any other failure of git is a problem, since a
 * committed build would then pass unseen. An output directory git tracks as one entry (a submodule) counts as tracked
 * whole.
 * @param {string} packageDir
 * @param {string[]} files
 * @returns {{ tracked: string[], problems: string[] }}
 */
function trackedFiles(packageDir, files) {
    if (files.length === 0) return { tracked: [], problems: [] }
    const listed = spawnSync('git', ['ls-files', '-z', '--', ...PACKAGE_ROOT_OUTPUTS], {
        cwd: packageDir,
        encoding: 'utf8',
    })
    if (listed.status !== 0) {
        const why = (listed.error?.message ?? listed.stderr ?? '').trim().split('\n')[0] ?? ''
        if (/not a git repository/i.test(why)) return { tracked: [], problems: [] }
        return {
            tracked: [],
            problems: [
                `could not ask git whether the package's build output is committed (${why || `exit ${listed.status}`}): ` +
                    'a committed build would pass unseen',
            ],
        }
    }
    const nfc = (/** @type {string} */ name) => name.split('\\').join('/').normalize('NFC')
    const entries = new Set(listed.stdout.split('\0').filter(Boolean).map(nfc))
    const tracked = files.filter((file) => {
        const name = nfc(file)
        return (
            entries.has(name) || [...PACKAGE_ROOT_OUTPUTS].some((dir) => name.startsWith(`${dir}/`) && entries.has(dir))
        )
    })
    return { tracked, problems: [] }
}

/**
 * A package whose root build output (`dist/`, `coverage/`) holds code no fence reads, and that an app may load from it
 * (safeinsights/sssb#837): the package preset ignores those directories. Failed when git tracks that code (a committed
 * build, whatever source sits beside it), or when the package holds no module of its own the `process.env` fence reads
 * (the preset spares its tests and root tool configs that one; a type declaration holds no code), so nothing fenced
 * can have built it. A build out of git from fenced source passes: it holds what that source compiles to (a residual
 * the decision log names). Read from the directories, not the manifest, since an app reaches a package's files by its
 * `main`, its `exports` or a path under its name alike.
 * @param {string} packageDir
 * @param {import('eslint').ESLint} preset ESLint with the package preset alone
 * @returns {Promise<string[]>}
 */
async function outputProblems(packageDir, preset) {
    const built = builtFiles(packageDir)
    if (built.files.length === 0) return built.problems
    const git = trackedFiles(packageDir, built.files)
    const listOf = (/** @type {string[]} */ files) =>
        `${files.length} code file(s) (${files[0]}${files.length > 1 ? ', …' : ''})`
    if (git.tracked.length > 0) {
        return [
            ...built.problems,
            `git tracks ${listOf(git.tracked)}: build output the package preset does not lint, so no fence reads what ` +
                'an app loads from it: build it from the package’s fenced source, and keep it out of git',
        ]
    }
    for (const file of sourceFiles(packageDir, [], PACKAGE_ROOT_OUTPUTS)) {
        if (DECLARATION.test(file) || (await preset.isPathIgnored(file))) continue
        const rules = (await preset.calculateConfigForFile(file))?.rules ?? {}
        if (severityOf(rules['sssb/no-process-env']) === 2) return [...built.problems, ...git.problems]
    }
    return [
        ...built.problems,
        ...git.problems,
        `its build output holds ${listOf(built.files)}, and the package has no source of its own the fences read, so ` +
            'no fence reads what an app loads from it: commit its source and build the output from it',
    ]
}

/**
 * The four questions, for one directory (an app's or a package's), through the config ESLint finds for it.
 * @param {{
 *   dir: string,
 *   ESLint: typeof import('eslint').ESLint,
 *   presetConfig: import('eslint').Linter.Config[],
 *   probes: import('./probes.js').Probe[],
 *   exceptions: Record<string, string[]>,
 *   whose: string,
 *   outputs: ReadonlySet<string>,
 * }} options
 * @returns {Promise<FenceResult>}
 */
async function checkComposed({ dir: appDir, ESLint, presetConfig, probes, exceptions, whose, outputs }) {
    const composed = new ESLint({ cwd: appDir })
    const noInlineConfig = new ESLint({ cwd: appDir, allowInlineConfig: false })
    const preset = new ESLint({ cwd: appDir, overrideConfigFile: true, overrideConfig: presetConfig })
    const problems = []
    // Those of `problems` that say only that the preset is not composed over the file (ignored, a fence not enabled, a
    // probe unlinted or unreported): where no fence holds anywhere, one line says them all.
    const notComposed = []
    const absent = (problem) => {
        problems.push(problem)
        notComposed.push(problem)
    }
    const at = (file) => relative(appDir, file)

    // 1. the effective config, file by file
    const linkedDirs = []
    let unloadable = false
    /** The sssb/* rules the preset enables at `error`, for each file the preset lints. @type {Map<string, Set<string>>} */
    const fenced = new Map()
    // Whether any of those rules is at `error` on any file through the composed config: none is a directory the config
    // does not compose the preset over at all (a member outside the root's `configs.package` glob), which one line says.
    let anyHeld = false
    for (const file of sourceFiles(appDir, linkedDirs, outputs)) {
        if (await preset.isPathIgnored(file)) continue
        const wantedConfig = await preset.calculateConfigForFile(file)
        const wanted = wantedConfig?.rules ?? {}
        const rules = new Set(
            Object.entries(wanted)
                .filter(([rule, entry]) => rule.startsWith('sssb/') && severityOf(entry) === 2)
                .map(([rule]) => rule),
        )
        fenced.set(file, rules)
        let actualConfig
        try {
            actualConfig = await composed.calculateConfigForFile(file)
        } catch (error) {
            problems.push(`${at(file)}: ${whose} config does not load for it (${String(error).split('\n')[0]})`)
            unloadable = true
            continue
        }
        const actual = actualConfig?.rules
        if (!actual) {
            absent(`${at(file)}: ${whose} config ignores it, and the preset lints it`)
            continue
        }
        // What reads the file before any rule does. The language is ESLint's own object, so it is the preset's or it is
        // another; the preset sets no processor, so any processor is one the app added; the parser is compared by name.
        if (actualConfig.language !== wantedConfig.language) {
            problems.push(`${at(file)}: it is parsed as another language than the preset's`)
        }
        if (actualConfig.processor !== wantedConfig.processor) {
            const name = actualConfig.processor?.meta?.name ?? 'an unnamed one'
            problems.push(`${at(file)}: it runs through a processor (${name}), and the preset sets none`)
        }
        const [wantParser, gotParser] = [wantedConfig, actualConfig].map((c) => parserName(c.languageOptions?.parser))
        if (wantParser !== gotParser) {
            problems.push(`${at(file)}: its parser is ${gotParser}, and the preset's is ${wantParser}`)
        }
        for (const rule of rules) {
            const got = actual[rule]
            if (severityOf(got) === 2) anyHeld = true
            if (severityOf(got) !== 2) {
                const problem = `${at(file)}: ${rule} is ${got === undefined ? 'not enabled' : 'switched off or down'}`
                if (got === undefined) absent(problem)
                else problems.push(problem)
            } else if (!isDeepStrictEqual(optionsOf(got), optionsOf(wanted[rule]))) {
                problems.push(`${at(file)}: ${rule} runs with options the preset does not set`)
            }
        }
    }
    for (const dir of linkedDirs) {
        if (await holdsLintedFiles(dir, preset)) {
            problems.push(`${at(dir)}: a symlinked directory, which ESLint does not enter, so no fence sees its files`)
        }
    }
    // When the app's config does not load for some file, step 4's lintFiles (every file at once) would throw, and the
    // problem above already fails the check; the probes are skipped rather than run against a config known to be broken.
    if (unloadable) return { problems, files: fenced.size, probes: 0, unfenced: false, notComposed: [] }

    // 4. what a fence finds in the app's own files, as ESLint itself reads them. Only the rules the preset enables for
    // each file count: an app that tightens a fence beyond the preset may relax its own tightening.
    if (fenced.size > 0) {
        const files = [...fenced.keys()]
        const asWritten = await composed.lintFiles(files)
        const withoutInline = new Map((await noInlineConfig.lintFiles(files)).map((r) => [r.filePath, r]))
        for (const result of asWritten) {
            const rules = fenced.get(result.filePath) ?? new Set()
            const ours = (messages) => (messages ?? []).filter((m) => rules.has(m.ruleId))
            const key = (m) => `${m.ruleId}@${m.line}:${m.column}`
            const where = `${at(result.filePath)}`
            // Reported as it stands, at any severity: a finding the app's lint lets through (an inline comment that
            // turns the fence down to a warning, a suppressions file the ESLint CLI applies and this API does not, a
            // lint script with flags) is a fence that is not holding.
            for (const m of ours(result.messages)) {
                problems.push(`${where}:${m.line}: ${m.ruleId} reports it, and ${whose} lint must fail on it`)
            }
            for (const m of ours(result.suppressedMessages)) {
                problems.push(
                    `${where}:${m.line}: an eslint-disable comment hides ${m.ruleId}; ${
                        whose === "the app's"
                            ? "an app's exceptions belong in lint-exceptions.mjs"
                            : 'a workspace package takes no exceptions'
                    }`,
                )
            }
            const seen = new Set([...ours(result.messages), ...ours(result.suppressedMessages)].map(key))
            for (const m of ours(withoutInline.get(result.filePath)?.messages)) {
                if (!seen.has(key(m))) {
                    problems.push(`${where}:${m.line}: an inline /* eslint */ comment switches ${m.ruleId} off there`)
                }
            }
        }
    }

    // 2. the probes
    const lint = async (path, code) => {
        const [result] = await composed.lintText(code, { filePath: join(appDir, path) })
        const unlinted = result.messages.filter((m) => !m.ruleId)
        if (unlinted.length > 0) {
            const why = unlinted[0].message.split('\n')[0]
            const typed = /project service|parserOptions\.project|TSConfig/i.test(unlinted[0].message)
                ? ': typed linting cannot parse a file outside the TypeScript project, so check-fences needs the probes untyped'
                : ''
            const problem = `${path}: not linted as ${whose === "the app's" ? 'an app' : 'a package'} file would be (${why})${typed}`
            // Ignored outright is the preset not composed there; a parse error is a problem of its own.
            if (/^File ignored/.test(why)) absent(problem)
            else problems.push(problem)
            return undefined
        }
        return new Set(result.messages.map((m) => m.ruleId))
    }
    for (const probe of probes) {
        const fired = await lint(probe.path, probe.code)
        if (!fired) continue
        for (const rule of probe.fires) {
            if (!fired.has(rule)) absent(`${probe.path}: ${rule} did not report what it fences`)
        }
    }

    // 3. the app's own exceptions: the named file exempt, a sibling not
    let exceptionProbes = 0
    for (const [rule, entries] of Object.entries(exceptions)) {
        for (const escaped of entries) {
            const file = escaped.replace(/\\(.)/g, '$1')
            const sibling = join(dirname(file), `${PROBE}${extname(file)}`)
            exceptionProbes += 2
            const named = await lint(file, EXCEPTION_PROBE_CODE)
            if (named?.has(rule)) problems.push(`${file}: lint-exceptions.mjs names it, and ${rule} still reports`)
            const beside = await lint(sibling, EXCEPTION_PROBE_CODE)
            if (beside && !beside.has(rule)) {
                problems.push(
                    `${sibling}: ${rule} does not report beside ${basename(file)}: the exception is wider than its file`,
                )
            }
        }
    }

    return {
        problems,
        files: fenced.size,
        probes: probes.length + exceptionProbes,
        unfenced: fenced.size > 0 && !anyHeld,
        notComposed,
    }
}
