'use client'

import { useRouter } from 'next/navigation'
import { useMemo } from 'react'
import { simulatedSecondFactorClient } from '@sssb/kit/adapters/fake/second-factor-client'
import { ACCOUNT_HEADING_ID } from '@/components/account-page'
import { SecurityScreen } from '@sssb/kit/components/auth/security-screen'
import type { SecondFactorState } from '@sssb/kit/core/second-factor'

/**
 * Client half of the simulated-mode security page: the screen over the Simulator's second-factor routes. After a
 * change the server's view of the person is read again, so what the rest of the app shows follows. `returnTo` is set for
 * a person whose session lacks a required second factor: where they were going, and what signing in again returns to.
 */
export function SecurityGlue({
    initial,
    returnTo,
    continueTo,
    locale,
}: {
    initial?: SecondFactorState | undefined
    returnTo?: string | undefined
    /** For a person who is signed in: where they were going (a path on this origin), offered as Continue. */
    continueTo?: string | undefined
    locale: string
}) {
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
            client={client}
            initial={initial}
            onChanged={() => router.refresh()}
            pending={pending}
            continueTo={continueTo}
            headingId={ACCOUNT_HEADING_ID}
            homeHref={`/${locale}/dashboard`}
        />
    )
}
