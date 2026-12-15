import { createHmac, timingSafeEqual } from 'node:crypto'

/**
 * The per-job credential a CodeBuild build reports its job's end with (safeinsights/sssb#329). The runner mints one
 * for each job it starts and hands it to the build as the `JOB_COMPLETION_TOKEN` environment override; the build sends
 * it back in `x-sssb-webhook-secret` when it POSTs /api/webhooks/jobs, and the route's guard
 * (`withWebhookSecret(…, { jobCompletion: true })`, ./webhook.ts) admits only a body naming the job the token names.
 * The runner hands a build its token, never the deployment-wide secret, so a build (whose project environment no
 * longer carries `WEBHOOK_SECRET`) cannot fire the cron route, and a build started for one job cannot complete
 * another, in its own tenant or any other.
 *
 * A token is `<tenantId>.<jobId>.<mac>`: the ids it is good for, in the clear, and an HMAC-SHA256 over them, base64url.
 * Its key is derived from the deployment's shared webhook secret (`WEBHOOK_SECRET` in real mode, the per-checkout dev
 * secret in simulated mode) under a label of its own, so a token is never the secret, and the secret cannot be
 * recovered from any number of tokens. Every attempt of a retried kind is a job row of its own, with an id of its own,
 * so a token is good for exactly one attempt. Rotating the secret invalidates the tokens of builds still running: their
 * jobs are failed as lost by the runner's sweep, as a build that never reported is.
 *
 * Pure apart from node:crypto, and free of the adapter registry, so the real runner (loaded while the registry is
 * still being evaluated) and the fake one can both mint with it.
 */

/** The build's environment variable that carries its job's token. */
export const JOB_COMPLETION_TOKEN_ENV = 'JOB_COMPLETION_TOKEN'

/**
 * Whether `env` is a CodeBuild job build's: one the runner handed a `JOB_COMPLETION_TOKEN`, as it hands every build it
 * starts, and the server never holds. Where the deployment's jobs run on CodeBuild, a job build boots the real registry
 * without the server's own secrets, the erasure log's key and `WEBHOOK_SECRET` (safeinsights/sssb#405): its handlers
 * never read or write the erasure log, and it starts no build, so each fails where it would be used instead
 * (`assertRealEnv`, ../adapters/real/index.ts).
 */
export function isJobBuild(env: Readonly<Record<string, string | undefined>>): boolean {
    return Boolean(env[JOB_COMPLETION_TOKEN_ENV])
}

/** Labels the derived key, so it is good for job completions and nothing else the shared secret signs. */
const KEY_LABEL = 'sssb/jobs-webhook/job-completion/v1'

/** The job a completion token names. */
export interface JobCompletionTarget {
    tenantId: string
    jobId: string
}

function mac(secret: string, { tenantId, jobId }: JobCompletionTarget): Buffer {
    const key = createHmac('sha256', secret).update(KEY_LABEL).digest()
    return createHmac('sha256', key).update(`${tenantId}|${jobId}`).digest()
}

/** The token that lets a build report the end of `job`, and of no other, under `secret`. */
export function jobCompletionToken(secret: string, job: JobCompletionTarget): string {
    return `${job.tenantId}.${job.jobId}.${mac(secret, job).toString('base64url')}`
}

/**
 * The job `token` was minted for under `secret`, or null when it was not minted under `secret` (a wrong or rotated
 * secret, a malformed or altered token, the shared secret itself). The MAC is compared in constant time.
 */
export function readJobCompletionToken(secret: string, token: string): JobCompletionTarget | null {
    const parts = token.split('.')
    if (parts.length !== 3) return null
    const [tenantId, jobId, presented] = parts as [string, string, string]
    if (!tenantId || !jobId || !presented) return null
    const expected = mac(secret, { tenantId, jobId })
    const given = Buffer.from(presented, 'base64url')
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
    // base64url decoding ignores stray characters, so insist on the one canonical spelling.
    if (given.toString('base64url') !== presented) return null
    return { tenantId, jobId }
}
