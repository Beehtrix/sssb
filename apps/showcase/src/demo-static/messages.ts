import { staticDemoMessages } from '@sssb/kit/demo-static/mount'
import enApp from '../../messages/en.json'
import esApp from '../../messages/es.json'

// Each locale's framework catalog with this app's composed over it (a key the app's catalog holds wins), as the
// server's request config composes them. Statically imported, since a file:// bundle inlines everything.
export const MESSAGES = staticDemoMessages({ en: enApp, es: esApp })
