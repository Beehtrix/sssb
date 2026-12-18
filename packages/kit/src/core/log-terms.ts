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
 */
import terms from './log-terms.json'

/** A warning line an operator alarms on. */
export type LogTermName = 'erasureStuck' | 'personalDataOverdue' | 'tickDatabaseUnavailable' | 'inboundOutcomeLost'

/** For each warning line, the terms every line of it contains, each a literal piece of its text. */
export const LOG_TERMS: Readonly<Record<LogTermName, readonly string[]>> = terms

/** Whether `line` is one of `name`'s warning lines: it contains every one of its terms, as CloudWatch matches them. */
export function logLineMatches(name: LogTermName, line: string): boolean {
    return LOG_TERMS[name].every((term) => line.includes(term))
}

/**
 * A CloudWatch Logs filter pattern that matches `name`'s lines: each term quoted, all of them required
 * (`"SSSB tick: database unavailable"`). For an app that builds its alarms itself; `SssbApp` builds its own from the
 * same terms.
 */
export function cloudWatchFilterPattern(name: LogTermName): string {
    return LOG_TERMS[name].map((term) => `"${term}"`).join(' ')
}
