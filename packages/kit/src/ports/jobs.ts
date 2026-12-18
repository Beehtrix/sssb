import type { AppContext } from '../core/app-context'
import type { Locale } from '../core/locale'
import type { NotifyAdminsInput, NotifyMemberInput } from '../server-lib/notify'
import type { AuthPort } from './auth'
import type { DbPort } from './db'
import type { EmailPort } from './email'
import type { LlmPort } from './llm'
import type { StoragePort } from './storage'

export interface SubmittedJob {
    id: string
    kind: string
    tenantId: string
    orgId: string | null
    payload: unknown
    /** Which attempt this is, from 1; absent means 1 (a submitted job, not a retry: safeinsights/sssb#135). */
    attempt?: number
    /** The first attempt's id, the key that stays the same across a job's retries; absent means `id`. */
    firstJobId?: string
}

/**
 * How a job handler notifies people (safeinsights/sssb#851): SSSB's `notifyMember` and `notifyAdmins`
 * (`@sssb/kit/server-lib/notify`), bound to the dependencies the runner built for this run, so a handler imports
 * nothing of the notification modules. A handler must not import them itself: the seam that registers it is bundled into
 * client code too (the static demo reads the job kinds), and those modules are the server's.
 */
export interface JobNotifier {
    /** `notifyMember`: one named member of an org; whether they were reached. */
    member(input: NotifyMemberInput): Promise<boolean>
    /** `notifyAdmins`: every active admin of an org; how many were reached. */
    admins(input: NotifyAdminsInput): Promise<number>
}

/**
 * What a running job handler is given: the ports it may touch plus the job's tenant/org/id context.
 * The framework owns this contract; both framework handlers (packages/kit/src/jobs/digest-email.ts) and
 * app-registered handlers (the seam's src/app-config/jobs.ts) implement JobHandler against it.
 */
interface JobContext {
    db: DbPort
    storage: StoragePort
    /** For handlers that send mail (e.g. digest-email); the export handler ignores it. */
    email: EmailPort
    /**
     * For handlers whose work IS a model call — summarizing, classifying, extracting. Background work
     * is where an LLM call belongs (it is slow, it can fail, and its result is an artifact), so the
     * handler contract carries the port rather than making a handler reach for the adapter registry.
     */
    llm: LlmPort
    /**
     * For handlers that address people: who an org's members are, from the identity provider in a deployment (the
     * same `listMembers` the jobs' notifications use). A handler never reads people from the seed, which a real
     * deployment does not have.
     */
    auth: AuthPort
    /**
     * A person's own locale, by user id, where the runner knows it: the simulated world's runner does (its people's
     * profiles); a deployment's does not (the auth port carries none), so it is absent there and copy falls back to
     * the app's default, as the jobs' notifications do.
     */
    resolveLocale?: ((userId: string) => Locale | undefined) | undefined
    /**
     * Notifies people from the job (`JobNotifier`): `await ctx.notify?.member({ members, tenantId: ctx.tenantId, ... })`,
     * the members from `ctx.auth.listMembers(orgSlug)`. SSSB's in-process and simulated runners set it; under the
     * `codebuild` runner the app's build harness builds the context and sets it. It is optional so that a test calling a
     * handler directly need not, and a handler reads an absent one as nobody to tell.
     */
    notify?: JobNotifier | undefined
    tenantId: string
    orgId: string | null
    jobId: string
    /**
     * Which attempt this run is, from 1. Above 1 only for a kind the seam's `jobRetry` lets retry: each attempt is a job
     * row of its own (`jobId` differs), and runs over whatever the failed attempt left behind, so such a handler must be
     * idempotent. SSSB's runners always set it and `firstJobId`; both are optional so that a test calling a handler
     * directly need not, and a handler reads an absent one as the first attempt.
     */
    attempt?: number
    /** The first attempt's job id, the same on every attempt: the key to deduplicate a retried handler's side effects on. */
    firstJobId?: string
    /**
     * What the app's server-only seam (`src/app-config/server.ts`) exports as `appContext`: its own ports, or an
     * outside tool's client, for a handler to reach without importing them, which the jobs seam that registers it,
     * bundled for the browser too, may not do even with `import()` (safeinsights/sssb#885). SSSB's runners (simulated
     * and `in-process`) set it whenever the seam exports one; under the `codebuild` runner the app's build harness
     * sets it from the seam itself. Absent otherwise, and in a test that calls a handler directly.
     */
    app?: AppContext
}

export type JobHandler = (payload: unknown, ctx: JobContext) => Promise<{ resultKey?: string }>

/**
 * How much of the scheduled tick one `sweep` may spend (safeinsights/sssb#252): at most `maxItems` jobs failed, and
 * nothing started after `deadline` (in `clock`'s milliseconds, `Date.now` by default). `random` shuffles the order the
 * tenants (and a runner's own items within one) are looked at, so a bound that stops a sweep short does not always leave
 * the same ones for later. The shape of the drains' `DrainBudget` (packages/kit/src/db/drain-budget.ts), restated here
 * so the port imports nothing; the tick checks it as it checks theirs (`resolveDrainBudget`).
 */
export interface SweepBudget {
    maxItems: number
    deadline: number
    clock?: () => number
    random?: () => number
}

/**
 * How one `sweep` ended (safeinsights/sssb#394): the jobs it failed as lost (`failed`), how many tenants' jobs it read
 * (`tenantsRead`), and what left work it had not judged (a tenant not read, or a job found and not judged): `'items'` (its
 * budget's count), `'time'` (its budget's deadline), or null when it left none. A sweep may return its count alone, as before; the tick then cannot tell one that judged
 * nothing for want of time from one that found nothing lost.
 */
export interface SweepOutcome {
    failed: number
    tenantsRead: number
    stoppedBy: 'items' | 'time' | null
}

/**
 * Jobs port — the execution SEAM only. The `jobs` row, its status column, and the
 * `job_status_changes` timeline are app-owned in packages/kit/src/db/jobs.ts, where recordJobStatus is the
 * single choke point for every transition (state-machine guarded). This port just kicks the work
 * off: the fake adapter runs a registered handler in-process (instantly by default, or leaves the
 * job 'queued' when the simulated world is held); in real mode `JOBS_RUNNER` picks the runner:
 * `codebuild` starts a build whose terminal transition arrives later through the jobs webhook route,
 * `in-process` runs the handler in the server before `start` returns
 * (packages/kit/src/adapters/real/jobs-in-process.ts), and `none` throws `AbsentPortError`.
 */
export interface JobsPort {
    /**
     * Starts the job's work. A start that throws has started nothing, unless its error says otherwise: one marked
     * `mayHaveStarted: true` (`mayHaveStarted` below, for a timeout or a server fault, say) may have started the work all
     * the same. For a port with a `startingRef` and a `sweep`, a caller then leaves the row as it is, for the sweep to
     * judge once the work has had time to report (safeinsights/sssb#251), rather than fail it and arm another attempt
     * beside work that may be running. For any other port nothing would judge such a row, so the caller fails it.
     */
    start(job: SubmittedJob): Promise<void>
    /**
     * Optional: for a runner whose jobs can be lost mid-run (the in-process runner, whose invocation can end before it
     * records an outcome; the CodeBuild runner, whose build can end without reporting), fails each job it judges lost
     * and says how many. The scheduled tick calls it, when the port has it, before it drains the due schedules, with a
     * budget of its own: a sweep stops judging once that is spent, and what it leaves the next tick's sweep finds.
     * A sweep that could not do its work (it could not list the tenants, or the database was unavailable) throws, and
     * the tick reports it (`sweepFailed`); one that stops for time having read no tenant's jobs, after a wake that
     * waited for the database, is reported as starved, when it says so with a `SweepOutcome` (safeinsights/sssb#394).
     */
    sweep?(now: Date, budget?: SweepBudget): Promise<number | SweepOutcome>
    /**
     * Optional: the `jobs.runner_ref` a job's row is written with when this runner is the one to start it, so the row
     * says so from its first write (safeinsights/sssb#251). The CodeBuild runner's is `starting`, which its sweep can
     * judge even when `start` never gets as far as a write of its own. A runner without one leaves it null.
     */
    startingRef?: string
}

/**
 * Whether `start` threw an error after which the work may have started anyway (see `JobsPort.start`). Only meaningful
 * for a port with a `startingRef` and a `sweep`: without both, nothing would ever judge a row left as it is.
 */
export function mayHaveStarted(error: unknown): boolean {
    return (
        typeof error === 'object' && error !== null && (error as { mayHaveStarted?: unknown }).mayHaveStarted === true
    )
}
