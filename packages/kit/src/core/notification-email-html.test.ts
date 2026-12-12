import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { notificationEmailHtml as fixtureTemplate } from '@sssb/app-config/notifications'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NotificationEmailCopy, NotificationEmailInput } from './notifications'

/**
 * An app's notification email template (`notificationEmailHtml`, safeinsights/sssb#623) is a security boundary: the
 * copy it interpolates carries what people typed, and the template does not escape it. These cases prove that the
 * only way into an app's function escapes every label and checks the link, so the function never receives raw input.
 * Each case loads the core afresh over the fixture's seam, whose template is replaced by a recorder (or removed).
 */

const HOSTILE = `<img src=x onerror="alert(1)">&'`
const ESCAPED = '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&amp;&#39;'

function copy(overrides: Partial<NotificationEmailCopy> = {}): NotificationEmailCopy {
    return {
        kind: 'docket.flagged',
        locale: 'es',
        labels: { preview: `P ${HOSTILE}`, heading: `H ${HOSTILE}`, body: `B ${HOSTILE}`, footer: `F ${HOSTILE}` },
        action: { href: 'https://app.example.test/es/profile?a=1&b=2', label: `A ${HOSTILE}` },
        ...overrides,
    }
}

/** The core over a seam whose `notificationEmailHtml` is `template` (the fixture's own when `'fixture'`). */
async function load(template: unknown) {
    vi.resetModules()
    // A mocked module throws on a missing export, so "no export" is an undefined one, which the core reads the same.
    vi.doMock('@sssb/app-config/notifications', async (importOriginal) => {
        const actual = await importOriginal<Record<string, unknown>>()
        const seam = { notificationChannels: undefined, ...actual }
        return template === 'fixture' ? seam : { ...seam, notificationEmailHtml: template }
    })
    return import('./notifications')
}

afterEach(() => {
    vi.doUnmock('@sssb/app-config/notifications')
})

describe("what an app's notification email template is handed", () => {
    it('is every label HTML-escaped, the link escaped too, and nothing raw', async () => {
        const received: NotificationEmailInput[] = []
        const core = await load((input: NotificationEmailInput) => {
            received.push(input)
            return '<p>app</p>'
        })

        expect(core.appNotificationEmailHtml(copy())).toBe('<p>app</p>')

        expect(received).toEqual([
            {
                kind: 'docket.flagged',
                locale: 'es',
                labels: {
                    preview: `P ${ESCAPED}`,
                    heading: `H ${ESCAPED}`,
                    body: `B ${ESCAPED}`,
                    footer: `F ${ESCAPED}`,
                },
                action: { href: 'https://app.example.test/es/profile?a=1&amp;b=2', label: `A ${ESCAPED}` },
            },
        ])
        // No markup character survives in anything the function can interpolate.
        const strings = [...Object.values(received[0]!.labels), received[0]!.action!.href, received[0]!.action!.label]
        for (const value of strings) expect(value).not.toMatch(/[<>"']/)
    })

    it('is frozen, so the function cannot hand a later caller something else', async () => {
        let input: NotificationEmailInput | undefined
        const core = await load((given: NotificationEmailInput) => {
            input = given
            return ''
        })
        core.appNotificationEmailHtml(copy())
        expect(Object.isFrozen(input)).toBe(true)
        expect(Object.isFrozen(input!.labels)).toBe(true)
        expect(Object.isFrozen(input!.action)).toBe(true)
    })

    it.each([
        ['a script URL', 'javascript:alert(1)'],
        ['a data URL', 'data:text/html,<script>alert(1)</script>'],
        ['a relative path', '/es/profile'],
        ['no URL at all', 'not a url'],
    ])('has no link for %s', async (_what, href) => {
        const received: NotificationEmailInput[] = []
        const core = await load((input: NotificationEmailInput) => {
            received.push(input)
            return 'x'
        })
        core.appNotificationEmailHtml(copy({ action: { href, label: 'Open' } }))
        expect(received[0]).not.toHaveProperty('action')
    })

    it('has no link when the copy has none', async () => {
        const received: NotificationEmailInput[] = []
        const core = await load((input: NotificationEmailInput) => {
            received.push(input)
            return 'x'
        })
        const withoutAction = copy()
        delete withoutAction.action
        core.appNotificationEmailHtml(withoutAction)
        expect(received[0]).not.toHaveProperty('action')
    })

    it("makes the fixture's own template render hostile copy as text", async () => {
        const core = await load('fixture')
        const html = core.appNotificationEmailHtml(copy())!
        expect(html).toContain('data-template="fixture-notification"')
        expect(html).toBe(
            fixtureTemplate({
                kind: 'docket.flagged',
                locale: 'es',
                labels: {
                    preview: `P ${ESCAPED}`,
                    heading: `H ${ESCAPED}`,
                    body: `B ${ESCAPED}`,
                    footer: `F ${ESCAPED}`,
                },
                action: { href: 'https://app.example.test/es/profile?a=1&amp;b=2', label: `A ${ESCAPED}` },
            }),
        )
        expect(html).toContain(`<p>B ${ESCAPED}</p>`)
        expect(html).not.toContain('<img')
    })
})

describe('when the sender keeps SSSB’s own template', () => {
    it('is an app with no export: nothing is called and the answer is undefined', async () => {
        const core = await load(undefined)
        expect(core.appNotificationEmailHtml(copy())).toBeUndefined()
    })

    it('is an export that is not a function', async () => {
        const core = await load('<p>a string, not a template</p>')
        expect(core.appNotificationEmailHtml(copy())).toBeUndefined()
    })

    it('is a template that throws or answers something other than a string, which onError hears of', async () => {
        const onError = vi.fn()
        const throwing = await load(() => {
            throw new Error('template bug')
        })
        expect(throwing.appNotificationEmailHtml(copy(), onError)).toBeUndefined()
        expect(onError).toHaveBeenCalledWith(new Error('template bug'))

        onError.mockClear()
        const wrongType = await load(() => 42)
        expect(wrongType.appNotificationEmailHtml(copy(), onError)).toBeUndefined()
        expect(onError).toHaveBeenCalledWith(expect.any(TypeError))
    })
})

describe("the only way into an app's template", () => {
    // The escaping holds only if nothing else hands the app's function its copy. In the kit's shipped source, the one
    // module that imports the notifications seam is the core, so `appNotificationEmailHtml` is the only caller.
    it('is the core: no other shipped kit module imports the notifications seam', () => {
        const root = join(import.meta.dirname, '..')
        const importers: string[] = []
        const walk = (dir: string) => {
            for (const entry of readdirSync(dir, { withFileTypes: true })) {
                const path = join(dir, entry.name)
                if (entry.isDirectory()) walk(path)
                else if (/\.tsx?$/.test(entry.name) && !/\.(test|stories)\.tsx?$/.test(entry.name)) {
                    if (/['"`]@sssb\/app-config\/notifications['"`]/.test(readFileSync(path, 'utf8'))) {
                        importers.push(relative(root, path))
                    }
                }
            }
        }
        walk(root)
        expect(importers).toEqual(['core/notifications.ts'])
    })
})
