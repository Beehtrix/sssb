import { beforeEach, describe, expect, test, vi } from 'vitest'
import { switchTeamPOST as POST } from './session-handlers'

import { AuthRequiredError } from '../ports/errors'

const h = vi.hoisted(() => ({ setActiveOrg: vi.fn(), requireUser: vi.fn() }))
vi.mock('../adapters/index', () => ({ auth: { setActiveOrg: h.setActiveOrg, requireUser: h.requireUser } }))

function post(body: string): Promise<Response> {
    return POST(
        new Request('http://localhost/api/auth/org', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body,
        }),
    )
}

beforeEach(() => {
    h.setActiveOrg.mockReset()
    h.requireUser.mockReset()
    h.requireUser.mockResolvedValue({ id: 'fixture-user' })
})

describe('POST /api/auth/org', () => {
    test('switches to the named org', async () => {
        expect((await post(JSON.stringify({ orgSlug: 'lakeside' }))).status).toBe(200)
        expect(h.setActiveOrg).toHaveBeenCalledWith('lakeside')
    })

    test.each([['{'], ['null'], ['[]'], [JSON.stringify({ orgSlug: 5 })], [JSON.stringify({})]])(
        '400, never a 500, for the body %s',
        async (body) => {
            const response = await post(body)
            expect(response.status).toBe(400)
            expect(await response.json()).toEqual({ error: 'invalid-payload' })
            expect(h.setActiveOrg).not.toHaveBeenCalled()
        },
    )
})

describe('POST /api/auth/org, signed out', () => {
    test.each([['{'], [JSON.stringify({ orgSlug: 5 })]])('401 before the body %s is read', async (body) => {
        h.requireUser.mockRejectedValue(new AuthRequiredError())
        expect((await post(body)).status).toBe(401)
        expect(h.setActiveOrg).not.toHaveBeenCalled()
    })
})

describe('the session handlers under another verb', () => {
    test.each([
        ['switchTeamPOST', 'PUT'],
        ['signOutPOST', 'DELETE'],
    ] as const)('%s answers 405 to %s, naming POST, and changes nothing', async (name, method) => {
        const handlers = await import('./session-handlers')
        const response = await handlers[name](
            new Request('http://localhost/api/auth/org', {
                method,
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ orgSlug: 'lakeside' }),
            }),
        )
        expect(response.status).toBe(405)
        expect(response.headers.get('allow')).toBe('POST')
        expect(h.setActiveOrg).not.toHaveBeenCalled()
        expect(h.requireUser).not.toHaveBeenCalled()
    })
})
