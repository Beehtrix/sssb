'use client'

import type { ReactNode } from 'react'
import { UserMenu, type MenuUser } from '../../components/auth/user-menu'
import type { ControlSize } from '../../components/control-size'
import { useRealSignOut } from './sign-out'

/**
 * The header's user menu in real mode (`@sssb/kit/components/auth/user-menu`), signing out through Clerk's client
 * (safeinsights/sssb#180). The sign-out route revokes the session on Clerk's server only: the browser keeps its
 * short-lived session token, which the middleware verifies locally until it lapses, so the page reached next could
 * still show the person signed in for up to a minute. Clerk's client sign-out ends this one session (`sessionId`),
 * clears its cookies, and then sends the browser to `signedOutHref` (`redirectUrl`), as ./account-refused-form.tsx does.
 *
 * Until Clerk has loaded and knows the session, or if its sign-out fails, it signs out through the sign-out route
 * instead, as simulated mode does: that revokes this session alone, by the id the server reads, where Clerk's client
 * with no session id would end every session on the device. The page reached then may lag as before.
 *
 * Its props are plain data, so a server layout can render it and hand it to a client header: `profileHref` is where
 * the menu's profile entry goes (none when omitted), `securityHref` where its security entry goes (none when omitted),
 * `signedOutHref` where the browser lands signed out. The app's own entries and the touch size (`items`, `size`) are
 * `UserMenu`'s. A server layout that builds this menu cannot write the client functions an entry may need (a click
 * handler, a nav's `hrefFor`), so the app gives them through `FrameControlsProvider`
 * (`@sssb/kit/components/frame-controls`) around the frame instead, which this menu reads.
 *
 * AUTHORED — CUTOVER (`auth-dev`): never run against a real Clerk instance. Lives in packages/kit/src/adapters because
 * it imports the vendor SDK; mount it under `RealAuthProviders`.
 */
export function RealUserMenu({
    user,
    profileHref,
    securityHref,
    signedOutHref,
    items,
    size,
}: {
    user: MenuUser
    profileHref?: string
    /** Where the menu's security entry goes (the app's security page, `RealSecurityScreen`); none when omitted. */
    securityHref?: string
    signedOutHref: string
    /** The app's own entries, as `UserMenu` takes them. */
    items?: ReactNode
    /** `'touch'` for a 44 px trigger and rows, as `UserMenu` takes it. */
    size?: ControlSize | undefined
}) {
    const signOut = useRealSignOut()

    return (
        <UserMenu
            user={user}
            {...(profileHref !== undefined && { onProfile: () => window.location.assign(profileHref) })}
            {...(securityHref !== undefined && { onSecurity: () => window.location.assign(securityHref) })}
            onSignOut={() => void signOut(signedOutHref)}
            items={items}
            size={size}
        />
    )
}
