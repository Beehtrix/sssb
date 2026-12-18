import { setRequestLocale } from 'next-intl/server'
import { WelcomeScreen } from '@/components/welcome-screen'

// Route files are thin wrappers around router-agnostic screens (SSSB's guide, topic `ui`).
export default async function HomePage({ params }: { params: Promise<{ locale: string }> }) {
    const { locale } = await params
    setRequestLocale(locale)
    return <WelcomeScreen dashboardHref={`/${locale}/dashboard`} />
}
