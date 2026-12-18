import { afterEach, expect, it, vi } from 'vitest'

/**
 * A server-only seam that cannot load (an app's registry imports `server-only`, which refuses to load under Vitest; a
 * deployment's registry can throw for its missing environment): the job runners hand no `ctx.app` and warn in the
 * server's log (./server-seam.ts, `appContextOrNone`). `appContext` itself still throws, and the personal-data runner
 * fails its step on that (`server-lib/personal-data.test.ts`).
 */
vi.mock('@sssb/app-config/server', () => {
    throw new Error('This module cannot be imported from a Client Component module.')
})

afterEach(() => {
    vi.restoreAllMocks()
})

it('gives no app context, with one warning naming the seam, where the seam fails to load, however often asked', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { appContext, appContextOrNone } = await import('./server-seam')
    expect(await appContextOrNone()).toBeUndefined()
    expect(await appContextOrNone()).toBeUndefined()
    // Vitest wraps a mock factory's throw in a message of its own; a deployment's carries the seam's.
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]?.[0])).toMatch(
        /^SSSB: the server-only seam \(src\/app-config\/server\.ts\) failed to load, so job handlers get no ctx\.app: ./,
    )
    await expect(appContext()).rejects.toThrow()
})
