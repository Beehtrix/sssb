// @ts-check
// `sssb check-real-env --network` (safeinsights/sssb#1141): what the Clerk instance itself says, which the environment's
// values cannot. A deployment that requires a second factor of an instance with no authenticator-app (TOTP) second
// factor locks out whoever it covers and holds none yet, since they cannot set one up. It reads the instance's public Frontend API
// environment, the answer Clerk's own browser library loads. The command bundles this file with the app's framework,
// which derives the host and reads reverification as the real auth adapter does.

/** How long the read may take before it is given up. */
const READ_TIMEOUT_MS = 10_000

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isMap = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Whether the deployment requires a second factor of any session: `AUTH_SECOND_FACTOR`, which the server reads, or
 * `params.auth.secondFactor`, which `SssbApp` sets it from (a local run has the second and not the first). Anything
 * but unset and `off` requires one.
 * @param {string | undefined} env
 * @param {unknown} declared
 */
export function secondFactorRequired(env, declared) {
    return (env || 'off') !== 'off' || (declared ?? 'off') !== 'off'
}

/**
 * Whether the answer offers an authenticator app as a second factor: `enabled` and `used_for_second_factor` of
 * `user_settings.attributes.authenticator_app`, as `@clerk/shared`'s types name them. `unreadable` without them.
 * @param {unknown} body
 * @returns {'on' | 'off' | 'unreadable'}
 */
export function totpIn(body) {
    const settings = isMap(body) ? body['user_settings'] : undefined
    const attributes = isMap(settings) ? settings['attributes'] : undefined
    const app = isMap(attributes) ? attributes['authenticator_app'] : undefined
    if (!isMap(app) || typeof app['enabled'] !== 'boolean' || typeof app['used_for_second_factor'] !== 'boolean')
        return 'unreadable'
    return app['enabled'] && app['used_for_second_factor'] ? 'on' : 'off'
}

/**
 * The instance's answer, or why there is none.
 * @param {string} host
 * @param {typeof fetch} fetcher
 * @returns {Promise<{ body: unknown } | { why: string }>}
 */
async function read(host, fetcher) {
    try {
        const response = await fetcher(`https://${host}/v1/environment`, {
            headers: { accept: 'application/json' },
            signal: AbortSignal.timeout(READ_TIMEOUT_MS),
        })
        if (!response.ok) return { why: `HTTP ${response.status}` }
        return { body: await response.json() }
    } catch (error) {
        return { why: error instanceof Error ? error.message : String(error) }
    }
}

/**
 * The preflight's verdict: `failures` stop the command (a required second factor that nobody could set up, or that
 * could not be checked), `notices` never do. Never throws.
 * @param {object} deps
 * @param {string | null} deps.host the Frontend API host the publishable key names
 * @param {string | undefined} deps.env `AUTH_SECOND_FACTOR`
 * @param {unknown} deps.params the app's `params`, from `config/params.ts`, when it has one to read
 * @param {typeof fetch} deps.fetch
 * @param {(body: unknown) => 'on' | 'off' | 'unreadable'} deps.reverificationIn the framework's reading
 * @returns {Promise<{ passed: string[], notices: string[], failures: string[] }>}
 */
export async function clerkPreflight({ host, env, params, fetch: fetcher, reverificationIn }) {
    /** @type {{ passed: string[], notices: string[], failures: string[] }} */
    const verdict = { passed: [], notices: [], failures: [] }
    const auth = isMap(params) && isMap(params['auth']) ? params['auth'] : undefined
    const required = secondFactorRequired(env, auth?.['secondFactor'])
    // Said, so a setting this command did not find does not read as one it checked.
    if (!required)
        verdict.notices.push(
            `no second factor is required here (AUTH_SECOND_FACTOR is ${env || 'unset'}; ` +
                (auth
                    ? "config/params.ts's params.auth.secondFactor is off"
                    : 'no params.auth read from config/params.ts') +
                '), so the authenticator-app strategy was not checked',
        )
    const unchecked = (/** @type {string} */ why) => {
        const line = `could not read the Clerk instance's settings (${why})`
        if (required)
            verdict.failures.push(
                `${line}, so nothing shows a person could set up the second factor this deployment requires. Run it ` +
                    'again, or check Multi-factor on the Clerk dashboard (cutover row auth-second-factor); a ' +
                    'development instance may refuse a request without its browser token',
            )
        else verdict.notices.push(line)
        return verdict
    }
    if (host === null) return unchecked('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY names no Frontend API host')
    const answer = await read(host, fetcher)
    if ('why' in answer) return unchecked(`${host}: ${answer.why}`)

    if (required) {
        const totp = totpIn(answer.body)
        if (totp === 'unreadable') return unchecked(`${host}: an answer without the authenticator-app setting`)
        if (totp === 'off')
            verdict.failures.push(
                `this deployment requires a second factor, and the Clerk instance at ${host} has no authenticator-app ` +
                    '(TOTP) second factor, so nobody it covers could set one up. Turn on Authenticator application, ' +
                    'and backup codes, under Multi-factor on the Clerk dashboard (cutover row auth-second-factor)',
            )
        else verdict.passed.push(`${host} offers an authenticator app as a second factor`)
    }
    const reverification = reverificationIn(answer.body)
    if (reverification === 'on') verdict.passed.push(`${host} has reverification on`)
    else if (reverification === 'off')
        verdict.notices.push(
            `reverification: false at ${host}, so a stolen session can add its own authenticator app. Activate it on ` +
                "the Clerk dashboard's Updates page before you go live (cutover row auth-second-factor)",
        )
    else verdict.notices.push(`${host} did not say whether reverification is on`)
    return verdict
}
