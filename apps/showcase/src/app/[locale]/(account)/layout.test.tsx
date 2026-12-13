import { beforeEach, describe, expect, test, vi } from 'vitest'
import { FrameGlue } from '../(protected)/frame-glue'
import AccountLayout from './layout'

/**
 * The `(account)` layout frames the security page for a person who is signed in and leaves it bare for anybody else,
 * a session pending a second factor included. It never redirects: a layout that did would send that session round to
 * sign in and back for ever (`second-factor-page`, the conformance check, holds the layout to it).
 */
const h = vi.hoisted(() => ({
    getCurrentUser: vi.fn(),
    listMyOrgs: vi.fn(),
    pendingSecondFactor: vi.fn(),
    redirect: vi.fn(),
    canInActiveOrg: vi.fn(),
}))
vi.mock('@sssb/kit/adapters/index', () => ({
    auth: {
        getCurrentUser: h.getCurrentUser,
        listMyOrgs: h.listMyOrgs,
        pendingSecondFactor: h.pendingSecondFactor,
        signInPath: () => '/signin',
    },
    isSimulated: true,
}))
vi.mock('@sssb/kit/authz/authorize', () => ({ canInActiveOrg: h.canInActiveOrg }))
vi.mock('next/navigation', () => ({
    redirect: (to: string) => {
        h.redirect(to)
        throw new Error('NEXT_REDIRECT')
    },
}))
vi.mock('next-intl/server', () => ({ setRequestLocale: () => {} }))

const USER = { id: 'user-one', name: 'Una One', email: 'una@example.test', tenantSlug: 'northwind', orgSlug: 'org-a' }
const ORGS = [{ slug: 'org-a', name: 'Org A' }]
const PAGE = <p data-testid="page" />

beforeEach(() => {
    for (const fn of Object.values(h)) fn.mockReset()
    h.getCurrentUser.mockResolvedValue(null)
    h.listMyOrgs.mockResolvedValue(ORGS)
    h.canInActiveOrg.mockReturnValue(true)
})

async function layout() {
    return (await AccountLayout({ children: PAGE, params: Promise.resolve({ locale: 'en' }) })) as {
        type: unknown
        props: Record<string, unknown>
    }
}

describe('the (account) layout', () => {
    test("frames the page for a person who is signed in, with the frame's parts built for them", async () => {
        h.getCurrentUser.mockResolvedValue(USER)
        const framed = await layout()
        expect(framed.type).toBe(FrameGlue)
        const props = framed.props
        expect(props).toMatchObject({
            user: { name: 'Una One', email: 'una@example.test' },
            orgs: ORGS,
            activeSlug: 'org-a',
            tenantName: 'Northwind Support',
            locale: 'en',
            children: PAGE,
        })
        expect(h.canInActiveOrg).toHaveBeenCalledWith(USER, 'approve', 'PersonalDataRequest')
        expect(props.operator).toBe(true)
        expect(h.redirect).not.toHaveBeenCalled()
    })

    test.each([
        ['nobody', null, null],
        ['a session pending a second factor, who is nobody to the app', null, { id: 'user-one' }],
    ])('leaves the page bare for %s, and turns nobody away', async (_, user, pending) => {
        h.getCurrentUser.mockResolvedValue(user)
        h.pendingSecondFactor.mockResolvedValue(pending)
        const bare = (await AccountLayout({ children: PAGE, params: Promise.resolve({ locale: 'en' }) })) as unknown
        expect(bare).toBe(PAGE)
        expect(h.listMyOrgs).not.toHaveBeenCalled()
        expect(h.redirect).not.toHaveBeenCalled()
    })
})
