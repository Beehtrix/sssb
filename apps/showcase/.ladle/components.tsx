import '@mantine/core/styles.css'
import '../src/styles/index.css'

import type { GlobalProvider } from '@ladle/react'
import { ThemeProvider } from '@sssb/kit/components/theme-provider'
import { NextIntlClientProvider } from 'next-intl'
import { composeMessages } from '@sssb/kit/i18n/messages'
import enFramework from '@sssb/kit/i18n/messages/en.json'
import { DEFAULT_TENANT_SLUG, getTenantTheme } from '@sssb/kit/theme'
import enApp from '../messages/en.json'

// Stories come from both halves of the repo, so the workshop gets the COMPOSED catalog (the app's over the
// framework's) — the same composition the server and the static demo do (ADR-0012).
const messages = composeMessages({ framework: enFramework, app: enApp })

export const Provider: GlobalProvider = ({ children }) => (
    <NextIntlClientProvider locale="en" messages={messages}>
        <ThemeProvider theme={getTenantTheme(DEFAULT_TENANT_SLUG)}>{children}</ThemeProvider>
    </NextIntlClientProvider>
)
