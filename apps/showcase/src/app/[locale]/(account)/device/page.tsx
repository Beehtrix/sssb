import { setRequestLocale } from 'next-intl/server'
import { redirect } from 'next/navigation'
import { auth, isSimulated } from '@sssb/kit/adapters/index'
import { DeviceGlue } from './device-glue'

/**
 * The device login's page: a person signed in types the code their terminal shows. In the `(account)` group, as the
 * command-line login's page is. It takes no query and carries none through sign-in: the code is typed, never read
 * from the address, so no link can bring one.
 */
export default async function DevicePage({ params }: { params: Promise<{ locale: string }> }) {
    const { locale } = await params
    setRequestLocale(locale)
    const user = await auth.getCurrentUser()
    if (!user) redirect(`/${locale}${auth.signInPath(`/${locale}/device`)}`)
    return <DeviceGlue locale={locale} simulated={isSimulated} team={user.orgSlug} />
}
