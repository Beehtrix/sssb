import { setRequestLocale } from 'next-intl/server'
import type { ReactNode } from 'react'
import { auth } from '@sssb/kit/adapters/index'
import { FrameGlue } from '../(protected)/frame-glue'
import { frameGlueProps } from '../(protected)/frame-glue-props'

/**
 * The pages a person reaches about their own account whether or not they are a user yet. It turns nobody away: where
 * the deployment requires a second factor (`params.auth.secondFactor`), a person whose session lacks one is signed out
 * to the rest of the app, and the security page here is where they set one up. A layout that redirected them, the
 * (protected) group's, would send them round to sign in and back for ever. Each page decides for itself.
 *
 * A person who is signed in gets the app's page frame around the page, as in `(protected)`; a session pending a second
 * factor, and anybody else, gets the page bare. That is the difference between them and no more: this layout never
 * redirects, refuses, or reads who may use the app (`second-factor-page`, the conformance check, holds it there), and
 * the frame's parts come from the helper `(protected)` uses too (`frame-glue-props.tsx`). A pending session that passes
 * its factor on this page is then signed in, so the frame appears around a page that mounts again: the page hands the
 * screen where the person was going (`continueTo`) for that.
 */
export default async function AccountLayout({
    children,
    params,
}: {
    children: ReactNode
    params: Promise<{ locale: string }>
}) {
    const { locale } = await params
    setRequestLocale(locale)
    const user = await auth.getCurrentUser()
    if (!user) return children
    return <FrameGlue {...await frameGlueProps(user, locale)}>{children}</FrameGlue>
}
