import { NextIntlClientProvider } from 'next-intl'
import { StrictMode, useState, type ComponentType } from 'react'
import { DisplayTimeZoneProvider } from '../components/time-zone'
import { ThemeProvider } from '../components/theme-provider'
import { DEFAULT_LOCALE, type Locale } from '../core/locale'
import { canonicalTimeZone } from '../core/time-zone'
import enFramework from '../i18n/messages/en.json'
import esFramework from '../i18n/messages/es.json'
import { composeMessages, type MessageTree } from '../i18n/messages'
import { getTenantTheme } from '../theme'

/**
 * The static demo's entry, shipped in the kit so an app's `src/demo-static/main.tsx` and `messages.ts` are a few lines
 * rather than copies (safeinsights/sssb#114):
 *
 *     // src/demo-static/messages.ts
 *     export const MESSAGES = staticDemoMessages({ en: enApp, es: esApp })
 *
 *     // src/demo-static/main.tsx (after the app's stylesheets)
 *     createRoot(document.getElementById('root')!).render(<StaticDemo app={StaticDemoApp} messages={MESSAGES} />)
 *
 * The app renders it with its own `react-dom`, which the kit does not import.
 */

/** The app's root component in the static demo: it renders the shell (`DemoShell`) and lets the visitor switch locale. */
export type StaticDemoApp = ComponentType<{ locale: Locale; onLocaleChange: (locale: Locale) => void }>

/** SSSB's own catalog for each locale it ships copy in (`SUPPORTED_LOCALES`), imported statically for the bundle. */
const FRAMEWORK_MESSAGES: Record<Locale, MessageTree> = { en: enFramework, es: esFramework }

/** The static demo's catalogs, one for each locale the app serves. */
export type StaticDemoMessages = Partial<Record<Locale, MessageTree>>

/**
 * The static demo's catalogs: for each locale the app passes a catalog for (one for each locale it serves, its identity
 * seam's `locales`), SSSB's catalog with the app's composed over it (`composeMessages`, the app's key winning), as the
 * server's request config composes them. The framework's halves are imported statically, since a `file://` bundle
 * inlines everything.
 */
export function staticDemoMessages(app: StaticDemoMessages): StaticDemoMessages {
    const composed: StaticDemoMessages = {}
    for (const [locale, messages] of Object.entries(app) as [Locale, MessageTree | undefined][]) {
        if (messages) composed[locale] = composeMessages({ framework: FRAMEWORK_MESSAGES[locale], app: messages })
    }
    return composed
}

/** The display time zone the page's URL asks for (`?time-zone=America/Chicago`), or none. */
function urlTimeZone(): string | undefined {
    return canonicalTimeZone(new URLSearchParams(window.location.search).get('time-zone'))
}

/**
 * The app's static demo inside the providers the Next app's locale layout gives a page, in React's `StrictMode`:
 * next-intl over `messages` in the visitor's locale (the app's default locale first, `DEFAULT_LOCALE`), the display time zone, and the deployment's theme
 * (`getTenantTheme`). The display time zone has the deployment's layer alone, none by default:
 * `?time-zone=America/Chicago` in the URL sets one, to show what a deployment that sets one is like (never read from
 * `config/params.ts`, which would put every deployment parameter in the bundle).
 */
export function StaticDemo({ app, messages }: { app: StaticDemoApp; messages: StaticDemoMessages }) {
    return (
        <StrictMode>
            <Providers app={app} messages={messages} />
        </StrictMode>
    )
}

function Providers({ app: App, messages: catalogs }: { app: StaticDemoApp; messages: StaticDemoMessages }) {
    const [locale, setLocale] = useState<Locale>(DEFAULT_LOCALE)
    const [timeZone] = useState(urlTimeZone)
    const messages = catalogs[locale] ?? catalogs[DEFAULT_LOCALE]
    return (
        <NextIntlClientProvider locale={locale} {...(messages ? { messages } : {})} {...(timeZone ? { timeZone } : {})}>
            <DisplayTimeZoneProvider timeZone={timeZone}>
                <ThemeProvider theme={getTenantTheme()}>
                    <App locale={locale} onLocaleChange={setLocale} />
                </ThemeProvider>
            </DisplayTimeZoneProvider>
        </NextIntlClientProvider>
    )
}
