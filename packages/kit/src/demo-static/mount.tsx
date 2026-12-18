import { NextIntlClientProvider } from 'next-intl'
import { StrictMode, useState, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { DisplayTimeZoneProvider } from '../components/time-zone'
import { ThemeProvider } from '../components/theme-provider'
import type { Locale } from '../core/locale'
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
 *     mountStaticDemo(StaticDemoApp, MESSAGES)
 */

/** The app's root component in the static demo: it renders the shell (`DemoShell`) and lets the visitor switch locale. */
export type StaticDemoRoot = ComponentType<{ locale: Locale; onLocaleChange: (locale: Locale) => void }>

/**
 * The static demo's catalogs: each locale's framework catalog with the app's composed over it (`composeMessages`, the
 * app's key winning), as the server's request config composes them. The framework's halves are imported statically,
 * since a `file://` bundle inlines everything.
 */
export function staticDemoMessages(app: Record<Locale, MessageTree>): Record<Locale, MessageTree> {
    return {
        en: composeMessages({ framework: enFramework, app: app.en }),
        es: composeMessages({ framework: esFramework, app: app.es }),
    }
}

/**
 * Renders the app's static demo into `#root`, inside the providers the Next app's locale layout gives a page: next-intl
 * over `messages` in the visitor's locale, the display time zone, and the deployment's theme (`getTenantTheme`). The
 * display time zone has the deployment's layer alone, none by default: `?time-zone=America/Chicago` in the URL sets one,
 * to show what a deployment that sets one is like (never read from `config/params.ts`, which would put every deployment
 * parameter in the bundle). Import the app's stylesheets (`@mantine/core/styles.css`, then its own) before calling it.
 */
export function mountStaticDemo(App: StaticDemoRoot, messages: Record<Locale, MessageTree>): void {
    const timeZone = canonicalTimeZone(new URLSearchParams(window.location.search).get('time-zone'))
    function Root() {
        const [locale, setLocale] = useState<Locale>('en')
        return (
            <NextIntlClientProvider locale={locale} messages={messages[locale]} {...(timeZone ? { timeZone } : {})}>
                <DisplayTimeZoneProvider timeZone={timeZone}>
                    <ThemeProvider theme={getTenantTheme()}>
                        <App locale={locale} onLocaleChange={setLocale} />
                    </ThemeProvider>
                </DisplayTimeZoneProvider>
            </NextIntlClientProvider>
        )
    }
    const root = document.getElementById('root')
    if (!root) throw new Error('the static demo has no #root element to render into')
    createRoot(root).render(
        <StrictMode>
            <Root />
        </StrictMode>,
    )
}
