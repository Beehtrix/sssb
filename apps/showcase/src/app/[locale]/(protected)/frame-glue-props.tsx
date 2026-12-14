import type { ComponentProps, ReactNode } from 'react'
import { auth, isSimulated } from '@sssb/kit/adapters/index'
import { canInActiveOrg } from '@sssb/kit/authz/authorize'
import type { AuthUser } from '@sssb/kit/ports/auth'
import { findTenant } from '@app/seed'
import type { FrameGlue } from './frame-glue'

/**
 * What the page frame (`FrameGlue`) is given for a signed-in person, built on the server. Both layouts that frame a page
 * use it: `(protected)`'s, for every page of the app, and `(account)`'s, for the security page of a person who is signed
 * in. It never turns anybody away: it reads the person it is handed, and the layout that calls it decides what to do for
 * a person it was not handed (the `(account)` layout shows the page bare), so the security page's conformance check
 * (`second-factor-page`) can read it under a layout that must not redirect.
 *
 * The authorization scan (`authz-mutations`) does not read this file: the layouts name `frameGlueProps` and the app's
 * `authz-exemptions.mjs` admits that one name for them, so what it reads is held by `frame-glue-props.test.tsx` instead,
 * which pins every name it imports, each from its module, and its one use of `auth`, a call of `listMyOrgs`. A read of an org's data added here needs `authorize(...)`
 * in every layout that calls it, and that test changed on purpose.
 */
export async function frameGlueProps(
    user: AuthUser,
    locale: string,
): Promise<Omit<ComponentProps<typeof FrameGlue>, 'children'>> {
    const orgs = await auth.listMyOrgs()
    const menuUser = { name: user.name, email: user.email }
    // Real mode signs out through the provider's client, which also clears the session token the next page would
    // otherwise still see; simulated mode through the app's sign-out route (the glue's own menu).
    let userMenu: ReactNode = null
    if (!isSimulated) {
        const { RealUserMenu } = await import('@sssb/kit/adapters/real/user-menu')
        userMenu = (
            <RealUserMenu
                user={menuUser}
                signedOutHref={`/${locale}`}
                profileHref={`/${locale}/profile`}
                securityHref={`/${locale}/security`}
            />
        )
    }
    return {
        user: menuUser,
        userMenu,
        orgs,
        activeSlug: user.orgSlug,
        tenantName: findTenant(user.tenantSlug)?.name ?? user.tenantSlug,
        locale,
        operator: canInActiveOrg(user, 'approve', 'PersonalDataRequest'),
    }
}
