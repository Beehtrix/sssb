// @ts-check
// `sssb serve-standalone [service]`: runs the app's standalone production build locally (`next start` does not
// serve `output: 'standalone'`). Copies the static assets the way the Lambda packaging step does, then boots
// server.js.
//
// Next nests the server.js under the app's path in a monorepo, and static assets must sit beside THAT file
// (../server-package/standalone.js finds it). `sssb package-server` lays out the Lambda's bundle the same way.
//
// The port: PORT when set, else the named port service, else the app's declared one (`"sssb": { "port": … }`).
import { spawn } from 'node:child_process'
import { cpSync, existsSync } from 'node:fs'
import { constants } from 'node:os'
import path from 'node:path'
import { appPortService, serviceNamed, servicesKnownTo } from '../app-port.js'
import { takeAppDir, UsageError, workspaceRootOf } from '../app.js'
import { portFor } from '../ports.js'
import { findServer } from '../server-package/standalone.js'

/** @param {string[]} args */
export async function run(args) {
    const root = takeAppDir(args)
    if (args.length > 1) throw new UsageError(`usage: sssb serve-standalone [${servicesKnownTo(root).join('|')}]`)
    const service =
        args[0] === undefined ? (process.env['PORT'] ? undefined : appPortService(root)) : serviceNamed(root, args[0])
    if (args[0] !== undefined && service === undefined)
        throw new UsageError(`sssb serve-standalone: unknown port service "${args[0]}"`)

    const standalone = path.join(root, '.next', 'standalone')
    if (!existsSync(standalone)) {
        throw new UsageError('No standalone build found: build the app first (its `build:demo` or `build` script).')
    }
    const server = findServer(standalone, path.relative(workspaceRootOf(root), root))
    if (!server) throw new UsageError(`No server.js under ${standalone}: the standalone build looks incomplete.`)
    const serverDir = path.dirname(server)

    cpSync(path.join(root, '.next', 'static'), path.join(serverDir, '.next', 'static'), { recursive: true })
    if (existsSync(path.join(root, 'public'))) {
        cpSync(path.join(root, 'public'), path.join(serverDir, 'public'), { recursive: true })
    }

    const port = process.env['PORT'] ?? String(portFor(service))

    // PIN THE WORLD TO THE APP, not to the build output. The fake adapters resolve `.data` relative to the working
    // directory, and this child's is `serverDir`, somewhere inside `.next/standalone/…`. Left alone it writes its
    // world THERE, which is invisible from the app directory: `rm -rf .data` looks like it reset everything and
    // resets nothing, so state leaks between runs. That cost two e2e failures that looked like product bugs before
    // the cause was found. An explicit APP_DATA_DIR still wins, which is how SSSB's showcase gives each of its e2e workers a
    // world of its own (its tests/e2e/support/worlds.ts), a server per worker over one build.
    const dataDir = process.env['APP_DATA_DIR'] ?? path.join(root, '.data')

    console.log(`serving standalone build on http://localhost:${port} (world: ${dataDir})`)
    const child = spawn(process.execPath, [server], {
        stdio: 'inherit',
        env: { ...process.env, PORT: port, HOSTNAME: '127.0.0.1', APP_DATA_DIR: dataDir },
        cwd: serverDir,
    })
    // A signal sent to this process alone (`kill <pid>`, a supervisor, a CI cancel) is forwarded, so the server does not
    // outlive the wrapper holding the app's port, where the next run's `reuseExistingServer` would adopt a stale
    // build. A server that dies on a signal is a failure (128 + the signal's number), never a success.
    /** @type {NodeJS.Signals[]} */
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP']
    const forwards = signals.map((signal) => /** @type {const} */ ([signal, () => child.kill(signal)]))
    for (const [signal, forward] of forwards) process.on(signal, forward)
    return await new Promise((resolve) => {
        /** @param {number} status */
        const done = (status) => {
            for (const [signal, forward] of forwards) process.off(signal, forward)
            resolve(status)
        }
        child.on('error', (error) => {
            console.error(`Could not start the standalone server: ${error.message}`)
            done(1)
        })
        child.on('exit', (code, signal) => done(code ?? 128 + (signal ? constants.signals[signal] : 1)))
    })
}
