import { beforeEach, describe, expect, test, vi } from 'vitest'
import { devSignInPOST as POST } from './simulated-session-handlers'

const h = vi.hoisted(() => ({ devSignIn: vi.fn() }))
vi.mock('../adapters/index', () => ({ isSimulated: true }))
vi.mock('../adapters/fake/auth', () => ({ devSignIn: h.devSignIn }))

function send(body: unknown, contentType = 'application/json'): Promise<Response> {
    return POST(
        new Request('http://localhost/api/auth/dev-signin', {
            method: 'POST',
            headers: { 'content-type': contentType },
            body: typeof body === 'string' ? body : JSON.stringify(body),
        }),
    )
}

beforeEach(() => {
    h.devSignIn.mockReset()
    h.devSignIn.mockResolvedValue({ status: 'complete' })
})

describe('POST /api/auth/dev-signin (simulated mode)', () => {
    test('signs in on a JSON request', async () => {
        const response = await send({ personId: 'fixture-person' })
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ ok: true })
        expect(h.devSignIn).toHaveBeenCalledWith('fixture-person')
    })

    test.each(['text/plain', 'application/x-www-form-urlencoded'])(
        'answers 415 to %s, which another origin can send without a preflight, and signs no one in',
        async (contentType) => {
            const response = await send({ personId: 'fixture-person' }, contentType)
            expect(response.status).toBe(415)
            expect(h.devSignIn).not.toHaveBeenCalled()
        },
    )
})

describe('POST /api/auth/dev-signin, a person with a second factor', () => {
    test('answers 401 with the factors when a code is needed, so a picker without the step shows a refusal', async () => {
        h.devSignIn.mockResolvedValue({ status: 'needs-second-factor', factors: ['authenticator', 'backup'] })
        const response = await send({ personId: 'fixture-person' })
        expect(response.status).toBe(401)
        expect(await response.json()).toEqual({ status: 'needs-second-factor', factors: ['authenticator', 'backup'] })
    })

    test('passes the code and its kind through', async () => {
        await send({ personId: 'fixture-person', code: 'abcde-fghjk', kind: 'backup' })
        expect(h.devSignIn).toHaveBeenCalledWith('fixture-person', { code: 'abcde-fghjk', kind: 'backup' })
        await send({ personId: 'fixture-person', code: '123456' })
        expect(h.devSignIn).toHaveBeenLastCalledWith('fixture-person', { code: '123456' })
    })

    test('answers a refused code with 401, and too many wrong codes with 429', async () => {
        h.devSignIn.mockResolvedValue({ status: 'refused', reason: 'invalid-code' })
        const refused = await send({ personId: 'fixture-person', code: '000000' })
        expect(refused.status).toBe(401)
        expect(await refused.json()).toEqual({ status: 'refused', reason: 'invalid-code' })
        h.devSignIn.mockResolvedValue({ status: 'refused', reason: 'too-many-attempts' })
        expect((await send({ personId: 'fixture-person', code: '000000' })).status).toBe(429)
    })
})

describe('POST /api/auth/dev-signin, a JSON request with a bad body', () => {
    test.each([
        ['{'],
        ['null'],
        [JSON.stringify({ personId: 5 })],
        [JSON.stringify({ personId: 'fixture-person', code: 123456 })],
        [JSON.stringify({ personId: 'fixture-person', code: '' })],
        [JSON.stringify({ personId: 'fixture-person', code: 'x'.repeat(65) })],
        [JSON.stringify({ personId: 'fixture-person', code: '123456', kind: 'phone' })],
        [JSON.stringify({ personId: 'fixture-person', kind: 'backup' })],
    ])('400, never a 500, for %s', async (body) => {
        const response = await send(body)
        expect(response.status).toBe(400)
        expect(h.devSignIn).not.toHaveBeenCalled()
    })
})
