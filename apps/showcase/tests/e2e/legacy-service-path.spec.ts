import { expect, test } from '@playwright/test'

/**
 * A machine caller that cannot be changed (SSSB's recipe docs/recipes/legacy-machine-api.md): it calls the address the
 * API had before this app, and sends its token only as `Authorization: Bearer`. The proxy serves it by the `service/`
 * route, method, body and all; a caller with no token, or a person with nothing but a session, is refused there.
 */
const MISSING = '00000000-0000-4000-8000-0000000000ff'

test('an old address is served by the service route, to a verified caller alone', async ({ request }) => {
    const minted = await request.post('/api/simulator/service-token', { data: { orgSlug: 'frontline' } })
    expect(minted.ok()).toBeTruthy()
    const { token } = (await minted.json()) as { token: string }
    const headers = { Authorization: `bearer ${token}` }

    const list = await request.get('/api/v1/jobs?status=completed', { headers })
    expect(list.status()).toBe(200)
    const { jobs } = (await list.json()) as { jobs: { status: string }[] }
    // The query came along: without it the list holds jobs in every state.
    expect(jobs.every((job) => job.status === 'completed')).toBe(true)
    expect((await request.get('/api/v1/jobs?status=nonsense', { headers })).status()).toBe(400)

    // The body came along: the route reads the status before it looks the job up.
    const report = (status: string) => request.post(`/api/v1/jobs/${MISSING}/status`, { headers, data: { status } })
    expect((await report('nonsense')).status()).toBe(400)
    expect((await report('running')).status()).toBe(404)

    for (const refused of [
        await request.get('/api/v1/jobs'),
        await request.get('/api/v1/jobs', { headers: { Authorization: 'Bearer not.a.token' } }),
        await request.post(`/api/v1/jobs/${MISSING}/status`, { data: { status: 'running' } }),
    ]) {
        expect(refused.status()).toBe(401)
        expect(await refused.json()).toEqual({ error: 'unauthorized' })
    }
})
