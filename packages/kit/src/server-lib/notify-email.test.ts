import { render } from '@react-email/render'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NotificationEmail } from '../email/templates/notification-email'
import type { Membership } from '../ports/auth'
import type { DbPort } from '../ports/db'
import type { EmailMessage } from '../ports/email'

/**
 * The server's notification email (safeinsights/sssb#623): with the seam's `notificationEmailHtml` (the fixture
 * registers one) its HTML part is the app's, made from escaped copy, and its plain-text part is still SSSB's; without
 * the export, or with a template that fails, it is exactly what SSSB's template sends. The email channel runs inline
 * here, the translator echoes its key and values, and the preferences read and the in-app row are stubbed out: what is
 * asserted is the message the email port is handed.
 */

vi.mock('./defer', () => ({ deferAfterResponse: async (_label: string, fn: () => Promise<void>) => fn() }))
vi.mock('next-intl/server', () => ({
    getTranslations:
        async ({ locale }: { locale: string }) =>
        (key: string, values?: Record<string, string>) =>
            `${locale}:${key}${values ? ` ${Object.values(values).join(' ')}` : ''}`,
}))
vi.mock('../db/notifications', () => ({ readPrefRows: async () => [], insertNotification: async () => undefined }))

const HOSTILE_LABEL = '<script>alert("x")</script>'
const MEMBER: Membership = {
    id: 'fixture-recipient',
    email: 'recipient@example.test',
    name: 'Recipient',
    role: 'admin',
    status: 'active',
} as Membership

/** Sends one `docket.flagged` email (its label is `label`) through a fresh notify over the seam `template` makes. */
async function sendOne(
    template: 'fixture' | unknown,
    label = HOSTILE_LABEL,
    notice?: {
        kind: 'personal-data.export-ready'
        payload: { requestId: string; expiresAt: string }
        actionUrl: string
    },
) {
    vi.resetModules()
    vi.doMock('@sssb/app-config/notifications', async (importOriginal) => {
        const actual = await importOriginal<Record<string, unknown>>()
        const seam = { notificationChannels: undefined, ...actual }
        return template === 'fixture' ? seam : { ...seam, notificationEmailHtml: template }
    })
    const { notifyMember } = await import('./notify')
    const sent: EmailMessage[] = []
    const reached = await notifyMember(
        {
            db: {} as DbPort,
            email: { send: async (message: EmailMessage) => void sent.push(message) },
            sms: async () => undefined,
            resolveLocale: () => 'es',
        },
        {
            members: [MEMBER],
            tenantId: 'tenant',
            orgId: 'org',
            recipientUserId: MEMBER.id,
            ...(notice ?? { kind: 'docket.flagged', payload: { docketId: 'd-1', label, orgName: 'Depot' } }),
        },
    )
    expect(reached).toBe(true)
    expect(sent).toHaveLength(1)
    return sent[0]!
}

/** What SSSB's own template makes of the same copy (the translator above, in `es`). */
function sssbTemplate(label = HOSTILE_LABEL) {
    return NotificationEmail({
        labels: {
            preview: `es:appNotifications.titleDocketFlagged ${label} Depot`,
            heading: `es:appNotifications.titleDocketFlagged ${label} Depot`,
            body: `es:appNotifications.bodyDocketFlagged ${label} Depot`,
            footer: 'es:notifications.emailFooter',
        },
    })
}

afterEach(() => {
    vi.doUnmock('@sssb/app-config/notifications')
    vi.restoreAllMocks()
})

describe("the server's notification email with the app's template", () => {
    it("sends the app's HTML, with the copy escaped, and SSSB's plain text", async () => {
        const message = await sendOne('fixture')

        expect(message.html).toContain('data-template="fixture-notification"')
        expect(message.html).toContain('data-kind="docket.flagged"')
        expect(message.html).toContain('<html lang="es">')
        expect(message.html).toContain(
            '<p>es:appNotifications.bodyDocketFlagged &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; Depot</p>',
        )
        expect(message.html).not.toContain('<script>')
        expect(message.text).toBe(await render(sssbTemplate(), { plainText: true }))
        expect(message.subject).toBe(`es:appNotifications.subjectDocketFlagged ${HOSTILE_LABEL} Depot`)
    })

    it("hands the template the kind's one link: the caller's URL escaped, the label from the copy's actionKey", async () => {
        const received: Array<{ action?: { href: string; label: string } }> = []
        await sendOne(
            (input: { action?: { href: string; label: string } }) => {
                received.push(input)
                return '<p>app</p>'
            },
            undefined,
            {
                kind: 'personal-data.export-ready',
                payload: { requestId: 'r-1', expiresAt: '2026-12-19' },
                actionUrl: 'https://app.example.test/es/profile?a=1&b=2',
            },
        )
        // The static demo's twin hands its template this action too, over the demo's real translator
        // (demo-static/world-notification-email.test.tsx); only the label's wording differs, with the translator.
        expect(received[0]!.action).toEqual({
            href: 'https://app.example.test/es/profile?a=1&amp;b=2',
            label: 'es:notifications.actionPersonalDataExportReady 2026-12-19',
        })
    })

    it.each([
        ['a script URL', 'javascript:alert(1)'],
        ['a relative path', '/es/profile'],
    ])('hands the template no link for %s', async (_what, actionUrl) => {
        const received: unknown[] = []
        await sendOne(
            (input: unknown) => {
                received.push(input)
                return '<p>app</p>'
            },
            undefined,
            { kind: 'personal-data.export-ready', payload: { requestId: 'r-1', expiresAt: '2026-12-19' }, actionUrl },
        )
        expect(received[0]).not.toHaveProperty('action')
    })

    it('says once, by kind and never by the URL, when a link it was asked for is refused', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        const actionUrl = '/es/profile?token=s3cret'
        await sendOne(() => '<p>app</p>', undefined, {
            kind: 'personal-data.export-ready',
            payload: { requestId: 'r-1', expiresAt: '2026-12-19' },
            actionUrl,
        })
        const said = warn.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('actionUrl'))
        expect(said).toEqual([expect.stringContaining('"personal-data.export-ready"')])
        expect(said.join('')).not.toContain('s3cret')
    })

    it("gives every admin the kind's one link, as it gives the one member", async () => {
        vi.resetModules()
        const received: Array<{ action?: { href: string } }> = []
        vi.doMock('@sssb/app-config/notifications', async (importOriginal) => {
            const actual = await importOriginal<Record<string, unknown>>()
            return {
                notificationChannels: undefined,
                ...actual,
                notificationEmailHtml: (input: { action?: { href: string } }) => {
                    received.push(input)
                    return '<p>app</p>'
                },
            }
        })
        const { notifyAdmins } = await import('./notify')
        const sent: EmailMessage[] = []
        const second: Membership = { ...MEMBER, id: 'fixture-second', email: 'second@example.test' } as Membership
        const reached = await notifyAdmins(
            {
                db: {} as DbPort,
                email: { send: async (message: EmailMessage) => void sent.push(message) },
                sms: async () => undefined,
                resolveLocale: () => 'es',
            },
            {
                members: [MEMBER, second],
                tenantId: 'tenant',
                orgId: 'org',
                kind: 'personal-data.export-ready',
                payload: { requestId: 'r-1', expiresAt: '2026-12-19' },
                actionUrl: 'https://app.example.test/es/profile',
            },
        )
        expect(reached).toBe(2)
        expect(sent).toHaveLength(2)
        expect(received.map((input) => input.action?.href)).toEqual([
            'https://app.example.test/es/profile',
            'https://app.example.test/es/profile',
        ])
    })

    it('hands the template only escaped copy, whatever the payload holds', async () => {
        const received: unknown[] = []
        await sendOne((input: unknown) => {
            received.push(input)
            return '<p>app</p>'
        })
        expect(received).toHaveLength(1)
        expect(JSON.stringify(received[0])).not.toMatch(/<|>|\\"|'/)
    })
})

describe("the server's notification email with SSSB's template", () => {
    it('is exactly what it sends today for an app with no export', async () => {
        const message = await sendOne(undefined)
        expect(message.html).toBe(await render(sssbTemplate()))
        expect(message.text).toBe(await render(sssbTemplate(), { plainText: true }))
    })

    it('carries SSSB’s link for a kind with one, as before', async () => {
        const href = 'https://app.example.test/es/profile'
        const message = await sendOne(undefined, '', {
            kind: 'personal-data.export-ready',
            payload: { requestId: 'r-1', expiresAt: '2026-12-19' },
            actionUrl: href,
        })
        const title = 'es:notifications.titlePersonalDataExportReady 2026-12-19'
        const template = NotificationEmail({
            labels: {
                preview: title,
                heading: title,
                body: 'es:notifications.bodyPersonalDataExportReady 2026-12-19',
                footer: 'es:notifications.emailFooter',
            },
            action: { href, label: 'es:notifications.actionPersonalDataExportReady 2026-12-19' },
        })
        expect(message.html).toBe(await render(template))
        expect(message.html).toContain(href)
    })

    it.each([
        ['a script URL', 'javascript:alert(1)'],
        ['a relative path', '/es/profile'],
    ])('draws no link for %s, as the app’s template is handed none', async (_what, actionUrl) => {
        const message = await sendOne(undefined, '', {
            kind: 'personal-data.export-ready',
            payload: { requestId: 'r-1', expiresAt: '2026-12-19' },
            actionUrl,
        })
        const title = 'es:notifications.titlePersonalDataExportReady 2026-12-19'
        const withoutLink = NotificationEmail({
            labels: {
                preview: title,
                heading: title,
                body: 'es:notifications.bodyPersonalDataExportReady 2026-12-19',
                footer: 'es:notifications.emailFooter',
            },
        })
        expect(message.html).toBe(await render(withoutLink))
        expect(message.html).not.toContain(actionUrl)
    })

    it('is what it sends when the app’s template throws, with a warning naming the kind', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        const message = await sendOne(() => {
            throw new Error('template bug')
        })
        expect(message.html).toBe(await render(sssbTemplate()))
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('"docket.flagged"'))
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('Error: template bug'))
    })
})
