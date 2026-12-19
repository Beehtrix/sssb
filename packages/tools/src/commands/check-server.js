// @ts-check
// `sssb check-server [--app <dir>] [--zip <file, from the app>] [--path <path>] [--env NAME=VALUE]... [--timeout <seconds>]`: unpacks
// the zip `sssb package-server` wrote into a directory of its own, starts its `run.sh` with stand-in values for everything a real
// deployment's server needs, and fails unless the server answers a GET of `--path` (`/api/health`) with a 2xx. What it
// proves: every module the server loads to start and answer that request is in the bundle, where Node finds it, its
// run.sh starts it, and, where the route loads the real adapters (the starter's imports `@sssb/kit/adapters/index`,
// which builds them), that they accept a deployment's shape of environment. What it cannot: that the deployment's own
// values are right, which only the deployed server's `/api/health` and sign-in page show (docs/runbooks/deploy.md).
//
// It listens on loopback alone (HOSTNAME `localhost`, below), where the function's server listens on every address
// (HOSTNAME 0.0.0.0): the check's server holds stand-in values, but nothing on the network has a reason to reach it
// while the check runs (safeinsights/sssb#1015). It is asked at the address its port was proved free at (`freePort`).
//
// HERMETIC. The server is handed the stand-ins and nothing of this shell's environment but PATH (so `node` is found,
// this Node first; HOME and TMPDIR point into the unpacked bundle), so no credential of the machine running the check
// reaches it. The stand-ins point at nothing:
// the database URL at a closed local port, Clerk's keys at a reserved `.invalid` name, AWS at no account. The health
// route reads no data, so nothing is called; a server that reached out anyway would fail, not leak.
//
// The stand-ins cover what a real deployment requires with every optional port at its default (`pg`, the storage,
// email, LLM and job ports as `@sssb/kit` defaults them: the kit's `required-env.json` snapshot). A deployment that
// chooses otherwise passes its switches, `--env STORAGE_PROVIDER=none`, as its stack sets them; any `--env` replaces a
// stand-in. The server runs under APP_MODE=real: the zip is what a deployment ships.
import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { request } from 'node:http'
import { createServer } from 'node:net'
import { constants, tmpdir } from 'node:os'
import path from 'node:path'
import { takeAppDir, takeOption, UsageError } from '../app.js'
import { readZip } from '../server-package/zip.js'
import { DEFAULT_OUT } from './package-server.js'

/** A Clerk publishable key for a frontend API at a reserved name that resolves nowhere: `pk_live_` + base64("<host>$"). */
const STANDIN_PUBLISHABLE_KEY = `pk_live_${Buffer.from('clerk.sssb-check-server.invalid$').toString('base64')}`

/**
 * Values in the shape a real deployment's server is given, pointing at nothing. Every variable `@sssb/kit` requires
 * of a `pg` deployment with its optional ports at their defaults is here (tests/tooling/server-package.test.ts holds
 * this to the kit's snapshot), so a kit that requires a new one fails that test, not an adopter's pipeline.
 * @param {number} port
 * @returns {Record<string, string>}
 */
export function standIns(port) {
    return {
        APP_MODE: 'real',
        NODE_ENV: 'production',
        NEXT_TELEMETRY_DISABLED: '1',
        DATABASE_TRANSPORT: 'pg',
        // Port 9 (discard) on loopback, where nothing listens on a machine that runs no discard service.
        DATABASE_URL: 'postgres://sssb_check_server:stand-in@127.0.0.1:9/sssb_check_server',
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: STANDIN_PUBLISHABLE_KEY,
        CLERK_SECRET_KEY: 'sk_live_sssb-check-server-stand-in',
        CLERK_AUTHORIZED_PARTIES: `http://localhost:${port}`,
        WEBHOOK_SECRET: 'sssb-check-server-stand-in-webhook-secret',
        ERASURE_LOG_KEY: 'sssb-check-server-stand-in-erasure-log-key',
        STORAGE_BUCKET: 'sssb-check-server-stand-in',
        AWS_REGION: 'us-east-1',
        // No AWS SDK reaches for credentials from the instance metadata service, or anywhere else, if one is ever asked.
        AWS_ACCESS_KEY_ID: 'sssb-check-server-stand-in',
        AWS_SECRET_ACCESS_KEY: 'sssb-check-server-stand-in',
        AWS_EC2_METADATA_DISABLED: 'true',
        EMAIL_FROM: 'SSSB check <check-server@sssb-check-server.invalid>',
        MAILGUN_API_KEY: 'sssb-check-server-stand-in',
        MAILGUN_DOMAIN: 'sssb-check-server.invalid',
        MAILGUN_WEBHOOK_SIGNING_KEY: 'sssb-check-server-stand-in',
        ANTHROPIC_API_KEY: 'sk-ant-sssb-check-server-stand-in',
        JOBS_CODEBUILD_PROJECT: 'sssb-check-server-stand-in',
    }
}

/** The name the check's server listens on: loopback, whichever family the machine resolves it to first. */
const LOOPBACK = 'localhost'

/**
 * A free port on loopback, and the address it was proved free at: the one `localhost` resolves to first (`::1` or
 * `127.0.0.1`), which the server, told `localhost`, binds too. The check asks at that address, never at `localhost`,
 * which falls back to the other family while the server is not up yet and could reach an unrelated service listening
 * there on the same port number.
 * @returns {Promise<{ host: string, port: number }>}
 */
export function freePort() {
    return new Promise((resolve, reject) => {
        const server = createServer()
        server.once('error', reject)
        server.listen(0, LOOPBACK, () => {
            const address = server.address()
            const found = typeof address === 'object' && address ? { host: address.address, port: address.port } : null
            server.close(() => (found ? resolve(found) : reject(new Error('the probe bound no port'))))
        })
    })
}

/**
 * One GET at `target`, with no redirect followed: its status and the start of its body, or null when nothing answered
 * within `limitMs`. It settles on the status line, so a server that sends headers and then stalls cannot hold it.
 * @param {{ host: string, port: number }} target
 * @param {string} urlPath
 * @param {number} limitMs
 * @returns {Promise<{ status: number, body: string } | null>}
 */
export function get({ host, port }, urlPath, limitMs) {
    return new Promise((resolve) => {
        /** @type {{ status: number, body: string } | null} */
        let answer = null
        const settle = () => {
            clearTimeout(timer)
            req.destroy()
            resolve(answer)
        }
        const req = request({ host, port, path: urlPath, method: 'GET' }, (res) => {
            answer = { status: res.statusCode ?? 0, body: '' }
            res.setEncoding('utf8')
            res.on('data', (/** @type {string} */ chunk) => {
                const got = /** @type {{ status: number, body: string }} */ (answer)
                got.body += chunk
                if (got.body.length >= 2000) settle()
            })
            res.on('end', settle)
            res.on('error', settle)
            res.on('aborted', settle)
            // The status decides; the body is only shown, so a body slow to come is cut short.
            setTimeout(settle, 1000).unref()
        })
        const timer = setTimeout(settle, limitMs)
        req.on('error', settle)
        req.end()
    })
}

/**
 * `--env NAME=VALUE` options, in order (a later one wins).
 * @param {string[]} args
 */
function takeEnv(args) {
    /** @type {Record<string, string>} */
    const env = {}
    for (let value = takeOption(args, '--env'); value !== undefined; value = takeOption(args, '--env')) {
        const at = value.indexOf('=')
        if (at <= 0) throw new UsageError(`sssb check-server: --env takes NAME=VALUE (got "${value}")`)
        env[value.slice(0, at)] = value.slice(at + 1)
    }
    return env
}

/**
 * Starts the bundle in `dir` and asks it for `urlPath`.
 * @param {{ dir: string, urlPath: string, env: Record<string, string>, timeoutMs: number, onStart?: (pid: number | undefined) => void }} options
 * @returns {Promise<{ ok: boolean, reason: string, output: string }>}
 */
export async function checkBundle({ dir, urlPath, env: overrides, timeoutMs, onStart }) {
    const runSh = path.join(dir, 'run.sh')
    if (!existsSync(runSh)) return { ok: false, reason: 'the bundle has no run.sh at its root', output: '' }
    if (!(statSync(runSh).mode & 0o100)) {
        return { ok: false, reason: 'run.sh is not executable: Lambda could not start it', output: '' }
    }
    const target = await freePort()
    const port = target.port
    // NODE_ENV is among the stand-ins; the spread of a Record hides it from the type.
    const env = /** @type {NodeJS.ProcessEnv} */ (
        /** @type {unknown} */ ({
            PATH: [path.dirname(process.execPath), process.env['PATH'] ?? ''].join(path.delimiter),
            HOME: dir,
            TMPDIR: dir,
            ...standIns(port),
            ...overrides,
            // The port is the check's own. The address is loopback, but by the name `localhost`, not `127.0.0.1`: under
            // 127.0.0.1 Next names itself `localhost` and fetches every request Clerk's middleware rewrites over the
            // network, which hangs (ADR-0001, addendum 2026-11-19; measured on the starter's real-mode build,
            // 2026-12-18 and again 2026-12-19, with and without `--dns-result-order=ipv4first`). Under `localhost` the
            // two names agree, the request is answered, and the socket is on loopback only (`::1` on the machine measured,
            // where `localhost` resolves to it first; on one that resolves it to `127.0.0.1` first, there: not measured).
            PORT: String(port),
            HOSTNAME: LOOPBACK,
        })
    )
    const child = spawn(runSh, [], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    onStart?.(child.pid)
    let output = ''
    /** @param {Buffer} chunk */
    const keep = (chunk) => {
        output = (output + chunk.toString('utf8')).slice(-20_000)
    }
    child.stdout.on('data', keep)
    child.stderr.on('data', keep)
    /** @type {{ code: number | null, signal: string | null } | null} */
    let exited = null
    /** Settles once the process has exited and its output pipes have closed (every output line is in). */
    const closed = new Promise((resolve) => {
        child.on('close', (code, signal) => {
            exited ??= { code, signal }
            resolve(undefined)
        })
        child.on('error', (error) => {
            exited = { code: null, signal: error.message }
            resolve(undefined)
        })
    })
    child.on('exit', (code, signal) => (exited ??= { code, signal }))
    /** Within `ms`, or not at all. @param {number} ms */
    const closedWithin = (ms) => Promise.race([closed, new Promise((resolve) => setTimeout(resolve, ms).unref())])
    try {
        const deadline = Date.now() + timeoutMs
        for (let left = timeoutMs; left > 0; left = deadline - Date.now()) {
            if (exited) {
                // Whatever it printed last (a missing module's stack) arrives after the exit.
                await closedWithin(1000)
                const how = /** @type {{ code: number | null, signal: string | null }} */ (exited)
                return {
                    ok: false,
                    reason: `the server exited before it answered (${how.code ?? how.signal})`,
                    output,
                }
            }
            const answer = await get(target, urlPath, Math.min(left, 15_000))
            if (answer) {
                const ok = answer.status >= 200 && answer.status < 300
                return {
                    ok,
                    reason: `GET ${urlPath} answered ${answer.status}${ok ? '' : `: ${answer.body.trim().slice(0, 500)}`}`,
                    output,
                }
            }
            await new Promise((resolve) => setTimeout(resolve, 250))
        }
        return { ok: false, reason: `nothing answered GET ${urlPath} within ${timeoutMs / 1000} s`, output }
    } finally {
        // The whole group, always: run.sh may have exited and left the server (or anything it started) running.
        killGroup(child.pid)
        child.stdout.destroy()
        child.stderr.destroy()
        await closedWithin(5000)
    }
}

/**
 * Kills a detached child's process group, which may have outlived its leader.
 * @param {number | undefined} pid
 */
function killGroup(pid) {
    if (pid === undefined) return
    try {
        process.kill(-pid, 'SIGKILL')
    } catch {
        // ESRCH: nothing of the group is left.
    }
}

/** @param {string[]} args */
export async function run(args) {
    const appDir = takeAppDir(args)
    const zipOption = takeOption(args, '--zip')
    const urlPath = takeOption(args, '--path') ?? '/api/health'
    const timeoutOption = takeOption(args, '--timeout')
    const env = takeEnv(args)
    if (args.length > 0) {
        throw new UsageError(
            'usage: sssb check-server [--app <dir>] [--zip <file>] [--path <path>] [--env NAME=VALUE]... [--timeout <seconds>]',
        )
    }
    if (!urlPath.startsWith('/')) throw new UsageError(`sssb check-server: --path must start with / (got "${urlPath}")`)
    const timeoutSeconds = timeoutOption === undefined ? 60 : Number(timeoutOption)
    if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) {
        throw new UsageError(
            `sssb check-server: --timeout must be a number of seconds above 0 (got "${timeoutOption}")`,
        )
    }
    const zipFile = path.resolve(appDir, zipOption ?? path.join(DEFAULT_OUT, 'server.zip'))
    if (!existsSync(zipFile)) {
        throw new UsageError(
            `sssb check-server: no ${zipFile}. Run \`sssb package-server\` after the app's \`next build\`.`,
        )
    }
    /** @type {number | undefined} the server's process group, while it runs */
    let running
    const dir = mkdtempSync(path.join(tmpdir(), 'sssb-check-server-'))
    // Interrupted (Ctrl-C, a CI step's timeout), the server's group is not ours to wait on: it is detached, so the
    // terminal's signal never reaches it. Kill it and take the directory away before going.
    /** @type {NodeJS.Signals[]} */
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP']
    const onSignal = (/** @type {NodeJS.Signals} */ signal) => {
        killGroup(running)
        try {
            rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
        } catch {
            // A server still writing there as it dies: the directory is left, and the exit says why we stopped.
        }
        process.exit(128 + (constants.signals[signal] ?? 1))
    }
    for (const signal of signals) process.on(signal, onSignal)
    try {
        try {
            readZip(zipFile, dir)
        } catch (error) {
            console.error(`sssb check-server: ${/** @type {Error} */ (error).message}`)
            return 1
        }
        const result = await checkBundle({
            dir,
            urlPath,
            env,
            timeoutMs: timeoutSeconds * 1000,
            onStart: (pid) => (running = pid),
        })
        if (result.ok) {
            console.log(
                `sssb check-server: ${result.reason}, from ${path.relative(process.cwd(), zipFile)} with stand-in values`,
            )
            return 0
        }
        console.error(`sssb check-server: ${result.reason}`)
        if (result.output.trim()) console.error(`--- the server's output (its end) ---\n${result.output.trimEnd()}`)
        return 1
    } finally {
        for (const signal of signals) process.off(signal, onSignal)
        rmSync(dir, { recursive: true, force: true })
    }
}
