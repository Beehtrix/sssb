import '@mantine/core/styles.css'
import '../styles/index.css'

import { createRoot } from 'react-dom/client'
import { StaticDemo } from '@sssb/kit/demo-static/entry'
import { StaticDemoApp } from './app'
import { MESSAGES } from './messages'

// SSSB's entry gives the app the providers the locale layout gives a page (next-intl, the display time zone, the
// theme). `?time-zone=America/Chicago` in the URL sets a display time zone, to show a deployment that sets one.
createRoot(document.getElementById('root')!).render(<StaticDemo app={StaticDemoApp} messages={MESSAGES} />)
