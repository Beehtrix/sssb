import { describeFailure } from '../adapters/people-directory'
import { FAILED_SIGN_IN_WINDOW_MS, type FailedSignIn, recordFailedSignIn } from '../db/sign-ins'
import type { DbPort } from '../ports/db'

/**
 * `sign-in.failed` for a refused personal API token (safeinsights/sssb#108): recorded by SSSB's own verifier
 * (./personal-tokens.ts) when a token matches its row but is refused (revoked, expired, or its owner no longer a member
 * of its team), in the tenant and team that ROW names, as its owner, with the token as the credential. Nothing the
 * caller sends picks them: the token's text only finds the row, by its hash. Internal.
 *
 * - **At most one row per token in 15 minutes** (`FAILED_SIGN_IN_WINDOW_MS`), held twice: in this process, by the token
 *   ({@link REMEMBERED} at most, then forgotten all at once), and in the database, whose insert checks for a row of the
 *   token's in the window in the same statement, so a script retrying a dead token against many servers writes a row
 *   or two, never one per request.
 * - **About 20 rows per person per team, and 500 per team, in the same window** (`FAILED_SIGN_IN_OWNER_CAP`,
 *   `FAILED_SIGN_IN_TEAM_CAP`), every token's together, checked in the same insert, never for a `standing` refusal: past
 *   either a refusal writes nothing, and the server's log says so at most once a minute, naming the teams by id (never
 *   the person or the token). Each token's own limit alone left the rows a holder of many dead tokens could write
 *   unbounded, and a cap shared by the whole team alone would let one member's replays silence everyone else's.
 * - **Never after an erasure.** The write declines while an erasure of the owner runs or settles in the tenant, and past
 *   a deadline the caller sets when it reads the request (`SIGN_IN_WRITE_DEADLINE_MS` ahead, by the database's clock),
 *   so a write frozen mid-flight cannot land after the erasure's settle pass (../db/sign-ins.ts).
 * - **Never the request's cost.** The caller is refused with the same 401 whether or not a row was written, and the
 *   write holds the refusal at most {@link WRITE_BUDGET_MS}; one that fails or runs over is logged by its SQLSTATE
 *   alone, never with the token, its hash, the person or the team. It never throws.
 * - A token that matches no row names no tenant: no row, and a line in the server's log, at most one a minute, saying
 *   how many were refused ({@link noteUnmatchedToken}).
 */

/** How long recording a refusal may hold the 401. */
const WRITE_BUDGET_MS = 1_000
/** How many tokens a process remembers having recorded in their window. */
const REMEMBERED = 10_000
/** How often, at most, a line says how many tokens matching no row were refused. */
const UNMATCHED_LOG_MS = 60 * 1_000

/** How often, at most, a line says that refusals went unrecorded for a team's cap. */
const CAPPED_LOG_MS = 60 * 1_000

/** Token row id (within its tenant) → until when this process records nothing more for it. */
const recordedUntil = new Map<string, number>()
let unmatched = { count: 0, loggedAt: Number.NEGATIVE_INFINITY }
/** Teams (by org id) whose refusals went unrecorded for a cap since the last line, with how many; and when that was. */
let capped = { teams: new Map<string, number>(), loggedAt: Number.NEGATIVE_INFINITY }
/** The most teams one line names; the rest are counted. */
const CAPPED_TEAMS_LOGGED = 10

/** What {@link recordRefusedToken} is told: the matched row's tenant, team, owner and id, and why it was refused. */
export type RefusedToken = FailedSignIn

/**
 * Records `sign-in.failed` for a token refused against its own row, within {@link WRITE_BUDGET_MS}; see the module's
 * header. `deadline` is when the row may no longer land, by the database's clock: the caller sets it when it read the
 * request, `SIGN_IN_WRITE_DEADLINE_MS` (../db/sign-ins.ts) ahead, as the session's recorder does. Resolves once the row
 * is written, skipped, or the budget is spent, and never rejects.
 */
export async function recordRefusedToken(
    db: DbPort,
    refused: RefusedToken,
    deadline: Date,
    options: { now?: () => number; log?: (message: string) => void } = {},
): Promise<void> {
    const now = options.now ?? Date.now
    const log = options.log ?? ((message: string) => console.error(message))
    const key = `${refused.tenantId} ${refused.credentialId}`
    const at = now()
    if ((recordedUntil.get(key) ?? 0) > at) return
    if (recordedUntil.size >= REMEMBERED) recordedUntil.clear()
    // Held before the write lands, so the requests that follow at once do not each ask the database.
    recordedUntil.set(key, at + FAILED_SIGN_IN_WINDOW_MS)
    const forget = () => {
        if (recordedUntil.get(key) === at + FAILED_SIGN_IN_WINDOW_MS) recordedUntil.delete(key)
    }
    const write = recordFailedSignIn(db, refused, deadline).then(
        (outcome) => {
            // Past its deadline (held up, or the clocks differ): not recorded, so the token's next refusal may try
            // again. Written, already in its window, or declined for an erasure of the owner: settled.
            if (outcome === 'late') forget()
            // Past the team's cap: settled for the token's window too, and said in the log, at most once a minute.
            if (outcome === 'capped') noteCapped(refused.orgId, now(), log)
            return 'done' as const
        },
        (error: unknown) => {
            // Not recorded: the token's next refusal may try again.
            forget()
            log(`[personal-tokens] a refused token's sign-in.failed was not recorded: ${describeFailure(error)}`)
            return 'failed' as const
        },
    )
    let timer: ReturnType<typeof setTimeout> | undefined
    const overran = new Promise<'overran'>((resolve) => {
        timer = setTimeout(() => resolve('overran'), WRITE_BUDGET_MS)
    })
    try {
        if ((await Promise.race([write, overran])) === 'overran')
            log(`[personal-tokens] a refused token's sign-in.failed was not recorded in ${WRITE_BUDGET_MS} ms`)
    } finally {
        clearTimeout(timer)
    }
}

/**
 * Notes a refusal a cap left unrecorded in the team `orgId`, and says so in the log at most once a minute: the teams by
 * id (an org id names no person), each with how many. An operator finds the team, and its trail names who filled it.
 */
function noteCapped(orgId: string, at: number, log: (message: string) => void): void {
    capped.teams.set(orgId, (capped.teams.get(orgId) ?? 0) + 1)
    if (at - capped.loggedAt < CAPPED_LOG_MS) return
    const teams = [...capped.teams]
    const named = teams.slice(0, CAPPED_TEAMS_LOGGED).map(([team, count]) => `${team} (${count})`)
    const more = teams.length > CAPPED_TEAMS_LOGGED ? ` and ${teams.length - CAPPED_TEAMS_LOGGED} more` : ''
    log(
        `[personal-tokens] refused tokens not recorded for a cap on sign-in.failed rows in ${FAILED_SIGN_IN_WINDOW_MS / 60_000} minutes, in team(s) ${named.join(', ')}${more}`,
    )
    capped = { teams: new Map(), loggedAt: at }
}

/**
 * Waits for `work` at most {@link WRITE_BUDGET_MS}, and then lets the caller go on (the work goes on too): for the whole
 * of a refusal's recording, the lookup of the row it matched included. Never rejects.
 */
export async function withinRefusalBudget(work: Promise<unknown>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const overran = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, WRITE_BUDGET_MS)
    })
    try {
        await Promise.race([
            work.then(
                () => undefined,
                () => undefined,
            ),
            overran,
        ])
    } finally {
        clearTimeout(timer)
    }
}

/**
 * Notes a refused token that matched no row (unknown, malformed, or of a person erased since): no tenant to record it
 * in, so a line in the server's log, at most one a minute, with how many since the last. Never the token.
 */
export function noteUnmatchedToken(options: { now?: () => number; log?: (message: string) => void } = {}): void {
    const now = (options.now ?? Date.now)()
    const log = options.log ?? ((message: string) => console.warn(message))
    unmatched.count += 1
    if (now - unmatched.loggedAt < UNMATCHED_LOG_MS) return
    log(`[personal-tokens] refused ${unmatched.count} personal API token(s) that match no token of any tenant`)
    unmatched = { count: 0, loggedAt: now }
}

/** Forgets what this process remembers (tests). */
export function forgetRefusedTokens(): void {
    recordedUntil.clear()
    unmatched = { count: 0, loggedAt: Number.NEGATIVE_INFINITY }
    capped = { teams: new Map(), loggedAt: Number.NEGATIVE_INFINITY }
}
