import { describe, expect, it } from 'vitest'
import { buildNotificationEmailHtml } from './email-html'

/** The static demo's notification email escapes its copy, as the server's react-email template does. */
describe('buildNotificationEmailHtml', () => {
    it('renders typed values as text, never as markup', () => {
        const html = buildNotificationEmailHtml({
            title: 'New invite',
            body: '<img src=x onerror=alert(1)>@example.test was invited',
            footer: 'Manage your notifications',
        })
        expect(html).not.toContain('<img')
        expect(html).toBe(
            '<h2>New invite</h2><p>&lt;img src=x onerror=alert(1)&gt;@example.test was invited</p>' +
                '<p>Manage your notifications</p>',
        )
    })

    it('is the same email as before when there is no link', () => {
        const labels = { title: 'T', body: 'B', footer: 'F' }
        expect(buildNotificationEmailHtml(labels, undefined)).toBe(buildNotificationEmailHtml(labels))
        expect(buildNotificationEmailHtml(labels)).not.toContain('<a ')
    })

    it("draws the kind's one link between the body and the footer, with its label and URL escaped", () => {
        const html = buildNotificationEmailHtml(
            { title: 'T', body: 'B', footer: 'F' },
            { href: 'https://app.example.test/en/profile?a=1&b="2"', label: 'Open <your> profile' },
        )
        expect(html).toContain('<a href="https://app.example.test/en/profile?a=1&amp;b=&quot;2&quot;"')
        expect(html).toContain('>Open &lt;your&gt; profile</a>')
        expect(html).not.toContain('<your>')
        expect(html.indexOf('<p>B</p>')).toBeLessThan(html.indexOf('<a '))
        expect(html.indexOf('<a ')).toBeLessThan(html.indexOf('<p>F</p>'))
    })

    it('draws a link for an uppercase scheme, as the helper accepts one', () => {
        const html = buildNotificationEmailHtml(
            { title: 'T', body: 'B', footer: 'F' },
            { href: 'HTTPS://app.example.test/x', label: 'Open' },
        )
        expect(html).toContain('<a href="HTTPS://app.example.test/x"')
    })

    it.each([
        ['a script URL', 'javascript:alert(1)'],
        ['a relative path', '/en/profile'],
        ['a protocol-relative URL', '//app.example.test/x'],
        ['a data URL', 'data:text/html,<script>alert(1)</script>'],
    ])('draws no link for %s: the href must be an absolute http or https URL', (_what, href) => {
        const html = buildNotificationEmailHtml({ title: 'T', body: 'B', footer: 'F' }, { href, label: 'Open' })
        expect(html).not.toContain('<a ')
        expect(html).not.toContain('Open')
    })
})
