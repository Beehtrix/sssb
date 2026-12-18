import type { Locale } from '@sssb/kit/core/locale'
import { composeMessages, type MessageTree } from '@sssb/kit/i18n/messages'
import enFramework from '@sssb/kit/i18n/messages/en.json'
import esFramework from '@sssb/kit/i18n/messages/es.json'
import enApp from '../../messages/en.json'
import esApp from '../../messages/es.json'

// The catalogs are physically split (ADR-0012), so the static shell composes both halves as the server's request
// config does, with the app's over the framework's (a key the app's catalog holds wins). Statically imported, since a
// file:// bundle inlines everything. One entry for each locale the app serves (its identity seam's `locales`).
export const MESSAGES: Partial<Record<Locale, MessageTree>> = {
    en: composeMessages({ framework: enFramework, app: enApp }),
    es: composeMessages({ framework: esFramework, app: esApp }),
}
