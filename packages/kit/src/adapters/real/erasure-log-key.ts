import { isJobBuild } from '../../service-auth/job-completion'

/**
 * Not imported from ../../server-lib/erasure-log: the real ports must not reach the server's libraries (the `dev:real`
 * preflight bundles this module as CommonJS; index.test.ts holds that). Same rule and message as its
 * `checkErasureLogKey`; erasure-log-key.test.ts holds the two together.
 */
const ERASURE_LOG_KEY_MIN_LENGTH = 32

function checkErasureLogKey(key: string | undefined | null): string {
    if (typeof key !== 'string' || key.length < ERASURE_LOG_KEY_MIN_LENGTH) {
        throw new Error(
            `SSSB erasure log: ERASURE_LOG_KEY must be at least ${ERASURE_LOG_KEY_MIN_LENGTH} characters (cutover row erasure-log-key)`,
        )
    }
    return key
}

/**
 * The erasure log's HMAC key in a real deployment (`ERASURE_LOG_KEY`, cutover row `erasure-log-key`;
 * ../../server-lib/erasure-log.ts says what it keys). Two ways to give it, and one is required where the app uses
 * storage:
 *
 * - `ERASURE_LOG_KEY`, the key itself (at least 32 characters), for a deployment that sets its server's secrets in its
 *   environment;
 * - `ERASURE_LOG_KEY_SECRET_ARN`, a Secrets Manager secret whose plain-string value is the key: what `@sssb/cdk`'s
 *   `SssbApp` sets, having created the secret, so the key's value is never in the function's configuration. It is read
 *   when the log is first written or read (an erasure's first pass, the tick's replay), then kept for the life of the
 *   process; a read that fails is tried again on the next use.
 *
 * Both set: `ERASURE_LOG_KEY` wins, as the one an operator set by hand. Which variables are required is
 * `assertRealEnv`'s (./index.ts, through ./optional-ports.ts); this reads them.
 */
const ERASURE_LOG_KEY_ENV = 'ERASURE_LOG_KEY'
export const ERASURE_LOG_KEY_SECRET_ARN_ENV = 'ERASURE_LOG_KEY_SECRET_ARN'

/** Whether the environment gives the key one of the two ways. */
export function erasureLogKeyConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
    return Boolean(env[ERASURE_LOG_KEY_ENV] || env[ERASURE_LOG_KEY_SECRET_ARN_ENV])
}

/**
 * Refuses a key given directly that is too short, at boot (`assertRealEnv`), so a weak key never logs an erasure. A key
 * read from Secrets Manager is checked when it is read.
 */
export function erasureLogKeyProblem(env: NodeJS.ProcessEnv = process.env): string | null {
    const direct = env[ERASURE_LOG_KEY_ENV]
    if (!direct) return null
    try {
        checkErasureLogKey(direct)
        return null
    } catch (error) {
        return (error as Error).message
    }
}

/** The key's reader: the variable's value, or the secret's, read once. */
export function realErasureLogKey(env: NodeJS.ProcessEnv = process.env): () => Promise<string> {
    let pending: Promise<string> | null = null
    return () => {
        const direct = env[ERASURE_LOG_KEY_ENV]
        if (direct) return Promise.resolve().then(() => checkErasureLogKey(direct))
        const arn = env[ERASURE_LOG_KEY_SECRET_ARN_ENV]
        if (!arn) {
            return Promise.reject(
                new Error(
                    isJobBuild(env)
                        ? 'SSSB erasure log: a CodeBuild job build holds no erasure log key: the log is the server’s tick’s and routes’ alone, never a job handler’s (safeinsights/sssb#405)'
                        : 'SSSB erasure log: neither ERASURE_LOG_KEY nor ERASURE_LOG_KEY_SECRET_ARN is set (cutover row erasure-log-key)',
                ),
            )
        }
        if (!pending) {
            pending = readSecret(arn).catch((error: unknown) => {
                pending = null
                throw error
            })
        }
        return pending
    }
}

async function readSecret(arn: string): Promise<string> {
    const { GetSecretValueCommand, SecretsManagerClient } = await import('@aws-sdk/client-secrets-manager')
    const secret = await new SecretsManagerClient({}).send(new GetSecretValueCommand({ SecretId: arn }))
    return checkErasureLogKey(secret.SecretString)
}
