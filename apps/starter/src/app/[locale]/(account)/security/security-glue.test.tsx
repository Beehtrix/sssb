import { renderToString } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'
import { SecurityGlue } from './security-glue'

/**
 * The simulated-mode security page's client half hands the screen where a person who is signed in was going
 * (`continueTo`), which the screen offers as Continue once the frame has made it mount again, and a pending person's
 * `returnTo` as its pending mode.
 */
const seen = vi.hoisted(() => ({ props: {} as Record<string, unknown> }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }))
vi.mock('@sssb/kit/adapters/fake/second-factor-client', () => ({ simulatedSecondFactorClient: () => ({}) }))
vi.mock('@sssb/kit/components/auth/security-screen', () => ({
    SecurityScreen: (props: Record<string, unknown>) => {
        seen.props = props
        return null
    },
}))

describe('SecurityGlue', () => {
    test('passes continueTo to the screen, and a pending mode only for a person with a returnTo', () => {
        renderToString(<SecurityGlue continueTo="/en/profile" locale="en" />)
        expect(seen.props).toMatchObject({ continueTo: '/en/profile', homeHref: '/en/dashboard' })
        expect(seen.props['pending']).toBeUndefined()

        renderToString(<SecurityGlue returnTo="/en/profile" locale="en" />)
        expect(seen.props['continueTo']).toBeUndefined()
        expect(seen.props['pending']).toMatchObject({ returnTo: '/en/profile' })
    })
})
