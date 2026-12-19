// @vitest-environment node
import { afterEach, describe, expect, test, vi } from 'vitest'
import { simulatedSecondFactorClient } from './second-factor-client'

// The simulated client against a stubbed `fetch`: what it sends, and how it reads each answer into the port's outcomes.
interface Sent {
    url: string
    method: string
    contentType: string | null
    body: unknown
}

function stubFetch(answer: (sent: Sent) => Response | Promise<Response>): Sent[] {
    const sent: Sent[] = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
        const headers = new Headers(init.headers)
        const request: Sent = {
            url,
            method: init.method ?? 'GET',
            contentType: headers.get('content-type'),
            body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
        }
        sent.push(request)
        return answer(request)
    })
    return sent
}

afterEach(() => {
    vi.unstubAllGlobals()
})

const json = (body: unknown, status = 200) => Response.json(body, { status })

describe('simulatedSecondFactorClient', () => {
    test('reads the state fail-closed, and throws when the server cannot say', async () => {
        stubFetch(() => json({ factors: ['authenticator', 'bogus'], backupCodes: true }))
        const client = simulatedSecondFactorClient()
        expect(await client.read()).toEqual({ factors: ['authenticator'], backupCodes: true })

        stubFetch(() => json({ factors: [], backupCodes: true }))
        expect(await client.read()).toEqual({ factors: [], backupCodes: false })

        stubFetch(() => json({ error: 'unauthorized' }, 401))
        await expect(client.read()).rejects.toThrow(/401/)
    })

    test('sends every change as JSON to the base path, naming no one', async () => {
        const sent = stubFetch(() => json({ status: 'done', value: { secret: 'S', uri: 'otpauth://x' } }))
        const client = simulatedSecondFactorClient('/base')
        expect(await client.startAuthenticator()).toEqual({
            status: 'done',
            value: { secret: 'S', uri: 'otpauth://x' },
        })
        expect(sent).toEqual([{ url: '/base/start', method: 'POST', contentType: 'application/json', body: {} }])
    })

    test('confirms a setup with the code, and passes the backup codes on', async () => {
        const sent = stubFetch(() => json({ status: 'done', value: { backupCodes: ['a', 'b'] } }))
        const outcome = await simulatedSecondFactorClient().confirmAuthenticator('123456')
        expect(outcome).toEqual({ status: 'done', value: { backupCodes: ['a', 'b'] } })
        expect(sent[0]).toMatchObject({ url: '/api/simulator/second-factor/confirm', body: { code: '123456' } })
    })

    test('maps refusals, and anything it cannot read, to the port outcomes', async () => {
        const client = simulatedSecondFactorClient()
        stubFetch(() => json({ status: 'refused', reason: 'invalid-code' }, 422))
        expect(await client.confirmAuthenticator('1')).toEqual({ status: 'refused', reason: 'invalid-code' })
        stubFetch(() => json({ status: 'refused', reason: 'too-many-attempts' }, 429))
        expect(await client.confirmAuthenticator('1')).toEqual({ status: 'refused', reason: 'too-many-attempts' })

        const failed = { status: 'refused', reason: 'failed' }
        stubFetch(() => json({ status: 'done', value: { backupCodes: [7] } }))
        expect(await client.confirmAuthenticator('1')).toEqual(failed)
        stubFetch(() => json({ status: 'done', value: { backupCodes: ['a'] } }, 409))
        expect(await client.confirmAuthenticator('1')).toEqual(failed)
        stubFetch(() => json({ status: 'refused', reason: 'something-else' }))
        expect(await client.confirmAuthenticator('1')).toEqual(failed)
        stubFetch(() => json({ status: 'done', value: { backupCodes: [] } }, 503))
        expect(await client.confirmAuthenticator('1')).toEqual(failed)
        stubFetch(() => new Response('not json'))
        expect(await client.confirmAuthenticator('1')).toEqual(failed)
        stubFetch(() => Promise.reject(new TypeError('offline')))
        expect(await client.startAuthenticator()).toEqual(failed)
    })

    test('a set-up past the reverification window asks for the password, then posts it to the same route', async () => {
        const client = simulatedSecondFactorClient()
        const sent = stubFetch((request) =>
            request.body && (request.body as { proof?: unknown }).proof
                ? json({ status: 'done', value: { secret: 'S', uri: 'otpauth://x' } })
                : json({ status: 'confirm', needs: ['password'] }),
        )
        const first = await client.startAuthenticator()
        expect(first).toMatchObject({ status: 'confirm', needs: ['password'] })
        if (first.status !== 'confirm') throw new Error('expected a confirm')
        expect(await first.confirm({ password: 'fixture-lead-password' })).toEqual({
            status: 'done',
            value: { secret: 'S', uri: 'otpauth://x' },
        })
        expect(sent.map((request) => [request.url, request.body])).toEqual([
            ['/api/simulator/second-factor/start', {}],
            ['/api/simulator/second-factor/start', { proof: { password: 'fixture-lead-password' } }],
        ])
    })

    test('removal asks for a code first, then posts the proof to the same route', async () => {
        const sent = stubFetch((request) =>
            request.body && (request.body as { proof?: unknown }).proof
                ? json({ status: 'done' })
                : json({ status: 'confirm', needs: ['code'] }),
        )
        const first = await simulatedSecondFactorClient().removeAuthenticator()
        expect(first.status).toBe('confirm')
        if (first.status !== 'confirm') return
        expect(first.needs).toEqual(['code'])
        expect(await first.confirm({ code: 'abcde-fghjk', kind: 'backup', password: 'never-sent' })).toEqual({
            status: 'done',
            value: undefined,
        })
        expect(sent.map((request) => [request.url, request.contentType, request.body])).toEqual([
            ['/api/simulator/second-factor/remove', 'application/json', {}],
            [
                '/api/simulator/second-factor/remove',
                'application/json',
                { proof: { code: 'abcde-fghjk', kind: 'backup' } },
            ],
        ])
        first.cancel()
    })

    test('renewal: a wrong code is refused, and the new codes come back on a right one', async () => {
        stubFetch((request) => {
            const proof = (request.body as { proof?: { code: string } }).proof
            if (!proof) return json({ status: 'confirm', needs: ['code'] })
            return proof.code === '111111'
                ? json({ status: 'done', value: { backupCodes: ['n1'] } })
                : json({ status: 'refused', reason: 'invalid-code' }, 422)
        })
        const first = await simulatedSecondFactorClient().regenerateBackupCodes()
        if (first.status !== 'confirm') throw new Error('expected a confirm')
        expect(await first.confirm({ code: '000000' })).toEqual({ status: 'refused', reason: 'invalid-code' })
        expect(await first.confirm({ code: '111111' })).toEqual({ status: 'done', value: { backupCodes: ['n1'] } })
    })

    test('a step-up posts to verify: a code first, then done once one is taken, never done before', async () => {
        const sent = stubFetch((request) => {
            const proof = (request.body as { proof?: { code: string } }).proof
            if (!proof) return json({ status: 'confirm', needs: ['code'] })
            return proof.code === '111111'
                ? json({ status: 'done', value: null })
                : json({ status: 'refused', reason: 'invalid-code' }, 422)
        })
        const first = await simulatedSecondFactorClient().verify()
        if (first.status !== 'confirm') throw new Error('expected a confirm')
        expect(await first.confirm({ code: '000000' })).toEqual({ status: 'refused', reason: 'invalid-code' })
        expect(await first.confirm({ code: '111111' })).toEqual({ status: 'done', value: null })
        expect(sent.map((request) => request.url)).toEqual([
            '/api/simulator/second-factor/verify',
            '/api/simulator/second-factor/verify',
            '/api/simulator/second-factor/verify',
        ])
        // A route that answered done before any proof is not believed.
        stubFetch(() => json({ status: 'done', value: null }))
        expect(await simulatedSecondFactorClient().verify()).toEqual({ status: 'refused', reason: 'failed' })
    })

    test('one confirm continuation can be called again after a refusal, and posts each time until it is done', async () => {
        let tries = 0
        const sent = stubFetch((request) => {
            if (!(request.body as { proof?: unknown }).proof) return json({ status: 'confirm', needs: ['code'] })
            tries += 1
            if (tries < 3) return json({ status: 'refused', reason: 'invalid-code' }, 422)
            if (tries === 3) return json({ status: 'refused', reason: 'too-many-attempts' }, 429)
            return json({ status: 'done' })
        })
        const first = await simulatedSecondFactorClient().removeAuthenticator()
        if (first.status !== 'confirm') throw new Error('expected a confirm')
        expect(await first.confirm({ code: '000000' })).toEqual({ status: 'refused', reason: 'invalid-code' })
        expect(await first.confirm({ code: '000001' })).toEqual({ status: 'refused', reason: 'invalid-code' })
        expect(await first.confirm({ code: '000002' })).toEqual({ status: 'refused', reason: 'too-many-attempts' })
        expect(await first.confirm({ code: '123456' })).toEqual({ status: 'done', value: undefined })
        expect(sent.filter((request) => (request.body as { proof?: unknown }).proof)).toHaveLength(4)
    })

    test('never reports a sensitive change done before a proof was asked for', async () => {
        stubFetch(() => json({ status: 'done', value: { backupCodes: ['x'] } }))
        const client = simulatedSecondFactorClient()
        expect(await client.regenerateBackupCodes()).toEqual({ status: 'refused', reason: 'failed' })
        expect(await client.removeAuthenticator()).toEqual({ status: 'refused', reason: 'failed' })
    })

    test('a change that cannot start is refused at once', async () => {
        stubFetch(() => json({ status: 'refused', reason: 'too-many-attempts' }, 429))
        expect(await simulatedSecondFactorClient().removeAuthenticator()).toEqual({
            status: 'refused',
            reason: 'too-many-attempts',
        })
    })
})
