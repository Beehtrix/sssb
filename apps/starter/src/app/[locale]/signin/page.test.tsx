import { beforeEach, describe, expect, test, vi } from 'vitest'
import SignInPage from './page'
import { SimulatedAccountRefused, SimulatedSignInPicker } from '@sssb/kit/components/auth/simulated-sign-in'

const h = vi.hoisted(() => ({ getCurrentUser: vi.fn(), refusal: vi.fn(), redirect: vi.fn() }))
vi.mock('@sssb/kit/adapters/index', () => ({
    auth: { getCurrentUser: h.getCurrentUser, refusal: h.refusal },
    isSimulated: true,
}))
vi.mock('next/navigation', () => ({
    redirect: (to: string) => {
        h.redirect(to)
        throw new Error('NEXT_REDIRECT')
    },
}))
vi.mock('next-intl/server', () => ({ setRequestLocale: () => {}, getTranslations: async () => (key: string) => key }))

beforeEach(() => {
    for (const fn of Object.values(h)) fn.mockReset()
    h.getCurrentUser.mockResolvedValue(null)
    h.refusal.mockResolvedValue(null)
})

async function body(returnTo?: string) {
    const page = await SignInPage({
        params: Promise.resolve({ locale: 'en' }),
        searchParams: Promise.resolve(returnTo === undefined ? {} : { returnTo }),
    })
    return (page as { props: { body: { type: unknown } } }).props.body.type
}

async function bodyProps() {
    const page = await SignInPage({ params: Promise.resolve({ locale: 'en' }), searchParams: Promise.resolve({}) })
    return (page as { props: { body: { props: unknown } } }).props.body.props
}

describe('the sign-in page', () => {
    test('shows a person the auth port refuses why, and a way out, instead of the sign-in', async () => {
        h.refusal.mockResolvedValue({ reason: 'other-tenant' })
        expect(await body()).toBe(SimulatedAccountRefused)
        expect(await bodyProps()).toEqual({ reason: 'other-tenant' })
    })

    test('sends a person short only of a required second factor to the security page, with where they were going', async () => {
        h.refusal.mockResolvedValue({ reason: 'second-factor-required' })
        await expect(body('/en/dashboard?from=mail#top')).rejects.toThrow('NEXT_REDIRECT')
        expect(h.redirect).toHaveBeenLastCalledWith('/en/security?returnTo=%2Fen%2Fdashboard%3Ffrom%3Dmail%23top')
        // A returnTo that would leave the origin is the dashboard instead.
        await expect(body('//evil.example')).rejects.toThrow('NEXT_REDIRECT')
        expect(h.redirect).toHaveBeenLastCalledWith('/en/security?returnTo=%2Fen%2Fdashboard')
    })

    test('shows the sign-in when nobody is refused', async () => {
        expect(await body()).toBe(SimulatedSignInPicker)
    })

    test('sends a signed-in user on, before asking about refusal', async () => {
        h.getCurrentUser.mockResolvedValue({ id: 'user-one' })
        await expect(body()).rejects.toThrow('NEXT_REDIRECT')
        expect(h.refusal).not.toHaveBeenCalled()
    })
})
