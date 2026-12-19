/**
 * The warning lines of SSSB's server log that an operator alarms on, each named by the terms a matching line contains.
 * PURE TypeScript (ADR-0006, lint-enforced). The terms live in `./log-terms.json` (published as
 * `@sssb/kit/core/log-terms.json`), which `@sssb/cdk`'s `SssbApp` reads from the app's own kit to build its metric
 * filters and alarms: an alarm built from these never depends on SSSB's wording staying as it was. Each line's own test
 * asserts the line it logs matches its terms, so a rewording fails there, not silently in a deployment.
 *
 * - `erasureStuck`: an erasure that has failed past its stuck threshold, on every run while it stays stuck
 *   (`personal-data.ts`, `reportStuckErasure` and the run that has no time to report it).
 * - `personalDataOverdue`: personal-data requests due for a day or more, on every tick while any is
 *   (`personal-data-tick.ts`).
 * - `tickDatabaseUnavailable`: the cron route met the database unavailable and answered 503 (`scheduled-tick.ts`,
 *   `scheduledTickResponse`). A database waking from a pause says it once or twice; one down says it on every tick.
 * - `inboundOutcomeLost`: an inbound email whose handler ran and whose outcome was never recorded, filed `failed` for a
 *   person to decide (`inbound-email/intake.ts`, on `console.error`).
 *
 * Beside them, the RECORD lines ({@link RECORD_LINE_TERMS}): lines that say what the server did, for a metric filter or
 * a search, never an alarm. They live here, not in the JSON, so `SssbApp` builds no alarm from them.
 *
 * - `auditPurged`: the scheduled tick deleted audit rows older than the deployment's period (safeinsights/sssb#982,
 *   `server-lib/audit-retention.ts`), once per tick that deleted any, with its counts as `key=value` fields
 *   (`deleted`, `tenants`, `retentionDays`, `more`), on `console.info`.
 */
import terms from './log-terms.json'

/** A warning line an operator alarms on. */
export type LogTermName = 'erasureStuck' | 'personalDataOverdue' | 'tickDatabaseUnavailable' | 'inboundOutcomeLost'

/** For each warning line, the terms every line of it contains, each a literal piece of its text. */
export const LOG_TERMS: Readonly<Record<LogTermName, readonly string[]>> = terms

/** A line that records what the server did, never an alarm (safeinsights/sssb#982). */
export type RecordLineName = 'auditPurged'

/** For each record line, the terms every line of it contains, each a literal piece of its text. */
export const RECORD_LINE_TERMS: Readonly<Record<RecordLineName, readonly string[]>> = {
    auditPurged: ['SSSB audit retention: purged'],
}

/** Any line named here, a warning line's or a record line's. */
function termsOf(name: LogTermName | RecordLineName): readonly string[] {
    return Object.hasOwn(RECORD_LINE_TERMS, name)
        ? RECORD_LINE_TERMS[name as RecordLineName]
        : LOG_TERMS[name as LogTermName]
}

/**
 * Whether `line` is one of `name`'s lines (a warning's or a record's): it contains every one of its terms, as CloudWatch
 * matches them.
 */
export function logLineMatches(name: LogTermName | RecordLineName, line: string): boolean {
    return termsOf(name).every((term) => line.includes(term))
}

/** A value of a record line's field: a count, a flag or a code, never free text. */
export type RecordLineValue = number | boolean

/**
 * A record line: its terms, then each field as `key=value`, in the order given (`SSSB audit retention: purged deleted=12
 * tenants=2 retentionDays=365 more=false`). Keys are letters only, and values numbers or flags, so the line splits on
 * spaces and `=` alone.
 */
export function recordLine(name: RecordLineName, fields: Readonly<Record<string, RecordLineValue>>): string {
    const parts = [...RECORD_LINE_TERMS[name]]
    for (const [key, value] of Object.entries(fields)) {
        if (!/^[A-Za-z]+$/.test(key))
            throw new Error(`a record line's field name is letters only (got ${JSON.stringify(key)})`)
        if (typeof value === 'number' && !Number.isFinite(value)) {
            throw new Error(`a record line's number is finite (${key})`)
        }
        parts.push(`${key}=${String(value)}`)
    }
    return parts.join(' ')
}

/**
 * A CloudWatch Logs filter pattern that matches `name`'s lines: each term quoted, all of them required
 * (`"SSSB tick: database unavailable"`). For an app that builds its alarms itself (`SssbApp` builds its own from the
 * warning lines' terms), or a metric from a record line, from which `SssbApp` builds nothing.
 */
export function cloudWatchFilterPattern(name: LogTermName | RecordLineName): string {
    return termsOf(name)
        .map((term) => `"${term}"`)
        .join(' ')
}
