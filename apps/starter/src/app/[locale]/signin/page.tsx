import type { Route } from 'next'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { redirect } from 'next/navigation'
import { auth, isSimulated } from '@sssb/kit/adapters/index'
import { listAllPeople } from '@sssb/kit/adapters/fake/auth'
import { SignInScreen } from '@sssb/kit/components/auth/sign-in-screen'
import { sameOriginPath } from '@sssb/kit/core/same-origin-path'
import { findTenant } from '@/seed'
import { SimulatedAccountRefused, SimulatedSignInPicker } from '@sssb/kit/components/auth/simulated-sign-in'

// Legal links (terms, privacy notice, copyright) are yours to add: give every `SignInScreen` below
// `legal={<LegalLinks />}`, a `'use client'` component of your own under `src/components`, and the same to `DemoShell` in
// `src/demo-static/app.tsx`. Nothing renders without it.
export default async function SignInPage({
    params,
    searchParams,
}: {
    params: Promise<{ locale: string }>
    searchParams: Promise<{ returnTo?: string }>
}) {
    const { locale } = await params
    setRequestLocale(locale)
    const { returnTo } = await searchParams
    // Only a path on this origin, normalised (a browser reads `/\\host` or `/<tab>/host` as another origin, which a
    // prefix check lets through); anything else falls back to the dashboard.
    const target = (sameOriginPath(returnTo) ?? `/${locale}/dashboard`) as Route

    if (await auth.getCurrentUser()) redirect(target)
    const refusal = await auth.refusal?.()
    // Signed in, and short only of the second factor the deployment requires: the security page is where they set one
    // up, or sign in again with it.
    if (refusal?.reason === 'second-factor-required') {
        redirect(`/${locale}/security?returnTo=${encodeURIComponent(target)}` as Route)
    }
    // Signed in to the identity provider but refused here (an account of another tenant): say why, and let the person
    // choose to sign out, rather than show a sign-in form they are already past.
    if (refusal) {
        // Real mode signs out through the provider's client, which also clears the session token the page would
        // otherwise still see; simulated mode through the app's sign-out route.
        if (isSimulated) return <SignInScreen body={<SimulatedAccountRefused reason={refusal.reason} />} />
        const { RealAccountRefused } = await import('@sssb/kit/adapters/real/account-refused-form')
        return <SignInScreen body={<RealAccountRefused reason={refusal.reason} />} />
    }

    if (!isSimulated) {
        const [{ RealSignInForm }, t] = await Promise.all([
            import('@sssb/kit/adapters/real/sign-in-form'),
            getTranslations('auth'),
        ])
        const labels = {
            email: t('emailLabel'),
            password: t('passwordLabel'),
            submit: t('signInButton'),
            genericError: t('signInError'),
        }
        return <SignInScreen body={<RealSignInForm returnTo={target} labels={labels} />} />
    }

    // A person with no membership has no role to sign in as, so the picker leaves them out.
    const people = listAllPeople().flatMap((p) => {
        const membership = p.memberships[0]
        if (!membership) return []
        return [
            {
                id: p.id,
                name: p.name,
                role: membership.role,
                tenantName: findTenant(p.tenantSlug)?.name ?? p.tenantSlug,
            },
        ]
    })
    return <SignInScreen body={<SimulatedSignInPicker people={people} returnTo={target} />} />
}
