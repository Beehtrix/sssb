// @vitest-environment node
// happy-dom (the default here) drops the forbidden `sec-*` request headers the cross-site guard reads.
import { describe, expect, it, vi } from 'vitest'
import {
    AuthRequiredError,
    DatabaseUnavailableError,
    DemoWorldFullError,
    ForbiddenError,
    LlmUnavailableError,
    NotFoundError,
    PreconditionFailedError,
    SecondFactorRequiredError,
    SecondFactorStepUpError,
} from '../ports/errors'
import { mapPortError, readJsonObject, refuseOtherMethod, requireUuidParam, withPortErrors } from './route-respond'

const JSON_HEADERS = { 'content-type': 'application/json' }
const post = (body: string, headers: Record<string, string> = JSON_HEADERS) =>
    new Request('http://localhost/x', { method: 'POST', headers, body })

async function answer(response: Response | undefined): Promise<{ status: number; body: unknown }> {
    if (!response) throw new Error('no answer')
    return { status: response.status, body: await response.json() }
}

describe('withPortErrors: the guard first, then the port errors as HTTP', () => {
    it('refuses a cross-site mutation and a non-JSON one before the handler runs', async () => {
        const fn = vi.fn(async () => Response.json({}))
        const crossSite = post('{}', { ...JSON_HEADERS, 'sec-fetch-site': 'cross-site' })
        expect((await withPortErrors(crossSite, fn)).status).toBe(403)
        expect((await withPortErrors(post('{}', { 'content-type': 'text/plain' }), fn)).status).toBe(415)
        expect(fn).not.toHaveBeenCalled()
    })

    it("runs the handler and answers what it throws, rethrowing what is not a port error's", async () => {
        const ok = await withPortErrors(post('{}'), async () => Response.json({ ok: true }))
        expect(await answer(ok)).toEqual({ status: 200, body: { ok: true } })
        const refused = await withPortErrors(post('{}'), async () => {
            throw new NotFoundError()
        })
        expect(await answer(refused)).toEqual({ status: 404, body: { error: 'not found' } })
        await expect(
            withPortErrors(post('{}'), async () => {
                throw new TypeError('a bug')
            }),
        ).rejects.toThrow('a bug')
    })
})

describe('mapPortError', () => {
    it('answers each port error as the app guide specifies, a subclass before the class it extends', async () => {
        expect(await answer(mapPortError(new SecondFactorRequiredError()))).toEqual({
            status: 401,
            body: { error: 'second-factor-required' },
        })
        expect(await answer(mapPortError(new AuthRequiredError()))).toEqual({
            status: 401,
            body: { error: 'unauthorized' },
        })
        expect(await answer(mapPortError(new SecondFactorStepUpError(10, true)))).toEqual({
            status: 403,
            body: { error: 'second-factor-step-up', maxAgeMinutes: 10, enrol: true },
        })
        // A session older than the authenticator app (safeinsights/sssb#806): the flag only when it is set.
        expect(await answer(mapPortError(new SecondFactorStepUpError(10, false, true)))).toEqual({
            status: 403,
            body: { error: 'second-factor-step-up', maxAgeMinutes: 10, enrol: false, signInAgain: true },
        })
        expect(await answer(mapPortError(new ForbiddenError()))).toEqual({ status: 403, body: { error: 'forbidden' } })
        expect(await answer(mapPortError(new NotFoundError()))).toEqual({ status: 404, body: { error: 'not found' } })
        expect(await answer(mapPortError(new PreconditionFailedError()))).toEqual({
            status: 409,
            body: { error: 'conflict' },
        })
        // A hosted demo's world at its size bound (safeinsights/sssb#829).
        expect(await answer(mapPortError(new DemoWorldFullError()))).toEqual({
            status: 507,
            body: { error: 'demo-world-full' },
        })
        expect(mapPortError(new Error('anything else'))).toBeUndefined()
        expect(mapPortError('not even an error')).toBeUndefined()
    })

    it('answers a database or model that may serve soon with a 503 and its Retry-After', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const db = mapPortError(new DatabaseUnavailableError('resuming', 'waking'))
        expect(db?.status).toBe(503)
        expect(db?.headers.get('retry-after')).toBe('5')
        const llm = mapPortError(new LlmUnavailableError('rate-limited', 'slow down', { retryAfterSeconds: 30 }))
        expect(llm?.status).toBe(503)
        expect(llm?.headers.get('retry-after')).toBe('30')
        expect(warn).toHaveBeenCalledTimes(2)
        warn.mockRestore()
    })
})

describe('readJsonObject', () => {
    it('reads a JSON object, and answers anything else 400 invalid-payload, never a 500', async () => {
        expect(await readJsonObject(post('{"confirm":"x"}'))).toEqual({ confirm: 'x' })
        for (const body of ['not json', 'null', '[1]', '"text"', '3']) {
            const response = await withPortErrors(post(body), async () => {
                await readJsonObject(post(body))
                return Response.json({})
            })
            expect(await answer(response), body).toEqual({ status: 400, body: { error: 'invalid-payload' } })
        }
    })
})

describe('requireUuidParam', () => {
    it('passes an id of the uuid shape and refuses anything else as a missing row', () => {
        const id = '11111111-1111-4111-8111-111111111111'
        expect(requireUuidParam(id)).toBe(id)
        // A catch-all segment (`[...id]`) hands an array, which a regex would read as its string.
        for (const bad of ['nope', '', undefined, [id], 7]) {
            expect(() => requireUuidParam(bad), String(bad)).toThrow(NotFoundError)
        }
    })
})

describe('refuseOtherMethod', () => {
    const request = (method: string) => new Request('http://localhost/x', { method })

    it('lets the verb a handler was written for through, and HEAD for a GET handler', () => {
        expect(refuseOtherMethod(request('POST'), 'POST')).toBeNull()
        expect(refuseOtherMethod(request('GET'), 'GET')).toBeNull()
        expect(refuseOtherMethod(request('HEAD'), 'GET')).toBeNull()
    })

    it('answers any other method 405, naming what the handler takes', async () => {
        for (const [method, verb, allow] of [
            ['GET', 'POST', 'POST'],
            ['HEAD', 'POST', 'POST'],
            ['DELETE', 'POST', 'POST'],
            ['POST', 'GET', 'GET, HEAD'],
            ['PUT', 'GET', 'GET, HEAD'],
        ] as const) {
            const refused = refuseOtherMethod(request(method), verb)
            expect(refused?.status, `${method} to a ${verb} handler`).toBe(405)
            expect(refused?.headers.get('allow')).toBe(allow)
        }
    })
})
