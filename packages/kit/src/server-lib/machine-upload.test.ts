import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { createFakeStorage, fakeStorage, verifyUploadFields } from '../adapters/fake/storage'
import type { StoragePort, UploadTarget } from '../ports/storage'
import { makeTestTmpDir } from '../testing/tmp-dir'
import {
    confirmMachineUpload,
    MACHINE_UPLOAD_STAGED_PREFIX,
    machineUploadsPrefix,
    type MachineUploadSpec,
    mintMachineUpload,
} from './machine-upload'

// The fake store, under a directory of this test's own: the same port the real one implements.
const tmp = makeTestTmpDir('app-machine-upload-')
beforeAll(() => {
    process.env['APP_DATA_DIR'] = tmp
})
afterAll(() => {
    delete process.env['APP_DATA_DIR']
})

const TYPE = 'application/gzip'
const SPEC: MachineUploadSpec = { name: 'results', contentType: TYPE, maxBytes: 1000 }
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const owner = { tenantId: uuid(1), orgId: uuid(2) }
const bytes = (text: string) => new TextEncoder().encode(text)

/** The key a target lets its holder write, read from what the fake signed: nothing but the store knows it. */
function keyOf(target: UploadTarget): string {
    const fields =
        target.method === 'PUT'
            ? Object.fromEntries(new URL(target.url, 'http://localhost').searchParams)
            : target.fields
    const verified = verifyUploadFields(fields)
    if (!verified) throw new Error('the target is not signed')
    return verified.key
}

async function minted(sizeBytes = 5, who = owner, spec = SPEC) {
    const mint = await mintMachineUpload(fakeStorage, who, spec, { sizeBytes })
    if (!mint.ok) throw new Error(mint.reason)
    return { uploadId: mint.uploadId, key: keyOf(mint.target) }
}
const confirm = (uploadId: unknown, storage: StoragePort = fakeStorage, who = owner, spec = SPEC) =>
    confirmMachineUpload(storage, who, spec, uploadId)
const read = async (key: string) => new TextDecoder().decode((await fakeStorage.get(key))!.body)

describe('mintMachineUpload', () => {
    test("stages the upload under the owner's own tenant and org, with the route's type and ceiling", async () => {
        for (const uploadTarget of ['post', 'put'] as const) {
            const storage = createFakeStorage({ uploadTarget })
            const mint = await mintMachineUpload(storage, owner, SPEC, { sizeBytes: 12 })
            if (!mint.ok) throw new Error(mint.reason)
            expect(keyOf(mint.target)).toBe(
                `${MACHINE_UPLOAD_STAGED_PREFIX}results/${owner.tenantId}/${owner.orgId}/${mint.uploadId}`,
            )
            const signed = JSON.stringify(mint.target)
            expect(signed).toContain('1000')
            expect(decodeURIComponent(signed)).toContain(TYPE)
        }
    })

    test('refuses a size that is none, or over the ceiling, and takes the ceiling itself', async () => {
        for (const sizeBytes of [undefined, null, '5', 1.5, -1, Number.NaN, Number.POSITIVE_INFINITY, {}]) {
            expect(await mintMachineUpload(fakeStorage, owner, SPEC, { sizeBytes })).toEqual({
                ok: false,
                reason: 'invalid-size',
            })
        }
        expect(await mintMachineUpload(fakeStorage, owner, SPEC, { sizeBytes: 1001 })).toEqual({
            ok: false,
            reason: 'too-large',
        })
        expect((await mintMachineUpload(fakeStorage, owner, SPEC, { sizeBytes: 1000 })).ok).toBe(true)
    })

    test('throws for a spec or an owner that could bend a key: those are the route’s own mistakes', async () => {
        for (const name of ['', '../x', 'a/b', 'Results', 'a'.repeat(64)]) {
            await expect(mintMachineUpload(fakeStorage, owner, { ...SPEC, name }, { sizeBytes: 1 })).rejects.toThrow()
        }
        for (const maxBytes of [0, -1, 1.5, 5 * 1024 ** 3 + 1]) {
            await expect(
                mintMachineUpload(fakeStorage, owner, { ...SPEC, maxBytes }, { sizeBytes: 1 }),
            ).rejects.toThrow()
        }
        for (const who of [
            { ...owner, orgId: '../other' },
            { ...owner, tenantId: 'harbor' },
        ]) {
            await expect(minted(1, who)).rejects.toThrow('the owner is a tenant id and an org id')
        }
        await expect(minted(1, owner, { ...SPEC, contentType: 'text/plain\r\nx' })).rejects.toThrow('content type')
    })
})

describe('confirmMachineUpload', () => {
    test('returns a copy under the confirmed prefix, and clears the staged one', async () => {
        const { uploadId, key: staged } = await minted()
        await fakeStorage.put(staged, bytes('hello'), TYPE)
        const done = await confirm(uploadId)
        if (!done.ok) throw new Error(done.reason)
        expect(done).toMatchObject({ uploadId, size: 5, contentType: TYPE })
        expect(done.key.startsWith(`${machineUploadsPrefix(SPEC, owner)}${uploadId}/`)).toBe(true)
        expect(done.key.startsWith(MACHINE_UPLOAD_STAGED_PREFIX)).toBe(false)
        expect(await read(done.key)).toBe('hello')
        expect(await fakeStorage.head(staged)).toBeNull()
    })

    test('asked again it returns the same object, even when something else was sent since', async () => {
        const { uploadId, key: staged } = await minted()
        await fakeStorage.put(staged, bytes('first'), TYPE)
        const first = await confirm(uploadId)
        expect(await confirm(uploadId)).toEqual(first)
        // The target is still valid: its holder sends other bytes, good and bad.
        await fakeStorage.put(staged, bytes('second, longer'), TYPE)
        expect(await confirm(uploadId)).toEqual(first)
        await fakeStorage.put(staged, bytes('x'.repeat(2000)), 'text/html')
        expect(await confirm(uploadId)).toEqual(first)
        if (!first.ok) throw new Error(first.reason)
        expect(await read(first.key)).toBe('first')
    })

    test("names nothing of another org's, another tenant's or another kind's, and leaves theirs alone", async () => {
        const { uploadId, key: staged } = await minted()
        await fakeStorage.put(staged, bytes('theirs'), TYPE)
        const refused = { ok: false, reason: 'not-uploaded' }
        expect(await confirm(uploadId, fakeStorage, { ...owner, orgId: uuid(3) })).toEqual(refused)
        expect(await confirm(uploadId, fakeStorage, { ...owner, tenantId: uuid(4) })).toEqual(refused)
        expect(await confirm(uploadId, fakeStorage, owner, { ...SPEC, name: 'reports' })).toEqual(refused)
        expect(await fakeStorage.head(staged)).not.toBeNull()
        const done = await confirm(uploadId)
        expect(done.ok).toBe(true)
        expect(await confirm(uploadId, fakeStorage, { ...owner, orgId: uuid(3) })).toEqual(refused)
    })

    test('anything but an id is nothing uploaded, and reaches no key', async () => {
        const touched: string[] = []
        const watching = new Proxy(fakeStorage, {
            get: (target, name) => {
                touched.push(String(name))
                return Reflect.get(target, name)
            },
        })
        for (const uploadId of [undefined, null, 7, '', '../x', `${uuid(9)}/..`, `${uuid(9)}/`, uuid(9).slice(1), {}]) {
            expect(await confirm(uploadId, watching)).toEqual({ ok: false, reason: 'not-uploaded' })
        }
        expect(touched).toEqual([])
        expect(await confirm(uuid(9))).toEqual({ ok: false, reason: 'not-uploaded' })
    })

    test('deletes and refuses one over the ceiling, or of another type, that a store let through', async () => {
        for (const [body, type, reason] of [
            ['x'.repeat(1001), TYPE, 'too-large'],
            ['<script>', 'text/html', 'wrong-type'],
        ] as const) {
            const { uploadId, key: staged } = await minted()
            await fakeStorage.put(staged, bytes(body), type)
            expect(await confirm(uploadId)).toEqual({ ok: false, reason })
            expect(await fakeStorage.head(staged)).toBeNull()
            expect(await fakeStorage.list(`${machineUploadsPrefix(SPEC, owner)}${uploadId}/`)).toEqual([])
            // Sent right, the same upload is taken.
            await fakeStorage.put(staged, bytes('right'), TYPE)
            expect((await confirm(uploadId)).ok).toBe(true)
        }
    })

    /** The store, with `act` run just before the named call reaches it, once. */
    function before(name: 'copy' | 'head' | 'list', act: (key: string) => Promise<void>): StoragePort {
        let done = false
        return {
            ...fakeStorage,
            [name]: async (...args: unknown[]) => {
                if (!done && (name !== 'head' || String(args[0]).startsWith(MACHINE_UPLOAD_STAGED_PREFIX))) {
                    done = true
                    await act(String(args[0]))
                }
                return (fakeStorage[name] as (...args: unknown[]) => Promise<unknown>)(...args)
            },
        }
    }

    test('an object swapped between the check and the copy is checked again, never copied unchecked', async () => {
        const good = await minted()
        await fakeStorage.put(good.key, bytes('checked'), TYPE)
        const swapped = await confirm(
            good.uploadId,
            before('copy', (key) => fakeStorage.put(key, bytes('swapped'), TYPE)),
        )
        if (!swapped.ok) throw new Error(swapped.reason)
        expect(await read(swapped.key)).toBe('swapped')

        const bad = await minted()
        await fakeStorage.put(bad.key, bytes('checked'), TYPE)
        const refused = await confirm(
            bad.uploadId,
            before('copy', (key) => fakeStorage.put(key, bytes('x'.repeat(5000)), TYPE)),
        )
        expect(refused).toEqual({ ok: false, reason: 'too-large' })
        expect(await fakeStorage.list(`${machineUploadsPrefix(SPEC, owner)}${bad.uploadId}/`)).toEqual([])
    })

    test('two confirms around a second upload: neither key ever changes what is behind it', async () => {
        const { uploadId, key: staged } = await minted()
        await fakeStorage.put(staged, bytes('upload A'), TYPE)
        let first: Awaited<ReturnType<typeof confirm>> | undefined
        // The second confirm has found nothing confirmed yet. Before it looks at the staged object, the first confirms
        // the first upload, and the caller sends another.
        const second = await confirm(
            uploadId,
            before('head', async () => {
                first = await confirm(uploadId)
                await fakeStorage.put(staged, bytes('upload B'), TYPE)
            }),
        )
        if (!first?.ok || !second.ok) throw new Error('both confirm')
        expect(second.key).not.toBe(first.key)
        expect(await read(first.key)).toBe('upload A')
        expect(await read(second.key)).toBe('upload B')
        // And from then on every confirm gives one answer, one of the two.
        const later = await confirm(uploadId)
        expect([first, second]).toContainEqual(later)
        expect(await confirm(uploadId)).toEqual(later)
    })

    test('two confirms at once of one upload give one object', async () => {
        const { uploadId, key: staged } = await minted()
        await fakeStorage.put(staged, bytes('once'), TYPE)
        const [a, b] = await Promise.all([confirm(uploadId), confirm(uploadId)])
        expect(a).toEqual(b)
        expect(a.ok).toBe(true)
        // Taken by the other between the look for a confirmed one and the look at the staged one.
        const taken = await minted()
        await fakeStorage.put(taken.key, bytes('taken'), TYPE)
        let first: Awaited<ReturnType<typeof confirm>> | undefined
        const second = await confirm(
            taken.uploadId,
            before('head', async () => {
                first = await confirm(taken.uploadId)
            }),
        )
        expect(second.ok).toBe(true)
        expect(second).toEqual(first)
    })

    test("a store's own failure is thrown, and what was sent is still there to confirm", async () => {
        const { uploadId, key: staged } = await minted()
        await fakeStorage.put(staged, bytes('kept'), TYPE)
        const failing: StoragePort = {
            ...fakeStorage,
            copy: async () => {
                throw new Error('503')
            },
        }
        await expect(confirm(uploadId, failing)).rejects.toThrow('503')
        expect((await confirm(uploadId)).ok).toBe(true)
    })
})
