import { renderToString } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'
import { SimulatedSecurityScreen } from './simulated-security-screen'

/**
 * The simulated-mode security page's client half (`SimulatedSecurityScreen`) hands the screen where a person who is signed in was going
 * (`continueTo`), which the screen offers as Continue once the frame has made it mount again, and a pending person's
 * `returnTo` as its pending mode.
 */
const seen = vi.hoisted(() => ({ props: {} as Record<string, unknown> }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }))
vi.mock('../../adapters/fake/second-factor-client', () => ({ simulatedSecondFactorClient: () => ({}) }))
vi.mock('./security-screen', () => ({
    SecurityScreen: (props: Record<string, unknown>) => {
        seen.props = props
        return null
    },
}))

describe('SimulatedSecurityScreen', () => {
    test('passes continueTo to the screen, and a pending mode only for a person with a returnTo', () => {
        renderToString(<SimulatedSecurityScreen continueTo="/en/profile" locale="en" />)
        expect(seen.props).toMatchObject({ continueTo: '/en/profile', homeHref: '/en/dashboard' })
        expect(seen.props['pending']).toBeUndefined()

        renderToString(<SimulatedSecurityScreen returnTo="/en/profile" locale="en" />)
        expect(seen.props['continueTo']).toBeUndefined()
        expect(seen.props['pending']).toMatchObject({ returnTo: '/en/profile' })
    })

    test("passes the screen's layout keys through, so a page that heads the screen itself names its heading", () => {
        renderToString(<SimulatedSecurityScreen locale="en" headingId="account-heading" embedded />)
        expect(seen.props).toMatchObject({ headingId: 'account-heading', embedded: true })
    })
})
