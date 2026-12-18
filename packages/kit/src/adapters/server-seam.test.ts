import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The app's server-only seam, as SSSB loads it (./server-seam.ts): its `appContext` is what the runners hand hooks and
 * handlers as `context.app` (safeinsights/sssb#885), and nothing when the seam exports none. The runners' own tests
 * (the personal-data runner's, the job runners') prove they hand it on; the fixture's seam exports one.
 */
const seam = vi.hoisted(() => ({ appContext: undefined as unknown, loads: 0 }))
vi.mock('@sssb/app-config/server', () => {
    seam.loads += 1
    return {
        get appContext() {
            return seam.appContext
        },
    }
})

beforeEach(() => {
    seam.appContext = undefined
})

describe("the server seam's appContext", () => {
    it('is undefined when the seam exports none', async () => {
        const { appContext } = await import('./server-seam')
        expect(await appContext()).toBeUndefined()
    })

    it('is what the seam exports, the same object each time, from a seam loaded once', async () => {
        const services = { docketClerk: { stamp: (id: string) => `stamped:${id}` } }
        seam.appContext = services
        const { appContext } = await import('./server-seam')
        expect(await appContext()).toBe(services)
        expect(await appContext()).toBe(services)
        expect(seam.loads).toBe(1)
    })
})
