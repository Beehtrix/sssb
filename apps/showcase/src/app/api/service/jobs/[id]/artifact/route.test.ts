// @vitest-environment node
// happy-dom (the default here) drops the content-length a PUT target signs.
import { createHash, randomBytes } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { createFakeStorage, fakeStorage } from '@sssb/kit/adapters/fake/storage'
import { AuthRequiredError, ForbiddenError } from '@sssb/kit/ports/errors'
import type { StoragePort, UploadTarget } from '@sssb/kit/ports/storage'
import type { ServiceIdentity } from '@sssb/kit/service-auth/verify'
import { deleteMachineUpload, machineUploadsPrefix } from '@sssb/kit/server-lib/machine-upload'
import { makeTestTmpDir } from '@sssb/tools/testing/tmp-dir'
import { JOB_ARTIFACT } from '@/domain/job-artifacts'
import * as storageUpload from '../../../../storage-upload/route'
import { POST as confirmRoute } from './confirm/route'
import { POST as mintRoute } from './route'

// The worker's whole path through the real handlers: mint, send to the fake store's own endpoint, confirm. Only the
// caller's token and the job lookup are faked; the store and the abilities are the real ones.
const h = vi.hoisted(() => ({
    verify: vi.fn(),
    jobForOrg: vi.fn(),
    denied: false,
    authorized: [] as unknown[],
    storage: undefined as StoragePort | undefined,
}))
vi.mock('@sssb/kit/adapters/index', () => ({
    db: {},
    isSimulated: true,
    get storage() {
        return h.storage
    },
}))
vi.mock('@sssb/kit/service-auth/verify', () => ({ verifyServiceCaller: h.verify }))
vi.mock('@sssb/kit/db/jobs', () => ({ jobForOrg: h.jobForOrg }))
// The real authorize, watched: every case below runs the framework's machine rules, and one case denies.
vi.mock('@sssb/kit/authz/authorize', async (importOriginal) => {
    const real = await importOriginal<typeof import('@sssb/kit/authz/authorize')>()
    return {
        ...real,
        authorize: (...args: [never, never, never]) => {
            h.authorized.push(args.slice(1))
            if (h.denied) throw new ForbiddenError()
            real.authorize(...args)
        },
    }
})

const tmp = makeTestTmpDir('app-job-artifact-')
beforeAll(() => {
    process.env.APP_DATA_DIR = tmp
})
afterAll(() => {
    delete process.env.APP_DATA_DIR
})

const JOB = 'd0000000-0000-4000-8000-000000000001'
const identity: ServiceIdentity = {
    kind: 'org-service',
    keyId: 'key-frontline',
    tenantId: '10000000-0000-4000-8000-000000000001',
    tenantSlug: 'northwind',
    orgId: '20000000-0000-4000-8000-000000000001',
    orgSlug: 'frontline',
}
const otherOrg = { ...identity, orgId: '20000000-0000-4000-8000-000000000002', orgSlug: 'platform' }

const call = async (route: typeof mintRoute, body: unknown, id = JOB) => {
    const response = await route(
        new Request(`http://localhost/api/service/jobs/${id}/artifact`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ id }) },
    )
    return { status: response.status, body: (await response.json()) as Record<string, unknown> }
}

/** Sends `bytes` as the target says, as a worker's client would: the one part it writes itself. */
async function send(target: UploadTarget, bytes: Uint8Array<ArrayBuffer>): Promise<Response> {
    const url = new URL(target.url, 'http://localhost').toString()
    if (target.method === 'PUT') {
        const headers = { ...target.headers, 'content-length': String(bytes.byteLength) }
        return storageUpload.PUT(new Request(url, { method: 'PUT', headers, body: bytes }))
    }
    const form = new FormData()
    for (const [name, value] of Object.entries(target.fields)) form.append(name, value)
    form.append('file', new File([bytes], 'artifact', { type: JOB_ARTIFACT.contentType }))
    return storageUpload.POST(new Request(url, { method: 'POST', body: form }))
}
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

beforeEach(async () => {
    h.storage = fakeStorage
    await deleteMachineUpload(fakeStorage, identity, JOB_ARTIFACT, JOB)
    h.denied = false
    h.authorized = []
    h.verify.mockReset().mockResolvedValue(identity)
    h.jobForOrg.mockReset().mockResolvedValue({ id: JOB, status: 'running' })
})

describe("a worker's result too large to post", () => {
    test.each(['post', 'put'] as const)(
        'ten million bytes reach the store by its %s form, and confirm names the object they became',
        async (uploadTarget) => {
            h.storage = createFakeStorage({ uploadTarget })
            const bytes = new Uint8Array(randomBytes(10_000_000))
            const minted = await call(mintRoute, { sizeBytes: bytes.byteLength })
            expect(minted.status).toBe(201)
            const { upload } = minted.body as { upload: UploadTarget }
            expect(upload.method).toBe(uploadTarget.toUpperCase())
            expect((await send(upload, bytes)).ok).toBe(true)

            const confirmed = await call(confirmRoute, {})
            expect(confirmed).toMatchObject({ status: 200, body: { size: 10_000_000 } })
            const resultKey = String(confirmed.body['resultKey'])
            expect(resultKey.startsWith(`machine-uploads/job-artifacts/${identity.tenantId}/${identity.orgId}/`)).toBe(
                true,
            )
            const stored = await fakeStorage.get(resultKey)
            expect(sha(stored!.body)).toBe(sha(bytes))
            // Asked again, the same answer.
            expect(await call(confirmRoute, {})).toEqual(confirmed)
        },
        30_000,
    )

    test("the store refuses a body over what was declared, and another org's caller cannot confirm this one's", async () => {
        h.storage = createFakeStorage({ uploadTarget: 'put' })
        const minted = await call(mintRoute, { sizeBytes: 10 })
        const { upload } = minted.body as { upload: UploadTarget }
        expect((await send(upload, new Uint8Array(11))).status).toBe(403)
        expect(await call(confirmRoute, {})).toEqual({ status: 400, body: { error: 'not-uploaded' } })
        expect((await send(upload, new Uint8Array(10))).ok).toBe(true)
        h.verify.mockResolvedValue(otherOrg)
        expect(await call(confirmRoute, {})).toEqual({ status: 400, body: { error: 'not-uploaded' } })
        h.verify.mockResolvedValue(identity)
        expect((await call(confirmRoute, {})).status).toBe(200)
    })

    test('a job has one result: a worker that goes on uploading stores nothing more', async () => {
        const first = (await call(mintRoute, { sizeBytes: 3 })).body as { upload: UploadTarget }
        await send(first.upload, new Uint8Array(3))
        const confirmed = await call(confirmRoute, {})
        for (let i = 4; i < 7; i++) {
            const again = (await call(mintRoute, { sizeBytes: i })).body as { upload: UploadTarget }
            await send(again.upload, new Uint8Array(i))
            expect(await call(confirmRoute, {})).toEqual(confirmed)
        }
        expect(await fakeStorage.list(machineUploadsPrefix(JOB_ARTIFACT, identity))).toHaveLength(1)
    })

    test('a size that is none, or over the ceiling, is refused before anything is minted', async () => {
        expect(await call(mintRoute, {})).toEqual({ status: 400, body: { error: 'invalid-size' } })
        expect(await call(mintRoute, { sizeBytes: JOB_ARTIFACT.maxBytes + 1 })).toEqual({
            status: 400,
            body: { error: 'too-large' },
        })
    })

    test.each([
        ['mint', mintRoute],
        ['confirm', confirmRoute],
    ])('%s authorizes the machine before it looks the job up, and refuses one that has ended', async (_, route) => {
        h.denied = true
        expect((await call(route, { sizeBytes: 1 })).status).toBe(403)
        expect(h.authorized).toEqual([['update', { type: 'Job', orgId: identity.orgId }]])
        expect(h.jobForOrg).not.toHaveBeenCalled()
        h.denied = false
        for (const status of ['completed', 'failed']) {
            h.jobForOrg.mockResolvedValue({ id: JOB, status })
            expect(await call(route, { sizeBytes: 1 })).toEqual({
                status: 409,
                body: { error: 'job-ended' },
            })
        }
    })

    test.each([
        ['mint', mintRoute],
        ['confirm', confirmRoute],
    ])("%s answers 401 without a token, and 404 for a job that is not the caller's", async (_, route) => {
        h.jobForOrg.mockResolvedValue(null)
        expect((await call(route, { sizeBytes: 1 })).status).toBe(404)
        expect(h.jobForOrg).toHaveBeenCalledWith({}, identity.tenantId, identity.orgId, JOB)
        expect((await call(route, {}, 'not-a-uuid')).status).toBe(404)
        h.verify.mockRejectedValue(new AuthRequiredError())
        expect((await call(route, { sizeBytes: 1 })).status).toBe(401)
    })
})
