// @ts-check
// `sssb package-server [--app <dir>] [--out <dir, from the app>]`: the server's deployable artifact, from the app's `next build`
// (`output: 'standalone'`). SSSB builds the artifact and `sssb check-server` checks it; uploading it and deploying it
// stay the adopter's pipeline (ADR-0001, addendum 2026-12-18). It writes, under `--out` (`.next/sssb-server` by
// default, which the next `next build` clears with the rest of `.next`, unless the app's config turns `cleanDistDir`
// off):
//
// - `server/`: the standalone tree with no links in it (../server-package/materialize.js says why pnpm's links cannot
//   simply be followed), the app's `.next/static` and `public/` beside its server.js, as Next serves them, and a
//   `run.sh` at its root that starts that server.js, for the Lambda Web Adapter. It sets no HOSTNAME or PORT: the
//   function's environment does (`SssbApp`). A link in `public/` or `.next/static` that stands for something outside
//   the app is refused, and so is a dotenv file, a link to one, and a link to the repository, the build output or a
//   credential file (../server-package/assets.js); any other link inside the app is copied as the file it stands for.
// - `server.zip`: `server/`, zipped the same way every time (../server-package/zip.js), for `update-function-code`, or
//   for `SssbApp`'s `serverCode` as `aws_lambda.Code.fromAsset('<out>/server.zip')`, which uploads it as it is.
// - `static/`: what the assets bucket serves, at its keys: `_next/static/…` from `.next/static`, and `public/`'s files
//   at the top (`/assets/*` is served from the bucket). `serverCode.staticAssets` takes it as
//   `aws_s3_deployment.Source.asset('<out>/static')`.
//
// The same build makes the same bytes, under the same Node (whose zlib compresses). It fails when the unzipped server is over Lambda's 250 MB, which no deploy
// would get past.
import {
    chmodSync,
    existsSync,
    lstatSync,
    mkdirSync,
    readdirSync,
    realpathSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { takeAppDir, takeOption, UsageError } from '../app.js'
import { AssetLinkError, copyAssets, resolveAssets } from '../server-package/assets.js'
import { materialize, MaterializeError } from '../server-package/materialize.js'
import { appPathInWorkspace, findServer } from '../server-package/standalone.js'
import { filesUnder, writeZip } from '../server-package/zip.js'

/** Lambda's limit on a function's unzipped code, its layers included (Lambda's quotas: 250 MB). */
export const LAMBDA_UNZIPPED_LIMIT = 250 * 1024 * 1024

/** The output directory, relative to the app, when `--out` is not given. */
export const DEFAULT_OUT = path.join('.next', 'sssb-server')

/**
 * The run.sh the Web Adapter starts, for a server.js at `serverPath` (relative to the bundle's root, `/` separators).
 * @param {string} serverPath
 */
export function runScript(serverPath) {
    return [
        '#!/bin/bash',
        '# Written by `sssb package-server`: starts the standalone server for the Lambda Web Adapter.',
        "# HOSTNAME and PORT come from the function's environment (SssbApp sets them): never set them here.",
        'cd "$(dirname "$0")"',
        `exec node '${serverPath.replaceAll("'", "'\\''")}'`,
        '',
    ].join('\n')
}

/**
 * A path as the file system names it: its nearest existing ancestor's real path (links followed, and that part in the
 * case the disk holds, on a file system that ignores case), with the rest appended as typed.
 * @param {string} p
 */
function canonical(p) {
    const rest = []
    let at = path.resolve(p)
    while (!existsSync(at) && path.dirname(at) !== at) {
        rest.unshift(path.basename(at))
        at = path.dirname(at)
    }
    return path.join(realpathSync.native(at), ...rest)
}

/** @param {string} p */
function isLink(p) {
    try {
        return lstatSync(p).isSymbolicLink()
    } catch {
        return false
    }
}

/** The file that says a directory is one this command wrote, and may replace. */
const MARKER = '.sssb-package-server'

/**
 * Why `out` may not be replaced, or null. It is deleted whole before each run, so it must not hold or be held by the
 * app, the build being packaged or its inputs, and an existing directory must be one this command wrote.
 * @param {string} appDir
 * @param {string} out
 * @param {string[]} inputs
 */
export function outProblem(appDir, out, inputs) {
    /** @param {string} parent @param {string} child */
    const within = (parent, child) => {
        // Letter case ignored, whatever the file system: a part of either path that does not exist yet keeps the case
        // it was typed in, and on a file system that ignores case `PUBLIC` would become the app's `public/`.
        const rel = path.relative(canonical(parent).toLowerCase(), canonical(child).toLowerCase())
        // By segment: `..x` is a name inside `parent`, not a step out of it.
        return rel === '' || (rel.split(path.sep)[0] !== '..' && !path.isAbsolute(rel))
    }
    if (within(out, appDir)) return 'it holds the app itself, which would be deleted'
    for (const input of inputs) {
        if (within(out, input) || within(input, out)) return `it overlaps ${input}, which the package is made from`
    }
    if (existsSync(out) && !statSync(out).isDirectory()) return 'it is a file'
    if (existsSync(out) && readdirSync(out).length > 0 && !existsSync(path.join(out, MARKER))) {
        return 'it is a directory `sssb package-server` did not write, and it would be deleted: name a new one'
    }
    return null
}

/**
 * Packages the app at `appDir` into `out`.
 * @param {string} appDir
 * @param {string} out
 */
export function packageServer(appDir, out) {
    const standalone = path.join(appDir, '.next', 'standalone')
    if (!existsSync(standalone)) {
        throw new UsageError(
            `sssb package-server: no standalone build at ${standalone}. Run the app's \`next build\` first ` +
                "(its next.config sets `output: 'standalone'`).",
        )
    }
    const server = findServer(standalone, appPathInWorkspace(appDir))
    if (!server)
        throw new UsageError(`sssb package-server: no server.js under ${standalone}: the build looks incomplete`)
    const serverRel = path.relative(standalone, path.dirname(server))
    const staticDir = path.join(appDir, '.next', 'static')
    if (!existsSync(staticDir)) throw new UsageError(`sssb package-server: no ${staticDir}: the build looks incomplete`)
    const publicDir = path.join(appDir, 'public')
    // Decided before `out` is made: on a file system that ignores case, an `out` named `PUBLIC` would be it. A link to
    // nothing is there, and refused below.
    const hasPublic = existsSync(publicDir) || isLink(publicDir)

    const refused = outProblem(appDir, out, [standalone, staticDir, publicDir])
    if (refused) throw new UsageError(`sssb package-server: --out ${out}: ${refused}`)
    // Read before `out` is touched: a link out of the app refuses the whole run, and the last good `out` stays.
    const appRoot = realpathSync.native(appDir)
    /** @type {import('../server-package/assets.js').Asset[]} */
    let staticFiles
    /** @type {import('../server-package/assets.js').Asset[]} */
    let publicFiles = []
    try {
        const emptied = canonical(out)
        staticFiles = resolveAssets(staticDir, '.next/static', appRoot, emptied)
        if (hasPublic) publicFiles = resolveAssets(publicDir, 'public', appRoot, emptied)
    } catch (error) {
        if (error instanceof AssetLinkError) throw new UsageError(`sssb package-server: ${error.message}`)
        throw error
    }
    rmSync(out, { recursive: true, force: true })
    mkdirSync(out, { recursive: true })
    writeFileSync(path.join(out, MARKER), 'Written by `sssb package-server`, which replaces this directory whole.\n')
    const bundle = path.join(out, 'server')
    try {
        materialize(standalone, bundle)
    } catch (error) {
        if (error instanceof MaterializeError) throw new UsageError(`sssb package-server: ${error.message}`)
        throw error
    }
    const beside = path.join(bundle, serverRel)
    copyAssets(staticFiles, path.join(beside, '.next', 'static'))
    if (hasPublic) copyAssets(publicFiles, path.join(beside, 'public'))
    const run = path.join(bundle, 'run.sh')
    writeFileSync(run, runScript([...serverRel.split(path.sep).filter(Boolean), 'server.js'].join('/')))
    chmodSync(run, 0o755)

    const assets = path.join(out, 'static')
    copyAssets(staticFiles, path.join(assets, '_next', 'static'))
    if (hasPublic) copyAssets(publicFiles, assets)

    const zipFile = path.join(out, 'server.zip')
    const { entries, bytes } = writeZip(bundle, zipFile)
    const unzipped = filesUnder(bundle).reduce((sum, file) => sum + statSync(path.join(bundle, file)).size, 0)
    return { bundle, zipFile, assets, entries, bytes, unzipped }
}

/** @param {number} bytes */
const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`

/** @param {string[]} args */
export async function run(args) {
    const appDir = takeAppDir(args)
    const outOption = takeOption(args, '--out')
    if (args.length > 0) throw new UsageError('usage: sssb package-server [--app <dir>] [--out <dir>]')
    const out = path.resolve(appDir, outOption ?? DEFAULT_OUT)
    const result = packageServer(appDir, out)
    console.log(`sssb package-server: ${path.relative(process.cwd(), out) || '.'}`)
    console.log(
        `  server/      the Lambda's code, run.sh at its root (${result.entries} files, ${mb(result.unzipped)})`,
    )
    console.log(`  server.zip   the same, zipped (${mb(result.bytes)})`)
    console.log('  static/      the assets bucket: _next/static/… and public/')
    if (result.unzipped > LAMBDA_UNZIPPED_LIMIT) {
        console.error(
            `sssb package-server: the server is ${mb(result.unzipped)} unzipped, over Lambda's ${mb(LAMBDA_UNZIPPED_LIMIT)} ` +
                '(its layers included): no deploy would take it.',
        )
        return 1
    }
    console.log('Next: `sssb check-server` loads it with stand-in values.')
    return 0
}
