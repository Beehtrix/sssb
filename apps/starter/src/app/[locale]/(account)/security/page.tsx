import type { Route } from 'next'
import { setRequestLocale } from 'next-intl/server'
import { redirect } from 'next/navigation'
import { auth, isSimulated } from '@sssb/kit/adapters/index'
import { sameOriginPath } from '@sssb/kit/core/same-origin-path'
import { SecurityGlue } from './security-glue'

/**
 * The person's own second factor: set up, remove and renew an authenticator app and its backup codes. It reads only
 * the session: everything the screen changes is the signed-in person's own, and the screen's client names no account.
 * Where the deployment requires a second factor, it also serves a person whose session lacks one
 * (`auth.pendingSecondFactor`), who is signed out to the rest of the app, and takes them on to `returnTo`. The layout
 * frames the page for a person who is signed in, and that person arrives with `returnTo` once their session counts
 * (the pending person's page was refreshed), so the screen, which mounts again inside the frame, is given it as
 * `continueTo`.
 * Real mode mounts the framework's screen over the identity provider's client; simulated mode over the Simulator's.
 */
export default async function SecurityPage({
    params,
    searchParams,
}: {
    params: Promise<{ locale: string }>
    searchParams: Promise<{ returnTo?: string }>
}) {
    const { locale } = await params
    setRequestLocale(locale)
    const user = await auth.getCurrentUser()
    const pending = user ? null : await auth.pendingSecondFactor?.()
    const person = user ?? pending
    if (!person) redirect(`/${locale}${auth.signInPath()}` as Route)
    const { returnTo } = await searchParams
    // Where `returnTo` says the person is going: a path on this origin, but not this page, whose Continue would stay here.
    const named = sameOriginPath(returnTo)
    const wayOn = named === null || named.split(/[?#]/, 1)[0] === `/${locale}/security` ? undefined : named
    // Only a pending person is on the way somewhere: a path on this origin, else the dashboard. The address carries it,
    // so that once their session counts the page, framed and mounted again, still offers the way on (`continueTo`). The
    // dashboard's path is checked as `returnTo` is, so an address it would not pass never sends the page to itself.
    const home = `/${locale}/dashboard`
    if (pending && wayOn === undefined && sameOriginPath(home) !== null) {
        redirect(`/${locale}/security?returnTo=${encodeURIComponent(home)}` as Route)
    }
    const target = pending ? (wayOn ?? home) : undefined
    // A signed-in person may be on the way back from here: the same path check, and no default, since nothing says so.
    const continueTo = user ? wayOn : undefined
    // Their own state, passed through as the adapter gives it: the screen reads an absent one as no factor.
    if (!isSimulated) {
        const { RealPendingSecurityScreen } = await import('@sssb/kit/adapters/real/pending-security-screen')
        return (
            <RealPendingSecurityScreen
                initial={person.secondFactor}
                returnTo={target}
                signInHref={`/${locale}/signin`}
                homeHref={`/${locale}/dashboard`}
                continueTo={continueTo}
            />
        )
    }
    return <SecurityGlue initial={person.secondFactor} returnTo={target} continueTo={continueTo} locale={locale} />
}
