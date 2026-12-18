/** Thrown by requireUser/requireRole when no one is signed in. Route glue turns this into a redirect. */
export class AuthRequiredError extends Error {
    constructor() {
        super('authentication required')
        this.name = 'AuthRequiredError'
    }
}

/**
 * Thrown by `requireUser` (and so every route's) for a person the identity provider has signed in whose session has not
 * passed the second factor the deployment requires of it (`AUTH_SECOND_FACTOR`, safeinsights/sssb#421). An
 * `AuthRequiredError`, so a route mapper that knows only that one still answers 401. A mapper that names it can answer
 * `{ error: 'second-factor-required' }`, with which a browser can send the person to the security page rather than to
 * sign in (no client in the kit reads it yet: safeinsights/sssb#449).
 */
export class SecondFactorRequiredError extends AuthRequiredError {
    constructor() {
        super()
        this.message = 'a second factor is required'
        this.name = 'SecondFactorRequiredError'
    }
}

/** Thrown by requireRole when the signed-in user lacks the required role. */
export class ForbiddenError extends Error {
    constructor(message = 'forbidden') {
        super(message)
        this.name = 'ForbiddenError'
    }
}

/**
 * Thrown by `requireRecentSecondFactor` (`@sssb/kit/server-lib/second-factor`) before a sensitive action, when the
 * session has not passed a second factor within `maxAgeMinutes`: the person proves one now (`SecondFactorClient.verify`)
 * and tries again. `enrol` is true for a person with no authenticator app (nothing set up, or a phone alone, which a
 * step-up cannot ask for), who has nothing to prove one with: they set one up first. `signInAgain` is true for a session
 * that began before a second factor now on the person's account was added (`AuthUser.sessionPredatesSecondFactor`), which no code
 * gets past: they sign in again first (`enrol` is then false, whatever they have set up). A `ForbiddenError`, so a route
 * mapper that knows only that one still answers 403; a mapper that names it answers
 * `{ error: 'second-factor-step-up', maxAgeMinutes, enrol, signInAgain? }` (`signInAgain` only when true), which the
 * kit's `useSecondFactorStepUp` reads.
 */
export class SecondFactorStepUpError extends ForbiddenError {
    readonly maxAgeMinutes: number
    readonly enrol: boolean
    readonly signInAgain: boolean

    constructor(maxAgeMinutes: number, enrol: boolean, signInAgain = false) {
        super(
            enrol
                ? 'a second factor must be set up for this'
                : signInAgain
                  ? 'a session that began after the second factor was added is required for this'
                  : 'a recent second factor is required for this',
        )
        this.name = 'SecondFactorStepUpError'
        this.maxAgeMinutes = maxAgeMinutes
        this.enrol = enrol
        this.signInAgain = signInAgain
    }
}

/** The 403 body a route answers `SecondFactorStepUpError` with: `signInAgain` only when it is true. */
export function stepUpBody(error: SecondFactorStepUpError): {
    error: 'second-factor-step-up'
    maxAgeMinutes: number
    enrol: boolean
    signInAgain?: true
} {
    return {
        error: 'second-factor-step-up',
        maxAgeMinutes: error.maxAgeMinutes,
        enrol: error.enrol,
        ...(error.signInAgain ? { signInAgain: true as const } : {}),
    }
}

/** Thrown when a referenced resource doesn't exist (e.g. an unknown Snapshots snapshot name). Route
 *  glue turns this into a 404, distinct from ForbiddenError's 403 (bad input vs. missing thing). */
export class NotFoundError extends Error {
    constructor(message = 'not found') {
        super(message)
        this.name = 'NotFoundError'
    }
}

/**
 * Thrown on a hosted simulated demo (`DEMO_MODE=1`) when a write would grow its world past its bound
 * (`DEMO_WORLD_MAX_BYTES` of disk, or 50,000 files: safeinsights/sssb#829): the world is full until it is reset from the Simulator. SSSB's
 * `mapPortError` (@sssb/kit/server-lib/route-respond) answers it with 507 `{ "error": "demo-world-full" }`. Nothing
 * throws it outside a hosted demo.
 */
export class DemoWorldFullError extends Error {
    constructor(message = 'the demo world is full: reset it from the Simulator') {
        super(message)
        this.name = 'DemoWorldFullError'
    }
}

/** Thrown when a precondition the caller supplied no longer holds: a storage `copy` whose `ifMatch` names a
 *  version of the source that has since changed, or a personal-data request found in another state than a move needs
 *  (a race lost). The caller read something, decided, and the thing moved, so it should read again rather than retry.
 *  The generated app's and the showcase's `src/app/api/respond.ts` answer it with a 409; an app whose `respond.ts` does
 *  not would see a 500, and a route that passes `ifMatch` catches it itself and answers a 409 or a 412. */
export class PreconditionFailedError extends Error {
    constructor(message = 'precondition failed') {
        super(message)
        this.name = 'PreconditionFailedError'
    }
}

/**
 * Thrown by SSSB's configured auth port when changing a member's role, or removing them, would leave their team with no
 * active admin who has standing (safeinsights/sssb#123). A precondition, so an app's `respond.ts` that answers `PreconditionFailedError` answers this
 * too; SSSB's `mapPortError` answers it first, 409 `{ error: 'last-admin' }`, so the team screen can say why.
 */
export class LastAdminError extends PreconditionFailedError {
    constructor(message = 'the team would have no admin left') {
        super(message)
        this.name = 'LastAdminError'
    }
}

/**
 * Why the database can't serve a call now. `resuming`: a paused cluster is starting. `throttled`: it refused the call
 * for load, as it may while a cluster resumes. `timed-out`: a statement ran past the transport's limit. `unavailable`:
 * the writer or the database service is not available.
 */
export type DatabaseUnavailableReason = 'resuming' | 'throttled' | 'timed-out' | 'unavailable'

/**
 * Thrown when the database can't serve a call now and may soon: a paused cluster that outlasted the transport's wait,
 * a throttled or timed-out call, a writer or a database service that is not available. On the RDS Data API a few
 * answers that the database is resuming throw it at once, as `resuming`, without a wait: to a commit, whose outcome is
 * then unknown, so never assume that it failed; to a statement after another has succeeded in its transaction; and to
 * a statement as a `BadRequestException`. Route glue answers a 503 with `Retry-After: retryAfterSeconds`. It does not
 * say the work did not happen: treat a throttled or timed-out statement or commit as if it may have run. So a caller
 * repeats a read by itself, and a write only when a person, or an idempotent request, asks for it again. `cause` is
 * the vendor's error. Raised by the RDS Data API transport; `pg` has no equivalent today.
 */
export class DatabaseUnavailableError extends Error {
    readonly reason: DatabaseUnavailableReason
    readonly retryAfterSeconds = 5

    constructor(reason: DatabaseUnavailableReason, message = 'database unavailable', options?: { cause?: unknown }) {
        super(message, options)
        this.name = 'DatabaseUnavailableError'
        this.reason = reason
    }
}

/**
 * Why the model provider can't serve a call now. `rate-limited`: the provider refused it for the account's rate limit
 * (HTTP 429, or a `rate_limit_error` event in a stream). `overloaded`: the provider is over capacity (HTTP 529, or an
 * `overloaded_error` event in a stream). `timed-out`: the call did not finish within its deadline (`timeoutMs` on the
 * request, 25 s by default), retries included. `connection-lost`: the connection to the provider failed, when the call
 * was sent or while its answer was being read (a reset, a refused or unreachable host, a body that ends early); the
 * adapter has already repeated a call that had delivered no text.
 */
export type LlmUnavailableReason = 'rate-limited' | 'overloaded' | 'timed-out' | 'connection-lost'

/**
 * Thrown by the LLM port when the model provider can't serve a call now and may soon: a rate limit, an overloaded
 * provider, a connection that dropped, or a call that outran its deadline. `complete`, `stream` and `runToolLoop` all
 * throw it, so a caller handles one error whichever it called. Route glue answers a 503 with
 * `Retry-After: retryAfterSeconds` (the provider's own, when it sent one). A job handler lets it propagate, which fails
 * the job (`runJobInProcess` records the error message).
 *
 * It does not say the call did nothing: a `timed-out` or `connection-lost` call may have been billed, and a tool loop may already have run
 * the app's `execute` for some turns, so treat a repeat as running those again. `stream` throws it from the iteration, after
 * the text it had already delivered, so a route that has started its response cannot change the status (see
 * `LlmPort.stream`). `cause` is the vendor SDK's error (for `timed-out`, its
 * abort or timeout error).
 */
export class LlmUnavailableError extends Error {
    readonly reason: LlmUnavailableReason
    readonly retryAfterSeconds: number

    constructor(
        reason: LlmUnavailableReason,
        message = 'llm unavailable',
        options?: { cause?: unknown; retryAfterSeconds?: number },
    ) {
        super(message, options?.cause === undefined ? undefined : { cause: options.cause })
        this.name = 'LlmUnavailableError'
        this.reason = reason
        this.retryAfterSeconds = options?.retryAfterSeconds ?? 10
    }
}

/** Thrown by real adapters when their cutover items are unfilled (fail-fast for dev:real). */
export class CutoverPendingError extends Error {
    readonly cutoverItems: string[]

    constructor(cutoverItems: string[], detail: string) {
        super(`real adapters unavailable — open cutover items: ${cutoverItems.join(', ')}. ${detail}`)
        this.cutoverItems = cutoverItems
        this.name = 'CutoverPendingError'
    }
}

/**
 * Thrown by the auth port's `findAccount` when two accounts of the tenant hold the address it was asked for and the port
 * will not choose between them: the caller finds the person by id instead. A route answers it 409 (`ambiguous`). The
 * runs treat it as any failed lookup: the replay tries the entry's next address, and leaves the entry stale when none
 * names the account (../server-lib/personal-data-replay.ts, `loggedHolder`); an erasure's run fails and is retried,
 * but for an address a log entry kept, which it erases rows by and revokes nothing for (`runAddresses` in
 * ../server-lib/personal-data.ts). It says nothing of the accounts, so no address or id leaks.
 */
export class AmbiguousAccountError extends Error {
    constructor(message = 'more than one account in this tenant holds that address; find the account by its id') {
        super(message)
        this.name = 'AmbiguousAccountError'
    }
}
