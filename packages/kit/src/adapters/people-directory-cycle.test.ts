import { expect, it, vi } from 'vitest'
import type { DbPort } from '../ports/db'

/**
 * A server-only seam may import the registry (`@sssb/kit/adapters/index`, for `isSimulated` or `db`), and the registry
 * builds the people directory's strategy while it loads (safeinsights/sssb#558). The stand-in seam here does what the
 * registry would, as it loads: it builds a strategy, so the directory's module must load whole without loading the
 * seam, whichever of the two a process reaches first. (The real registry cannot load in a test: it imports
 * `server-only`.)
 */
const built = vi.hoisted(() => ({ kind: undefined as string | undefined }))
vi.mock('@sssb/app-config/server', async () => {
    const { peopleDirectoryOf } = await import('./people-directory')
    built.kind = peopleDirectoryOf({} as DbPort).kind
    return { peopleDirectoryRecords: () => true }
})

it('loads the directory first, then the seam that builds a strategy as it loads, and asks the seam’s rule', async () => {
    const { askAppPeopleDirectoryRule } = await import('./people-directory')
    expect(built.kind).toBeUndefined()
    const person = { userId: 'fixture-crew', tenantSlug: 'harbor', orgSlug: 'depot', role: 'none' as const }
    expect(await askAppPeopleDirectoryRule(person, { db: {} as DbPort })).toBe(true)
    expect(built.kind).toBe('sign-in')
})
