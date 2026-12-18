import { staticDemoMessages } from '@sssb/kit/demo-static/entry'
import enApp from '../../messages/en.json'
import esApp from '../../messages/es.json'

// Each locale's framework catalog with this app's composed over it (a key the app's catalog holds wins), as the
// server's request config composes them. Statically imported, since a file:// bundle inlines everything. One entry for
// each locale the app serves (its identity seam's `locales`).
export const MESSAGES = staticDemoMessages({ en: enApp, es: esApp })
