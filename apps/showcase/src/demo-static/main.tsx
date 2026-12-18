import '@mantine/core/styles.css'
import '../styles/index.css'

import { NextIntlClientProvider } from 'next-intl'
import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { DisplayTimeZoneProvider } from '@sssb/kit/components/time-zone'
import { DEFAULT_LOCALE, type Locale } from '@sssb/kit/core/locale'
import { canonicalTimeZone } from '@sssb/kit/core/time-zone'
import { ThemeProvider } from '@sssb/kit/components/theme-provider'
import { getTenantTheme } from '@sssb/kit/theme'
import { StaticDemoApp } from './app'
import { MESSAGES } from './messages'

// The display time zone: with no server, the static demo has the deployment's layer alone, none by default, as in
// `config/params.ts`. `?time-zone=America/Chicago` in the URL sets one, to show what a deployment that sets one is like.
// (Not read from `config/params.ts`: the bundle would then carry every deployment parameter.)
const TIME_ZONE = canonicalTimeZone(new URLSearchParams(window.location.search).get('time-zone'))

function Root() {
    const [locale, setLocale] = useState<Locale>(DEFAULT_LOCALE)
    const messages = MESSAGES[locale] ?? MESSAGES[DEFAULT_LOCALE]
    return (
        <NextIntlClientProvider
            locale={locale}
            {...(messages ? { messages } : {})}
            {...(TIME_ZONE ? { timeZone: TIME_ZONE } : {})}
        >
            <DisplayTimeZoneProvider timeZone={TIME_ZONE}>
                <ThemeProvider theme={getTenantTheme()}>
                    <StaticDemoApp locale={locale} onLocaleChange={setLocale} />
                </ThemeProvider>
            </DisplayTimeZoneProvider>
        </NextIntlClientProvider>
    )
}

createRoot(document.getElementById('root')!).render(
    <StrictMode>
        <Root />
    </StrictMode>,
)
