import { randomBytes } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { signInAs } from '../support/people'
import { setWorldFlag } from '../support/world-flags'

/**
 * A worker's result too large for a request body (safeinsights/sssb#612), through the running app: it takes a held job,
 * asks where to send its result, sends ten million bytes to the store, confirms, and completes the job with the key it
 * was given. The team's own page then links those bytes.
 *
 * Destructive: it holds every job of the world while it runs, as ./service-flow.spec.ts does.
 */
test.beforeAll(() => {
    setWorldFlag('jobs-held', true)
    setWorldFlag('actors-held', true)
})
test.afterAll(() => {
    setWorldFlag('jobs-held', false)
    setWorldFlag('actors-held', false)
})

test('a service caller completes a job with a ten-million-byte result, and the team downloads it', async ({ page }) => {
    await signInAs(page, 'person-admin')
    const { request } = page
    expect((await request.post('/api/auth/org', { data: { orgSlug: 'frontline' } })).ok()).toBeTruthy()
    const submitted = await request.post('/api/jobs', { data: { kind: 'export-tickets' } })
    const { id } = (await submitted.json()) as { id: string }

    const minted = await request.post('/api/simulator/service-token', { data: { orgSlug: 'frontline' } })
    const { token } = (await minted.json()) as { token: string }
    const ask = (path: string, data: object) =>
        request.post(`/api/service/jobs/${id}/${path}`, { headers: { 'x-sssb-service-token': token }, data })
    expect((await ask('status', { status: 'running' })).status()).toBe(200)

    const artifact = randomBytes(10_000_000)
    const asked = await ask('artifact', { sizeBytes: artifact.byteLength })
    expect(asked.status()).toBe(201)
    const { uploadId, upload } = (await asked.json()) as {
        uploadId: string
        upload: { url: string; fields: Record<string, string> }
    }
    // The bytes go to the store with no token: the target is the authority.
    const sent = await request.post(upload.url, {
        multipart: { ...upload.fields, file: { name: 'result.gz', mimeType: 'application/gzip', buffer: artifact } },
    })
    expect(sent.status()).toBe(204)

    const confirmed = await ask('artifact/confirm', { uploadId })
    expect(confirmed.status()).toBe(200)
    const answer = (await confirmed.json()) as { resultKey: string; size: number }
    expect(answer.size).toBe(artifact.byteLength)
    expect(await (await ask('artifact/confirm', { uploadId })).json()).toEqual(answer)

    expect((await ask('status', { status: 'completed', resultKey: answer.resultKey })).status()).toBe(200)
    // The job has ended: it takes no more.
    expect((await ask('artifact', { sizeBytes: 1 })).status()).toBe(409)

    const { jobs } = (await (await request.get('/api/jobs')).json()) as {
        jobs: { id: string; downloadUrl: string | null }[]
    }
    const download = await request.get(jobs.find((job) => job.id === id)!.downloadUrl!)
    expect(download.ok()).toBeTruthy()
    expect(Buffer.compare(await download.body(), artifact)).toBe(0)
})
