'use client'

import { useAuth, useClerk } from '@clerk/nextjs'
import { useRouter } from 'next/navigation'
import {
    SecurityScreenContext,
    type SecurityScreenExtras,
    type SecurityScreenProps,
} from '../../components/auth/security-screen'
import type { SecondFactorState } from '../../core/second-factor'
import { RealSecurityScreen } from './security-form'

/** The framework's sign-out route (`auth/signout`, exempted in ../../authz/route-policy.ts), which every app serves. */
const SIGN_OUT_ROUTE = '/api/auth/signout'

/**
 * The security page in real mode: `RealSecurityScreen`, with what the page needs where a deployment requires a second
 * factor. A person whose session lacks one is given the screen's pending mode (`returnTo` says where they were going;
 * left out for a person who is signed in), and after a change the page is read again from the server
 * (`router.refresh()`), so that a session Clerk now counts offers Continue. "Sign in again" ends this one session
 * through Clerk's client, as `RealUserMenu` does (./user-menu.tsx), falling back to the sign-out route, and goes to
 * `signInHref` with `returnTo`.
 *
 * Render it for both kinds of person, so the server's answer changing is the page's props changing. When the page's
 * layout frames it for a signed-in person only (the apps' `(account)` layout), the frame appearing around it mounts the
 * screen again and drops its state, so pass `continueTo` for the way on a pending person's `returnTo` carried. Its props
 * are plain data, so a server page can render it.
 *
 * AUTHORED — CUTOVER (`auth-second-factor`): run once against a Clerk development instance, on an app's sandbox on
 * 2026-12-06, where a pending person set up an app, gave a code and went on with no new sign-in; the row stays open for
 * what that run left out (docs/cutover-checklist.md in SSSB's repository). Lives in
 * packages/kit/src/adapters because it imports the vendor SDK; mount it under `RealAuthProviders`.
 */
export function RealPendingSecurityScreen({
    initial,
    returnTo,
    signInHref,
    homeHref,
    continueTo,
    ...screen
}: {
    /** The person's `secondFactor`, a user's or a pending person's. */
    initial?: SecondFactorState | undefined
    /** Set for a pending person: where they were going, a path on this origin. */
    returnTo?: string | undefined
    /** The sign-in page, without a query. */
    signInHref: string
    /** Where a signed-in person goes back to the app. */
    homeHref?: string | undefined
    /**
     * For a person who is signed in: where they were going, a path on this origin (check it with `sameOriginPath`). The
     * screen offers Continue to it, which it must do after the page is framed once the session counts, since the
     * screen then mounts again and no longer holds `returnTo`.
     */
    continueTo?: string | undefined
} & Pick<SecurityScreenProps, 'headingId' | 'embedded' | 'bare' | 'classNames' | 'styles'>) {
    const router = useRouter()
    const { signOut } = useClerk()
    const { isLoaded, sessionId } = useAuth()

    async function signInAgain(to: string): Promise<boolean> {
        const redirectUrl = `${signInHref}?returnTo=${encodeURIComponent(to)}`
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
    }

    const extras: SecurityScreenExtras = {
        pending: returnTo === undefined ? undefined : { returnTo, signInAgain: () => signInAgain(returnTo) },
        homeHref,
        continueTo,
    }

    return (
        <SecurityScreenContext.Provider value={extras}>
            <RealSecurityScreen initial={initial} onChanged={() => router.refresh()} {...screen} />
        </SecurityScreenContext.Provider>
    )
}
