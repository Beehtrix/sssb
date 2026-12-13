import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { createFakeStorage, fakeStorage, verifyUploadFields } from '../adapters/fake/storage'
import { PreconditionFailedError } from '../ports/errors'
import type { StoragePort, UploadConstraints, UploadTarget } from '../ports/storage'
import { makeTestTmpDir } from '../testing/tmp-dir'
import {
    confirmMachineUpload,
    deleteMachineUpload,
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

    test('signs the size the caller gave beside the ceiling, which a PUT target holds the body to', async () => {
        const asked: UploadConstraints[] = []
        const recording: StoragePort = {
            ...fakeStorage,
            createUploadTarget: async (key, constraints) => {
                asked.push(constraints)
                return fakeStorage.createUploadTarget(key, constraints)
            },
        }
        await mintMachineUpload(recording, owner, SPEC, { sizeBytes: 12 })
        expect(asked).toEqual([{ contentType: TYPE, maxBytes: 1000, sizeBytes: 12 }])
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
        for (const maxBytes of [0, -1, 1.5, 1024 ** 3 + 1]) {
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

describe("an upload that is a row's own", () => {
    test('has one id however often it is minted, and the first confirmed stands until it is deleted', async () => {
        const row = uuid(77)
        const mint = async () => {
            const given = await mintMachineUpload(fakeStorage, owner, SPEC, { sizeBytes: 5, uploadId: row })
            if (!given.ok) throw new Error(given.reason)
            expect(given.uploadId).toBe(row)
            return keyOf(given.target)
        }
        const staged = await mint()
        expect(await mint()).toBe(staged)
        await fakeStorage.put(staged, bytes('one'), TYPE)
        const first = await confirm(row)
        await fakeStorage.put(await mint(), bytes('two'), TYPE)
        expect(await confirm(row)).toEqual(first)
        expect(await fakeStorage.list(`${machineUploadsPrefix(SPEC, owner)}${row}/`)).toHaveLength(1)
        await deleteMachineUpload(fakeStorage, owner, SPEC, row)
        await fakeStorage.put(await mint(), bytes('two'), TYPE)
        const second = await confirm(row)
        if (!second.ok) throw new Error(second.reason)
        expect(await read(second.key)).toBe('two')
    })

    test('an id that is no uuid is the route’s own mistake', async () => {
        for (const uploadId of ['', 'job-7', '../x']) {
            await expect(mintMachineUpload(fakeStorage, owner, SPEC, { sizeBytes: 1, uploadId })).rejects.toThrow(
                'uuid',
            )
        }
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

    test('refuses one over the ceiling, or of another type, that a store let through, until it is sent right', async () => {
        for (const [body, type, reason] of [
            ['x'.repeat(1001), TYPE, 'too-large'],
            ['<script>', 'text/html', 'wrong-type'],
        ] as const) {
            const { uploadId, key: staged } = await minted()
            await fakeStorage.put(staged, bytes(body), type)
            expect(await confirm(uploadId)).toEqual({ ok: false, reason })
            expect(await fakeStorage.list(`${machineUploadsPrefix(SPEC, owner)}${uploadId}/`)).toEqual([])
            // Sent right, the same upload is taken, even when that was while the refusal was being made.
            const refusing = confirm(uploadId, {
                ...fakeStorage,
                head: async (key) => {
                    const info = await fakeStorage.head(key)
                    if (key === staged) await fakeStorage.put(staged, bytes('right'), TYPE)
                    return info
                },
            })
            expect(await refusing).toEqual({ ok: false, reason })
            expect(await confirm(uploadId)).toMatchObject({ ok: true, size: 5 })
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

    test('another confirm that takes the upload first, at either step, is not an error: both name an object', async () => {
        for (const step of ['head', 'copy'] as const) {
            const { uploadId, key: staged } = await minted()
            await fakeStorage.put(staged, bytes('taken'), TYPE)
            let first: Awaited<ReturnType<typeof confirm>> | undefined
            const second = await confirm(
                uploadId,
                before(step, async () => {
                    first = await confirm(uploadId)
                }),
            )
            expect(second.ok, step).toBe(true)
            expect(second, step).toEqual(first)
        }
        // Truly at once, each may copy before the other is done: two objects then, and both stay.
        const { uploadId, key: staged } = await minted()
        await fakeStorage.put(staged, bytes('at once'), TYPE)
        for (const done of await Promise.all([confirm(uploadId), confirm(uploadId)])) {
            if (!done.ok) throw new Error(done.reason)
            expect(await read(done.key)).toBe('at once')
        }
    })

    /** A store whose etag is one value whatever the bytes, as MD5 is for two files made to share it. */
    const colliding = (act?: StoragePort): StoragePort => {
        const store = act ?? fakeStorage
        return {
            ...store,
            head: async (key) => {
                const info = await store.head(key)
                return info && { ...info, etag: '"same"' }
            },
            copy: (from, to) => store.copy(from, to),
        }
    }

    test('other bytes with the same etag never replace an object a confirm returned', async () => {
        const { uploadId, key: staged } = await minted()
        await fakeStorage.put(staged, bytes('harmless'), TYPE)
        let first: Awaited<ReturnType<typeof confirm>> | undefined
        // The second confirm has checked the first file. Before it copies, the first confirm returns and the caller
        // sends the other file that shares its etag.
        const second = await confirm(
            uploadId,
            colliding(
                before('copy', async () => {
                    first = await confirm(uploadId, colliding())
                    await fakeStorage.put(staged, bytes('harmful!'), TYPE)
                }),
            ),
        )
        if (!first?.ok || !second.ok) throw new Error('both confirm')
        expect(await read(first.key)).toBe('harmless')
        expect(second.key).not.toBe(first.key)
    })

    test('what is returned is what arrived: a swap the store did not refuse is checked again after the copy', async () => {
        for (const [body, type, reason] of [
            ['x'.repeat(5000), TYPE, 'too-large'],
            ['checked', 'text/html', 'wrong-type'],
        ] as const) {
            const { uploadId, key: staged } = await minted()
            await fakeStorage.put(staged, bytes('checked'), TYPE)
            const done = await confirm(
                uploadId,
                colliding(before('copy', (key) => fakeStorage.put(key, bytes(body), type))),
            )
            expect(done).toEqual({ ok: false, reason })
            expect(await fakeStorage.list(`${machineUploadsPrefix(SPEC, owner)}${uploadId}/`)).toEqual([])
        }
    })

    test('a good swap the store did not refuse is returned as what it is, not as what was checked', async () => {
        const { uploadId, key: staged } = await minted()
        await fakeStorage.put(staged, bytes('checked'), TYPE)
        const done = await confirm(
            uploadId,
            colliding(before('copy', (key) => fakeStorage.put(key, bytes('a longer one'), TYPE))),
        )
        expect(done).toMatchObject({ ok: true, size: 12 })
    })

    test('hands the store the version it checked, so a store that can refuses another', async () => {
        const { uploadId, key: staged } = await minted()
        await fakeStorage.put(staged, bytes('checked'), TYPE)
        const conditions: unknown[] = []
        const { etag } = (await fakeStorage.head(staged))!
        await confirm(uploadId, {
            ...fakeStorage,
            copy: async (from, to, options) => {
                conditions.push(options)
                return fakeStorage.copy(from, to, options)
            },
        })
        expect(conditions).toEqual([{ ifMatch: etag }])
    })

    test('a copy the store cannot read back yet is kept, and found at the next look', async () => {
        const { uploadId, key: staged } = await minted()
        await fakeStorage.put(staged, bytes('lagging'), TYPE)
        let hidden = false
        const copied: string[] = []
        const done = await confirm(uploadId, {
            ...fakeStorage,
            copy: async (from, to, options) => {
                copied.push(to)
                return fakeStorage.copy(from, to, options)
            },
            head: async (key) => {
                if (!hidden && key.startsWith(machineUploadsPrefix(SPEC, owner))) {
                    hidden = true
                    return null
                }
                return fakeStorage.head(key)
            },
        })
        if (!done.ok) throw new Error(done.reason)
        expect(await read(done.key)).toBe('lagging')
        // The very object the first copy made: another confirm may have found it, and returned it, by now.
        expect(copied).toEqual([done.key])
        expect(await fakeStorage.list(`${machineUploadsPrefix(SPEC, owner)}${uploadId}/`)).toEqual([done.key])
    })

    test('an upload taken by another confirm after a first retry is still found', async () => {
        const { uploadId, key: staged } = await minted()
        await fakeStorage.put(staged, bytes('first'), TYPE)
        let copies = 0
        let heads = 0
        const done = await confirm(uploadId, {
            ...fakeStorage,
            // The first copy finds the object changed. The second look at it comes after another confirm took it.
            copy: async () => {
                copies += 1
                throw new PreconditionFailedError('changed')
            },
            head: async (key) => {
                if (key === staged && ++heads === 2) await confirm(uploadId)
                return fakeStorage.head(key)
            },
        })
        expect(copies).toBe(1)
        expect(done).toMatchObject({ ok: true, size: 5 })
    })

    test('gives up on an upload that changes every time, after a few tries', async () => {
        const { uploadId, key: staged } = await minted()
        await fakeStorage.put(staged, bytes('never still'), TYPE)
        let copies = 0
        const restless: StoragePort = {
            ...fakeStorage,
            copy: async () => {
                copies += 1
                throw new PreconditionFailedError('changed')
            },
        }
        await expect(confirm(uploadId, restless)).rejects.toThrow('kept changing')
        expect(copies).toBe(5)
    })

    test('a listed object that is gone by the time it is read does not stand', async () => {
        const { uploadId, key: staged } = await minted()
        await fakeStorage.put(staged, bytes('real'), TYPE)
        const gone = `${machineUploadsPrefix(SPEC, owner)}${uploadId}/gone`
        const done = await confirm(uploadId, { ...fakeStorage, list: async () => [gone] })
        if (!done.ok) throw new Error(done.reason)
        expect(await read(done.key)).toBe('real')
    })

    test('a ceiling lowered since refuses a confirmed upload over it, and deletes nothing the app may be using', async () => {
        const { uploadId, key: staged } = await minted()
        await fakeStorage.put(staged, bytes('within it then'), TYPE)
        const done = await confirm(uploadId)
        if (!done.ok) throw new Error(done.reason)
        const lowered = await confirm(uploadId, fakeStorage, owner, { ...SPEC, maxBytes: 5 })
        expect(lowered).toEqual({ ok: false, reason: 'too-large' })
        expect(await read(done.key)).toBe('within it then')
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

describe('deleteMachineUpload', () => {
    test("deletes what is staged and what is confirmed of one upload, and nothing of another's", async () => {
        const { uploadId, key: staged } = await minted()
        const other = await minted()
        for (const key of [staged, other.key]) await fakeStorage.put(key, bytes('here'), TYPE)
        const done = await confirm(uploadId)
        const kept = await confirm(other.uploadId)
        if (!done.ok || !kept.ok) throw new Error('both confirm')
        await fakeStorage.put(staged, bytes('sent again'), TYPE)

        for (const who of [
            { ...owner, orgId: uuid(3) },
            { ...owner, tenantId: uuid(4) },
        ]) {
            await deleteMachineUpload(fakeStorage, who, SPEC, uploadId)
        }
        for (const bad of ['', '../x', `${uploadId}/..`]) await deleteMachineUpload(fakeStorage, owner, SPEC, bad)
        expect(await read(done.key)).toBe('here')

        await deleteMachineUpload(fakeStorage, owner, SPEC, uploadId)
        expect(await fakeStorage.head(done.key)).toBeNull()
        expect(await fakeStorage.head(staged)).toBeNull()
        expect(await confirm(uploadId)).toEqual({ ok: false, reason: 'not-uploaded' })
        expect(await read(kept.key)).toBe('here')
        // Again, and of nothing at all.
        await deleteMachineUpload(fakeStorage, owner, SPEC, uploadId)
    })

    test('a confirm that runs while it deletes leaves nothing behind', async () => {
        const { uploadId, key: staged } = await minted()
        await fakeStorage.put(staged, bytes('erase me'), TYPE)
        let confirmed = false
        await deleteMachineUpload(
            {
                ...fakeStorage,
                // The confirm gets in between any two of its steps.
                list: async (prefix) => {
                    const found = await fakeStorage.list(prefix)
                    if (!confirmed) {
                        confirmed = true
                        await confirm(uploadId)
                    }
                    return found
                },
            },
            owner,
            SPEC,
            uploadId,
        )
        expect(await fakeStorage.list(`${machineUploadsPrefix(SPEC, owner)}${uploadId}/`)).toEqual([])
    })
})
