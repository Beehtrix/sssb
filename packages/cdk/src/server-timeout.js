// @ts-check

/**
 * The server's time limit when the app says none: 30 seconds, as @sssb/kit's `SERVER_TIMEOUT_DEFAULT_SECONDS`
 * (`core/server-timeout.ts`). This package's test checks the bounds agree, through the framework each app resolves.
 */
export const SERVER_TIMEOUT_DEFAULT_SECONDS = 30
/** The shortest limit the kit's tick windows fit in, as @sssb/kit's `SERVER_TIMEOUT_MIN_SECONDS`. */
export const SERVER_TIMEOUT_MIN_SECONDS = 30
/** The longest limit the kit derives its tick windows for, as @sssb/kit's `SERVER_TIMEOUT_MAX_SECONDS`. */
export const SERVER_TIMEOUT_MAX_SECONDS = 180

/**
 * The server's time limit and what tells the server it, for an app's `params.server` (safeinsights/sssb#951), or a
 * thrown error naming what is wrong. `timeoutSeconds`, a whole number of seconds from 30 to 180, is the server
 * function's timeout, and is set as `SERVER_TIMEOUT_SECONDS`, from which @sssb/kit derives the scheduled tick's windows
 * and deadlines, and the claims and waits that must outlast one invocation (the kit's `core/server-timeout.ts` lists
 * them). Left out (or undefined), the limit is
 * 30 seconds and nothing is set, so the server runs as it always did. A key the construct does not know is refused, so
 * a typo is not silently dropped.
 * @param {unknown} server
 * @returns {{ timeoutSeconds: number, env: Record<string, string> }}
 */
export function serverSettings(server) {
    const none = { timeoutSeconds: SERVER_TIMEOUT_DEFAULT_SECONDS, env: {} }
    if (server === undefined) return none
    if (typeof server !== 'object' || server === null || Array.isArray(server)) {
        throw new Error(`SssbApp: params.server must be an object (got ${JSON.stringify(server)})`)
    }
    const unknown = Object.keys(server).filter((key) => key !== 'timeoutSeconds')
    if (unknown.length > 0) {
        throw new Error(`SssbApp: params.server has no ${unknown.join(', ')} (it takes timeoutSeconds)`)
    }
    const timeoutSeconds = /** @type {{ timeoutSeconds?: unknown }} */ (server).timeoutSeconds
    if (timeoutSeconds === undefined) return none
    if (
        typeof timeoutSeconds !== 'number' ||
        !Number.isInteger(timeoutSeconds) ||
        timeoutSeconds < SERVER_TIMEOUT_MIN_SECONDS ||
        timeoutSeconds > SERVER_TIMEOUT_MAX_SECONDS
    ) {
        throw new Error(
            `SssbApp: params.server.timeoutSeconds must be a whole number of seconds from ${SERVER_TIMEOUT_MIN_SECONDS} ` +
                `to ${SERVER_TIMEOUT_MAX_SECONDS} (got ${JSON.stringify(timeoutSeconds)})`,
        )
    }
    return { timeoutSeconds, env: { SERVER_TIMEOUT_SECONDS: String(timeoutSeconds) } }
}

/**
 * The scheduled tick's function's timeout, in seconds, for a server whose limit is `serverTimeoutSeconds`: two of the
 * server's invocations and the wait between them (the asset's `TICK_ATTEMPTS` and `MAX_RETRY_AFTER_SECONDS`), with a
 * minute's room, and never less than the two minutes it had under a 30-second server; so a slow tick is cut short by
 * the server's own timeout, never this one.
 * @param {number} serverTimeoutSeconds
 * @returns {number}
 */
export function tickFunctionTimeoutSeconds(serverTimeoutSeconds) {
    return Math.max(120, 2 * serverTimeoutSeconds + 60)
}
