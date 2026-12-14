// @ts-check
// THE TOUR ENGINE LEFT OUT of a static demo whose app registers no tours (safeinsights/sssb#656):
// `staticDemoConfig({ tours: false })` adds this plugin.
//
// The demo shell imports the engine (`@sssb/kit/demo-static/tour/use-tours`) whatever the app registers, and the
// single-file build inlines all of it, which is tens of kilobytes an app with no tours never runs. This plugin
// resolves that module to the kit's stand-in beside it (`no-tours.ts`), which hands the shell no Tours tab and no
// overlay, and throws if the app registers a tour. The shell, the seam and the server host do
// not change.
//
// The engine is matched by the FILE an import resolves to, inside the app's own @sssb/kit (found through kit.js, rule
// 4), never by the text of a specifier: a relative import from the shell and the published subpath are the same
// module, and an app's own file that happens to share the name is not it. Two checks make the option fail loudly
// rather than quietly do nothing: the engine loaded anyway fails the build, and so does a build in which the engine was
// never imported (the kit then reaches its tours some other way, and the option would leave nothing out).
import { existsSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { UsageError } from './app.js'
import { assertAppsKitFile, resolveAppsKit } from './kit.js'

const ENGINE = 'demo-static/tour/use-tours'
const STAND_IN = 'no-tours.ts'
const OPTION = '`staticDemoConfig({ tours: false })`'

/** @param {string} id a module id, which may carry a query */
const fileOf = (id) => id.split('?', 1)[0] ?? id

/** @param {string} file */
const realOf = (file) => (path.isAbsolute(file) && existsSync(file) ? realpathSync(file) : null)

/**
 * The plugin `staticDemoConfig({ tours: false })` adds. Throws, when the config loads, if the app's @sssb/kit publishes
 * no engine or ships no stand-in.
 *
 * @param {string} appDir
 * @returns {import('vite').Plugin}
 */
export function leaveOutTours(appDir) {
    const engine = resolveAppsKit(appDir, ENGINE)
    const standIn = path.join(path.dirname(engine), STAND_IN)
    if (!existsSync(standIn)) {
        throw new UsageError(
            `sssb: ${OPTION} needs the tour engine's stand-in, ${standIn}, and the @sssb/kit this app resolves ` +
                'ships none. Drop the option, or upgrade @sssb/kit.',
        )
    }
    const standInReal = assertAppsKitFile(appDir, standIn)
    let isBuild = false
    let swapped = false
    return {
        name: 'sssb:leave-out-tours',
        enforce: 'pre',
        configResolved(config) {
            isBuild = config.command === 'build'
        },
        async resolveId(source, importer, options) {
            // Only a specifier that names the engine's file can resolve to it; the rest are not asked about.
            if (!source.includes('use-tours')) return null
            const resolved = await this.resolve(source, importer, { ...options, skipSelf: true })
            if (resolved === null || resolved.external) return resolved
            const file = fileOf(resolved.id)
            if (realOf(file) !== engine) return resolved
            swapped = true
            // A query (`?raw`, say) asks for something of the module, and it is asked of the stand-in in its place. The id
            // is written with forward slashes, as Vite writes its own on every platform.
            return standInReal.split(path.sep).join('/') + resolved.id.slice(file.length)
        },
        load(id) {
            if (realOf(fileOf(id)) === engine) {
                this.error(
                    `sssb: ${OPTION} leaves the tour engine out, but the build loaded it (${engine}). Something ` +
                        'reached it other than by resolving an import.',
                )
            }
            return null
        },
        buildEnd(error) {
            if (error !== undefined || !isBuild || swapped) return
            this.error(
                `sssb: ${OPTION} found nothing to leave out: the build never imported the tour engine (${engine}). ` +
                    'The @sssb/kit this app resolves reaches its tours some other way, so the option no longer works; ' +
                    'drop it, and report it to SSSB.',
            )
        },
    }
}
