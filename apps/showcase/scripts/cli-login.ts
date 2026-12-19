import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { hostname } from 'node:os'

/**
 * A reference command-line login client for an app on SSSB (safeinsights/sssb#108, phase 2; SSSB's recipe
 * `docs/recipes/cli-login.md`): what an app's own CLI does to get a personal API token from a person's browser
 * session. It uses Node's built-ins alone, so an app copies it into its CLI rather than depending on a package. The
 * showcase's e2e spec drives it against the running app (`tests/e2e/cli-login.spec.ts`).
 *
 * 1. Listen on `127.0.0.1`, on a port the system picks, for one redirect to `/callback`.
 * 2. Make a PKCE verifier and its `S256` challenge, and a random `state`.
 * 3. Send the person to the app's approval page with the challenge, the loopback redirect, the state and a label.
 * 4. On the redirect, check the state, then trade the code and the verifier for the token at the app's trade route.
 *
 * Run it against a running app: `pnpm exec tsx scripts/cli-login.ts http://localhost:3000`. It prints the approval
 * address (and tries to open it), then the token. A real CLI stores the token where only its user can read it.
 */

/** A login in progress. */
export interface LoopbackLogin {
    /** The address to open in the person's browser. */
    approvalUrl: string
    /** The token once the person approves and the trade succeeds; rejects on a refusal, a bad state or a timeout. */
    token: Promise<string>
    /** Stops listening (the login then never completes). */
    close(): void
}

export interface LoopbackLoginOptions {
    /** The app's origin, `http://localhost:3000` or `https://app.example.org`. */
    origin: string
    /** The locale of the approval page. */
    locale?: string
    /** What to call the token; the person may change it. */
    label?: string
    /** How long to wait for the person, in milliseconds. */
    timeoutMs?: number
}

/**
 * `text` without the slashes it ends with, in one pass: a pattern such as `/\/+$/` retries each run of slashes from
 * every position in it, which takes seconds on a long run that does not end the text.
 */
export function withoutTrailingSlashes(text: string): string {
    let end = text.length
    while (end > 0 && text.charCodeAt(end - 1) === 0x2f) end--
    return text.slice(0, end)
}

/**
 * Refuses an origin a code, a verifier or a token would cross in the clear: https, but for an app on this machine (only
 * names Node itself keeps here: not `*.localhost`, which a resolver may forward).
 */
function refuseCleartext(origin: string): void {
    const { protocol, hostname: host } = new URL(origin)
    const onThisMachine = ['localhost', '127.0.0.1', '[::1]'].includes(host)
    if (protocol !== 'https:' && !(protocol === 'http:' && onThisMachine)) {
        throw new Error(`refusing to sign in over ${protocol} to ${host}: use https`)
    }
}

/** Starts a login: listens, and answers the approval address and the token to come. */
export async function startLoopbackLogin(options: LoopbackLoginOptions): Promise<LoopbackLogin> {
    const origin = withoutTrailingSlashes(options.origin)
    refuseCleartext(origin)
    const verifier = randomBytes(32).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const state = randomBytes(16).toString('base64url')
    let settle: { resolve: (token: string) => void; reject: (error: Error) => void } | null = null
    const token = new Promise<string>((resolve, reject) => {
        settle = { resolve, reject }
    })

    const server = createServer((request, response) => {
        const url = new URL(request.url ?? '/', 'http://127.0.0.1')
        if (request.method !== 'GET' || url.pathname !== '/callback') {
            response.writeHead(404).end()
            return
        }
        const done = (status: number, message: string) => {
            response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' }).end(message)
            server.close()
        }
        if (url.searchParams.get('state') !== state) {
            // Not this login's redirect (a page probing loopback ports can send one): refused, and the login goes on.
            response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end('Not this sign-in.')
            return
        }
        const refused = url.searchParams.get('error')
        const code = url.searchParams.get('code')
        if (refused !== null || code === null) {
            done(200, 'Sign-in cancelled. You can close this tab.')
            settle?.reject(new Error(`the sign-in was refused: ${refused ?? 'no code'}`))
            return
        }
        done(200, 'Approved. You can close this tab; your terminal finishes the sign-in.')
        fetch(`${origin}/api/cli-login/token`, {
            method: 'POST',
            // A redirect would re-send the code and the verifier somewhere else, before the app has spent the code.
            redirect: 'error',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ code, codeVerifier: verifier, redirectUri }),
        })
            .then(async (answer) => {
                const body = (await answer.json().catch(() => ({}))) as { token?: string; error?: string }
                if (!answer.ok || typeof body.token !== 'string') {
                    throw new Error(`the trade was refused: ${answer.status} ${body.error ?? ''}`.trim())
                }
                settle?.resolve(body.token)
            })
            .catch((error: unknown) => settle?.reject(error instanceof Error ? error : new Error(String(error))))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('the loopback server has no port')
    const redirectUri = `http://127.0.0.1:${address.port}/callback`

    const timer = setTimeout(
        () => {
            server.close()
            settle?.reject(new Error('timed out waiting for the sign-in'))
        },
        options.timeoutMs ?? 5 * 60 * 1_000,
    )
    void token.finally(() => clearTimeout(timer)).catch(() => undefined)

    const params = new URLSearchParams({
        redirect_uri: redirectUri,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state,
        label: options.label ?? `command line on ${hostname()}`.slice(0, 100),
    })
    return {
        approvalUrl: `${origin}/${options.locale ?? 'en'}/cli-login?${params.toString()}`,
        token,
        close: () => {
            clearTimeout(timer)
            server.close()
        },
    }
}

/** Opens `url` in the system's browser, where the platform has a command for it; the address is printed anyway. */
function openInBrowser(url: string): void {
    const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open'
    spawn(command, [url], { stdio: 'ignore', detached: true })
        .on('error', () => undefined)
        .unref()
}

/** A device login in progress (RFC 8628): for a machine with no browser the person can reach from this terminal. */
export interface DeviceLogin {
    /** What to show the person: the page to open anywhere, and the code to type there. Never a link with the code. */
    verificationUri: string
    userCode: string
    /** The token once the person approves; rejects on a denial, an expiry, a refusal or `stop()`. */
    token: Promise<string>
    /** The team the token acts in, once collected: show it, since whoever approved decided who the CLI acts as. */
    team(): string | null
    stop(): void
}

export interface DeviceLoginOptions {
    origin: string
    /** The tenant's slug, where the app's deployment has several. */
    tenant?: string
    label?: string
}

/**
 * Starts a device login: asks the app for a device code and a user code, then polls every `interval` seconds (five
 * more after each `slow_down`) until the person approves on the page, denies, or the request expires.
 */
export async function startDeviceLogin(options: DeviceLoginOptions): Promise<DeviceLogin> {
    const origin = withoutTrailingSlashes(options.origin)
    refuseCleartext(origin)
    const post = (path: string, body: unknown) =>
        fetch(`${origin}${path}`, {
            method: 'POST',
            redirect: 'error',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
        })
    const asked = await post('/api/cli-login/device', {
        label: options.label ?? `command line on ${hostname()}`.slice(0, 100),
        ...(options.tenant === undefined ? {} : { tenant: options.tenant }),
    })
    const started = (await asked.json().catch(() => ({}))) as {
        deviceCode?: string
        userCode?: string
        verificationUri?: string
        interval?: number
        error?: string
    }
    if (!asked.ok || !started.deviceCode || !started.userCode || !started.verificationUri) {
        throw new Error(`the app refused the device login: ${asked.status} ${started.error ?? ''}`.trim())
    }
    const deviceCode = started.deviceCode
    let stopped = false
    let team: string | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    const token = new Promise<string>((resolve, reject) => {
        let interval = started.interval ?? 5
        const once = () => {
            if (stopped) return reject(new Error('stopped'))
            post('/api/cli-login/device/token', { deviceCode })
                .then(async (answer) => {
                    const body = (await answer.json().catch(() => ({}))) as {
                        token?: string
                        error?: string
                        row?: { teamName?: string | null }
                    }
                    if (answer.ok && typeof body.token === 'string') {
                        team = body.row?.teamName ?? null
                        return resolve(body.token)
                    }
                    if (body.error === 'authorization_pending' || body.error === 'slow_down') {
                        if (body.error === 'slow_down') interval += 5
                        timer = setTimeout(once, interval * 1_000)
                        return
                    }
                    reject(new Error(`the device login ended: ${answer.status} ${body.error ?? ''}`.trim()))
                })
                // A network hiccup is one missed poll, not the end of the login: the request lives on until it expires.
                .catch(() => {
                    timer = setTimeout(once, interval * 1_000)
                })
        }
        timer = setTimeout(once, interval * 1_000)
    })
    return {
        verificationUri: started.verificationUri,
        userCode: started.userCode,
        token,
        team: () => team,
        stop: () => {
            stopped = true
            clearTimeout(timer)
        },
    }
}

async function main(): Promise<void> {
    const [origin, mode, tenant] = process.argv.slice(2)
    if (!origin) throw new Error('usage: tsx scripts/cli-login.ts <app origin> [--device [tenant slug]]')
    if (mode === '--device') {
        const device = await startDeviceLogin({ origin, ...(tenant === undefined ? {} : { tenant }) })
        process.stderr.write(`Open ${device.verificationUri} and type the code ${device.userCode}\n`)
        const token = await device.token
        process.stderr.write(`Signed in, acting in the team ${device.team() ?? '(unknown)'}.\n`)
        process.stdout.write(`${token}\n`)
        return
    }
    const login = await startLoopbackLogin({ origin })
    process.stderr.write(`Approve this sign-in in your browser:\n${login.approvalUrl}\n`)
    openInBrowser(login.approvalUrl)
    process.stdout.write(`${await login.token}\n`)
}

// Run as a script (not when the e2e spec imports it): no `import.meta`, which a CommonJS transform refuses.
if (/[/\\]cli-login\.ts$/.test(process.argv[1] ?? '')) {
    main().catch((error: unknown) => {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
        process.exit(1)
    })
}
