// @ts-check
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as cdk from 'aws-cdk-lib'
import { TICK_ENV } from './assets/scheduled-tick/index.mjs'
import { SERVER_TIMEOUT_DEFAULT_SECONDS, tickFunctionTimeoutSeconds } from './server-timeout.js'

const { aws_cloudwatch, aws_events, aws_events_targets, aws_lambda } = cdk

const HERE = path.dirname(fileURLToPath(import.meta.url))

/** How often the tick runs when neither `scheduledTick.every` nor `scheduledTick.schedule` is given. */
const DEFAULT_TICK = cdk.Duration.minutes(5)

/** The most retries Lambda makes of a failed asynchronous invocation, which is how EventBridge invokes the tick. */
const MAX_TICK_RETRIES = 2

/**
 * The tick's interval in minutes, when its schedule is a rate (`rate(5 minutes)`); `undefined` for a cron, whose
 * interval is not one number.
 * @param {string} expression
 * @returns {number | undefined}
 */
function rateMinutes(expression) {
    const match = /^rate\((\d+) (minute|minutes|hour|hours|day|days)\)$/.exec(expression)
    if (!match) return undefined
    const unit = /** @type {string} */ (match[2])
    return Number(match[1]) * (unit.startsWith('minute') ? 1 : unit.startsWith('hour') ? 60 : 24 * 60)
}

/**
 * An EventBridge schedule, duck-typed: CDK's `Schedule.rate`, `Schedule.cron` and `Schedule.expression` all carry
 * the expression they render.
 * @param {unknown} schedule
 * @returns {schedule is cdk.aws_events.Schedule}
 */
function isSchedule(schedule) {
    return typeof (/** @type {{ expressionString?: unknown }} */ (schedule)?.expressionString) === 'string'
}

/**
 * SssbApp's scheduled tick: an EventBridge rule that runs a small function on a schedule (a rate, every 5 minutes by
 * default, or a cron), which reads the webhook secret and invokes the server with a POST of the app's cron route
 * (`assets/scheduled-tick/index.mjs` says how). The
 * route drains the due job schedules and the due webhook deliveries (SSSB's `runScheduledTick`), so this is what runs
 * an app's scheduled work in a deployment, with any job runner: the in-process one needs nothing else.
 *
 * The function runs outside any VPC (it calls the Lambda and Secrets Manager APIs, nothing in the VPC) and may read
 * that one secret and invoke that one function. A failed tick is not retried by Lambda on a rate: the next one runs on
 * schedule, and the route's work is idempotent across ticks (a schedule's spawn is claimed in its own transaction). A
 * tick on a cron (a time of day, say daily) has no next one soon, so it may take `retries` (at most 2, Lambda's own,
 * a minute and then two after the failure), which a rate refuses: retries there would overlap the next tick. Extra
 * rules (`extraSchedules`) tick the same function on schedules of their own, a follow-up tick after a long daily job
 * (safeinsights/sssb#475, #486); two ticks that overlap both run every drain (safeinsights/sssb#922). The one
 * exception is the route's own 503, which asks to be tried again (a database it could not reach, or a tick it could not
 * finish, safeinsights/sssb#361), and a 500, which is what a route that predates that answer sends instead: the
 * function invokes the server once more after the route's `Retry-After` (`TICK_ATTEMPTS`, in the asset), while the
 * database the first attempt woke is still awake.
 *
 * @param {import('constructs').Construct} scope
 * @param {{
 *   server: cdk.aws_lambda.Function,
 *   functionUrl: cdk.aws_lambda.FunctionUrl,
 *   webhookSecret: cdk.aws_secretsmanager.ISecret,
 *   every?: cdk.Duration | undefined,
 *   schedule?: cdk.aws_events.Schedule | undefined,
 *   retries?: number | undefined,
 *   extraSchedules?: readonly cdk.aws_events.Schedule[] | undefined,
 *   serverTimeoutSeconds?: number | undefined,
 *   logGroup?: cdk.aws_logs.ILogGroup | undefined,
 * }} options
 */
export function addScheduledTick(
    scope,
    { server, functionUrl, webhookSecret, every, schedule, retries, extraSchedules, serverTimeoutSeconds, logGroup },
) {
    if (every !== undefined && schedule !== undefined) {
        throw new Error('SssbApp: scheduledTick takes every or schedule, not both')
    }
    if (schedule !== undefined && !isSchedule(schedule)) {
        throw new Error('SssbApp: scheduledTick.schedule must be an EventBridge schedule (aws_events.Schedule)')
    }
    if (every !== undefined || schedule === undefined) {
        // Whole minutes, at least one: EventBridge's rate. A fraction would otherwise surface only at deploy.
        const minutes = (every ?? DEFAULT_TICK).toMinutes({ integral: false })
        if (!Number.isInteger(minutes) || minutes < 1) {
            throw new Error(`SssbApp: scheduledTick.every must be a whole number of minutes, at least 1 (got ${every})`)
        }
    }
    const tickSchedule = schedule ?? aws_events.Schedule.rate(every ?? DEFAULT_TICK)
    const onRate = rateMinutes(tickSchedule.expressionString) !== undefined
    if (retries != null && (!Number.isInteger(retries) || retries < 0 || retries > MAX_TICK_RETRIES)) {
        throw new Error(`SssbApp: scheduledTick.retries must be 0, 1 or 2 (got ${JSON.stringify(retries)})`)
    }
    if ((retries ?? 0) > 0 && onRate) {
        throw new Error(
            'SssbApp: scheduledTick.retries is for a tick on a cron schedule: on a rate the next tick covers a failed ' +
                'one, and a retry would overlap it',
        )
    }
    if (extraSchedules !== undefined && (!Array.isArray(extraSchedules) || !extraSchedules.every(isSchedule))) {
        throw new Error('SssbApp: scheduledTick.extraSchedules must be a list of EventBridge schedules')
    }
    // Lambda's retries are the function's, so every rule's ticks take them: an extra rule on a rate would retry too.
    if (
        (retries ?? 0) > 0 &&
        (extraSchedules ?? []).some((extra) => rateMinutes(extra.expressionString) !== undefined)
    ) {
        throw new Error(
            'SssbApp: scheduledTick.retries applies to every rule of the tick, so no extra schedule may be a rate with it',
        )
    }
    const ticker = new aws_lambda.Function(scope, 'ScheduledTick', {
        description: "Ticks the app's cron route (/api/webhooks/cron) with the shared webhook secret",
        runtime: aws_lambda.Runtime.NODEJS_22_X,
        architecture: aws_lambda.Architecture.ARM_64,
        code: aws_lambda.Code.fromAsset(path.join(HERE, 'assets/scheduled-tick')),
        handler: 'index.handler',
        memorySize: 256,
        // Two of the server's invocations and the wait between them (`TICK_ATTEMPTS`, `MAX_RETRY_AFTER_SECONDS`), so a
        // slow tick is cut short by the server's own timeout, never this one: two minutes under a 30-second server.
        timeout: cdk.Duration.seconds(
            tickFunctionTimeoutSeconds(serverTimeoutSeconds ?? SERVER_TIMEOUT_DEFAULT_SECONDS),
        ),
        ...(logGroup && { logGroup }),
        environment: {
            [TICK_ENV.serverFunctionName]: server.functionName,
            // The Function URL's host (`https://<host>/`): the request's Host, as the server would see it at its URL.
            [TICK_ENV.serverHost]: cdk.Fn.select(2, cdk.Fn.split('/', functionUrl.url)),
            [TICK_ENV.webhookSecretArn]: webhookSecret.secretArn,
        },
    })
    // EventBridge invokes a Lambda target asynchronously, and Lambda retries a failed asynchronous invocation twice
    // unless told otherwise: without this, one failed tick would invoke the server twice more.
    // On a cron, `retries` of them: Lambda's own, after a minute and then two.
    ticker.configureAsyncInvoke({ retryAttempts: retries ?? 0 })
    webhookSecret.grantRead(ticker)
    server.grantInvoke(ticker)
    const rule = new aws_events.Rule(scope, 'ScheduledTickRule', {
        description: "Runs the app's scheduled work: SSSB's scheduled tick",
        schedule: tickSchedule,
        targets: [new aws_events_targets.LambdaFunction(ticker, { retryAttempts: 0 })],
    })
    const extraRules = (extraSchedules ?? []).map(
        (extra, index) =>
            new aws_events.Rule(scope, `ScheduledTickExtraRule${index + 1}`, {
                description: "Runs the app's scheduled work again: an extra rule of SSSB's scheduled tick",
                schedule: extra,
                targets: [new aws_events_targets.LambdaFunction(ticker, { retryAttempts: 0 })],
            }),
    )
    // A tick that fails (a 401 from a secret that drifted from the server's, a server error) is the only sign that the
    // app's scheduled work has stopped: alarm on it, as the server's own errors are.
    const errorsAlarm = new aws_cloudwatch.Alarm(scope, 'ScheduledTickErrorsAlarm', {
        metric: ticker.metricErrors({ period: cdk.Duration.minutes(15) }),
        threshold: 1,
        evaluationPeriods: 1,
        treatMissingData: aws_cloudwatch.TreatMissingData.NOT_BREACHING,
    })
    return { ticker, rule, extraRules, errorsAlarm, rateMinutes: rateMinutes(tickSchedule.expressionString) }
}
