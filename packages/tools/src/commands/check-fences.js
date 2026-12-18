// @ts-check
// `sssb check-fences`: the lint fences as the app's real config composes them (ADR-0014 part 3). An adopter's
// eslint.config.mjs composes `@sssb/eslint-plugin`'s preset with blocks of its own, and nothing inside a rule can see
// what a later block did to it. The probes and the comparison are the plugin's (`@sssb/eslint-plugin/check-fences`):
// every source file's effective config against the preset's, probe files linted through the app's config, each
// lint-exceptions.mjs entry (the named file exempt, a sibling not), and every fence finding in the app's own files,
// at any severity, suppressed by a directive or switched off by an inline config (ESLint reads the directives). This command
// resolves the plugin, and through it ESLint, from the app's own directory, as every tool here resolves what the app
// installed; @sssb/tools depends on neither.
//
//   sssb check-fences [--app <dir>]   one app (the working directory by default), against `configs.app`
//   sssb check-fences --package <dir> one workspace package of the adopter's own, against `configs.package`
//   sssb check-fences --packages      every workspace package of the adopter's own (safeinsights/sssb#560): each
//                                     package pnpm-workspace.yaml names that is not an app (ownWorkspacePackages says
//                                     which are), inside one (an app's infra/, its seam), or named unfenced, with a
//                                     reason, in the root's `sssb.unfencedPackages`. An app imports one by its name, so
//                                     it is fenced as an app's src/ is. It fails an app the root's list leaves out, which
//                                     nothing else would check. In SSSB's own repository (a workspace that holds
//                                     @sssb/kit) the packages are SSSB's, which its own config fences, and none is
//                                     checked.
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { readJson, takeAppDir, takeFlag, takeOption, UsageError, workspaceApps, workspaceRootOf } from '../app.js'
import { workspacePackages } from './doctor-checks.js'

// The plugin's directory, WALKED up from the app's `node_modules` chain, never `require.resolve`d: Node's resolver falls
// back to NODE_PATH, and `pnpm exec` sets it to the workspace's hoisted `.pnpm/node_modules`, where an app that
// installs no plugin would find another package's (the same reason src/kit.js walks for @sssb/kit).
/** @param {string} appDir */
function pluginDirOf(appDir) {
    for (let dir = appDir; ; dir = path.dirname(dir)) {
        const candidate = path.join(dir, 'node_modules', '@sssb', 'eslint-plugin')
        if (existsSync(path.join(candidate, 'package.json'))) return candidate
        if (path.dirname(dir) === dir) return undefined
    }
}

/**
 * @typedef {{ problems: string[], files: number, probes: number, unfenced?: boolean, notComposed?: string[] }} FenceResult
 * @typedef {{
 *   checkFences: (o: { appDir: string }) => Promise<FenceResult>,
 *   checkPackageFences?: (o: { packageDir: string }) => Promise<FenceResult>,
 * }} FenceChecks
 */

/**
 * The plugin's checks, as the directory resolves the plugin.
 * @param {string} dir
 * @param {string} hint where the plugin goes
 * @returns {Promise<FenceChecks>}
 */
async function checksFor(dir, hint) {
    const pluginDir = pluginDirOf(dir)
    if (!pluginDir) throw new UsageError(`sssb check-fences: ${dir} does not resolve @sssb/eslint-plugin. ${hint}`)
    // The package names itself: a self-reference through its own `exports`.
    const entry = createRequire(path.join(pluginDir, 'package.json')).resolve('@sssb/eslint-plugin/check-fences')
    return import(pathToFileURL(entry).href)
}

/**
 * The workspace packages of the adopter's own, as absolute directories: every package pnpm-workspace.yaml names but the
 * root, the apps, what is inside an app (its infra/, its seam), and what is in a member the root's package.json names
 * unfenced, each with its reason (`"sssb": { "unfencedPackages": { "apps/docs": "a documentation site no app imports" } }`),
 * which `sssb/no-unfenced-import` then refuses to load. An app is what the rule reads as one: a member the root's
 * `sssb.apps` lists (or, with no list, an `apps/<name>` package), or one that takes @sssb/kit and has a `src/app-config`,
 * as `sssb doctor` finds apps. One of the latter that `sssb.apps` does not list is `unlisted`: `sssb ci` checks the
 * fences only of the apps the list names. `inRepo` when the workspace holds @sssb/kit itself (SSSB's own repository),
 * whose packages are SSSB's: then none.
 * @param {string} root the workspace root
 * @returns {{ inRepo: boolean, packages: string[], unfenced: string[], unlisted: string[] }}
 */
export function ownWorkspacePackages(root) {
    const all = workspacePackages(root)
    const manifestOf = (/** @type {string} */ dir) => readJson(path.join(dir, 'package.json'))
    if (all.some((dir) => manifestOf(dir).name === '@sssb/kit')) {
        return { inRepo: true, packages: [], unfenced: [], unlisted: [] }
    }
    const top = path.resolve(root)
    const unfenced = unfencedPackages(root, all)
    const listed = workspaceApps(root).map((app) => path.resolve(root, app))
    const bySeam = (/** @type {string} */ dir) => {
        const { dependencies = {}, devDependencies = {} } = manifestOf(dir)
        return (
            existsSync(path.join(dir, 'src', 'app-config')) &&
            (Object.hasOwn(dependencies, '@sssb/kit') || Object.hasOwn(devDependencies, '@sssb/kit'))
        )
    }
    const apps = [...listed, ...all.filter((dir) => !listed.includes(dir) && bySeam(dir))]
    const within = (/** @type {string} */ dir, /** @type {string[]} */ dirs) =>
        dirs.some((other) => dir === other || dir.startsWith(`${other}${path.sep}`))
    return {
        inRepo: false,
        packages: all.filter((dir) => dir !== top && !within(dir, apps) && !within(dir, unfenced)),
        unfenced,
        unlisted: apps.filter((dir) => !listed.includes(dir)),
    }
}

/**
 * The root's `sssb.unfencedPackages`, as absolute directories; each entry must be a workspace package that is not the
 * root, with a reason.
 * @param {string} root
 * @param {string[]} all the workspace's packages
 * @returns {string[]}
 */
function unfencedPackages(root, all) {
    const manifest = path.join(root, 'package.json')
    const listed = readJson(manifest).sssb?.unfencedPackages
    if (listed === undefined) return []
    const fail = (/** @type {string} */ why) => {
        throw new UsageError(`sssb check-fences: ${manifest}: sssb.unfencedPackages ${why}`)
    }
    if (!listed || typeof listed !== 'object' || Array.isArray(listed)) {
        fail('must map a package directory, relative to the root, to the reason no fence holds in it')
    }
    return Object.entries(listed).map(([dir, reason]) => {
        if (typeof reason !== 'string' || reason.trim() === '') fail(`names ${dir} with no reason`)
        const at = path.resolve(root, dir)
        if (at === path.resolve(root) || !all.includes(at))
            fail(`names ${dir}, which is not a package of the workspace`)
        return at
    })
}

/**
 * @param {string} label
 * @param {string} dir
 * @param {FenceResult} result
 */
function report(label, dir, { problems, files, probes }) {
    if (problems.length === 0) {
        console.log(
            `sssb check-fences: every fence holds in ${label} (${files} source files compared, ${probes} probes)`,
        )
        return 0
    }
    console.error(`sssb check-fences: ${problems.length} problem(s) in ${dir}:`)
    for (const problem of problems) console.error(`  ${problem}`)
    return 1
}

/**
 * The block that fences one package, as the root's eslint.config.mjs writes it: `root` is the package's own directory,
 * relative to the workspace root, never a glob the package may not be in.
 * @param {string} relative
 */
export const packageBlock = (relative) =>
    `...(await sssb.configs.package({ root: join(import.meta.dirname, ${quoted(relative.split(path.sep).join('/'))}) }))`

/** A directory as a JavaScript string literal, in single quotes as the generated config writes them. */
const quoted = (/** @type {string} */ text) =>
    `'${JSON.stringify(text).slice(1, -1).replace(/\\"/g, '"').replace(/'/g, "\\'")}'`

/** @param {string} relative the package, relative to the workspace root */
const packageHint = (relative) =>
    "Add it to the workspace root's devDependencies and compose `configs.package` in the root's eslint.config.mjs: " +
    `\`${packageBlock(relative)}\`.`

/**
 * @param {string} packageDir
 * @param {string} root the workspace root
 */
async function checkPackage(packageDir, root) {
    const relative = path.relative(root, packageDir) || '.'
    const { checkPackageFences } = await checksFor(packageDir, packageHint(relative))
    if (!checkPackageFences) {
        throw new UsageError(
            `sssb check-fences: the @sssb/eslint-plugin ${packageDir} resolves cannot check a workspace package: ` +
                'upgrade it to the release beside this @sssb/tools',
        )
    }
    const result = await checkPackageFences({ packageDir })
    if (!result.unfenced) return report(relative, packageDir, result)
    // No fence holds anywhere in it: one line for the fix, then only what else is wrong, not a line per file and rule.
    const notComposed = new Set(result.notComposed ?? [])
    const rest = result.problems.filter((problem) => !notComposed.has(problem))
    console.error(
        `sssb check-fences: no fence holds in any of ${relative}'s ${result.files} files: the root's eslint.config.mjs ` +
            `does not lint it with configs.package, or a later block switches every fence off there. Add ` +
            `\`${packageBlock(relative)}\` to it (after nothing that turns the fences off), or, if no app imports ` +
            `it, name "${relative}" with that reason in the root package.json's sssb.unfencedPackages.`,
    )
    for (const problem of rest) console.error(`  ${problem}`)
    return 1
}

/** @param {string[]} args */
export async function run(args) {
    const usage = 'usage: sssb check-fences [--app <dir> | --package <dir> | --packages]'
    const packages = takeFlag(args, '--packages')
    const one = takeOption(args, '--package')
    if ((packages || one !== undefined) && args.includes('--app')) throw new UsageError(usage)
    if (packages) {
        if (args.length > 0 || one !== undefined) throw new UsageError(usage)
        const root = workspaceRootOf(process.cwd())
        const found = ownWorkspacePackages(root)
        if (found.inRepo) {
            console.log("sssb check-fences: the workspace holds @sssb/kit, so its packages are SSSB's: none checked")
            return 0
        }
        // An app the root's list leaves out is checked by nothing: neither here, nor by `sssb ci`, which fans out over the list.
        let status = 0
        for (const dir of found.unlisted) {
            console.error(
                `sssb check-fences: ${path.relative(root, dir)} takes @sssb/kit and has a src/app-config, an app the ` +
                    "root's sssb.apps (or, with none, apps/*) does not name: list it in sssb.apps, so its fences are checked",
            )
            status = 1
        }
        if (found.packages.length === 0 && found.unfenced.length === 0) {
            if (status !== 0) return status
            console.log('sssb check-fences: the workspace has no packages of its own beside its apps')
            return 0
        }
        for (const dir of found.unfenced) {
            console.log(
                `sssb check-fences: ${path.relative(root, dir)} is unfenced (sssb.unfencedPackages): not checked`,
            )
        }
        // Every package is checked, so one red package, or one that cannot be checked, does not hide another.
        for (const dir of found.packages) {
            try {
                status = (await checkPackage(dir, root)) || status
            } catch (error) {
                if (!(error instanceof UsageError)) throw error
                console.error(error.message)
                status = 1
            }
        }
        return status
    }
    if (one !== undefined) {
        if (args.length > 0) throw new UsageError(usage)
        const dir = path.resolve(one)
        if (!existsSync(path.join(dir, 'package.json'))) {
            throw new UsageError(`sssb: --package ${one} is not a package (no package.json at ${dir})`)
        }
        let root = dir
        try {
            root = workspaceRootOf(dir)
        } catch {
            // A package outside any workspace: name it by its own directory.
        }
        return checkPackage(dir, root)
    }
    const appDir = takeAppDir(args)
    if (args.length > 0) throw new UsageError(usage)
    const { checkFences } = await checksFor(
        appDir,
        "Add it to the app's devDependencies and compose its preset in the eslint.config.mjs that lints the app.",
    )
    const result = await checkFences({ appDir })
    if (result.problems.length === 0) {
        console.log(
            `sssb check-fences: every fence holds (${result.files} source files compared, ${result.probes} probes)`,
        )
        return 0
    }
    return report('the app', appDir, result)
}
