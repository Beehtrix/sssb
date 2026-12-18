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
 *    and `.data`) is never touched, so a `pnpm dev` left running is left alone. Every server has copied its static
 *    assets into the one standalone directory before any test sends a request, which two Playwright runs starting their
 *    own servers could not promise each other.
 * 3. It runs the two projects as two Playwright runs at the same time (`E2E_FIRST_WORLD` tells each where its worlds
 *    start, and that its servers are already up), each with its own output directory, their lines prefixed.
 * 4. It stops every server, and fails if either run failed.
 *
 * Usage, from the app (or `pnpm test:e2e:parallel` from the workspace root):
 *   pnpm test:e2e:parallel [--chromium <n>] [--destructive <n>] [-- <playwright args for both runs>]
 * Each server's output goes to `test-results/e2e-parallel/world-<k>.log`.
 */
import { type ChildProcess, spawn } from 'node:child_process'
import { createWriteStream, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { originFor } from '@sssb/tools/ports'
import { MAX_WORLDS, worldOrigin, worldRoot, worldServerEnv } from '../tests/e2e/support/worlds'

const APP_DIR = path.resolve(__dirname, '..')
const LOG_DIR = path.join(APP_DIR, 'test-results', 'e2e-parallel')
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
                `${MAX_WORLDS - 1} besides its own (tests/e2e/support/worlds.ts)`,
        )
    }
    return options
}

/** Started in a process group of its own, so stopping it stops the shell, pnpm and node processes under it too. */
function start(command: string, args: string[], env: Record<string, string>): ChildProcess {
    return spawn(command, args, { cwd: APP_DIR, env: { ...process.env, ...env }, detached: true })
}

function stop(child: ChildProcess): void {
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return
    try {
        process.kill(-child.pid, 'SIGTERM')
    } catch {
        // Already gone.
    }
}

function exited(child: ChildProcess): Promise<number> {
    return new Promise((resolve) => {
        if (child.exitCode !== null) return resolve(child.exitCode)
        if (child.signalCode !== null) return resolve(1)
        child.on('error', () => resolve(1))
        child.on('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)))
    })
}

/** A port another program holds would make that world's server fail its start: say which, before building. */
function portFree(port: number): Promise<boolean> {
    return new Promise((resolve) => {
        const probe = createServer()
        probe.once('error', () => resolve(false))
        probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)))
    })
}

function prefixLines(child: ChildProcess, prefix: string): void {
    for (const stream of [child.stdout, child.stderr]) {
        if (stream) createInterface({ input: stream }).on('line', (line) => console.log(`${prefix} ${line}`))
    }
}

/** Resolves once `origin` answers anything at all, and rejects if the server exits first or takes too long. */
async function answered(origin: string, server: ChildProcess, log: string): Promise<void> {
    const deadline = Date.now() + SERVER_START_TIMEOUT_MS
    while (Date.now() < deadline) {
        if (server.exitCode !== null || server.signalCode !== null) {
            throw new Error(`the server for ${origin} exited before it answered:\n${tail(log)}`)
        }
        try {
            await fetch(origin, { signal: AbortSignal.timeout(2_000), redirect: 'manual' })
            return
        } catch {
            await new Promise((resolve) => setTimeout(resolve, 250))
        }
    }
    throw new Error(`the server for ${origin} did not answer within ${SERVER_START_TIMEOUT_MS / 1000} s:\n${tail(log)}`)
}

function tail(file: string): string {
    return readFileSync(file, 'utf8').split('\n').slice(-20).join('\n')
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

    for (const world of worlds) {
        const port = Number(new URL(worldOrigin(base, world)).port)
        if (!(await portFree(port))) {
            throw new Error(
                `port ${port} (world ${world}) is taken: a server an earlier run left, or another program ` +
                    `(\`lsof -nP -iTCP:${port} -sTCP:LISTEN\` names it)`,
            )
        }
    }

    const began = Date.now()
    console.log('[e2e-parallel] building once (build:e2e)')
    const build = spawn('pnpm', ['run', 'build:e2e'], { cwd: APP_DIR, stdio: 'inherit' })
    if ((await exited(build)) !== 0) throw new Error('build:e2e failed')
    console.log(`[e2e-parallel] built in ${seconds(began)}`)

    const servers: ChildProcess[] = []
    const children: ChildProcess[] = []
    const stopAll = () => {
        for (const child of [...children, ...servers]) stop(child)
    }
    const onSignal = () => {
        stopAll()
        process.exit(130)
    }
    process.on('SIGINT', onSignal)
    process.on('SIGTERM', onSignal)

    try {
        mkdirSync(LOG_DIR, { recursive: true })
        const serving = Date.now()
        // One after another, each answering before the next starts: every `sssb serve-standalone` copies the build's
        // static assets into the standalone directory they all serve from, and none may do so while another serves.
        for (const world of worlds) {
            rmSync(worldRoot(world), { recursive: true, force: true })
            const log = path.join(LOG_DIR, `world-${world}.log`)
            const server = start('pnpm', ['run', 'start:e2e'], worldServerEnv(base, world))
            servers.push(server)
            const out = createWriteStream(log)
            server.stdout?.pipe(out)
            server.stderr?.pipe(out)
            await answered(worldOrigin(base, world), server, log)
        }
        console.log(`[e2e-parallel] ${worlds.length} servers up in ${seconds(serving)} (logs: ${LOG_DIR})`)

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
                        `--output=${path.join('test-results', run.project)}`,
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
                const status = await exited(child)
                console.log(
                    `[e2e-parallel] ${run.project}: ${status === 0 ? 'passed' : 'FAILED'} in ${seconds(testing)}`,
                )
                return status
            }),
        )
        console.log(`[e2e-parallel] done in ${seconds(began)} (build, servers and both runs)`)
        return results.every((status) => status === 0) ? 0 : 1
    } finally {
        stopAll()
        await Promise.all(servers.map(exited))
    }
}

main().then(
    (status) => process.exit(status),
    (error: unknown) => {
        console.error(`[e2e-parallel] ${error instanceof Error ? error.message : String(error)}`)
        process.exit(1)
    },
)
