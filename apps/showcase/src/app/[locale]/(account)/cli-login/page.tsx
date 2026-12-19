import { setRequestLocale } from 'next-intl/server'
import { redirect } from 'next/navigation'
import { auth, isSimulated } from '@sssb/kit/adapters/index'
import { CliLoginGlue } from './cli-login-glue'

/**
 * The command-line login's approval page. In the `(account)` group, not `(protected)`: that layout sends a signed-out
 * visitor to sign in with no way back, and the CLI's request lives in this page's query. So the page sends them itself,
 * with its whole address (path and query) as `returnTo`, and reads nothing else: its glue posts the approval.
 */
export default async function CliLoginPage({
    params,
    searchParams,
}: {
    params: Promise<{ locale: string }>
    searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
    const { locale } = await params
    setRequestLocale(locale)
    const user = await auth.getCurrentUser()
    if (!user) {
        const query = await searchParams
        const back = new URL(`/${locale}/cli-login`, 'http://same-origin.invalid')
        for (const key of ['redirect_uri', 'code_challenge', 'code_challenge_method', 'state', 'label']) {
            const value = query[key]
            if (typeof value === 'string') back.searchParams.set(key, value)
        }
        redirect(`/${locale}${auth.signInPath(back.pathname + back.search)}`)
    }
    return <CliLoginGlue locale={locale} simulated={isSimulated} team={user.orgSlug} />
}
