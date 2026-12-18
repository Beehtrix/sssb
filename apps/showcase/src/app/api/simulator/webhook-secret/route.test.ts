import { afterEach, describe, expect, test, vi } from 'vitest'

const state = vi.hoisted(() => ({ fake: false, demo: false }))
vi.mock('@sssb/kit/adapters/index', () => ({
    get isSimulated() {
        return state.fake
    },
    get isDemoMode() {
        return state.demo
    },
}))
vi.mock('@sssb/kit/adapters/fake/service-auth', () => ({ devWebhookSecret: () => 'secret-xyz' }))

const get = () => import('./route').then(({ GET }) => GET(new Request('http://localhost/api/x')))

afterEach(() => {
    state.fake = false
    state.demo = false
})

describe('GET /api/simulator/webhook-secret', () => {
    test('404s outside simulated mode', async () => {
        state.fake = false
        expect((await get()).status).toBe(404)
    })

    test('returns the dev webhook secret in simulated mode', async () => {
        state.fake = true

        const response = await get()

        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ secret: 'secret-xyz' })
    })

    test('404s on a hosted demo, which anyone who reaches it drives (safeinsights/sssb#203)', async () => {
        state.fake = true
        state.demo = true
        expect((await get()).status).toBe(404)
    })
})
