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
//                                     package pnpm-workspace.yaml names that is not an app (the root's `sssb.apps`, or
//                                     a package with a `src/app-config`) or inside one (an app's infra/, its seam). An
//                                     app imports one by its name, so it is fenced as an app's src/ is. In SSSB's own
//                                     repository (a workspace that holds @sssb/kit) the packages are SSSB's, which its
//                                     own config fences, and none is checked.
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
 * @typedef {{ problems: string[], files: number, probes: number }} FenceResult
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
 * root, the apps (the root's `sssb.apps`, or `apps/<name>`, and any package with a `src/app-config`, an app by its
 * seam) and what is inside an app (its infra/, its seam). `inRepo` when the workspace holds @sssb/kit itself (SSSB's
 * own repository), whose packages are SSSB's: then none.
 * @param {string} root the workspace root
 * @returns {{ inRepo: boolean, packages: string[] }}
 */
export function ownWorkspacePackages(root) {
    const all = workspacePackages(root)
    if (all.some((dir) => readJson(path.join(dir, 'package.json')).name === '@sssb/kit')) {
        return { inRepo: true, packages: [] }
    }
    const apps = workspaceApps(root).map((app) => path.resolve(root, app))
    const inApp = (/** @type {string} */ dir) => apps.some((app) => dir === app || dir.startsWith(`${app}${path.sep}`))
    const isApp = (/** @type {string} */ dir) => existsSync(path.join(dir, 'src', 'app-config'))
    return {
        inRepo: false,
        packages: all.filter((dir) => dir !== path.resolve(root) && !inApp(dir) && !isApp(dir)),
    }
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

const PACKAGE_HINT =
    "Add it to the workspace root's devDependencies and compose `configs.package` in the root's eslint.config.mjs: " +
    "`...(await sssb.configs.package({ root: join(import.meta.dirname, 'packages/*') }))`."

/** @param {string} packageDir */
async function checkPackage(packageDir) {
    const { checkPackageFences } = await checksFor(packageDir, PACKAGE_HINT)
    if (!checkPackageFences) {
        throw new UsageError(
            `sssb check-fences: the @sssb/eslint-plugin ${packageDir} resolves cannot check a workspace package: ` +
                'upgrade it to the release beside this @sssb/tools',
        )
    }
    return report(path.basename(packageDir), packageDir, await checkPackageFences({ packageDir }))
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
        if (found.packages.length === 0) {
            console.log('sssb check-fences: the workspace has no packages of its own beside its apps')
            return 0
        }
        // Every package is checked, so one red package does not hide another.
        let status = 0
        for (const dir of found.packages) status = (await checkPackage(dir)) || status
        return status
    }
    if (one !== undefined) {
        if (args.length > 0) throw new UsageError(usage)
        const dir = path.resolve(one)
        if (!existsSync(path.join(dir, 'package.json'))) {
            throw new UsageError(`sssb: --package ${one} is not a package (no package.json at ${dir})`)
        }
        return checkPackage(dir)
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
