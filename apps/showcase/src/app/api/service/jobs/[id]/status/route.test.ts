import { beforeEach, describe, expect, test, vi } from 'vitest'
import { InvalidTransitionError } from '@sssb/kit/core/state-machine'
import { AuthRequiredError, ForbiddenError } from '@sssb/kit/ports/errors'
import type { ServiceIdentity } from '@sssb/kit/service-auth/verify'
import { POST } from './route'

const h = vi.hoisted(() => ({
    verify: vi.fn(),
    jobForOrg: vi.fn(),
    record: vi.fn(),
    authorize: vi.fn(),
    realAuthorize: { fn: undefined as undefined | ((...args: unknown[]) => void) },
}))
vi.mock('@sssb/kit/adapters/index', () => ({ db: {} }))
vi.mock('@sssb/kit/service-auth/verify', () => ({ verifyServiceCaller: h.verify }))
vi.mock('@sssb/kit/db/jobs', () => ({ jobForOrg: h.jobForOrg, recordJobStatus: h.record }))
// A spy over the REAL authorize: every case below runs the framework's machine rules for real, and
// one case swaps in a denial to prove the route stops before it writes.
vi.mock('@sssb/kit/authz/authorize', async (importOriginal) => {
    const real = await importOriginal<typeof import('@sssb/kit/authz/authorize')>()
    h.realAuthorize.fn = real.authorize as (...args: unknown[]) => void
    return { ...real, authorize: h.authorize }
})

const T1 = '10000000-0000-4000-8000-000000000001'
const O1 = '20000000-0000-4000-8000-000000000001'
const identity: ServiceIdentity = {
    kind: 'org-service',
    keyId: 'key-frontline',
    tenantId: T1,
    tenantSlug: 'northwind',
    orgId: O1,
    orgSlug: 'frontline',
}

function post(body: unknown, id = 'd0000000-0000-4000-8000-000000000001'): Promise<Response> {
    const request = new Request(`http://localhost/api/service/jobs/${id}/status`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
    })
    return POST(request, { params: Promise.resolve({ id }) })
}

beforeEach(() => {
    h.verify.mockReset()
    h.jobForOrg.mockReset()
    h.record.mockReset()
    h.authorize.mockReset()
    h.authorize.mockImplementation((...args: unknown[]) => {
        // Never a silent no-op: if the mock factory had not captured the real authorize, every 200 case
        // below would pass without authorizing anything.
        if (!h.realAuthorize.fn) throw new Error('the real authorize was not captured')
        h.realAuthorize.fn(...args)
    })
    h.verify.mockResolvedValue(identity)
})

describe('POST /api/service/jobs/[id]/status', () => {
    test('401 when the token does not verify', async () => {
        h.verify.mockRejectedValue(new AuthRequiredError())

        const response = await post({ status: 'completed' })

        expect(response.status).toBe(401)
        expect(h.jobForOrg).not.toHaveBeenCalled()
    })

    test('400 on a missing / non-status / queued status', async () => {
        expect((await post({})).status).toBe(400)
        expect((await post({ status: 'not-a-status' })).status).toBe(400)
        expect((await post({ status: 'queued' })).status).toBe(400)
        expect(h.jobForOrg).not.toHaveBeenCalled()
    })

    test('400 when an optional field is the wrong type', async () => {
        const response = await post({ status: 'completed', resultKey: 42 })
        expect(response.status).toBe(400)
    })

    test("400 when resultKey escapes the caller's ORG namespace", async () => {
        // a planted foreign key would later be signed verbatim by GET /api/jobs — cross-tenant,
        // same-tenant-foreign-org, and off-namespace keys must all die here
        expect((await post({ status: 'completed', resultKey: `exports/other-tenant/${O1}/j.csv` })).status).toBe(400)
        expect((await post({ status: 'completed', resultKey: `exports/${T1}/other-org/j.csv` })).status).toBe(400)
        expect((await post({ status: 'completed', resultKey: `exports/${T1}/j.csv` })).status).toBe(400)
        expect((await post({ status: 'completed', resultKey: 'secrets/anything' })).status).toBe(400)
        // An upload of another org's, one still staged, and one of another kind.
        for (const resultKey of [
            `machine-uploads/job-artifacts/${T1}/other-org/u/d`,
            `machine-uploads-staged/job-artifacts/${T1}/${O1}/u`,
            `machine-uploads/reports/${T1}/${O1}/u/d`,
        ]) {
            expect((await post({ status: 'completed', resultKey })).status, resultKey).toBe(400)
        }
        expect(h.record).not.toHaveBeenCalled()

        h.jobForOrg.mockResolvedValue({ id: 'd0000000-0000-4000-8000-000000000001', status: 'running' })
        const ok = await post({ status: 'completed', resultKey: `exports/${T1}/${O1}/job-1.csv` })
        expect(ok.status).toBe(200)
        const uploaded = await post({
            status: 'completed',
            resultKey: `machine-uploads/job-artifacts/${T1}/${O1}/u/k`,
        })
        expect(uploaded.status).toBe(200)
    })

    test("404 when the job is absent or another org's", async () => {
        h.jobForOrg.mockResolvedValue(null)

        const response = await post({ status: 'completed' })

        expect(response.status).toBe(404)
        expect(await response.json()).toEqual({ error: 'not found' })
        expect(h.record).not.toHaveBeenCalled()
    })

    test('409 with from/to on an illegal transition', async () => {
        h.jobForOrg.mockResolvedValue({ id: 'd0000000-0000-4000-8000-000000000001', status: 'completed' })
        h.record.mockRejectedValue(new InvalidTransitionError('completed', 'failed'))

        const response = await post({ status: 'failed' })

        expect(response.status).toBe(409)
        expect(await response.json()).toEqual({ error: 'invalid-transition', from: 'completed', to: 'failed' })
    })

    test('authorizes the caller as a MACHINE (update Job in its own org); the 403 case pins that it precedes the write', async () => {
        h.jobForOrg.mockResolvedValue({ id: 'd0000000-0000-4000-8000-000000000001', status: 'running' })
        h.record.mockResolvedValue(undefined)

        expect((await post({ status: 'completed' })).status).toBe(200)
        expect(h.authorize).toHaveBeenCalledWith(
            {
                kind: 'machine',
                credential: { kind: 'service-key', id: 'key-frontline' },
                principalId: 'service-key:frontline',
                activeOrgId: O1,
            },
            'update',
            { type: 'Job', orgId: O1 },
        )
    })

    test('403 and nothing recorded when the machine is denied', async () => {
        h.jobForOrg.mockResolvedValue({ id: 'd0000000-0000-4000-8000-000000000001', status: 'running' })
        h.authorize.mockImplementation(() => {
            throw new ForbiddenError('cannot update Job')
        })

        const response = await post({ status: 'completed' })

        expect(response.status).toBe(403)
        expect(h.record).not.toHaveBeenCalled()
    })

    test('a denied machine gets the same 403 whether or not the job exists (safeinsights/sssb#137)', async () => {
        h.authorize.mockImplementation(() => {
            throw new ForbiddenError('cannot update Job')
        })
        h.jobForOrg.mockResolvedValue({ id: 'd0000000-0000-4000-8000-000000000001', status: 'running' })
        const existing = await post({ status: 'completed' })
        h.jobForOrg.mockResolvedValue(null)
        const missing = await post({ status: 'completed' })

        expect(existing.status).toBe(403)
        expect([existing.status, await existing.json()]).toEqual([missing.status, await missing.json()])
        expect(h.jobForOrg).not.toHaveBeenCalled()
    })

    test('200 records the transition with its optional fields', async () => {
        h.jobForOrg.mockResolvedValue({ id: 'd0000000-0000-4000-8000-000000000001', status: 'running' })
        h.record.mockResolvedValue(undefined)

        const response = await post({ status: 'completed', resultKey: `exports/${T1}/${O1}/x.csv`, message: 'done' })

        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ ok: true })
        expect(h.record).toHaveBeenCalledWith({}, T1, 'd0000000-0000-4000-8000-000000000001', 'completed', {
            resultKey: `exports/${T1}/${O1}/x.csv`,
            error: undefined,
            message: 'done',
        })
    })
})

describe('a path id that cannot be a job, or a malformed body', () => {
    test('a non-uuid id is a 404, a body that does not parse a 400', async () => {
        expect((await post({ status: 'running' }, 'nope')).status).toBe(404)
        const id = 'd0000000-0000-4000-8000-000000000001'
        const response = await POST(
            new Request(`http://localhost/api/service/jobs/${id}/status`, { method: 'POST', body: '{' }),
            {
                params: Promise.resolve({ id }),
            },
        )
        expect(response.status).toBe(400)
        expect(h.jobForOrg).not.toHaveBeenCalled()
    })
})
