import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { makeTestTmpDir } from '@sssb/tools/testing/tmp-dir'
import { fakeStorage } from '@sssb/kit/adapters/fake/storage'
import { GET } from './route'

// The same arrangement as ../storage-upload/route.test.ts: a throwaway data dir for the secret and the bytes, and
// `@sssb/kit/adapters/index` mocked to the REAL fake store with a toggleable `isSimulated`, so links verify against
// the secret that minted them.
const tmp = makeTestTmpDir('app-download-')
const adaptersState = vi.hoisted(() => ({ fake: true }))
vi.mock('@sssb/kit/adapters/index', async () => {
    const actual = await import('@sssb/kit/adapters/fake/storage')
    return {
        get isSimulated() {
            return adaptersState.fake
        },
        storage: actual.fakeStorage,
    }
})

beforeAll(() => {
    process.env.APP_DATA_DIR = tmp
})
afterAll(() => {
    delete process.env.APP_DATA_DIR
    vi.useRealTimers()
})
beforeEach(() => {
    adaptersState.fake = true
    vi.useRealTimers()
})

const KEY = 'attachments/tenant-northwind/uuid-abc/hello.txt'

/** Calls the route as Next does: the key's segments arrive decoded. */
async function download(url: string): Promise<Response> {
    const { pathname } = new URL(url, 'http://localhost')
    const key = pathname.replace('/api/storage/', '').split('/').map(decodeURIComponent)
    return GET(new Request(new URL(url, 'http://localhost')), { params: Promise.resolve({ key }) })
}

describe('GET /api/storage/[...key] (fake presigned-GET twin)', () => {
    test('200 serves the object to a link the fake minted, as an attachment', async () => {
        await fakeStorage.put(KEY, 'hello world', 'text/plain')
        const response = await download(await fakeStorage.getSignedDownloadUrl(KEY))
        expect(response.status).toBe(200)
        expect(await response.text()).toBe('hello world')
        expect(response.headers.get('content-disposition')).toBe('attachment')
        expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    })

    test('403 on a bare path with no signature, though the object exists', async () => {
        await fakeStorage.put(KEY, 'hello world', 'text/plain')
        const response = await download(`/api/storage/${KEY}`)
        expect(response.status).toBe(403)
        expect(await response.text()).not.toContain('hello world')
    })

    test('403 on a tampered signature, and on a link minted for another key', async () => {
        await fakeStorage.put(KEY, 'hello world', 'text/plain')
        const url = await fakeStorage.getSignedDownloadUrl(KEY)
        // Change the LAST character to another hex digit, so the edit is never a no-op.
        const last = url.slice(-1) === '0' ? '1' : '0'
        expect((await download(`${url.slice(0, -1)}${last}`)).status).toBe(403)
        const other = await fakeStorage.getSignedDownloadUrl('attachments/tenant-other/uuid-abc/secret.txt')
        const swapped = `/api/storage/${KEY}${other.slice(other.indexOf('?'))}`
        expect((await download(swapped)).status).toBe(403)
    })

    test('403 once the link has expired', async () => {
        await fakeStorage.put(KEY, 'hello world', 'text/plain')
        const url = await fakeStorage.getSignedDownloadUrl(KEY, 300)
        vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 301_000 })
        expect((await download(url)).status).toBe(403)
    })

    test('404 outside simulated mode, before anything else', async () => {
        adaptersState.fake = false
        const response = await download(await fakeStorage.getSignedDownloadUrl(KEY))
        expect(response.status).toBe(404)
    })

    test('404 for a signed link to an object that is not there', async () => {
        const response = await download(await fakeStorage.getSignedDownloadUrl('attachments/none/gone.txt'))
        expect(response.status).toBe(404)
    })
})
