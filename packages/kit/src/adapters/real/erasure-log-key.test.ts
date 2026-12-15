import { beforeEach, describe, expect, it, vi } from 'vitest'
import { checkErasureLogKey } from '../../server-lib/erasure-log'
import { erasureLogKeyConfigured, erasureLogKeyProblem, realErasureLogKey } from './erasure-log-key'

const sent = vi.hoisted(() => ({ commands: [] as { SecretId: string }[], results: [] as unknown[] }))

vi.mock('@aws-sdk/client-secrets-manager', () => ({
    GetSecretValueCommand: class {
        input: { SecretId: string }
        constructor(input: { SecretId: string }) {
            this.input = input
        }
    },
    SecretsManagerClient: class {
        async send(command: { input: { SecretId: string } }) {
            sent.commands.push(command.input)
            const next = sent.results.shift()
            if (next instanceof Error) throw next
            return next
        }
    },
}))

const env = (values: Record<string, string | undefined>) => values as NodeJS.ProcessEnv
const KEY = 'k'.repeat(32)
const ARN = 'arn:aws:secretsmanager:us-east-1:000000000000:secret:erasure'

beforeEach(() => {
    sent.commands = []
    sent.results = []
})

describe('realErasureLogKey', () => {
    it('gives the key set directly, and reads no secret', async () => {
        const key = realErasureLogKey(env({ ERASURE_LOG_KEY: KEY, ERASURE_LOG_KEY_SECRET_ARN: ARN }))
        await expect(key()).resolves.toBe(KEY)
        expect(sent.commands).toEqual([])
    })

    it('reads the secret once and keeps it', async () => {
        sent.results.push({ SecretString: KEY })
        const key = realErasureLogKey(env({ ERASURE_LOG_KEY_SECRET_ARN: ARN }))
        await expect(key()).resolves.toBe(KEY)
        await expect(key()).resolves.toBe(KEY)
        expect(sent.commands).toEqual([{ SecretId: ARN }])
    })

    it('tries again after a read that failed', async () => {
        sent.results.push(new Error('throttled'), { SecretString: KEY })
        const key = realErasureLogKey(env({ ERASURE_LOG_KEY_SECRET_ARN: ARN }))
        await expect(key()).rejects.toThrow('throttled')
        await expect(key()).resolves.toBe(KEY)
        expect(sent.commands).toHaveLength(2)
    })

    it('rejects when neither is set, naming the row', async () => {
        await expect(realErasureLogKey(env({}))()).rejects.toThrow(/neither ERASURE_LOG_KEY nor .*erasure-log-key/)
    })

    it('rejects in a CodeBuild job build, which holds none, saying the log is the server’s (safeinsights/sssb#405)', async () => {
        await expect(realErasureLogKey(env({ JOB_COMPLETION_TOKEN: 't.j.m' }))()).rejects.toThrow(
            /a CodeBuild job build holds no erasure log key: the log is the server’s tick’s and routes’ alone/,
        )
        // A build that is handed a key anyway reads it as the server would.
        await expect(realErasureLogKey(env({ JOB_COMPLETION_TOKEN: 't.j.m', ERASURE_LOG_KEY: KEY }))()).resolves.toBe(
            KEY,
        )
    })

    it('refuses a short key from the secret, and a short direct one', async () => {
        sent.results.push({ SecretString: 'short' })
        await expect(realErasureLogKey(env({ ERASURE_LOG_KEY_SECRET_ARN: ARN }))()).rejects.toThrow(/at least 32/)
        await expect(realErasureLogKey(env({ ERASURE_LOG_KEY: 'short' }))()).rejects.toThrow(/at least 32/)
    })

    it('holds the same rule as the server library (the two are written apart so the real ports reach no server-lib)', () => {
        for (const length of [0, 31, 32, 64]) {
            const key = 'k'.repeat(length)
            const sentinel = (check: () => unknown) => {
                try {
                    return check()
                } catch (error) {
                    return (error as Error).message
                }
            }
            expect(erasureLogKeyProblem(env({ ERASURE_LOG_KEY: key || undefined }))).toBe(
                length === 0 || length >= 32 ? null : sentinel(() => checkErasureLogKey(key)),
            )
        }
    })
})

describe('erasureLogKeyConfigured and erasureLogKeyProblem', () => {
    it('is configured by either variable', () => {
        expect(erasureLogKeyConfigured(env({}))).toBe(false)
        expect(erasureLogKeyConfigured(env({ ERASURE_LOG_KEY: KEY }))).toBe(true)
        expect(erasureLogKeyConfigured(env({ ERASURE_LOG_KEY_SECRET_ARN: ARN }))).toBe(true)
    })

    it('has a problem only with a direct key that is too short', () => {
        expect(erasureLogKeyProblem(env({}))).toBeNull()
        expect(erasureLogKeyProblem(env({ ERASURE_LOG_KEY_SECRET_ARN: ARN }))).toBeNull()
        expect(erasureLogKeyProblem(env({ ERASURE_LOG_KEY: KEY }))).toBeNull()
        expect(erasureLogKeyProblem(env({ ERASURE_LOG_KEY: 'short' }))).toMatch(/at least 32 characters/)
    })
})
