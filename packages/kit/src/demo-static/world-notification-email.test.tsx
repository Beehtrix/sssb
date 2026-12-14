import { loadAppMessages } from '@sssb/app-config/messages'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { appNotificationEmailHtml, notificationCopy, notificationEmailAction } from '../core/notifications'
import enFramework from '../i18n/messages/en.json'
import { mergeMessages } from '../i18n/messages'
import { useDemoWorld } from './world'

/**
 * The static demo's notification email goes through the same seam as the server's (safeinsights/sssb#623): with the
 * fixture's `notificationEmailHtml`, a job's end mails the team's admins the HTML the app's template makes of the same
 * copy, through the same escaping call (`appNotificationEmailHtml`). The server's side is
 * server-lib/notify-email.test.ts. SSSB's own twin template, which an app without the export sends, is
 * demo-static/email-html.test.ts's; this file does not run the demo without the export.
 *
 * The email's one link (safeinsights/sssb#671) is the same: the world's twins take the absolute URL the server's caller
 * passes (`options.actionUrl`), and the template is handed the `action` the shared helper builds, escaped the same way.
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

describe("the demo's notification email's one link", () => {
    const PAYLOAD = { requestId: 'r-1', expiresAt: '2026-12-19' }
    const URL_IN = 'https://app.example.test/en/profile?a=1&b=2'

    async function setup() {
        const messages = mergeMessages(enFramework, await loadAppMessages('en'))
        const world = await renderWorld(messages)
        const t = createTranslator({ locale: 'en', messages }) as unknown as (
            key: string,
            values?: Record<string, string>,
        ) => string
        const before = new Set(world.current.mail.all.map((mail) => mail.id))
        const sent = () => world.current.mail.all.filter((mail) => !before.has(mail.id))
        /** What the template makes of the same copy and the shared helper's action: what the server's send hands it. */
        const expected = (actionUrl: string | undefined) => {
            const copy = notificationCopy('personal-data.export-ready', PAYLOAD)
            const title = t('notifications.titlePersonalDataExportReady', copy.values)
            const action = notificationEmailAction(copy, actionUrl, t)
            return appNotificationEmailHtml({
                kind: 'personal-data.export-ready',
                locale: 'en',
                labels: {
                    preview: title,
                    heading: title,
                    body: t('notifications.bodyPersonalDataExportReady', copy.values),
                    footer: t('notifications.emailFooter'),
                },
                ...(action && { action }),
            })
        }
        return { world, sent, expected }
    }

    it("hands the template the same action the server's send does, escaped, from the caller's URL", async () => {
        const { world, sent, expected } = await setup()
        act(() =>
            world.current.notifyMemberOf('depot', 'fixture-lead', 'personal-data.export-ready', PAYLOAD, undefined, {
                actionUrl: URL_IN,
            }),
        )

        const mail = sent()
        expect(mail).toHaveLength(1)
        expect(mail[0]!.html).toBe(expected(URL_IN))
        // The fixture's template interpolates what it is handed as it is: the `&` of the query arrives escaped.
        expect(mail[0]!.html).toContain(
            '<a href="https://app.example.test/en/profile?a=1&amp;b=2">Open your profile</a>',
        )
    })

    it('does the same for the team-wide twin', async () => {
        const { world, sent, expected } = await setup()
        act(() =>
            world.current.notifyAdminsOf('depot', 'personal-data.export-ready', PAYLOAD, undefined, {
                actionUrl: URL_IN,
            }),
        )

        const mail = sent()
        expect(mail.length).toBeGreaterThan(0)
        for (const message of mail) expect(message.html).toBe(expected(URL_IN))
    })

    it('has no link without a URL: the demo has no public origin, so a kind sent as before stays linkless', async () => {
        const { world, sent, expected } = await setup()
        act(() => world.current.notifyMemberOf('depot', 'fixture-lead', 'personal-data.export-ready', PAYLOAD))

        expect(sent()[0]!.html).toBe(expected(undefined))
        expect(sent()[0]!.html).not.toContain('<a ')
    })

    it.each([
        ['a script URL', 'javascript:alert(1)'],
        ['a relative path', '/en/profile'],
        ['a data URL', 'data:text/html,<script>alert(1)</script>'],
        ['no URL at all', 'not a url'],
    ])('drops %s: the href must be an absolute http or https URL', async (_what, actionUrl) => {
        const { world, sent, expected } = await setup()
        act(() =>
            world.current.notifyMemberOf('depot', 'fixture-lead', 'personal-data.export-ready', PAYLOAD, undefined, {
                actionUrl,
            }),
        )

        expect(sent()[0]!.html).toBe(expected(undefined))
        expect(sent()[0]!.html).not.toContain('<a ')
        expect(sent()[0]!.html).not.toContain('javascript:')
    })

    it('keeps the escaping boundary: a URL that smuggles markup reaches the template only as escaped text', async () => {
        const { world, sent } = await setup()
        // `"` and `<` are percent-encoded by the URL parser; what is left to escape is the `&` between parameters.
        const hostile = 'https://app.example.test/p?x="><script>alert(1)</script>&y=2'
        act(() =>
            world.current.notifyMemberOf('depot', 'fixture-lead', 'personal-data.export-ready', PAYLOAD, undefined, {
                actionUrl: hostile,
            }),
        )

        const html = sent()[0]!.html
        expect(html).not.toContain('<script>')
        // Parsed, so the check holds whatever the markup's shape: no script element exists anywhere, and the link's
        // address is one attribute value that carries the hostile text without it becoming markup.
        const doc = new DOMParser().parseFromString(html, 'text/html')
        expect(doc.querySelector('script')).toBeNull()
        const links = doc.querySelectorAll('a')
        expect(links).toHaveLength(1)
        expect(links[0]!.getAttribute('href')).toContain('%3Cscript%3E')
        expect(html).toContain('&amp;y=2')
    })
})
