'use client'

import { useAuth, useClerk } from '@clerk/nextjs'
import { useCallback } from 'react'

/** The framework's sign-out route (`auth/signout`, exempted in ../../authz/route-policy.ts), which every app serves. */
const SIGN_OUT_ROUTE = '/api/auth/signout'

/**
 * Signing this browser's session out in real mode, then sending the browser to `redirectUrl` (safeinsights/sssb#180):
 * through Clerk's client, which ends this one session (`sessionId`) and clears its cookies, so the page reached next no
 * longer sees the person signed in. The sign-out route revokes the session on Clerk's server only, and the browser's
 * short-lived session token would verify until it lapses, for up to a minute.
 *
 * Until Clerk has loaded and knows the session, or if its sign-out fails, it signs out through the sign-out route
 * instead, which revokes this session alone, by the id the server reads, where Clerk's client with no session id would
 * end every session on the device; the page reached then may lag as before. Answers `false` when neither worked.
 *
 * The user menu's sign-out (./user-menu.tsx) and the step-up's "sign out and sign in again"
 * (`RealSecondFactorClientBridge`, ./security-form.tsx) both use it. Mount it under `RealAuthProviders`. AUTHORED —
 * CUTOVER (`auth-dev`): never run against a real Clerk instance.
 */
export function useRealSignOut(): (redirectUrl: string) => Promise<boolean> {
    const { signOut } = useClerk()
    const { isLoaded, sessionId } = useAuth()
    return useCallback(
        async (redirectUrl: string) => {
            if (isLoaded && sessionId) {
                try {
                    await signOut({ sessionId, redirectUrl })
                    return true
                } catch {
                    // Clerk refused or could not be reached: the route below still revokes the session.
                }
            }
            const response = await fetch(SIGN_OUT_ROUTE, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
            })
            if (!response.ok) return false
            window.location.assign(redirectUrl)
            return true
        },
        [signOut, isLoaded, sessionId],
    )
}
