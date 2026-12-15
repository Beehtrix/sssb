import '@mantine/core/styles.css'
import '@/styles/index.css'

import { ColorSchemeScript, mantineHtmlProps } from '@mantine/core'
import { hasLocale, NextIntlClientProvider } from 'next-intl'
import { setRequestLocale } from 'next-intl/server'
import { notFound } from 'next/navigation'
import type { ReactNode } from 'react'
import { auth, isDemoMode, isSimulated } from '@sssb/kit/adapters/index'
import { DemoBadge } from '@sssb/kit/components/demo-badge'
import { routing } from '@sssb/kit/i18n/routing'
import { DisplayTimeZone } from '@sssb/kit/server-lib/display-time-zone'
import { ThemeProvider } from '@sssb/kit/components/theme-provider'
import { getTenantTheme } from '@sssb/kit/theme'

// Real mode mounts ClerkProvider (from the adapter layer — the only place vendor SDKs live);
// simulated mode ships zero Clerk code.
async function AuthProviders({ children }: { children: ReactNode }) {
    if (isSimulated) return children
    const { RealAuthProviders } = await import('@sssb/kit/adapters/real/providers')
    return <RealAuthProviders>{children}</RealAuthProviders>
}

// The mirror image: simulated mode mounts the Simulator chrome, real mode ships zero simulator client
// code — the dynamic import means the glue (and the whole panel behind it) never enters a real
// build's client bundle. The /api/simulator/* handlers still compile into the server artifact;
// their first-line 404 gate is the containment there (see docs/decision-log.md).
async function SimulatorChrome({ locale, children }: { locale: string; children: ReactNode }) {
    if (!isSimulated) return children
    const { SimulatorGlue } = await import('./simulator-glue')
    return <SimulatorGlue locale={locale}>{children}</SimulatorGlue>
}

export const metadata = {
    title: 'Northwind Support',
}

export function generateStaticParams() {
    return routing.locales.map((locale) => ({ locale }))
}

export default async function LocaleLayout({
    children,
    params,
}: {
    children: ReactNode
    params: Promise<{ locale: string }>
}) {
    const { locale } = await params
    if (!hasLocale(routing.locales, locale)) notFound()
    setRequestLocale(locale)

    // The theming seam for real (ADR-0005): the ACTIVE tenant drives the theme, so switching
    // tenants restyles the whole app. A signed-out page has no tenant: it takes the deployment's theme
    // (`params.ui.theme`), else the first seeded tenant's.
    const user = await auth.getCurrentUser()
    const theme = getTenantTheme(user?.tenantSlug)

    return (
        <html lang={locale} {...mantineHtmlProps}>
            <head>
                <ColorSchemeScript />
            </head>
            <body>
                <NextIntlClientProvider>
                    {/* The display time zone: the person's, else the team's, else params.ui.timeZone's. */}
                    <DisplayTimeZone>
                        <ThemeProvider theme={theme}>
                            <SimulatorChrome locale={locale}>
                                <AuthProviders>{children}</AuthProviders>
                            </SimulatorChrome>
                            {isDemoMode ? <DemoBadge /> : null}
                        </ThemeProvider>
                    </DisplayTimeZone>
                </NextIntlClientProvider>
            </body>
        </html>
    )
}
