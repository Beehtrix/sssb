import { describe, expect, test, vi } from 'vitest'
import { frameGlueProps } from './frame-glue-props'

/**
 * What the page frame is given for a person who is signed in, built on the server for both layouts that frame a page:
 * the person's own teams and tenant, and a user menu that signs out through the identity provider's client in real mode,
 * through the frame's own menu in simulated mode.
 */
const h = vi.hoisted(() => ({ simulated: true }))
vi.mock('@sssb/kit/adapters/index', () => ({
    auth: { listMyOrgs: async () => [{ slug: 'org-a', name: 'Org A' }] },
    get isSimulated() {
        return h.simulated
    },
}))
vi.mock('@sssb/kit/authz/authorize', () => ({ canInActiveOrg: () => true }))
vi.mock('@sssb/kit/adapters/real/user-menu', () => ({
    RealUserMenu: function RealUserMenu() {
        return null
    },
}))

const USER = { id: 'u1', name: 'Una One', email: 'una@example.test', tenantSlug: 'northwind', orgSlug: 'org-a' }

describe('frameGlueProps', () => {
    test("builds the frame's parts from the person, and leaves the menu to the frame in simulated mode", async () => {
        h.simulated = true
        const props = await frameGlueProps(USER as never, 'en')
        expect(props).toMatchObject({
            user: { name: 'Una One', email: 'una@example.test' },
            orgs: [{ slug: 'org-a', name: 'Org A' }],
            activeSlug: 'org-a',
            locale: 'en',
        })
        expect(props.tenantName).toBeTruthy()
        expect(props.userMenu).toBeNull()
        expect(props.operator).toBe(true)
    })

    test('gives the real user menu in real mode, with the links of this locale', async () => {
        h.simulated = false
        const { RealUserMenu } = await import('@sssb/kit/adapters/real/user-menu')
        const { userMenu } = await frameGlueProps(USER as never, 'es')
        const menu = userMenu as { type: unknown; props: Record<string, unknown> }
        expect(menu.type).toBe(RealUserMenu)
        expect(menu.props).toMatchObject({
            signedOutHref: '/es',
            profileHref: '/es/profile',
            securityHref: '/es/security',
        })
    })
})
