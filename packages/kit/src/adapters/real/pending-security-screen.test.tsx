import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SecurityScreenExtras } from '../../components/auth/security-screen'

/**
 * The real-mode security page's wrapper, with Clerk's hooks, the router and the real screen replaced: what it hands the
 * screen for a pending person and a signed-in one, that a change reads the page again, and that "sign in again" ends
 * this session through Clerk (or the sign-out route) and goes to sign-in with where the person was going. The wrapper
 * has run once against a real Clerk instance (cutover row `auth-second-factor`, 2026-12-06); these tests do not.
 */
const clerk = vi.hoisted(() => ({
    signOut: vi.fn(async (options: unknown) => void options),
    sessionId: 'sess_1' as string | null,
    isLoaded: true,
}))
const seen = vi.hoisted(() => ({
    refresh: vi.fn(),
    extras: {} as unknown,
    onChanged: undefined as (() => void) | undefined,
    props: {} as Record<string, unknown>,
}))
vi.mock('@clerk/nextjs', () => ({
    useClerk: () => ({ signOut: clerk.signOut }),
    useAuth: () => ({ isLoaded: clerk.isLoaded, sessionId: clerk.sessionId }),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: seen.refresh }) }))
vi.mock('./security-form', async () => {
    const { useContext } = await import('react')
    const { SecurityScreenContext } = await import('../../components/auth/security-screen')
    return {
        RealSecurityScreen: ({ onChanged, ...props }: { onChanged?: () => void }) => {
            seen.extras = useContext(SecurityScreenContext)
            seen.props = props
            seen.onChanged = onChanged
            return null
        },
    }
})

const assigned: string[] = []
const unmounts: Array<() => void> = []
const fetched = vi.fn(async () => new Response('{"ok":true}', { status: 200 }))
beforeEach(() => {
    clerk.signOut.mockReset()
    clerk.sessionId = 'sess_1'
    seen.refresh.mockReset()
    fetched.mockClear()
    assigned.length = 0
    vi.stubGlobal('fetch', fetched)
    vi.spyOn(window.location, 'assign').mockImplementation((url: string | URL) => void assigned.push(String(url)))
})
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

async function render(
    returnTo?: string,
    more: { continueTo?: string; headingId?: string; embedded?: boolean } = {},
): Promise<SecurityScreenExtras> {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const { RealPendingSecurityScreen } = await import('./pending-security-screen')
    const root = createRoot(document.createElement('div'))
    await act(async () =>
        root.render(
            <RealPendingSecurityScreen
                returnTo={returnTo}
                signInHref="/en/signin"
                homeHref="/en/dashboard"
                {...more}
            />,
        ),
    )
    unmounts.push(() => root.unmount())
    return seen.extras as SecurityScreenExtras
}

const TO = '/en/signin?returnTo=%2Fen%2Fprofile%3Ftab%3D1'

describe('RealPendingSecurityScreen', () => {
    it('gives a signed-in person no pending mode, and a change reads the page again', async () => {
        const extras = await render()
        expect(extras).toEqual({ pending: undefined, homeHref: '/en/dashboard' })
        seen.onChanged!()
        expect(seen.refresh).toHaveBeenCalledTimes(1)
    })

    it('gives a signed-in person the page they were going to, which a screen that mounts again offers as Continue', async () => {
        const extras = await render(undefined, { continueTo: '/en/profile?tab=1' })
        expect(extras).toEqual({ pending: undefined, homeHref: '/en/dashboard', continueTo: '/en/profile?tab=1' })
    })

    it("hands the screen the app's own heading and layout keys, which the context does not carry", async () => {
        await render(undefined, { headingId: 'page-title', embedded: true })
        expect(seen.props).toMatchObject({ headingId: 'page-title', embedded: true })
    })

    it('ends this session through Clerk and goes to sign-in with where the person was going', async () => {
        const { pending } = await render('/en/profile?tab=1')
        expect(pending?.returnTo).toBe('/en/profile?tab=1')
        expect(await pending!.signInAgain()).toBe(true)
        expect(clerk.signOut).toHaveBeenCalledWith({ sessionId: 'sess_1', redirectUrl: TO })
        expect(fetched).not.toHaveBeenCalled()
    })

    it.each([
        ['Clerk has no session', () => void (clerk.sessionId = null)],
        ["Clerk's sign-out fails", () => void clerk.signOut.mockRejectedValueOnce(new Error('no'))],
    ])('signs out through the sign-out route when %s, and says when that fails too', async (_, arrange) => {
        arrange()
        const { pending } = await render('/en/profile?tab=1')
        expect(await pending!.signInAgain()).toBe(true)
        expect(fetched).toHaveBeenCalledWith('/api/auth/signout', expect.objectContaining({ method: 'POST' }))
        expect(assigned).toEqual([TO])
        arrange()
        fetched.mockResolvedValueOnce(new Response('{}', { status: 500 }))
        expect(await pending!.signInAgain()).toBe(false)
        expect(assigned).toEqual([TO])
    })
})
