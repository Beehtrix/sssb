import { loadAppMessages } from '@sssb/app-config/messages'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { appNotificationEmailHtml } from '../core/notifications'
import enFramework from '../i18n/messages/en.json'
import { mergeMessages } from '../i18n/messages'
import { useDemoWorld } from './world'

/**
 * The static demo's notification email goes through the same seam as the server's (safeinsights/sssb#623): with the
 * fixture's `notificationEmailHtml`, a job's end mails the team's admins the HTML the app's template makes of the same
 * copy, through the same escaping call (`appNotificationEmailHtml`). The server's side is
 * server-lib/notify-email.test.ts. SSSB's own twin template, which an app without the export sends, is
 * demo-static/email-html.test.ts's; this file does not run the demo without the export.
 */

type World = ReturnType<typeof useDemoWorld>

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
})

async function renderWorld(messages: Record<string, unknown>): Promise<{ current: World }> {
    const result = {} as { current: World }
    function Probe() {
        result.current = useDemoWorld({})
        return null
    }
    // React only flushes `act` updates in an environment that declares itself a test environment.
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const root = createRoot(document.createElement('div'))
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={messages}>
                <Probe />
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    return result
}

describe("the demo's notification email with the app's template", () => {
    it("is the app's HTML of the same copy the server's send hands it", async () => {
        const messages = mergeMessages(enFramework, await loadAppMessages('en'))
        const world = await renderWorld(messages)
        act(() => world.current.signIn('fixture-lead'))
        const before = new Set(world.current.mail.all.map((mail) => mail.id))

        act(() => world.current.startJob('export-dockets'))

        const sent = world.current.mail.all.filter((mail) => !before.has(mail.id))
        expect(sent.length).toBeGreaterThan(0)
        // The demo's catalog is untyped here, so the translator is too.
        const t = createTranslator({ locale: 'en', messages }) as unknown as (
            key: string,
            values?: Record<string, string>,
        ) => string
        const title = t('notifications.titleJobCompleted', { jobKind: 'export-dockets' })
        const expected = appNotificationEmailHtml({
            kind: 'job.completed',
            locale: 'en',
            labels: {
                preview: title,
                heading: title,
                body: t('notifications.bodyJobCompleted', { jobKind: 'export-dockets' }),
                footer: t('notifications.emailFooter'),
            },
        })
        expect(expected).toContain('data-template="fixture-notification"')
        for (const mail of sent) expect(mail.html).toBe(expected)
    })
})
