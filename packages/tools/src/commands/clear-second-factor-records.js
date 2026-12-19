// @ts-check
// `sssb clear-second-factor-records`: removes the `sssbSecondFactorsSeen` key that SSSB 0.32 and 0.33 wrote into Clerk
// users' private metadata (`{ at: <ms>, factors: "<comma-joined>" }`). SSSB never reads it again. A dry run unless
// `--apply`. SAFE ON A SHARED INSTANCE: it reads only the users it is told to (`--user`, `--users-file`) and walks the
// whole instance only under an explicit `--all-users`; it writes only a user whose private metadata holds that exact
// key, and writes only that key (Clerk deep-merges a metadata update, and a `null` value deletes the key).
// Plain `fetch` against Clerk's Backend REST API; the core takes its I/O as arguments so tests never touch a network.
import { appendFileSync, readFileSync } from 'node:fs'
import { UsageError } from '../app.js'

const KEY = 'sssbSecondFactorsSeen'
const MAX_ATTEMPTS = 5
const TIMEOUT_MS = 15_000

const HELP = [
    'usage: sssb clear-second-factor-records (--user <id>... | --users-file <path> | --all-users) [--apply]',
    '                                        [--api-url <url>] [--page-size <1-500>] [--offset <n>]',
    '                                        [--delay-ms <n>] [--log <file>]',
    '',
    `Removes the "${KEY}" key SSSB 0.32-0.33 wrote into Clerk users' private metadata.`,
    '',
    '  * You must say which users to read: --user <id> (repeatable) and/or --users-file <path> (one Clerk user id per',
    '    line; blank lines and # comments ignored). Each is read by id, and a user Clerk no longer has is reported as',
    '    "missing" and does not fail the run.',
    '  * --all-users instead lists and READS EVERY USER OF THE INSTANCE (Clerk cannot filter by metadata). Use it only on',
    '    an instance that this app alone uses, never one another product shares. It cannot be combined with targets.',
    '    It pages by offset, so a user deleted during the run can make it miss one: run it again until it finds none.',
    '  * A DRY RUN by default: it reads and reports, and sends no write. Pass --apply to remove the keys.',
    `  * It touches only that one key, and only on users whose private metadata holds it. Every other user, and every`,
    '    other metadata key, is left as it is, so it is safe on a Clerk instance another product shares.',
    '  * The secret key is read from CLERK_SECRET_KEY and never printed.',
    '  * It prints each affected Clerk user id and the recorded value (never an email, a name or other metadata).',
    '',
    'options:',
    '  --apply            send the removals (without it nothing is written)',
    '  --user <id>        a Clerk user id to check (repeatable)',
    '  --users-file <p>   a file of Clerk user ids, one per line',
    '  --all-users        read every user of the instance (see above)',
    '  --offset <n>       with --all-users only: start listing at this offset (resume a stopped run), default 0',
    '  --page-size <n>    users per request, 1 to 500, default 100',
    '  --delay-ms <n>     pause between writes, default 0',
    '  --log <file>       also append one JSON line per affected user and a summary line to this file',
    '  --api-url <url>    Clerk Backend API origin, default https://api.clerk.com',
    '',
    'Calls are paced one at a time; 429 and 5xx answers are retried with backoff (up to 5 attempts). A 401 or 403',
    'stops the run. Exit code 0 when nothing failed, 1 when a user failed or the run stopped early.',
].join('\n')

/**
 * The origin `--api-url` names. The secret key goes to it, so only `https:`, or `http:` on a loopback host (a test's
 * stand-in): a URL with a path, a query, user info or another scheme is refused.
 * @param {string} value
 */
function apiOrigin(value) {
    /** @type {URL} */
    let url
    try {
        url = new URL(value)
    } catch {
        throw new UsageError(`sssb clear-second-factor-records: --api-url "${value}" is not a URL`)
    }
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))
        throw new UsageError('sssb clear-second-factor-records: --api-url must be https: (http: only for localhost)')
    if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== ''))
        throw new UsageError('sssb clear-second-factor-records: --api-url takes an origin only (https://host[:port])')
    return url.origin
}

/** @param {unknown} value */
function summarize(value) {
    const v = value && typeof value === 'object' ? /** @type {Record<string, unknown>} */ (value) : {}
    const at = typeof v.at === 'number' && Number.isFinite(v.at) ? new Date(v.at).toISOString() : undefined
    const factors = typeof v.factors === 'string' ? v.factors : undefined
    return { at, factors }
}

/**
 * @param {string[]} args
 * @returns {{ apply: boolean, help: boolean, apiUrl: string, pageSize: number, offset: number, delayMs: number, allUsers: boolean, users: string[], usersFile?: string, log?: string }}
 */
function parseArgs(args) {
    const opts = {
        apply: false,
        help: false,
        apiUrl: 'https://api.clerk.com',
        pageSize: 100,
        offset: 0,
        delayMs: 0,
        allUsers: false,
        users: /** @type {string[]} */ ([]),
    }
    /** @type {string | undefined} */
    let log
    /** @type {string | undefined} */
    let usersFile
    let offsetGiven = false
    /** @param {string} name @param {number} i @param {number} min @param {number} max */
    const intAt = (name, i, min, max) => {
        const n = Number(args[i])
        if (args[i] === undefined || !Number.isInteger(n) || n < min || n > max)
            throw new UsageError(`sssb clear-second-factor-records: ${name} takes an integer from ${min} to ${max}`)
        return n
    }
    for (let i = 0; i < args.length; i++) {
        const a = args[i]
        if (a === '--apply') opts.apply = true
        else if (a === '--help' || a === '-h') opts.help = true
        else if (a === '--api-url') {
            if (!args[++i]) throw new UsageError('sssb clear-second-factor-records: --api-url takes a URL')
            opts.apiUrl = apiOrigin(/** @type {string} */ (args[i]))
        } else if (a === '--page-size') opts.pageSize = intAt(a, ++i, 1, 500)
        else if (a === '--all-users') opts.allUsers = true
        else if (a === '--user') {
            if (!args[++i]) throw new UsageError('sssb clear-second-factor-records: --user takes a Clerk user id')
            opts.users.push(/** @type {string} */ (args[i]))
        } else if (a === '--users-file') {
            if (!args[++i]) throw new UsageError('sssb clear-second-factor-records: --users-file takes a file')
            usersFile = args[i]
        } else if (a === '--offset') {
            offsetGiven = true
            opts.offset = intAt(a, ++i, 0, Number.MAX_SAFE_INTEGER)
        } else if (a === '--delay-ms') opts.delayMs = intAt(a, ++i, 0, 600_000)
        else if (a === '--log') {
            if (!args[++i]) throw new UsageError('sssb clear-second-factor-records: --log takes a file')
            log = args[i]
        } else throw new UsageError(`sssb clear-second-factor-records: unknown argument "${a}"\n\n${HELP}`)
    }
    const hasTargets = opts.users.length > 0 || usersFile !== undefined
    if (!opts.help) {
        if (opts.allUsers && hasTargets)
            throw new UsageError(
                'sssb clear-second-factor-records: --all-users reads every user and cannot be combined with --user or --users-file',
            )
        if (!opts.allUsers && !hasTargets)
            throw new UsageError(
                [
                    'sssb clear-second-factor-records: say which users to read.',
                    '  --user <id> (repeatable) and/or --users-file <path> read only the Clerk users you name;',
                    '  --all-users reads EVERY user of the instance, so use it only on an instance this app alone uses.',
                ].join('\n'),
            )
        if (offsetGiven && !opts.allUsers)
            throw new UsageError('sssb clear-second-factor-records: --offset applies only to --all-users')
    }
    return { ...opts, ...(log === undefined ? {} : { log }), ...(usersFile === undefined ? {} : { usersFile }) }
}

/** A run that must stop at once. */
class StopRun extends Error {}

/**
 * @typedef {{
 *   fetch?: typeof fetch,
 *   env?: Record<string, string | undefined>,
 *   stdout?: (line: string) => void,
 *   stderr?: (line: string) => void,
 *   sleep?: (ms: number) => Promise<void>,
 *   now?: () => number,
 *   appendLog?: (file: string, text: string) => void,
 *   readFile?: (file: string) => string,
 * }} Io
 */

/**
 * @param {string[]} args
 * @param {Io} [io]
 * @returns {Promise<number>}
 */
export async function run(args, io = {}) {
    const {
        fetch: doFetch = globalThis.fetch,
        env = process.env,
        stdout = (line) => console.log(line),
        stderr = (line) => console.error(line),
        sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        now = () => Date.now(),
        appendLog = (file, text) => appendFileSync(file, text),
        readFile = (file) => readFileSync(file, 'utf8'),
    } = io
    const opts = parseArgs(args)
    if (opts.help) {
        stdout(HELP)
        return 0
    }
    /** @type {string[]} */
    const targets = [...opts.users]
    if (opts.usersFile !== undefined) {
        let text
        try {
            text = readFile(opts.usersFile)
        } catch {
            throw new UsageError(`sssb clear-second-factor-records: cannot read ${opts.usersFile}`)
        }
        for (const raw of text.split('\n')) {
            const line = raw.replace(/#.*$/, '').trim()
            if (line) targets.push(line)
        }
        if (targets.length === 0)
            throw new UsageError(`sssb clear-second-factor-records: ${opts.usersFile} names no user`)
    }
    const secret = env.CLERK_SECRET_KEY
    if (!secret)
        throw new UsageError('sssb clear-second-factor-records: set CLERK_SECRET_KEY to the instance secret key')

    const kind = secret.startsWith('sk_live_')
        ? 'production (sk_live_)'
        : secret.startsWith('sk_test_')
          ? 'development (sk_test_)'
          : 'unrecognised'
    stdout(
        `clear-second-factor-records: ${opts.apply ? 'APPLY (keys will be removed)' : 'DRY RUN (nothing is written)'}`,
    )
    stdout(
        opts.allUsers
            ? 'scope: ALL USERS of the instance (every user will be read)'
            : `scope: ${new Set(targets).size} named user(s) only; no listing`,
    )
    stdout(`Clerk instance key: ${kind}; API ${opts.apiUrl}`)
    if (opts.apiUrl !== 'https://api.clerk.com')
        stderr(`clear-second-factor-records: the secret key goes to ${opts.apiUrl}, not Clerk's own API`)

    /** @param {string} line */
    const record = (line) => {
        if (opts.log) appendLog(opts.log, line + '\n')
    }

    /**
     * One HTTP call with a timeout and retries on 429, 5xx and network failure. Returns the final response; throws
     * StopRun on 401/403.
     * @param {string} url @param {RequestInit} init
     */
    async function call(url, init) {
        /** @type {string} */
        let last = 'no response'
        for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
            /** @type {Response | undefined} */
            let res
            try {
                res = await doFetch(url, {
                    ...init,
                    headers: { Authorization: `Bearer ${secret}`, Accept: 'application/json', ...init.headers },
                    signal: AbortSignal.timeout(TIMEOUT_MS),
                })
            } catch (error) {
                last = `network error (${error instanceof Error ? error.name : 'unknown'})`
            }
            if (res) {
                if (res.status === 401 || res.status === 403)
                    throw new StopRun(`Clerk answered ${res.status}: the key is wrong or lacks rights`)
                if (res.status !== 429 && res.status < 500) return res
                last = `HTTP ${res.status}`
                if (attempt < MAX_ATTEMPTS) {
                    const retryAfter = Number(res.headers.get('retry-after'))
                    // At most a minute: a longer Retry-After would leave the run silent for that long.
                    const wait =
                        Number.isFinite(retryAfter) && retryAfter > 0 && retryAfter <= 60
                            ? retryAfter * 1000
                            : 2 ** (attempt - 1) * 1000
                    await sleep(wait)
                    continue
                }
            }
            if (!res && attempt < MAX_ATTEMPTS) await sleep(2 ** (attempt - 1) * 1000)
        }
        throw new Error(`${last} after ${MAX_ATTEMPTS} attempts`)
    }

    let read = 0
    let withKey = 0
    let done = 0
    let failed = 0
    let offset = opts.offset
    /** @type {string | undefined} */
    let stopped
    let missing = 0

    /** @param {any} user */
    async function handle(user) {
        read++
        const meta = user?.private_metadata
        if (typeof user?.id !== 'string' || !meta || typeof meta !== 'object' || !Object.hasOwn(meta, KEY)) return
        withKey++
        const { at, factors } = summarize(meta[KEY])
        const shown = `at=${at ?? 'unknown'} factors=${factors ?? 'unknown'}`
        /** @type {Record<string, unknown>} */
        const entry = { userId: user.id, at: at ?? null, factors: factors ?? null }
        if (!opts.apply) {
            stdout(`would remove  ${user.id}  ${shown}`)
            record(JSON.stringify({ ...entry, action: 'would-remove' }))
            done++
            return
        }
        if (opts.delayMs > 0) await sleep(opts.delayMs)
        try {
            const patch = await call(`${opts.apiUrl}/v1/users/${encodeURIComponent(user.id)}/metadata`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ private_metadata: { [KEY]: null } }),
            })
            if (patch.status === 404) {
                // Deleted between the read and the write: nothing left to clear.
                missing++
                stdout(`missing       ${user.id}  ${shown}`)
                record(JSON.stringify({ ...entry, action: 'missing', status: 404 }))
            } else if (patch.ok) {
                stdout(`removed       ${user.id}  ${shown}`)
                record(JSON.stringify({ ...entry, action: 'removed', status: patch.status }))
                done++
            } else {
                failed++
                stdout(`failed        ${user.id}  ${shown}  (HTTP ${patch.status})`)
                record(JSON.stringify({ ...entry, action: 'failed', status: patch.status }))
            }
        } catch (error) {
            if (error instanceof StopRun) throw error
            failed++
            const message = error instanceof Error ? error.message : String(error)
            stdout(`failed        ${user.id}  ${shown}  (${message})`)
            record(JSON.stringify({ ...entry, action: 'failed', error: message }))
        }
    }

    try {
        if (!opts.allUsers) {
            for (const id of new Set(targets)) {
                let res
                try {
                    res = await call(`${opts.apiUrl}/v1/users/${encodeURIComponent(id)}`, { method: 'GET' })
                } catch (error) {
                    if (error instanceof StopRun) throw error
                    failed++
                    const message = error instanceof Error ? error.message : String(error)
                    stdout(`failed        ${id}  (read: ${message})`)
                    record(JSON.stringify({ userId: id, action: 'failed', error: `read: ${message}` }))
                    continue
                }
                if (res.status === 404) {
                    missing++
                    stdout(`missing       ${id}`)
                    record(JSON.stringify({ userId: id, action: 'missing', status: 404 }))
                } else if (!res.ok) {
                    failed++
                    stdout(`failed        ${id}  (read: HTTP ${res.status})`)
                    record(JSON.stringify({ userId: id, action: 'failed', status: res.status, error: 'read' }))
                } else {
                    const body = await res.json().catch(() => undefined)
                    if (body === undefined) {
                        failed++
                        stdout(`failed        ${id}  (read: not JSON)`)
                        record(JSON.stringify({ userId: id, action: 'failed', error: 'read: not JSON' }))
                    } else await handle(body)
                }
            }
        } else
            for (;;) {
                const url = `${opts.apiUrl}/v1/users?limit=${opts.pageSize}&offset=${offset}&order_by=%2Bcreated_at`
                /** @type {Response} */
                let res
                try {
                    res = await call(url, { method: 'GET' })
                } catch (error) {
                    if (error instanceof StopRun) throw error
                    throw new StopRun(
                        `listing users failed at offset ${offset}: ${error instanceof Error ? error.message : error}. Resume with --offset ${offset}`,
                    )
                }
                if (!res.ok)
                    throw new StopRun(
                        `listing users answered ${res.status} at offset ${offset}. Resume with --offset ${offset}`,
                    )
                const page = /** @type {unknown} */ (await res.json().catch(() => undefined))
                if (!Array.isArray(page))
                    throw new StopRun(
                        `listing users returned no array at offset ${offset}. Resume with --offset ${offset}`,
                    )
                // Only an empty page ends the run: the list is eventually consistent, so a short page proves nothing.
                if (page.length === 0) break
                for (const user of page) await handle(user)
                offset += page.length
                stdout(`progress: offset ${offset}, ${read} users read, ${withKey} with the key`)
            }
    } catch (error) {
        if (!(error instanceof StopRun)) throw error
        stopped = error.message
        stderr(`clear-second-factor-records: stopped: ${stopped}`)
    }

    const verb = opts.apply ? 'removed' : 'would remove'
    stdout(
        `summary: ${read} users read, ${withKey} with ${KEY}, ${done} ${verb}, ${failed} failed${missing ? `, ${missing} missing` : ''}${stopped ? ' (run stopped early)' : ''}`,
    )
    record(
        JSON.stringify({
            summary: true,
            at: new Date(now()).toISOString(),
            apply: opts.apply,
            read,
            withKey,
            missing,
            [opts.apply ? 'removed' : 'wouldRemove']: done,
            failed,
            stopped: stopped ?? null,
        }),
    )
    return failed > 0 || stopped ? 1 : 0
}
