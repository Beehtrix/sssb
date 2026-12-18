'use client'

import { useRouter } from 'next/navigation'
import { useMemo } from 'react'
import { simulatedSecondFactorClient } from '../../adapters/fake/second-factor-client'
import type { SecondFactorState } from '../../core/second-factor'
import type { ScreenLayoutProps } from '../parts'
import { SecurityScreen } from './security-screen'

/** `SimulatedSecurityScreen`'s props: what the security page hands it, and the screen's layout keys. */
export interface SimulatedSecurityScreenProps extends ScreenLayoutProps {
    initial?: SecondFactorState | undefined
    /** For a person whose session lacks a required second factor: where they were going, and what signing in again returns to. */
    returnTo?: string | undefined
    /** For a person who is signed in: where they were going (a path on this origin), offered as Continue. */
    continueTo?: string | undefined
    locale: string
}

/**
 * The security page's client half in simulated mode, shipped in the kit so an app's security page renders it rather
 * than carrying a copy (safeinsights/sssb#114): SSSB's `SecurityScreen` over the Simulator's second-factor routes. After
 * a change the server's view of the person is read again (Next's `router.refresh()`), so what the rest of the app shows
 * follows. A pending person signs in again through the app's sign-out route (`/api/auth/signout`, `signOutPOST` from
 * `@sssb/kit/server-lib/session-handlers`) and the sign-in page, which returns them to `returnTo`. Real mode renders the
 * identity provider's (`@sssb/kit/adapters/real/security-form`) instead.
 */
export function SimulatedSecurityScreen({
    initial,
    returnTo,
    continueTo,
    locale,
    ...layout
}: SimulatedSecurityScreenProps) {
    const router = useRouter()
    const client = useMemo(() => simulatedSecondFactorClient(), [])
    const pending =
        returnTo === undefined
            ? undefined
            : {
                  returnTo,
                  signInAgain: async () => {
                      const response = await fetch('/api/auth/signout', {
                          method: 'POST',
                          headers: { 'content-type': 'application/json' },
                      })
                      if (!response.ok) return false
                      window.location.assign(`/${locale}/signin?returnTo=${encodeURIComponent(returnTo)}`)
                      return true
                  },
              }
    return (
        <SecurityScreen
            {...layout}
            client={client}
            initial={initial}
            onChanged={() => router.refresh()}
            pending={pending}
            continueTo={continueTo}
            homeHref={`/${locale}/dashboard`}
        />
    )
}
