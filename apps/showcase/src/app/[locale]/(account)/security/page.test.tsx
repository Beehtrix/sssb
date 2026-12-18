import { beforeEach, describe, expect, test, vi } from 'vitest'
import { ACCOUNT_HEADING_ID, AccountPage } from '@/components/account-page'
import SecurityPage from './page'
import { SimulatedSecurityScreen } from '@sssb/kit/components/auth/simulated-security-screen'

const h = vi.hoisted(() => ({
    getCurrentUser: vi.fn(),
    pendingSecondFactor: vi.fn(),
    redirect: vi.fn(),
    simulated: true,
}))
vi.mock('@sssb/kit/adapters/real/pending-security-screen', () => ({
    RealPendingSecurityScreen: function RealPendingSecurityScreen() {
        return null
    },
}))
vi.mock('@sssb/kit/adapters/index', () => ({
    auth: {
        getCurrentUser: h.getCurrentUser,
        pendingSecondFactor: h.pendingSecondFactor,
        signInPath: () => '/signin',
    },
    get isSimulated() {
        return h.simulated
    },
}))
vi.mock('next/navigation', () => ({
    redirect: (to: string) => {
        h.redirect(to)
        throw new Error('NEXT_REDIRECT')
    },
    notFound: () => {
        throw new Error('NEXT_NOT_FOUND')
    },
}))
vi.mock('next-intl/server', () => ({ setRequestLocale: () => {} }))

const FACTOR = { factors: ['authenticator'], backupCodes: true }

beforeEach(() => {
    h.simulated = true
    for (const fn of [h.getCurrentUser, h.pendingSecondFactor, h.redirect]) fn.mockReset()
    h.getCurrentUser.mockResolvedValue(null)
    h.pendingSecondFactor.mockResolvedValue(null)
})

type Shown = { type: unknown; props: { initial?: unknown; returnTo?: string; continueTo?: string; headingId?: string } }

/** The page's element: the app's account page, around the screen. */
async function wrapped(returnTo?: string, locale = 'en') {
    return (await SecurityPage({
        params: Promise.resolve({ locale }),
        searchParams: Promise.resolve(returnTo === undefined ? {} : { returnTo }),
    })) as { type: unknown; props: { children: Shown } }
}

/** The screen the account page holds. */
async function page(returnTo?: string, locale = 'en'): Promise<Shown> {
    return (await wrapped(returnTo, locale)).props.children
}

describe('the security page', () => {
    test('shows a signed-in person their own state, and offers Continue to a path on this origin they arrived with', async () => {
        h.getCurrentUser.mockResolvedValue({ id: 'user-one', secondFactor: FACTOR })
        const shown = await page('/en/profile?tab=1')
        expect(shown.type).toBe(SimulatedSecurityScreen)
        expect(shown.props).toMatchObject({ initial: FACTOR, continueTo: '/en/profile?tab=1' })
        // Not pending: nothing says they are on the way anywhere, so no `returnTo`, which is a pending person's.
        expect(shown.props.returnTo).toBeUndefined()
        expect(h.pendingSecondFactor).not.toHaveBeenCalled()
    })

    test('holds the screen inside the app’s account page, under its heading, for both kinds of person', async () => {
        h.getCurrentUser.mockResolvedValue({ id: 'user-one', secondFactor: FACTOR })
        expect((await wrapped()).type).toBe(AccountPage)
        h.getCurrentUser.mockResolvedValue(null)
        h.pendingSecondFactor.mockResolvedValue({ id: 'user-one', secondFactor: FACTOR })
        expect((await wrapped('/en/profile')).type).toBe(AccountPage)
    })

    test('names the account page’s heading to either screen, which a server page cannot import as a value', async () => {
        h.getCurrentUser.mockResolvedValue({ id: 'user-one', secondFactor: FACTOR })
        expect((await page()).props.headingId).toBe(ACCOUNT_HEADING_ID)
        h.simulated = false
        expect((await page()).props.headingId).toBe(ACCOUNT_HEADING_ID)
    })

    test('offers a signed-in person no Continue without a returnTo, or with one that leaves this origin', async () => {
        h.getCurrentUser.mockResolvedValue({ id: 'user-one', secondFactor: FACTOR })
        for (const returnTo of [
            undefined,
            '//evil.example',
            'https://evil.example/',
            '/\\evil.example',
            'dashboard',
            // This page itself: its Continue would stay here.
            '/en/security',
            '/en/security?returnTo=%2Fen%2Fprofile',
            '/en/security/',
            '/EN/Security',
        ]) {
            const shown = await page(returnTo)
            expect(shown.props.continueTo, String(returnTo)).toBeUndefined()
            expect(shown.props.returnTo, String(returnTo)).toBeUndefined()
        }
    })

    test('serves a person whose session lacks a required second factor, and takes them on to returnTo', async () => {
        h.pendingSecondFactor.mockResolvedValue({ id: 'user-one', secondFactor: FACTOR })
        expect((await page('/en/profile')).props).toMatchObject({ initial: FACTOR, returnTo: '/en/profile' })
        // A pending person's way on is `returnTo`, not `continueTo`, which is for a person who is signed in.
        expect((await page('/en/profile')).props.continueTo).toBeUndefined()
        expect(h.redirect).not.toHaveBeenCalled()
    })

    test('sends a pending person who names no way on, or one off this origin, to the same page with the dashboard as theirs', async () => {
        h.pendingSecondFactor.mockResolvedValue({ id: 'user-one', secondFactor: FACTOR })
        // The address carries the way on, so the page framed and mounted again once the session counts still offers it.
        for (const returnTo of [undefined, '//evil.example', 'https://evil.example/', 'dashboard', '/en/security']) {
            h.redirect.mockClear()
            await expect(page(returnTo), String(returnTo)).rejects.toThrow('NEXT_REDIRECT')
            expect(h.redirect, String(returnTo)).toHaveBeenCalledWith('/en/security?returnTo=%2Fen%2Fdashboard')
        }
    })

    test('answers not-found for a locale whose way home no path check passes, and offers or redirects to nothing', async () => {
        h.pendingSecondFactor.mockResolvedValue({ id: 'user-one', secondFactor: FACTOR })
        await expect(page(undefined, 'a b')).rejects.toThrow('NEXT_NOT_FOUND')
        await expect(page(undefined, '\\evil.example')).rejects.toThrow('NEXT_NOT_FOUND')
        expect(h.redirect).not.toHaveBeenCalled()
    })

    test('in real mode hands the real screen the same: continueTo for a signed-in person, returnTo for a pending one', async () => {
        h.simulated = false
        const { RealPendingSecurityScreen } = await import('@sssb/kit/adapters/real/pending-security-screen')
        h.getCurrentUser.mockResolvedValue({ id: 'user-one', secondFactor: FACTOR })
        const signedIn = await page('/en/profile?tab=1')
        expect(signedIn.type).toBe(RealPendingSecurityScreen)
        expect(signedIn.props).toMatchObject({ initial: FACTOR, continueTo: '/en/profile?tab=1' })
        expect(signedIn.props.returnTo).toBeUndefined()
        expect((await page('//evil.example')).props.continueTo).toBeUndefined()

        h.getCurrentUser.mockResolvedValue(null)
        h.pendingSecondFactor.mockResolvedValue({ id: 'user-one', secondFactor: FACTOR })
        const pending = await page('/en/profile')
        expect(pending.type).toBe(RealPendingSecurityScreen)
        expect(pending.props).toMatchObject({ returnTo: '/en/profile' })
        expect(pending.props.continueTo).toBeUndefined()
    })

    test('sends nobody signed in to sign in', async () => {
        await expect(page()).rejects.toThrow('NEXT_REDIRECT')
        expect(h.redirect).toHaveBeenCalledWith('/en/signin')
    })
})
