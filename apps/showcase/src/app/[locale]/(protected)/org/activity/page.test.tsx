import { beforeEach, describe, expect, test, vi } from 'vitest'
import { encodeKeysetCursor } from '@sssb/kit/core/keyset'
import type { AuthUser } from '@sssb/kit/ports/auth'
import ActivityPage from './page'

// Who may open the team's activity, and what the page hands the glue. The real authorize runs (pure abilities, the
// showcase's seam); only the adapters are faked.
const h = vi.hoisted(() => ({ getCurrentUser: vi.fn(), redirect: vi.fn() }))
vi.mock('@sssb/kit/adapters/index', () => ({
    auth: { getCurrentUser: h.getCurrentUser, signInPath: () => '/signin' },
}))
vi.mock('next/navigation', () => ({
    redirect: (to: string) => {
        h.redirect(to)
        throw new Error('NEXT_REDIRECT')
    },
}))
vi.mock('next-intl/server', () => ({ setRequestLocale: () => {} }))
vi.mock('./activity-glue', () => ({ ActivityGlue: () => null }))

function user(overrides: Partial<AuthUser> = {}): AuthUser {
    return {
        id: 'person-admin',
        name: 'Dana Okoye',
        email: 'dana.okoye@example.test',
        emailVerified: true,
        role: 'admin',
        locale: 'en',
        tenantSlug: 'northwind',
        orgSlug: 'frontline',
        restricted: false,
        ...overrides,
    }
}

const open = (searchParams: Record<string, string> = {}) =>
    ActivityPage({ params: Promise.resolve({ locale: 'en' }), searchParams: Promise.resolve(searchParams) })

beforeEach(() => {
    for (const fn of Object.values(h)) fn.mockReset()
    h.getCurrentUser.mockResolvedValue(user())
})

describe('the team activity page', () => {
    test("opens for the team's admins and staff, with the URL's filters", async () => {
        for (const role of ['admin', 'staff'] as const) {
            h.getCurrentUser.mockResolvedValue(user({ role }))
            const element = await open({ group: 'tickets', q: 'crane' })
            expect(element.props).toEqual({ query: { group: 'tickets', q: 'crane' }, position: {} })
        }
        expect(h.redirect).not.toHaveBeenCalled()
    })

    test('sends a member, a restricted person and a person without standing back to the team page', async () => {
        for (const role of ['member', 'guest', 'restricted', 'none'] as const) {
            h.redirect.mockReset()
            h.getCurrentUser.mockResolvedValue(user({ role, restricted: role === 'restricted' || role === 'none' }))
            await expect(open()).rejects.toThrow('NEXT_REDIRECT')
            expect(h.redirect).toHaveBeenCalledWith('/en/org')
        }
    })

    test('sends a signed-out person to sign in', async () => {
        h.getCurrentUser.mockResolvedValue(null)
        await expect(open()).rejects.toThrow('NEXT_REDIRECT')
        expect(h.redirect).toHaveBeenCalledWith('/en/signin')
    })

    test('replaces a URL it cannot read with the plain one', async () => {
        await expect(open({ actor: 'erased:abc' })).rejects.toThrow('NEXT_REDIRECT')
        expect(h.redirect).toHaveBeenCalledWith('/en/org/activity')
    })

    test('hands the glue the page the URL names, and replaces one whose cursor no audit row could have', async () => {
        const at = '2026-12-10T09:00:00.000000Z'
        const first = encodeKeysetCursor({ at, id: '00000000-0000-4000-8000-000000000001' })
        const second = encodeKeysetCursor({ at, id: '00000000-0000-4000-8000-000000000002' })
        const element = await open({ group: 'tickets', cursor: second, back: first })
        expect(element.props).toEqual({ query: { group: 'tickets' }, position: { cursor: second, back: [first] } })
        // A keyset cursor, but its row id is no uuid: the route would refuse it, so the page does not claim it.
        for (const cursor of [encodeKeysetCursor({ at, id: 'not-a-row' }), 'garbage']) {
            h.redirect.mockReset()
            await expect(open({ cursor })).rejects.toThrow('NEXT_REDIRECT')
            expect(h.redirect).toHaveBeenCalledWith('/en/org/activity')
        }
        h.redirect.mockReset()
        await expect(open({ cursor: second, back: encodeKeysetCursor({ at, id: 'not-a-row' }) })).rejects.toThrow(
            'NEXT_REDIRECT',
        )
        expect(h.redirect).toHaveBeenCalledWith('/en/org/activity')
    })
})
