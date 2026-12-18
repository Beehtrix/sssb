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
import { cspNonce } from '@sssb/kit/server-lib/csp-nonce'
import { DisplayTimeZone } from '@sssb/kit/server-lib/display-time-zone'
import { ThemeProvider } from '@sssb/kit/components/theme-provider'
import { getTenantTheme } from '@sssb/kit/theme'

// Real mode mounts ClerkProvider (from the adapter layer — the only place vendor SDKs live);
// simulated mode ships zero Clerk code.
async function AuthProviders({ children, nonce }: { children: ReactNode; nonce: string | undefined }) {
    if (isSimulated) return children
    const { RealAuthProviders } = await import('@sssb/kit/adapters/real/providers')
    return <RealAuthProviders nonce={nonce}>{children}</RealAuthProviders>
}

// The mirror image: simulated mode mounts the Simulator chrome, real mode ships zero simulator client
// code — the dynamic import means the glue (and the whole panel behind it) never enters a real
// build's client bundle. The /api/simulator/* handlers still compile into the server artifact;
// their first-line 404 gate is the containment there (see docs/decision-log.md).
async function SimulatorChrome({
    locale,
    nonce,
    children,
}: {
    locale: string
    nonce: string | undefined
    children: ReactNode
}) {
    if (!isSimulated) return children
    const { SimulatorGlue } = await import('./simulator-glue')
    return (
        <SimulatorGlue locale={locale} nonce={nonce}>
            {children}
        </SimulatorGlue>
    )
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
    // The request's Content-Security-Policy nonce, where the proxy sends a policy that allows scripts by nonce (SSSB's
    // recipe docs/recipes/csp.md): the scripts this layout renders carry it. Undefined without one, which changes nothing.
    const nonce = await cspNonce()

    return (
        <html lang={locale} {...mantineHtmlProps}>
            <head>
                <ColorSchemeScript nonce={nonce} />
            </head>
            <body>
                <NextIntlClientProvider>
                    {/* The display time zone: the person's, else the team's, else params.ui.timeZone's. */}
                    <DisplayTimeZone>
                        <ThemeProvider theme={theme}>
                            <SimulatorChrome locale={locale} nonce={nonce}>
                                <AuthProviders nonce={nonce}>{children}</AuthProviders>
                            </SimulatorChrome>
                            {isDemoMode ? <DemoBadge /> : null}
                        </ThemeProvider>
                    </DisplayTimeZone>
                </NextIntlClientProvider>
            </body>
        </html>
    )
}
