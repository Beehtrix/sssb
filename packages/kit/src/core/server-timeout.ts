/**
 * The server's time limit (safeinsights/sssb#951): how long one invocation of the app's server may run before the
 * platform ends it. Only the deployment knows it (the server cannot see its own function's timeout behind the Lambda
 * Web Adapter), so the deployment says it: `params.server.timeoutSeconds`, which @sssb/cdk's `SssbApp` sets as the
 * server function's timeout and passes to the server as `SERVER_TIMEOUT_SECONDS` (`../adapters/server-timeout.ts`).
 * The scheduled tick's windows and deadlines are derived from it (`tickWindowsFor`, ../db/drain-budget.ts), and so are
 * how long a claimed inbound-mail run is taken to be still running (`inboundRunInFlightMs`, ../inbound-email/intake.ts),
 * how long a personal-data run and a webhook delivery hold their claims (`leaseExtraMs`, ../server-lib/personal-data.ts
 * and ../db/webhooks.ts) and how long a hold's announcement is waited for (`announceGraceMs`, the same module).
 *
 * The bounds. Below 30 seconds the tick's windows do not fit: a delivery started at its window's close needs its POST's
 * 10 seconds and about 4 of transactions, and the drains before it need theirs. Above 180 seconds a job the in-process
 * runner runs inside the tick could still be running when a later tick's sweep takes it for lost
 * (`IN_PROCESS_LOST_AFTER_MS`, five minutes, ../adapters/real/jobs-in-process.ts), with too little room left for the
 * clocks of the server and the database to differ; work that long belongs on the CodeBuild runner. @sssb/cdk holds
 * the same bounds (`packages/cdk/src/server-timeout.js` in SSSB's repository), and its test checks the two agree.
 *
 * Pure: no environment read here, so the static demo and @sssb/cdk's test can load it.
 */

/** The server's time limit when the deployment says none: 30 seconds, `SssbApp`'s default. */
const SERVER_TIMEOUT_DEFAULT_SECONDS = 30
/** The shortest server time limit the tick's windows fit in. */
export const SERVER_TIMEOUT_MIN_SECONDS = 30
/** The longest server time limit SSSB derives the tick's windows for. */
export const SERVER_TIMEOUT_MAX_SECONDS = 180

/** The default, in milliseconds: what every derived window is measured against when the deployment says none. */
export const SERVER_TIMEOUT_DEFAULT_MS = SERVER_TIMEOUT_DEFAULT_SECONDS * 1000

/** Whether `value` is a server time limit SSSB takes: a whole number of seconds from 30 to 180. */
export function isServerTimeoutSeconds(value: unknown): value is number {
    return (
        typeof value === 'number' &&
        Number.isInteger(value) &&
        value >= SERVER_TIMEOUT_MIN_SECONDS &&
        value <= SERVER_TIMEOUT_MAX_SECONDS
    )
}

/**
 * `ms`, checked as a server time limit in milliseconds: a whole number of seconds from 30 to 180, in milliseconds. A
 * value that is not one throws a RangeError naming `what`, since a window derived from it would not fit.
 */
export function checkServerTimeoutMs(ms: number, what = 'the server timeout'): number {
    if (!(Number.isInteger(ms) && ms % 1000 === 0 && isServerTimeoutSeconds(ms / 1000))) {
        throw new RangeError(
            `${what} must be a whole number of seconds from ${SERVER_TIMEOUT_MIN_SECONDS} to ` +
                `${SERVER_TIMEOUT_MAX_SECONDS}, in milliseconds (got ${ms})`,
        )
    }
    return ms
}
