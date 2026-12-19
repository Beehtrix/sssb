import { jobHandlers, serviceManagedOrgSlugs } from '@sssb/app-config/jobs'
import { declaredPorts } from '../../core/app-ports'
import { isJobKind, type JobStatus } from '../../core/jobs'
import { type JobTimelineEntry, loadTimelines, toIso } from '../../db/jobs'
import { runJobInProcess } from '../../jobs/run-in-process'
import { authInTenant } from '../../server-lib/auth-in-tenant'
import { NotFoundError } from '../../ports/errors'
import type { JobNotifier, JobsPort, SubmittedJob } from '../../ports/jobs'
import { jobCompletionToken } from '../../service-auth/job-completion'
import { readFlags } from './analytics'
import { appContextOrNone } from '../server-seam'
import { personLocale, personTimeZone } from './auth'
import { devWebhookSecret } from './service-auth'
import { worldNow } from './clock'
import { fakeDb } from './db'
import { declaredFakes } from './declared'
import { fakeSendSms } from './sms'
import { simulatedAuth } from './simulated-auth'

/** Simulator flag: when set, submitted jobs stay 'queued' so an operator can step them forward. */
export const JOBS_HELD_FLAG = 'jobs-held'

function isHeld(): boolean {
    return readFlags()[JOBS_HELD_FLAG] === true
}

/**
 * The simulated world's notification deps, the request path's twin, with its people's locales and zones, and its email
 * as the app declares it (./declared.ts): absent where the deployment's is.
 */
const fakeNotifyDeps = () => ({
    db: fakeDb,
    email: declaredFakes().email,
    sms: fakeSendSms,
    resolveLocale: personLocale,
    resolveTimeZone: personTimeZone,
})

/**
 * A simulated job handler's `ctx.notify` (safeinsights/sssb#851), over the world's deps. The fan-out is imported when a
 * handler first notifies, as `notifyTerminal` imports it below.
 */
const fakeJobNotifier: JobNotifier = {
    async member(input) {
        try {
            const { notifyMember } = await import('../../server-lib/notify')
            return await notifyMember(fakeNotifyDeps(), input)
        } catch {
            // Never load-bearing for the job, as `notifyMember` itself is not: the notice was not delivered.
            return false
        }
    },
    async admins(input) {
        try {
            const { notifyAdmins } = await import('../../server-lib/notify')
            return await notifyAdmins(fakeNotifyDeps(), input)
        } catch {
            return 0
        }
    },
}

/**
 * Notify the job's org admins that a user-facing job reached a terminal state. Best-effort:
 * a notification failure must never fail the job. The fan-out module is DYNAMICALLY imported so this
 * adapter never statically depends on @/server-lib/notify (which pulls @/adapters via defer/sms) — the
 * dispatchWebhook dynamic-import trick that keeps the fake off the @/adapters cycle. The seam filters
 * to user-facing kinds and resolves the org itself, so passing the three facts is enough.
 */
async function notifyTerminal(job: SubmittedJob, status: 'completed' | 'failed'): Promise<void> {
    try {
        const { notifyJobTerminal } = await import('../../server-lib/notify')
        await notifyJobTerminal(fakeNotifyDeps(), simulatedAuth(), { tenantId: job.tenantId, jobId: job.id, status })
    } catch {
        // Notification is a side effect of a completed job, never a reason to fail it.
    }
}

/**
 * Runs a submitted job to completion in-process (`runJobInProcess`, shared with the real in-process runner). An
 * instant fake still records queued -> running -> completed (or -> failed), the transitions a CodeBuild run reports
 * through the service-authenticated jobs webhook. A concurrent runner (a second run-pending click racing an instant
 * start) that already claimed the job makes this return false. Never checks the held flag itself: holding only gates
 * fakeJobs.start(); runPendingJobs() steps held jobs forward deliberately.
 */
async function executeJob(job: SubmittedJob): Promise<boolean> {
    await fakeDb.ready()
    // The storage, email and model the app declares (./declared.ts), as the deployment's in-process runner is handed the
    // registry's: a handler that reaches a port the app declares `none` fails here as it will deployed.
    const { storage, email, llm } = declaredFakes()
    const ports = {
        db: fakeDb,
        storage,
        email,
        llm,
        auth: simulatedAuth(),
        resolveLocale: personLocale,
        notify: fakeJobNotifier,
        // A failure's retry is armed on the world clock, which the tick's retry drain reads too, so a demo reaches it by
        // moving the clock.
        now: worldNow,
    }
    return runJobInProcess(job, ports, (status) => notifyTerminal(job, status))
}

export const fakeJobs: JobsPort = {
    async start(job) {
        // Held world (Simulator): leave the job queued for a later runPendingJobs() step. Otherwise
        // run it to completion instantly — the fake's whole point is a synchronous, inspectable world.
        if (isHeld()) return
        await executeJob(job)
    },
}

/** One row of the simulated-mode cross-tenant world view (NOT part of JobsPort). */
export interface WorldJob {
    id: string
    kind: string
    status: JobStatus
    tenantSlug: string
    orgSlug: string | null
    createdAt: string
    resultKey: string | null
    error: string | null
    /** Which attempt the row is, from 1 (a kind that retries runs each attempt as a row). */
    attempt: number
    /** On a retry still waiting out its backoff, when the tick may start it; null otherwise. */
    runAfter: string | null
    timeline: JobTimelineEntry[]
}

/**
 * Every job across ALL tenants, joined to tenant/org slugs, newest first (cap 50), timelines
 * embedded — the Simulator Jobs tab's world view. A raw getDb() read on purpose: this is the
 * simulated-world god view, deliberately reaching past the tenant RLS scope (simulated-mode-only).
 */
export async function listWorldJobs(): Promise<WorldJob[]> {
    await fakeDb.ready()
    const db = fakeDb.getDb()
    const rows = await db
        .selectFrom('jobs')
        .innerJoin('tenants', 'tenants.id', 'jobs.tenant_id')
        .leftJoin('organizations', 'organizations.id', 'jobs.org_id')
        .select([
            'jobs.id as id',
            'jobs.kind as kind',
            'jobs.status as status',
            'jobs.result_key as result_key',
            'jobs.error as error',
            'jobs.attempt as attempt',
            'jobs.run_after as run_after',
            'jobs.created_at as created_at',
            'tenants.slug as tenant_slug',
            'organizations.slug as org_slug',
        ])
        // The id breaks a tie between rows one transaction made: the order a tour's baseline is read in must not flip.
        .orderBy('jobs.created_at', 'desc')
        .orderBy('jobs.id', 'desc')
        .limit(50)
        .execute()
    if (rows.length === 0) return []
    const timelines = await loadTimelines(
        db,
        rows.map((r) => r.id),
    )
    return rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        status: r.status as JobStatus,
        tenantSlug: r.tenant_slug,
        orgSlug: r.org_slug,
        createdAt: toIso(r.created_at),
        resultKey: r.result_key,
        error: r.error,
        attempt: r.attempt,
        runAfter: r.run_after === null ? null : toIso(r.run_after),
        timeline: timelines.get(r.id) ?? [],
    }))
}

/**
 * Executes every currently-queued job across all tenants and returns how many actually ran (a job
 * claimed by a concurrent runner mid-loop is skipped, not counted). The operator's "step the held
 * world forward" action (Simulator) — runs jobs regardless of the held flag. A retry still waiting out its backoff is
 * not stepped: the tick's retry drain starts it once its time comes, which advancing the world clock brings.
 */
export async function runPendingJobs(): Promise<number> {
    // An app that declares jobs `none` has no runner deployed, so a queued job never runs there: nor here.
    if (declaredPorts().jobs === 'none') return 0
    await fakeDb.ready()
    const pending = await fakeDb
        .getDb()
        .selectFrom('jobs')
        .select(['id', 'kind', 'tenant_id', 'org_id', 'payload', 'attempt', 'retry_of'])
        .where('status', '=', 'queued')
        .where('run_after', 'is', null)
        .orderBy('created_at', 'asc')
        .execute()
    let ran = 0
    for (const job of pending) {
        const executed = await executeJob({
            id: job.id,
            kind: job.kind,
            tenantId: job.tenant_id,
            orgId: job.org_id,
            payload: job.payload,
            attempt: job.attempt,
            firstJobId: job.retry_of ?? job.id,
        })
        if (executed) ran += 1
    }
    return ran
}

/** One pending build the builder-console actor may deliver a completion webhook for (NOT part of
 *  JobsPort). Structurally the component's PendingBuildLike — the actor twin's local view — plus the build's
 *  credential. */
export interface PendingBuild {
    jobId: string
    tenantId: string
    tenantSlug: string
    orgSlug: string | null
    kind: string
    status: 'queued' | 'running'
    createdAt: string
    /**
     * The token this build reports its job's end with (`x-sssb-webhook-secret`), minted under the per-checkout dev
     * secret as the CodeBuild runner mints a real build's `JOB_COMPLETION_TOKEN` (safeinsights/sssb#329): good for
     * this job alone.
     */
    completionToken: string
}

/**
 * The builder-console actor's work pool: every NON-terminal job (queued or running) across all
 * tenants whose org is NOT a service-managed one (or has no org at all), oldest-first, joined to
 * tenant/org slugs. Deliberately reaches past the tenant RLS scope via the raw god-view handle —
 * same simulated-mode-only justification as listWorldJobs, beside which it lives. Excluding the
 * service-managed orgs keeps the two actors' pools disjoint (see serviceManagedOrgSlugs in
 * src/app-config/jobs.ts).
 */
export async function listPendingBuilds(): Promise<PendingBuild[]> {
    await fakeDb.ready()
    const rows = await fakeDb
        .getDb()
        .selectFrom('jobs')
        .innerJoin('tenants', 'tenants.id', 'jobs.tenant_id')
        .leftJoin('organizations', 'organizations.id', 'jobs.org_id')
        .select([
            'jobs.id as id',
            'jobs.kind as kind',
            'jobs.status as status',
            'jobs.tenant_id as tenant_id',
            'jobs.created_at as created_at',
            'tenants.slug as tenant_slug',
            'organizations.slug as org_slug',
        ])
        .where('jobs.status', 'in', ['queued', 'running'])
        // A retry still waiting out its backoff is no build yet: the tick starts it when its time comes.
        .where('jobs.run_after', 'is', null)
        .orderBy('jobs.created_at', 'asc')
        .execute()
    return rows
        .filter((r) => r.org_slug === null || !serviceManagedOrgSlugs.includes(r.org_slug))
        .map((r) => ({
            jobId: r.id,
            tenantId: r.tenant_id,
            tenantSlug: r.tenant_slug,
            orgSlug: r.org_slug,
            kind: r.kind,
            status: r.status as 'queued' | 'running',
            createdAt: toIso(r.created_at),
            completionToken: jobCompletionToken(devWebhookSecret(), { tenantId: r.tenant_id, jobId: r.id }),
        }))
}

/**
 * (Re)produces a job's artifact by running its handler — artifact production ONLY, NEVER a status
 * write (the actor reports status separately over the genuine service/webhook surface, so the
 * timeline stays authored by those calls, not by this one). Loads the job row via the god-view
 * handle; an unknown (tenantId, jobId) pair is a NotFoundError (→ 404 at the route). An unknown kind
 * or a throwing handler returns `{ error }` so the actor can truthfully report the job failed.
 * Idempotent: re-running overwrites the same storage key.
 */
export async function produceJobArtifact(
    tenantId: string,
    jobId: string,
): Promise<{ resultKey: string } | { error: string }> {
    await fakeDb.ready()
    const row = await fakeDb
        .getDb()
        .selectFrom('jobs')
        .select(['id', 'kind', 'tenant_id', 'org_id', 'payload', 'attempt', 'retry_of'])
        .where('id', '=', jobId)
        .where('tenant_id', '=', tenantId)
        .executeTakeFirst()
    if (!row) throw new NotFoundError(`unknown job: ${jobId}`)
    if (!isJobKind(row.kind)) return { error: `unknown job kind: ${row.kind}` }
    try {
        const handler = jobHandlers[row.kind]
        if (!handler) throw new Error(`no job handler registered for kind: ${row.kind}`)
        // The app's own services from its server-only seam, if it loads (./server-seam.ts says why it may not).
        const app = await appContextOrNone()
        const { storage, email, llm } = declaredFakes()
        const { resultKey } = await handler(row.payload, {
            db: fakeDb,
            storage,
            email,
            llm,
            auth: authInTenant(simulatedAuth(), { tenantId: row.tenant_id }),
            resolveLocale: personLocale,
            notify: fakeJobNotifier,
            tenantId: row.tenant_id,
            orgId: row.org_id,
            jobId: row.id,
            attempt: row.attempt,
            firstJobId: row.retry_of ?? row.id,
            ...(app === undefined ? {} : { app }),
        })
        if (!resultKey) return { error: 'handler produced no artifact' }
        return { resultKey }
    } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) }
    }
}
