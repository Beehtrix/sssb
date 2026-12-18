import '@mantine/core/styles.css'
import '../styles/index.css'

import { mountStaticDemo } from '@sssb/kit/demo-static/mount'
import { StaticDemoApp } from './app'
import { MESSAGES } from './messages'

// SSSB's entry renders the app inside the providers the locale layout gives a page (next-intl, the display time zone,
// the theme). `?time-zone=America/Chicago` in the URL sets a display time zone, to show a deployment that sets one.
mountStaticDemo(StaticDemoApp, MESSAGES)
