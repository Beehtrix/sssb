import {
    isServerTimeoutSeconds,
    SERVER_TIMEOUT_DEFAULT_MS,
    SERVER_TIMEOUT_MAX_SECONDS,
    SERVER_TIMEOUT_MIN_SECONDS,
} from '../core/server-timeout'

type Env = Record<string, string | undefined>

/**
 * The server's time limit in milliseconds, `SERVER_TIMEOUT_SECONDS` (safeinsights/sssb#951): a whole number of
 * seconds, which `SssbApp` sets from the app's `params.server.timeoutSeconds` together with the server function's
 * timeout. Optional in every mode: unset (or empty), 30 seconds, `SssbApp`'s default, so a deployment that says nothing
 * runs the tick as it always did. A value that is not a whole number of seconds from 30 to 180 throws, naming the
 * variable: a tick whose windows were derived from a limit the server does not have would be cut off, or wait for
 * nothing. Read on each call, so a test can pass its own `env`.
 */
export function deploymentServerTimeoutMs(env: Env = process.env): number {
    const raw = env['SERVER_TIMEOUT_SECONDS']
    if (raw === undefined || raw === '') return SERVER_TIMEOUT_DEFAULT_MS
    const seconds = /^[0-9]+$/.test(raw) ? Number(raw) : Number.NaN
    if (!isServerTimeoutSeconds(seconds)) {
        throw new Error(
            `SERVER_TIMEOUT_SECONDS must be a whole number of seconds from ${SERVER_TIMEOUT_MIN_SECONDS} to ` +
                `${SERVER_TIMEOUT_MAX_SECONDS} (got ${JSON.stringify(raw)})`,
        )
    }
    return seconds * 1000
}
