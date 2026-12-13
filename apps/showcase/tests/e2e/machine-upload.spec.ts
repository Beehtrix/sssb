import { randomBytes } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { signInAs } from './support/people'

/**
 * A worker's result too large for a request body (safeinsights/sssb#612), through the running app: it asks for an upload
 * target, sends ten million bytes to the store and confirms, and what is stored under the key it is given is those bytes.
 */
test('a service caller uploads ten million bytes to the store and is given their key', async ({ page }) => {
    await signInAs(page, 'person-admin')
    const { request } = page
    expect((await request.post('/api/auth/org', { data: { orgSlug: 'frontline' } })).ok()).toBeTruthy()
    const submitted = await request.post('/api/jobs', { data: { kind: 'export-tickets' } })
    const { id } = (await submitted.json()) as { id: string }

    const minted = await request.post('/api/simulator/service-token', { data: { orgSlug: 'frontline' } })
    const { token } = (await minted.json()) as { token: string }
    const headers = { 'x-sssb-service-token': token }
    const artifact = randomBytes(10_000_000)

    const asked = await request.post(`/api/service/jobs/${id}/artifact`, {
        headers,
        data: { sizeBytes: artifact.byteLength },
    })
    expect(asked.status()).toBe(201)
    const { uploadId, upload } = (await asked.json()) as {
        uploadId: string
        upload: { url: string; fields: Record<string, string> }
    }
    // The bytes go to the store, with no token: the target is the authority.
    const sent = await request.post(upload.url, {
        multipart: { ...upload.fields, file: { name: 'result.gz', mimeType: 'application/gzip', buffer: artifact } },
    })
    expect(sent.status()).toBe(204)

    const confirm = () => request.post(`/api/service/jobs/${id}/artifact/confirm`, { headers, data: { uploadId } })
    const confirmed = await confirm()
    expect(confirmed.status()).toBe(200)
    const { resultKey, size } = (await confirmed.json()) as { resultKey: string; size: number }
    expect(size).toBe(artifact.byteLength)
    expect(await (await confirm()).json()).toEqual({ resultKey, size })

    const stored = await request.get(`/api/storage/${resultKey}`)
    expect(stored.ok()).toBeTruthy()
    expect(Buffer.compare(await stored.body(), artifact)).toBe(0)
})
