// @ts-check
import { readFileSync } from 'node:fs'
import * as cdk from 'aws-cdk-lib'
import { resolveAppsKit } from '@sssb/tools/kit'

const { aws_cloudwatch, aws_cloudwatch_actions, aws_logs, aws_sns, aws_sns_subscriptions } = cdk

/** The most email subscribers AWS Budgets takes on one notification ("Quotas and restrictions", AWS Budgets). */
const MAX_ALERT_EMAILS = 10

/** The log groups' retention when `logRetention` is left out (`aws_logs.RetentionDays.THREE_MONTHS`). */
const DEFAULT_LOG_RETENTION = aws_logs.RetentionDays.THREE_MONTHS

/** The kit's log terms, a published subpath of `@sssb/kit` resolved from the app (`@sssb/kit/core/log-terms`). */
const KIT_LOG_TERMS = 'core/log-terms.json'

/**
 * An email address as far as an alert can use one: a local part, `@`, and a domain of dot-separated labels, none empty.
 * Each label excludes the dot that ends it, so no character can go to two parts and an address of any length is read in
 * one pass (a domain written as `[^\s@]+\.[^\s@]+` was tried once per dot and took seconds on a long run of them).
 */
const EMAIL = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/

/**
 * How each of the kit's warning lines is alarmed on: over 15 minutes, the number of lines that sets the alarm off. The
 * names are the kit's `LogTermName`s, released in lockstep with this construct (its version check): a name the kit's
 * terms lack fails synth, and one this table lacks is alarmed on at one line.
 * - `erasureStuck`, `personalDataOverdue` and `inboundOutcomeLost` say something a person must act on: one line is enough.
 * - `tickDatabaseUnavailable` is said once or twice by a database waking from a pause (the tick's two attempts); a
 *   database that stays down says it on every tick, so three lines in 15 minutes (two ticks at the default rate) is an
 *   outage, not a wake. A slower tick counts it otherwise (`evaluationOf`).
 * `inboundOutcomeLost` is alarmed on only where the app takes inbound email.
 */
const LOG_ALARMS = /** @type {const} */ ({
    erasureStuck: { threshold: 1, alarmId: 'ErasureStuckAlarm' },
    personalDataOverdue: { threshold: 1, alarmId: 'PersonalDataOverdueAlarm' },
    tickDatabaseUnavailable: { threshold: 3, alarmId: 'TickDatabaseUnavailableAlarm' },
    inboundOutcomeLost: { threshold: 1, alarmId: 'InboundOutcomeLostAlarm' },
})

/**
 * The kit's log terms, as the app's own `@sssb/kit` publishes them: per warning line, the terms each of its lines holds.
 * @param {string} appDir
 * @returns {Record<string, readonly string[]>}
 */
export function kitLogTerms(appDir) {
    const file = resolveAppsKit(appDir, KIT_LOG_TERMS)
    const terms = /** @type {unknown} */ (JSON.parse(readFileSync(file, 'utf8')))
    const valid =
        typeof terms === 'object' &&
        terms !== null &&
        Object.values(terms).every(
            (list) =>
                Array.isArray(list) &&
                list.length > 0 &&
                list.every((term) => typeof term === 'string' && term.trim() !== '' && !term.includes('"')),
        )
    if (!valid) throw new Error(`SssbApp: ${file} is not the kit's log terms (name -> non-empty list of terms)`)
    const named = /** @type {Record<string, readonly string[]>} */ (terms)
    const missing = Object.keys(LOG_ALARMS).filter((name) => !(name in named))
    if (missing.length > 0) {
        throw new Error(`SssbApp: the app's @sssb/kit names no log terms for ${missing.join(', ')} (${file})`)
    }
    return named
}

/**
 * Where the alarms and the budget alert, from the `alerts` prop: the adopter's own topic, or one this construct makes
 * with an email subscription per address. Refused when it is neither, or both.
 * @param {import('constructs').Construct} scope
 * @param {import('./index.d.ts').SssbAppProps['alerts']} alerts
 * @returns {{ topic: cdk.aws_sns.ITopic, emails: readonly string[] } | undefined}
 */
export function alertTarget(scope, alerts) {
    if (alerts == null) return undefined
    const given = /** @type {{ topic?: unknown, emails?: unknown }} */ (alerts)
    const topic = /** @type {{ topicArn?: unknown, addToResourcePolicy?: unknown } | undefined} */ (given.topic)
    // `addToResourcePolicy` is never called: checking for it tells a topic from any other construct with an ARN.
    if (topic !== undefined && given.emails !== undefined) {
        throw new Error('SssbApp: alerts takes a topic or emails, not both (subscribe the addresses to your topic)')
    }
    if (topic !== undefined) {
        // Duck-typed, as the tick's secret is: an imported topic (`Topic.fromTopicArn`) is no `Topic` instance.
        if (typeof topic.topicArn !== 'string' || typeof topic.addToResourcePolicy !== 'function') {
            throw new Error('SssbApp: alerts.topic must be an SNS topic')
        }
        // The construct never changes a topic's policy it did not make (budgetSubscribers): say what the topic needs.
        cdk.Annotations.of(scope).addWarningV2(
            '@sssb/cdk:alertsTopicPolicy',
            "SssbApp: alerts.topic's policy must let budgets.amazonaws.com and cloudwatch.amazonaws.com publish " +
                '(sns:Publish), or the budget and the alarms reach nobody; SssbApp leaves the policy as it is.',
        )
        return { topic: /** @type {cdk.aws_sns.ITopic} */ (/** @type {unknown} */ (topic)), emails: [] }
    }
    const emails = given.emails
    if (
        !Array.isArray(emails) ||
        emails.length === 0 ||
        !emails.every((email) => typeof email === 'string' && EMAIL.test(email))
    ) {
        throw new Error(
            `SssbApp: alerts must be { topic } or { emails: [...] }, each an email address (got ${JSON.stringify(alerts)})`,
        )
    }
    // The budget mails each address itself (budgetSubscribers), and takes no more than this.
    if (emails.length > MAX_ALERT_EMAILS) {
        throw new Error(
            `SssbApp: alerts.emails takes at most ${MAX_ALERT_EMAILS} addresses (AWS Budgets' limit); use a topic of ` +
                'your own for more',
        )
    }
    const made = new aws_sns.Topic(scope, 'Alerts', { displayName: 'SSSB alerts' })
    for (const email of emails) made.addSubscription(new aws_sns_subscriptions.EmailSubscription(email))
    return { topic: made, emails }
}

/**
 * The budget's subscribers for an alert target: the addresses themselves where the construct was given addresses (a
 * budget mails them directly), else the topic. The construct never changes the policy of a topic it did not make: a
 * topic policy in the template replaces the topic's default one, which is what lets the account's own CloudWatch alarms
 * publish, so a statement for AWS Budgets added here would silence every alarm on it. The adopter's topic's policy must
 * let `budgets.amazonaws.com` publish, as well as CloudWatch.
 * @param {{ topic: cdk.aws_sns.ITopic, emails: readonly string[] }} target
 */
export function budgetSubscribers(target) {
    if (target.emails.length > 0) {
        return target.emails.map((address) => ({ subscriptionType: 'EMAIL', address }))
    }
    return [{ subscriptionType: 'SNS', address: target.topic.topicArn }]
}

/**
 * A metric filter on the server's log group and an alarm for each of the kit's warning lines, in a namespace of this
 * deployment's own (`SSSB/<stack name>/<slug>`). A metric counts matching lines; no line is no data, which never sets
 * an alarm off.
 * @param {import('constructs').Construct} scope
 * @param {{
 *   logGroup: cdk.aws_logs.ILogGroup,
 *   terms: Record<string, readonly string[]>,
 *   namespace: string,
 *   inboundEmail: boolean,
 *   tickEvery?: cdk.Duration | undefined,
 *   cronTickInvocations?: number | undefined,
 * }} options
 * @returns {Record<string, cdk.aws_cloudwatch.Alarm>}
 */
export function logTermAlarms(scope, { logGroup, terms, namespace, inboundEmail, tickEvery, cronTickInvocations }) {
    /** @type {Record<string, cdk.aws_cloudwatch.Alarm>} */
    const alarms = {}
    for (const [name, list] of Object.entries(terms)) {
        if (name === 'inboundOutcomeLost' && !inboundEmail) continue
        const known = /** @type {Record<string, { threshold: number, alarmId: string }>} */ (LOG_ALARMS)[name]
        const alarmId = known?.alarmId ?? `${name.charAt(0).toUpperCase()}${name.slice(1)}Alarm`
        const filter = new aws_logs.MetricFilter(scope, `${alarmId.replace(/Alarm$/, '')}Filter`, {
            logGroup,
            filterPattern: aws_logs.FilterPattern.allTerms(...list),
            metricNamespace: namespace,
            metricName: name,
            metricValue: '1',
        })
        const evaluation = evaluationOf(name, known?.threshold ?? 1, tickEvery, cronTickInvocations)
        alarms[alarmId] = new aws_cloudwatch.Alarm(scope, alarmId, {
            alarmDescription: `SSSB's "${list.join(' … ')}" warning, in the server's log (@sssb/kit/core/log-terms: ${name})`,
            metric: filter.metric({ statistic: 'Sum', period: evaluation.period }),
            threshold: evaluation.threshold,
            evaluationPeriods: evaluation.evaluationPeriods,
            ...(evaluation.datapointsToAlarm !== undefined && { datapointsToAlarm: evaluation.datapointsToAlarm }),
            comparisonOperator: aws_cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
            treatMissingData: aws_cloudwatch.TreatMissingData.NOT_BREACHING,
        })
    }
    return alarms
}

/**
 * How a warning line's alarm counts it: over 15 minutes, at its threshold. The tick's database line is said at most
 * twice by one tick (its two attempts), so its threshold of three lines in 15 minutes means two ticks failing only for
 * a tick that runs every 7.5 minutes or more often. A slower tick's alarm asks instead for a line in each of two periods
 * in a row, each period one of the tick's intervals (at least 15 minutes, at most a day, so two periods stay well inside
 * CloudWatch's seven-day evaluation range):
 * two ticks failing in a row. A tick slower than a day alarms on any line. A tick on a cron has no one interval, and
 * usually runs once a day or so, so its alarm counts one run: two lines (its two attempts) for each of its invocations,
 * the first and Lambda's retries of it, all in an hour. That is the run failing every time it tried, so a missed run,
 * never a database waking from a pause slowly enough to fail one invocation that a retry then gets through.
 * @param {string} name
 * @param {number} threshold
 * @param {cdk.Duration | undefined} tickEvery
 * @param {number | undefined} cronTickInvocations
 * @returns {{ period: cdk.Duration, threshold: number, evaluationPeriods: number, datapointsToAlarm?: number }}
 */
function evaluationOf(name, threshold, tickEvery, cronTickInvocations) {
    if (name === 'tickDatabaseUnavailable' && cronTickInvocations !== undefined) {
        return { period: cdk.Duration.hours(1), threshold: 2 * cronTickInvocations, evaluationPeriods: 1 }
    }
    const minutes = tickEvery?.toMinutes({ integral: false })
    if (name !== 'tickDatabaseUnavailable' || minutes === undefined || minutes <= 7.5) {
        return { period: cdk.Duration.minutes(15), threshold, evaluationPeriods: 1 }
    }
    if (minutes > 24 * 60) return { period: cdk.Duration.days(1), threshold: 1, evaluationPeriods: 1 }
    return {
        period: cdk.Duration.minutes(Math.max(15, Math.ceil(minutes))),
        threshold: 1,
        evaluationPeriods: 2,
        datapointsToAlarm: 2,
    }
}

/**
 * Every alarm alerts the target, when there is one.
 * @param {Iterable<cdk.aws_cloudwatch.Alarm>} alarms
 * @param {{ topic: cdk.aws_sns.ITopic } | undefined} target
 */
export function alertOn(alarms, target) {
    if (target === undefined) return
    const action = new aws_cloudwatch_actions.SnsAction(target.topic)
    for (const alarm of alarms) alarm.addAlarmAction(action)
}

/**
 * The retention of the log groups the construct makes, from `logRetention`: one of CloudWatch's retention periods.
 * @param {unknown} retention
 * @returns {cdk.aws_logs.RetentionDays}
 */
export function logRetentionOf(retention) {
    if (retention == null) return DEFAULT_LOG_RETENTION
    // A number: the enum's compiled object also maps each value back to its name, which is no retention.
    if (typeof retention !== 'number' || !Object.values(aws_logs.RetentionDays).includes(retention)) {
        throw new Error(
            `SssbApp: logRetention must be one of aws_logs.RetentionDays (got ${JSON.stringify(retention)})`,
        )
    }
    return /** @type {cdk.aws_logs.RetentionDays} */ (retention)
}
