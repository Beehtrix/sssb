import { describe, expect, it } from 'vitest'
import { type NotificationCopy, notificationCopy, notificationEmailAction } from './notifications'

/**
 * The email's one link (safeinsights/sssb#671): a kind's `actionKey` and the caller's absolute URL make the `action` both
 * senders hand the template, the server's (`server-lib/notify.ts`) and the static demo's (`demo-static/world.ts`).
 * One helper builds it for both, so the two cannot differ in which kinds have a link, which URLs are one, or which
 * catalog key labels it.
 */

/** A translator that echoes the key and values, so what the helper asked for is what the label says. */
const t = (key: string, values?: Record<string, string>) =>
    `${key}${values ? ` ${Object.values(values).join(' ')}` : ''}`

const URL_OK = 'https://app.example.test/en/profile?a=1&b=2'

function copyWith(overrides: Partial<NotificationCopy> = {}): NotificationCopy {
    return {
        titleKey: 'title',
        bodyKey: 'body',
        smsKey: 'sms',
        subjectKey: 'subject',
        values: { n: '3' },
        actionKey: 'actionOpen',
        ...overrides,
    }
}

/** A kind whose copy has no link. */
function copyWithoutAction(): NotificationCopy {
    const copy = copyWith()
    delete copy.actionKey
    return copy
}

describe('notificationEmailAction', () => {
    it("labels the link with the copy's actionKey in the kind's namespace, with the copy's values", () => {
        expect(notificationEmailAction(copyWith({ namespace: 'appNotifications' }), URL_OK, t)).toEqual({
            href: URL_OK,
            label: 'appNotifications.actionOpen 3',
        })
    })

    it("falls back to the framework's namespace, as the server's send does", () => {
        const copy = notificationCopy('personal-data.export-ready', { requestId: 'r-1', expiresAt: '2026-12-19' })
        expect(copy.namespace).toBe('notifications')
        expect(notificationEmailAction(copy, URL_OK, t)).toEqual({
            href: URL_OK,
            label: 'notifications.actionPersonalDataExportReady 2026-12-19',
        })
        // A copy that has not been through `notificationCopy` has no namespace yet: the framework's.
        expect(notificationEmailAction(copyWith(), URL_OK, t)?.label).toBe('notifications.actionOpen 3')
    })

    it('hands the URL on as the platform parses it, so every consumer sees the one URL', () => {
        expect(notificationEmailAction(copyWith(), 'https://app.example.test', t)?.href).toBe(
            'https://app.example.test/',
        )
        expect(notificationEmailAction(copyWith(), ' HTTPS://App.Example.test/a b\t', t)?.href).toBe(
            'https://app.example.test/a%20b',
        )
        expect(notificationEmailAction(copyWith(), 'https:app.example.test', t)?.href).toBe('https://app.example.test/')
    })

    it('has no link for a kind whose copy has no actionKey', () => {
        expect(notificationEmailAction(copyWithoutAction(), URL_OK, t)).toBeUndefined()
    })

    it('has no link when the caller gave no URL', () => {
        expect(notificationEmailAction(copyWith(), undefined, t)).toBeUndefined()
        expect(notificationEmailAction(copyWith(), '', t)).toBeUndefined()
    })

    it.each([
        ['a script URL', 'javascript:alert(1)'],
        ['a data URL', 'data:text/html,<script>alert(1)</script>'],
        ['a relative path', '/en/profile'],
        ['a protocol-relative URL', '//app.example.test/en/profile'],
        ['an ftp URL', 'ftp://app.example.test/file'],
        ['no URL at all', 'not a url'],
    ])('drops %s: the link must be an absolute http or https URL', (_what, href) => {
        expect(notificationEmailAction(copyWith(), href, t)).toBeUndefined()
    })

    it('never asks the translator for a label it will not use', () => {
        const asked: string[] = []
        const spy = (key: string) => (asked.push(key), key)
        notificationEmailAction(copyWith(), 'javascript:alert(1)', spy)
        notificationEmailAction(copyWithoutAction(), URL_OK, spy)
        expect(asked).toEqual([])
    })

    it('refuses a URL with a user name or password in it, which reads as one host and goes to another', () => {
        for (const href of [
            'https://app.example.test@elsewhere.example.test/',
            'https://user:pass@app.example.test/x',
        ]) {
            expect(notificationEmailAction(copyWith(), href, t), href).toBeUndefined()
        }
    })

    it('tells its caller when it refuses a URL it was given, and only then', () => {
        let refused = 0
        const onRefused = () => void (refused += 1)
        notificationEmailAction(copyWith(), '/en/profile', t, onRefused)
        expect(refused).toBe(1)
        notificationEmailAction(copyWith(), URL_OK, t, onRefused)
        notificationEmailAction(copyWith(), undefined, t, onRefused)
        notificationEmailAction(copyWithoutAction(), '/en/profile', t, onRefused)
        expect(refused).toBe(1)
    })
})
