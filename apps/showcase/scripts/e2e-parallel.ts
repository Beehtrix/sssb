/**
 * `pnpm test:e2e:parallel`: the showcase's whole e2e suite, both projects AT ONCE, each worker on a production-build
 * server and a world of its own (safeinsights/sssb#113).
 *
 * `pnpm test:e2e` runs the `chromium` project, then the `destructive` one, against one `next dev` and the app's
 * `.data`: the two passes share a world, so they cannot overlap, and a dev server allows one worker. This runner
 * removes both limits, using the worlds `tests/e2e/support/worlds.ts` already gives each Playwright worker:
 *
 * 1. It builds once (`build:e2e`).
 * 2. It starts a server of that build for each world the two runs will use, one after another, each answering before
 *    the next starts: worlds 1 to `chromium` for the `chromium` run, and the next `destructive` ones for the
 *    `destructive` run, each on its port in the checkout's band and with its world emptied. World 0 (the app's own port
 *    and `.data`) is never touched, so a `pnpm dev` left running is left alone; a production-build server on the app's
 *    port (a plain `E2E_BUILD=1 pnpm test:e2e`) is not, since the build replaces the files it serves. Every server has
 *    copied its static assets into the one standalone directory before any test sends a request, which two Playwright
 *    runs starting their own servers could not promise each other.
 * 3. It runs the two projects as two Playwright runs at the same time (`E2E_FIRST_WORLD` tells each where its worlds
 *    start, and that its servers are already up), each with its own output directory, their lines prefixed.
 * 4. It stops every server, and fails if either run failed or a server died while they ran.
 *
 * Usage, from the app (or `pnpm test:e2e:parallel` from the workspace root):
 *   pnpm test:e2e:parallel [--chromium <n>] [--destructive <n>] [-- <playwright args for both runs>]
 * Its output goes under `test-results-parallel/`, out of the way of a plain run's `test-results/`: each server's log
 * (`world-<k>.log`) and each run's traces and screenshots (`chromium/`, `destructive/`). One runner at a time per
 * checkout: a second refuses to start while the first's lock (`test-results-parallel/lock`) names a live process.
 */
import { type ChildProcess, spawn } from 'node:child_process'
import { createWriteStream, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { originFor } from '@sssb/tools/ports'
import { MAX_WORLDS, worldOriginOf, worldRootOf, worldServerEnv } from '../tests/e2e/support/world-band'

const APP_DIR = path.resolve(__dirname, '..')
const OUT_DIR = path.join(APP_DIR, 'test-results-parallel')
const LOCK = path.join(OUT_DIR, 'lock')
/** A start of a build already made: CI's build and start took 26 to 39 s together, and the start is a few of those. */
const SERVER_START_TIMEOUT_MS = 60_000
const USAGE = 'usage: pnpm test:e2e:parallel [--chromium <n>] [--destructive <n>] [-- <playwright args for both runs>]'

interface Options {
    chromium: number
    destructive: number
    playwrightArgs: string[]
}

/**
 * Three workers for `chromium` and four for `destructive`, all seven worlds a checkout has besides its own: the
 * destructive project is the long pole (116 s against 56 s at three each, the decision log's "The parallel e2e runner").
 */
function parseArgs(argv: string[]): Options {
    const options: Options = { chromium: 3, destructive: 4, playwrightArgs: [] }
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]
        if (arg === '--') {
            options.playwrightArgs = argv.slice(i + 1)
            break
        }
        if (arg !== '--chromium' && arg !== '--destructive') throw new Error(`unknown argument "${arg}"\n${USAGE}`)
        const n = Number(argv[++i])
        if (!Number.isInteger(n) || n < 1) throw new Error(`${arg} takes a whole number of workers from 1\n${USAGE}`)
        options[arg === '--chromium' ? 'chromium' : 'destructive'] = n
    }
    // World 0 is the app's own; the band has MAX_WORLDS - 1 more.
    if (options.chromium + options.destructive > MAX_WORLDS - 1) {
        throw new Error(
            `--chromium and --destructive come to ${options.chromium + options.destructive} worlds; a checkout has ` +
                `${MAX_WORLDS - 1} besides its own (tests/e2e/support/world-band.ts)`,
        )
    }
    return options
}

/**
 * Takes the checkout's lock, created only if absent (`wx`), so two runners started together cannot both hold it. A lock
 * whose process is gone (or that names none) is taken over, once; a live holder is named.
 */
function takeLock(): void {
    mkdirSync(OUT_DIR, { recursive: true })
    for (let attempt = 0; ; attempt++) {
        try {
            writeFileSync(LOCK, String(process.pid), { flag: 'wx' })
            return
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || attempt > 0) throw error
        }
        const holder = Number(readFileSync(LOCK, 'utf8'))
        if (Number.isInteger(holder) && holder > 0 && alive(holder)) {
            throw new Error(`another parallel run (pid ${holder}) holds ${LOCK}; wait for it to finish`)
        }
        rmSync(LOCK, { force: true })
    }
}

/** Removes the lock only while it is still this runner's. */
function releaseLock(): void {
    try {
        if (Number(readFileSync(LOCK, 'utf8')) === process.pid) rmSync(LOCK, { force: true })
    } catch {
        // Gone already.
    }
}

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM'
    }
}

/**
 * Started in a process group of its own, so stopping it stops the shell, pnpm and node processes under it too. An
 * error starting it (no `pnpm` on the path) is reported by its exit, never thrown past the cleanup.
 */
function start(command: string, args: string[], env: Record<string, string>): ChildProcess {
    const child = spawn(command, args, { cwd: APP_DIR, env: { ...process.env, ...env }, detached: true })
    child.on('error', (error) => console.error(`[e2e-parallel] could not start ${command}: ${error.message}`))
    return child
}

function stop(child: ChildProcess): void {
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return
    try {
        process.kill(-child.pid, 'SIGTERM')
    } catch {
        // Already gone.
    }
}

/** Its status once its output has been read to the end (`close`), so its last lines print before the runner's own. */
function finished(child: ChildProcess): Promise<number> {
    return new Promise((resolve) => {
        if (child.exitCode !== null && child.stdout?.readableEnded !== false) return resolve(child.exitCode)
        if (child.signalCode !== null && child.stdout?.readableEnded !== false) return resolve(1)
        child.on('error', () => resolve(1))
        child.on('close', (code, signal) => resolve(code ?? (signal ? 1 : 0)))
    })
}

/**
 * Whether nothing listens on `port`: nothing answers a connection on the IPv4 or the IPv6 loopback (a server on `::`
 * or `0.0.0.0` answers both, and the browser's `localhost` may reach either), and it can be bound on 127.0.0.1, where
 * `sssb serve-standalone` binds.
 */
async function portFree(port: number): Promise<boolean> {
    for (const host of ['127.0.0.1', '::1']) {
        if (await answers(host, port)) return false
    }
    return new Promise((resolve) => {
        const probe = createServer()
        probe.once('error', () => resolve(false))
        probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)))
    })
}

function answers(host: string, port: number): Promise<boolean> {
    return new Promise((resolve) => {
        const socket = connect({ host, port })
        socket.setTimeout(1_000)
        socket.once('connect', () => {
            socket.destroy()
            resolve(true)
        })
        socket.once('timeout', () => {
            socket.destroy()
            resolve(false)
        })
        socket.once('error', () => resolve(false))
    })
}

function prefixLines(child: ChildProcess, prefix: string): void {
    for (const stream of [child.stdout, child.stderr]) {
        if (stream) createInterface({ input: stream }).on('line', (line) => console.log(`${prefix} ${line}`))
    }
}

/**
 * Resolves once this world's server answers on 127.0.0.1, the address `sssb serve-standalone` binds (its port was
 * free of every other listener a moment before), and rejects if the server exits first or takes too long.
 */
async function answered(origin: string, server: ChildProcess, log: string): Promise<void> {
    const own = new URL(origin)
    own.hostname = '127.0.0.1'
    const deadline = Date.now() + SERVER_START_TIMEOUT_MS
    while (Date.now() < deadline) {
        if (server.exitCode !== null || server.signalCode !== null) {
            throw new Error(`the server for ${origin} exited before it answered:\n${tail(log)}`)
        }
        try {
            await fetch(own, { signal: AbortSignal.timeout(2_000), redirect: 'manual' })
            return
        } catch {
            await new Promise((resolve) => setTimeout(resolve, 250))
        }
    }
    throw new Error(`the server for ${origin} did not answer within ${SERVER_START_TIMEOUT_MS / 1000} s:\n${tail(log)}`)
}

function tail(file: string): string {
    try {
        return readFileSync(file, 'utf8').split('\n').slice(-20).join('\n')
    } catch {
        return '(no log)'
    }
}

function seconds(since: number): string {
    return `${((Date.now() - since) / 1000).toFixed(0)} s`
}

async function main(): Promise<number> {
    const options = parseArgs(process.argv.slice(2))
    const base = originFor('showcase')
    const runs = [
        { project: 'chromium', workers: options.chromium, firstWorld: 1, extra: [] as string[] },
        // `--no-deps`: the project's dependency on `chromium` orders two projects in one world; here they have none in common.
        {
            project: 'destructive',
            workers: options.destructive,
            firstWorld: 1 + options.chromium,
            extra: ['--no-deps'],
        },
    ]
    const worlds = runs.flatMap((run) => Array.from({ length: run.workers }, (_, i) => run.firstWorld + i))

    takeLock()
    const servers: ChildProcess[] = []
    const children: ChildProcess[] = []
    const stopAll = () => {
        for (const child of [...children, ...servers]) stop(child)
    }
    // The children run in process groups of their own, so nothing reaches them but this: on any way out, a signal, a
    // closed terminal or an uncaught error, stop them, or they hold the band's ports for the next run.
    process.on('exit', () => {
        stopAll()
        releaseLock()
    })
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => process.exit(130))

    for (const world of worlds) {
        const port = Number(new URL(worldOriginOf(base, world)).port)
        if (!(await portFree(port))) {
            throw new Error(
                `port ${port} (world ${world}) is taken: a server an earlier run left, or another program ` +
                    `(\`lsof -nP -iTCP:${port} -sTCP:LISTEN\` names it)`,
            )
        }
    }

    const began = Date.now()
    console.log('[e2e-parallel] building once (build:e2e)')
    // Detached like the others, so a signal to the runner alone stops the build too rather than leaving it writing `.next`.
    const build = spawn('pnpm', ['run', 'build:e2e'], { cwd: APP_DIR, stdio: 'inherit', detached: true })
    children.push(build)
    if ((await finished(build)) !== 0) throw new Error('build:e2e failed')
    children.length = 0
    console.log(`[e2e-parallel] built in ${seconds(began)}`)

    try {
        const serving = Date.now()
        // One after another, each answering before the next starts: every `sssb serve-standalone` copies the build's
        // static assets into the standalone directory they all serve from, and none may do so while another serves.
        for (const world of worlds) {
            rmSync(worldRootOf(world), { recursive: true, force: true })
            const log = path.join(OUT_DIR, `world-${world}.log`)
            const server = start('pnpm', ['run', 'start:e2e'], worldServerEnv(base, world))
            servers.push(server)
            const out = createWriteStream(log)
            // Both streams into one file, which ends once the server's output has (`close`), not with the first stream.
            server.stdout?.pipe(out, { end: false })
            server.stderr?.pipe(out, { end: false })
            server.once('close', () => out.end())
            await answered(worldOriginOf(base, world), server, log)
        }
        // One that answered and then died while the later ones started would otherwise go unnoticed.
        servers.forEach((server, i) => {
            if (server.exitCode !== null || server.signalCode !== null) {
                const log = path.join(OUT_DIR, `world-${worlds[i]}.log`)
                throw new Error(`the server of world ${worlds[i]} exited after it answered:\n${tail(log)}`)
            }
        })
        console.log(`[e2e-parallel] ${worlds.length} servers up in ${seconds(serving)} (logs: ${OUT_DIR})`)

        // A server that dies while the runs go fails every test its world has left: say which, and stop both runs.
        let serverDied = false
        servers.forEach((server, i) => {
            server.once('exit', () => {
                if (children.every((child) => child.exitCode !== null || child.signalCode !== null)) return
                serverDied = true
                const log = path.join(OUT_DIR, `world-${worlds[i]}.log`)
                console.error(
                    `[e2e-parallel] the server of world ${worlds[i]} exited while the runs went:\n${tail(log)}`,
                )
                for (const child of children) stop(child)
            })
        })

        const testing = Date.now()
        const results = await Promise.all(
            runs.map(async (run) => {
                const child = start(
                    'pnpm',
                    [
                        'exec',
                        'playwright',
                        'test',
                        `--project=${run.project}`,
                        ...run.extra,
                        `--output=${path.join(OUT_DIR, run.project)}`,
                        // Arguments after `--` go to both runs; one naming only the other project's specs is not a failure.
                        '--pass-with-no-tests',
                        ...options.playwrightArgs,
                    ],
                    {
                        NEXT_TELEMETRY_DISABLED: '1',
                        E2E_BUILD: '1',
                        E2E_WORKERS: String(run.workers),
                        E2E_FIRST_WORLD: String(run.firstWorld),
                    },
                )
                children.push(child)
                prefixLines(child, `[${run.project}]`)
                const status = await finished(child)
                console.log(
                    `[e2e-parallel] ${run.project}: ${status === 0 ? 'passed' : 'FAILED'} in ${seconds(testing)}`,
                )
                return status
            }),
        )
        console.log(`[e2e-parallel] done in ${seconds(began)} (build, servers and both runs)`)
        return results.every((status) => status === 0) && !serverDied ? 0 : 1
    } finally {
        stopAll()
        await Promise.all(servers.map(finished))
    }
}

main().then(
    (status) => process.exit(status),
    (error: unknown) => {
        console.error(`[e2e-parallel] ${error instanceof Error ? error.message : String(error)}`)
        process.exit(1)
    },
)
