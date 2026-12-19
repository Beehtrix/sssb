import { staffOrgSlug } from '@sssb/app-config/abilities'
import type { AnalyticsPort } from '../../ports/analytics'
import type { AuthPort } from '../../ports/auth'
import type { DbPort } from '../../ports/db'
import type { EmailPort } from '../../ports/email'
import { CutoverPendingError } from '../../ports/errors'
import type { JobsPort } from '../../ports/jobs'
import type { FailLostJob } from './jobs'
import type { LlmPort } from '../../ports/llm'
import type { StoragePort } from '../../ports/storage'
import { absentEmail, absentJobs, absentLlm, absentStorage } from './absent'
import { authRequiredEnv, authSettings, fixedOrgProblem } from '../auth-tenancy'
import { configuredAuth } from '../configured-auth'
import { orgRowsOf } from '../org-rows'
import { peopleDirectoryOf } from '../people-directory'
import { signInAuditOf } from '../sign-in-audit'
import { secondFactorRuleOver } from '../second-factor-rule'
import { clerkIdentitySource, realAuth } from './auth'
import { assertEdgeSettings } from '../edge-headers'
import { authorizedPartiesRequired, clerkAuthorizedParties } from './clerk-authorized-parties'
import { clerkKeylessProblem, currentClerkKeylessProblem } from './clerk-keyless'
import {
    DATABASE_ENV,
    databaseResumeBudgetMs,
    databaseSsl,
    databaseTransport,
    refuseTlsInUrl,
} from './database-transport'
import { noAnalytics } from './no-analytics'
import { optionalPortsEnv, portChoice } from './optional-ports'
import { exportMaxBytesSetting } from './personal-data-settings'
import { assertEndpoint, parseForcePathStyle, parseUploadTarget } from './storage-settings'
import { ERASURE_LOG_KEY_SECRET_ARN_ENV, erasureLogKeyProblem, realErasureLogKey } from './erasure-log-key'
import { isJobBuild } from '../../service-auth/job-completion'

interface RealPorts {
    auth: AuthPort
    db: DbPort
    storage: StoragePort
    /** False when the app declared storage `none`, so `storage` is the absent port that throws on every call. */
    storageInUse: boolean
    /** The erasure log's key, read when first needed (./erasure-log-key.ts). Unused where storage is `none`. */
    erasureLogKey: () => Promise<string>
    llm: LlmPort
    email: EmailPort
    analytics: AnalyticsPort
    jobs: JobsPort
    /** The largest copy of a person's data the tick makes (`PERSONAL_DATA_EXPORT_MAX_BYTES`); undefined: the default. */
    personalDataExportMaxBytes: number | undefined
}

/**
 * Env var -> cutover-checklist row, for what every real deployment needs. Fails fast with the full list, not one var
 * at a time. The database's variables follow DATABASE_TRANSPORT (./database-transport.ts), and the optional ports'
 * (LLM, outbound and inbound email, the job runner, storage) follow their switches (./optional-ports.ts).
 */
const REQUIRED_ENV: Record<string, string> = {
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: 'auth-dev',
    CLERK_SECRET_KEY: 'auth-dev',
    // The shared secret the cron route (the scheduled tick) verifies (`withWebhookSecret`), and the key the CodeBuild
    // runner's per-job completion tokens are derived from (../../service-auth/job-completion.ts): the runner hands a build its token, not this.
    WEBHOOK_SECRET: 'job-runner',
}

/**
 * The Data API transport's region. Not in DATABASE_ENV, whose every variable SssbApp sets on the server: on Lambda the
 * runtime sets AWS_REGION, a variable a function may not set itself. The optional ports that call AWS require it too
 * (./optional-ports.ts).
 */
const DATA_API_REGION_ENV: Record<string, string> = { AWS_REGION: 'cloud-accounts' }

/**
 * A required variable another one may stand in for: the erasure log's key may be given directly, or as the Secrets
 * Manager secret `@sssb/cdk`'s `SssbApp` creates and names (./erasure-log-key.ts).
 */
const ENV_ALTERNATIVES: Readonly<Record<string, readonly string[]>> = {
    ERASURE_LOG_KEY: [ERASURE_LOG_KEY_SECRET_ARN_ENV],
}

/**
 * The server's own secrets, which a CodeBuild job build boots without (`isJobBuild`, under the `codebuild` jobs runner
 * alone: safeinsights/sssb#405): the erasure log's key, which only the server's tick and routes use (a job handler is
 * handed no erasure log), and `WEBHOOK_SECRET`, which the cron route verifies and the runner mints each build's token
 * from (a build starts no build). Each is still required of the server, at boot; in a build each fails where it would be
 * used: the key's reader rejects, and the CodeBuild port's `start` marks the job's row `refused` and throws.
 */
const JOB_BUILD_WAIVED: readonly string[] = ['ERASURE_LOG_KEY', 'WEBHOOK_SECRET']

export function assertRealEnv(): void {
    const transport = databaseTransport()
    const required: Record<string, string> = {
        ...REQUIRED_ENV,
        ...DATABASE_ENV[transport],
        ...(transport === 'data-api' ? DATA_API_REGION_ENV : {}),
        ...optionalPortsEnv(),
        ...authRequiredEnv(),
        // Required where a server serves a build (NODE_ENV=production, which Next inlines into the server's bundle),
        // optional under `next dev` and in the `dev:real` preflight, which `realEnvNotices` warns
        // (./clerk-authorized-parties.ts, `authorizedPartiesRequired`).
        ...(authorizedPartiesRequired(process.env.NODE_ENV) ? { CLERK_AUTHORIZED_PARTIES: 'auth-dev' } : {}),
    }
    // Only where the deployment runs its jobs on CodeBuild, the one runner that hands out tokens.
    if (isJobBuild(process.env) && portChoice('jobs') === 'codebuild') {
        for (const name of JOB_BUILD_WAIVED) delete required[name]
    }
    const missing = Object.keys(required).filter(
        (name) => !process.env[name] && !(ENV_ALTERNATIVES[name] ?? []).some((other) => process.env[other]),
    )
    if (missing.length > 0) {
        const rows = [...new Set(missing.map((name) => required[name]))]
        throw new CutoverPendingError(
            rows as string[],
            `Missing env: ${missing.join(', ')}. See docs/cutover-checklist.md.`,
        )
    }
    // Present is not enough for the settings that choose behaviour: refuse here what the adapter would refuse at boot,
    // in the same form (a CutoverPendingError, which `sssb check-real-env` prints), naming the row that holds them.
    // A key given directly is long enough (one read from Secrets Manager is checked when read).
    if (portChoice('storage') !== 'none') {
        const weak = erasureLogKeyProblem()
        if (weak) throw new CutoverPendingError(['erasure-log-key'], weak)
    }
    if (portChoice('storage') === 's3-compatible') {
        try {
            parseUploadTarget(process.env['STORAGE_UPLOAD_TARGET'] ?? '')
            parseForcePathStyle(process.env['STORAGE_FORCE_PATH_STYLE'])
            assertEndpoint(process.env['STORAGE_ENDPOINT'] ?? '')
        } catch (error) {
            throw new CutoverPendingError(['storage-compatible-store'], (error as Error).message)
        }
    }
    if (transport === 'data-api') {
        try {
            databaseResumeBudgetMs()
        } catch (error) {
            throw new CutoverPendingError(['data-api'], (error as Error).message)
        }
    } else {
        // The TLS settings and a URL that would override them, as createRealDb refuses both. The root file is not read
        // here: the path `SssbApp` sets (the Lambda runtime's bundle) exists only there, and `sssb check-real-env` runs
        // anywhere; createRealDb reads it when the pool is built.
        try {
            databaseSsl()
            refuseTlsInUrl(process.env['DATABASE_URL'] ?? '')
        } catch (error) {
            throw new CutoverPendingError(['db-tls'], (error as Error).message)
        }
    }
    // The auth settings: an unknown choice, a malformed slug, key or role, a setting its choice does not use, or a fixed
    // org source that would hand everyone the staff org's manage-all.
    let problem: string | null
    try {
        problem = fixedOrgProblem(authSettings().orgSource, staffOrgSlug)
    } catch (error) {
        problem = (error as Error).message
    }
    if (problem) throw new CutoverPendingError(['auth-tenancy'], problem)
    // The origins Clerk accepts session tokens from, required above under NODE_ENV=production: Clerk's middleware
    // refuses a malformed list when it loads (./clerk-proxy.ts), and this refuses it too, so `sssb check-real-env`
    // reports it before a deploy.
    try {
        clerkAuthorizedParties(process.env['CLERK_AUTHORIZED_PARTIES'])
    } catch (error) {
        throw new CutoverPendingError(['auth-dev'], (error as Error).message)
    }
    // What the Clerk adapter itself refuses (./clerk-keyless.ts: no secret key, or NODE_ENV=development without
    // NEXT_PUBLIC_CLERK_KEYLESS_DISABLED), so that it is said here, before the server starts, and not on every request.
    const keyless = currentClerkKeylessProblem()
    if (keyless) throw new CutoverPendingError(['auth-dev'], keyless)
    // The app's public origin and the edge switch, both optional (../edge-headers.ts): `publicOrigin` refuses a
    // malformed one when first called, which would be the first link a visitor needs; this refuses it at boot.
    try {
        assertEdgeSettings(process.env)
    } catch (error) {
        throw new CutoverPendingError(['domains-and-certs'], (error as Error).message)
    }
    // The export's size bound, optional (./personal-data-settings.ts): a malformed one is refused here, at boot.
    try {
        exportMaxBytesSetting(process.env)
    } catch (error) {
        throw new CutoverPendingError(['personal-data-export-size'], (error as Error).message)
    }
}

/**
 * What `sssb check-real-env` says after a passing check, on settings that are optional and still worth a look: advisory
 * lines, never a failure, since each is a supported way to run (`assertRealEnv` is what refuses). Not read at boot.
 *
 * - `CLERK_AUTHORIZED_PARTIES` unset where it is not required (not NODE_ENV=production: `next dev`, the `dev:real`
 *   preflight): Clerk's middleware then accepts a session token minted for any origin (./clerk-authorized-parties.ts),
 *   and a production build of the same environment would refuse to start. It is read from the environment this
 *   command runs in, so it speaks for the server only when that is the server's.
 * - A variable spelled like it and not it (`CLERK_AUTHORISED_PARTIES`): it does nothing, though a value looks set (on
 *   Windows, where the environment ignores case, the same name in another case is the variable itself, so not this).
 * - What `next dev` would do with this environment, when this process is not it: `next dev` sets NODE_ENV=development,
 *   and the Clerk adapter then refuses every request unless NEXT_PUBLIC_CLERK_KEYLESS_DISABLED is set on that process
 *   (./clerk-keyless.ts). The preflight of `dev:real` runs before `next dev` does, with no NODE_ENV of its own, so
 *   `assertRealEnv` cannot see it (safeinsights/sssb#222's review, A3).
 *
 * safeinsights/sssb#192. The environment is a parameter for the test's sake.
 */
export function realEnvNotices(env: Readonly<Record<string, string | undefined>> = process.env): string[] {
    const notices: string[] = []
    const NAME = 'CLERK_AUTHORIZED_PARTIES'
    if (env[NAME] === undefined) {
        notices.push(
            `${NAME} is unset: this server accepts a Clerk session token minted for any origin, not only its own, ` +
                'and a production build (NODE_ENV=production) requires it: its next build fails without it (cutover row auth-dev). Set ' +
                'it on the server to the origins it is served from.',
        )
    }
    if (env['NODE_ENV'] !== 'production' && env['NODE_ENV'] !== 'development') {
        const underDev = clerkKeylessProblem({ ...env, NODE_ENV: 'development' })
        if (underDev) {
            notices.push(
                `under next dev (which sets NODE_ENV=development) the Clerk adapter would refuse every request: ${underDev}.`,
            )
        }
    }
    // `CLERK_AUTHORISED_PARTIES` and its like: every variable that starts the way the name does and is not it.
    for (const name of Object.keys(env).sort()) {
        // On Windows the environment ignores case: `Clerk_Authorized_Parties` is the variable, not a misspelling of it.
        const sameName = process.platform === 'win32' && name.toUpperCase() === NAME
        if (name !== NAME && !sameName && /^CLERK_AUTHORI/i.test(name) && env[name] !== undefined) {
            notices.push(`${name} is set, but the setting is read as ${NAME} only: ${name} does nothing.`)
        }
    }
    return notices
}

/**
 * What the adapter registry hands the real ports: how to build the in-process job runner (`JOBS_RUNNER=in-process`).
 * The runner runs the app's registered job handlers, so it reaches the app's seam, and through it whatever the app's
 * handlers import, the registry included. This module must reach none of that: the registry loads it while being
 * evaluated, and `sssb check-real-env` bundles it on its own, as CommonJS, which refuses the registry's top-level
 * await. So the registry hands in a hook that returns the runner (./jobs-in-process.ts, given its notifier) wrapped
 * to load on its first use (../lazy-jobs.ts): the hook is called while the registry is still being evaluated, so it
 * must not load the handlers then.
 * Optional, so a caller that builds the real ports itself is unchanged; such a caller gets a named error at boot if it
 * selects the in-process runner without handing one in.
 */
interface RealPortsHooks {
    /**
     * How the CodeBuild runner's sweep fails a job whose build was lost (safeinsights/sssb#231): handed in for the same
     * reason as `inProcessJobs` (failing a job reaches the job modules and the app's seam). Without it the runner has
     * no sweep, as before.
     */
    failLostJob?: FailLostJob
    inProcessJobs?: (ports: {
        db: DbPort
        storage: StoragePort
        email: EmailPort
        llm: LlmPort
        auth: AuthPort
    }) => Promise<JobsPort>
}

export async function createRealPorts(hooks: RealPortsHooks = {}): Promise<RealPorts> {
    assertRealEnv()
    const env = process.env
    // assertRealEnv above already proved every required variable is set; this narrows the type.
    const need = (name: string): string => {
        const value = env[name]
        if (value === undefined) throw new Error(`missing env: ${name}`)
        return value
    }
    // Each database transport, PostHog and every optional adapter below is a dynamic import, so a deployment loads
    // the SDK of what it chose and nothing else: a `pg` deployment never loads the RDS Data SDK and a Data API one never
    // loads `pg`, PostHog loads only with a key, and a port switched off (`none`) never loads its vendor's (storage's
    // S3 SDK included). Auth (Clerk) serves every deployment, so it is imported as this module is.
    const db =
        databaseTransport() === 'data-api'
            ? (await import('./db-data-api')).createRealDataApiDb({
                  resourceArn: need('DATABASE_CLUSTER_ARN'),
                  secretArn: need('DATABASE_SECRET_ARN'),
                  database: need('DATABASE_NAME'),
                  region: need('AWS_REGION'),
                  resumeBudgetMs: databaseResumeBudgetMs(),
              })
            : (await import('./db')).createRealDb(need('DATABASE_URL'), databaseSsl())
    // Clerk, placed as the auth settings say (../auth-tenancy.ts), on the defaults too: under the provider's org source
    // each organization is checked against its org row's binding (safeinsights/sssb#438), and a fixed org source names
    // its home org from its row, both read from this database. Every port that reaches the people (the in-process
    // runner's job context included) is handed this one.
    const auth: AuthPort = configuredAuth(
        realAuth,
        authSettings(),
        clerkIdentitySource,
        staffOrgSlug,
        orgRowsOf(db),
        secondFactorRuleOver(db),
        peopleDirectoryOf(db),
        signInAuditOf(db),
    )
    const storageChoice = portChoice('storage')
    const storage =
        storageChoice === 's3'
            ? (await import('./storage')).createRealStorage(need('STORAGE_BUCKET'), need('AWS_REGION'))
            : storageChoice === 's3-compatible'
              ? (await import('./storage')).createCompatibleStorage({
                    bucket: need('STORAGE_BUCKET'),
                    endpoint: need('STORAGE_ENDPOINT'),
                    region: need('STORAGE_REGION'),
                    accessKeyId: need('STORAGE_ACCESS_KEY_ID'),
                    secretAccessKey: need('STORAGE_SECRET_ACCESS_KEY'),
                    uploadTarget: need('STORAGE_UPLOAD_TARGET'),
                    forcePathStyle: env['STORAGE_FORCE_PATH_STYLE'],
                })
              : absentStorage
    const llm =
        portChoice('llm') === 'anthropic' ? (await import('./llm')).createRealLlm(need('ANTHROPIC_API_KEY')) : absentLlm
    const email =
        portChoice('email') === 'mailgun'
            ? (await import('./email')).createRealEmail(
                  need('MAILGUN_DOMAIN'),
                  need('MAILGUN_API_KEY'),
                  need('EMAIL_FROM'),
              )
            : absentEmail
    const runner = portChoice('jobs')
    const jobs =
        runner === 'codebuild'
            ? (await import('./jobs')).createRealJobs(
                  need('JOBS_CODEBUILD_PROJECT'),
                  need('AWS_REGION'),
                  db,
                  // Absent (unset or blank, which `assertRealEnv` reads as missing) only in a job build, which starts no
                  // build (`JOB_BUILD_WAIVED`).
                  env['WEBHOOK_SECRET'] || undefined,
                  hooks.failLostJob,
              )
            : runner === 'in-process'
              ? await inProcessJobs(hooks, { db, storage, email, llm, auth })
              : absentJobs
    // PostHog only where a key is configured (staging/prod per ADR-0010); a no-op otherwise (./no-analytics.ts), never
    // the simulated world's fake, which writes under `.data/`.
    const analytics = env['POSTHOG_KEY']
        ? (await import('./analytics')).createRealAnalytics(env['POSTHOG_KEY'], env['POSTHOG_HOST'] ?? '')
        : noAnalytics
    return {
        auth,
        db,
        storage,
        storageInUse: storageChoice !== 'none',
        erasureLogKey: realErasureLogKey(),
        llm,
        email,
        jobs,
        analytics,
        personalDataExportMaxBytes: exportMaxBytesSetting(env),
    }
}

function inProcessJobs(
    hooks: RealPortsHooks,
    ports: { db: DbPort; storage: StoragePort; email: EmailPort; llm: LlmPort; auth: AuthPort },
): Promise<JobsPort> {
    if (!hooks.inProcessJobs) {
        throw new Error(
            'JOBS_RUNNER=in-process needs the adapter registry to build the runner: take the ports from ' +
                '@sssb/kit/adapters/index, or pass createRealPorts an inProcessJobs hook',
        )
    }
    return hooks.inProcessJobs(ports)
}
