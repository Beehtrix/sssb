import { afterEach, expect, test, vi } from 'vitest'

/**
 * `notify.ts` reads nothing of the jobs seam as it loads (safeinsights/sssb#851). A job handler the seam imports may
 * load it while the seam itself is still being evaluated, when reading the seam's exports throws (a `const` not yet
 * initialized). The seam is stood in by one whose every read throws so, and the module must still load; it reads the
 * seam once a job ends.
 */

vi.mock('./defer', () => ({ deferAfterResponse: async () => undefined }))

afterEach(() => {
    vi.doUnmock('@sssb/app-config/jobs')
})

test('loads while the jobs seam cannot be read yet', async () => {
    vi.resetModules()
    vi.doMock('@sssb/app-config/jobs', () => {
        const unreadable = () => {
            throw new ReferenceError("Cannot access 'appJobKinds' before initialization")
        }
        return Object.defineProperties(
            {},
            {
                appJobKinds: { get: unreadable, enumerable: true },
                jobHandlers: { get: unreadable, enumerable: true },
                jobNotify: { get: unreadable, enumerable: true },
            },
        )
    })
    const notify = await import('./notify')
    expect(typeof notify.notifyMember).toBe('function')
    expect(typeof notify.notifyJobTerminal).toBe('function')
})
