// @ts-check
import { Buffer } from 'node:buffer'
import { TextEncoder } from 'node:util'
import { describe, expect, it } from 'vitest'
import {
    CRON_PATH,
    cronEvent,
    handler,
    MAX_RETRY_AFTER_SECONDS,
    retryAfterMs,
    TICK_ENV,
    tick,
} from './assets/scheduled-tick/index.mjs'

const NOW = new Date('2026-11-19T03:30:00.000Z')
const HOST = 'abc123.lambda-url.us-east-1.on.aws'

/**
 * A tick against stand-ins for Secrets Manager and the server, recording what the server was sent and the waits between
 * attempts. `answers` are the server's answers in turn, the last repeating.
 * @param {{ secret?: string, answer?: object, answers?: object[], functionError?: string }} options
 */
function run({
    secret = 's3cret',
    answer = { statusCode: 200, body: '{"ok":true,"spawned":1}' },
    answers = [answer],
    functionError,
} = {}) {
    /** @type {unknown[]} */
    const sent = []
    /** @type {number[]} */
    const waits = []
    /** @type {string[]} */
    const logged = []
    const result = tick({
        readSecret: async () => secret,
        invoke: async (payload) => {
            sent.push(JSON.parse(payload))
            const next = answers[Math.min(sent.length, answers.length) - 1]
            return {
                ...(functionError && { FunctionError: functionError }),
                Payload: new TextEncoder().encode(JSON.stringify(next)),
            }
        },
        host: HOST,
        requestId: 'req-1',
        now: NOW,
        sleep: async (ms) => {
            waits.push(ms)
        },
        log: (line) => logged.push(line),
    })
    return { result, sent, waits, logged }
}

describe('the scheduled tick', () => {
    it('POSTs the cron route, as a Function URL would, with the secret in its own header', () => {
        const event = cronEvent({ secret: 's3cret', host: HOST, requestId: 'req-1', now: NOW })
        expect(event).toMatchObject({
            version: '2.0',
            rawPath: '/api/webhooks/cron',
            rawQueryString: '',
            headers: { 'x-sssb-webhook-secret': 's3cret', host: HOST },
            requestContext: {
                domainName: HOST,
                http: { method: 'POST', path: CRON_PATH },
                requestId: 'req-1',
                timeEpoch: NOW.getTime(),
            },
            body: '{}',
            isBase64Encoded: false,
        })
    })

    it("sends that event to the server and returns the route's body", async () => {
        const { result, sent } = run()
        await expect(result).resolves.toBe('{"ok":true,"spawned":1}')
        expect(sent).toEqual([cronEvent({ secret: 's3cret', host: HOST, requestId: 'req-1', now: NOW })])
    })

    it('decodes a base64 body', async () => {
        const body = Buffer.from('{"ok":true}').toString('base64')
        await expect(run({ answer: { statusCode: 200, body, isBase64Encoded: true } }).result).resolves.toBe(
            '{"ok":true}',
        )
    })

    it('fails, never quietly, when the route refuses it, the server fails, or there is no secret to send', async () => {
        await expect(run({ answer: { statusCode: 401, body: '{"error":"unauthorized"}' } }).result).rejects.toThrow(
            /the cron route answered 401/,
        )
        await expect(run({ functionError: 'Unhandled', answer: { errorMessage: 'boom' } }).result).rejects.toThrow(
            /the server failed the tick \(Unhandled\): .*boom/,
        )
        const missing = run({ secret: '' })
        await expect(missing.result).rejects.toThrow(/the webhook secret has no string value/)
        expect(missing.sent).toEqual([])
    })

    it('tries a tick the route answers 503 once more, after its Retry-After, and fails if that is a 503 too (#361)', async () => {
        const busy = {
            statusCode: 503,
            headers: { 'retry-after': '5' },
            body: '{"ok":false,"error":"tick-incomplete"}',
        }
        const done = { statusCode: 200, body: '{"ok":true,"spawned":1}' }

        const retried = run({ answers: [busy, done] })
        await expect(retried.result).resolves.toBe('{"ok":true,"spawned":1}')
        expect(retried.sent).toHaveLength(2)
        expect(retried.waits).toEqual([5_000])
        expect(retried.logged).toEqual([
            'scheduled tick: the cron route answered 503, trying again in 5 s: {"ok":false,"error":"tick-incomplete"}',
        ])

        const twice = run({ answers: [busy, busy] })
        await expect(twice.result).rejects.toThrow(/the cron route answered 503: .*tick-incomplete/)
        expect(twice.sent).toHaveLength(2)

        // A 500 (a route that calls runScheduledTick itself, whose failure Next answers so) is tried again the same way.
        const crashed = run({ answers: [{ statusCode: 500, body: '' }, done] })
        await expect(crashed.result).resolves.toBe('{"ok":true,"spawned":1}')
        expect(crashed.waits).toEqual([5_000])

        // Any other refusal is not tried again.
        const refused = run({ answers: [{ statusCode: 401, body: '{"error":"unauthorized"}' }, done] })
        await expect(refused.result).rejects.toThrow(/the cron route answered 401/)
        expect(refused.sent).toHaveLength(1)
    })

    it('reads Retry-After as whole seconds, from 1 to the most it waits, and 5 when it says nothing usable', () => {
        expect(retryAfterMs({ 'Retry-After': '3' })).toBe(3_000)
        expect(retryAfterMs({ 'retry-after': '0' })).toBe(1_000)
        expect(retryAfterMs({ 'retry-after': '3600' })).toBe(MAX_RETRY_AFTER_SECONDS * 1000)
        expect(retryAfterMs({ 'retry-after': 'Wed, 21 Oct 2026 07:28:00 GMT' })).toBe(5_000)
        expect(retryAfterMs(undefined)).toBe(5_000)
    })

    it('as the Lambda entry, reads the secret and invokes the server named in its environment', async () => {
        /** @type {{ client: string, command: string, input: any }[]} */
        const sent = []
        /** @param {string} client @param {string} command @param {(input: any) => object} answer */
        const sdkModule = (client, command, answer) => ({
            [client]: class {
                /** @param {{ name: string, input: any }} cmd */
                async send(cmd) {
                    sent.push({ client, command: cmd.name, input: cmd.input })
                    return answer(cmd.input)
                }
            },
            [command]: class {
                /** @param {any} input */
                constructor(input) {
                    this.name = command
                    this.input = input
                }
            },
        })
        /** @type {Record<string, object>} */
        const modules = {
            '@aws-sdk/client-secrets-manager': sdkModule('SecretsManagerClient', 'GetSecretValueCommand', () => ({
                SecretString: 's3cret',
            })),
            '@aws-sdk/client-lambda': sdkModule('LambdaClient', 'InvokeCommand', () => ({
                Payload: new TextEncoder().encode(JSON.stringify({ statusCode: 200, body: '{"ok":true}' })),
            })),
        }
        /** @type {string[]} */
        const logged = []
        await handler(
            {},
            { awsRequestId: 'req-9' },
            {
                log: (line) => logged.push(line),
                sdk: async (name) => modules[name],
                env: {
                    [TICK_ENV.webhookSecretArn]: 'arn:secret',
                    [TICK_ENV.serverFunctionName]: 'app-Server',
                    [TICK_ENV.serverHost]: HOST,
                },
            },
        )
        expect(sent.map(({ command }) => command)).toEqual(['GetSecretValueCommand', 'InvokeCommand'])
        expect(sent[0]?.input).toEqual({ SecretId: 'arn:secret' })
        expect(sent[1]?.input.FunctionName).toBe('app-Server')
        const event = JSON.parse(sent[1]?.input.Payload)
        expect(event.headers).toMatchObject({ 'x-sssb-webhook-secret': 's3cret', host: HOST })
        expect(event.requestContext.requestId).toBe('req-9')
        expect(logged).toEqual(['scheduled tick: {"ok":true}'])
    })
})
