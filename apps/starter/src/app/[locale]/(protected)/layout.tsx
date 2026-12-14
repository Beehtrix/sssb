import { setRequestLocale } from 'next-intl/server'
import { redirect } from 'next/navigation'
import type { ReactNode } from 'react'
import { auth } from '@sssb/kit/adapters/index'
import { FrameGlue } from './frame-glue'
import { frameGlueProps } from './frame-glue-props'

/**
 * Everything in this group requires a signed-in user; signed-out visitors go to /signin.
 *
 * Deliberately shorter than SSSB's reference app's: no access-gate evaluation, because this app seeds no
 * agreements and registers no gates. The capability is not removed — it is simply unused, and an
 * unused capability needs no scaffolding (ADR-0012).
 */
export default async function ProtectedLayout({
    children,
    params,
}: {
    children: ReactNode
    params: Promise<{ locale: string }>
}) {
    const { locale } = await params
    setRequestLocale(locale)

    const user = await auth.getCurrentUser()
    if (!user) redirect(`/${locale}${auth.signInPath()}`)

    // The app's page frame around the page, the same one the static demo renders (`src/components/app-frame.tsx`). What
    // it is given is built by the helper the `(account)` layout shares, for the security page of a signed-in person.
    return <FrameGlue {...await frameGlueProps(user, locale)}>{children}</FrameGlue>
}
