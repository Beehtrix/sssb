import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AuditListItem, AuditListQuery } from '../core/audit-list'
import enFramework from '../i18n/messages/en.json'
import { mergeMessages, type MessageTree } from '../i18n/messages'
import { AuditListScreen } from './audit-list-screen'

// The audit list's screen (safeinsights/sssb#473): what it says for each row, what the filters hand back, and what it
// never shows. The server's page is `server-lib/audit-list-page.test.ts`'s to prove.

const APP: MessageTree = {
    auditActions: { docket: { created: 'filed a docket' } },
    auditGroups: { dockets: 'Dockets' },
}

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    document.body.innerHTML = ''
})

const row = (overrides: Partial<AuditListItem>): AuditListItem => ({
    id: 'row-1',
    at: '2026-12-05T18:30:00.000000Z',
    action: 'docket.created',
    which: null,
    actor: { kind: 'person', label: 'Ada Keeper' },
    credentialKind: null,
    ...overrides,
})

async function mount(props: Partial<Parameters<typeof AuditListScreen>[0]> = {}) {
    let latest = props
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const onQueryChange = vi.fn<(query: AuditListQuery) => void>()
    const onPrevious = vi.fn<() => void>()
    const onNext = vi.fn<() => void>()
    const draw = () =>
        root.render(
            <NextIntlClientProvider locale="en" messages={mergeMessages(enFramework as MessageTree, APP)}>
                <MantineProvider>
                    <AuditListScreen
                        rows={[]}
                        query={{}}
                        groups={[
                            { id: 'dockets', owner: 'app' },
                            { id: 'jobs', owner: 'framework' },
                        ]}
                        actors={[{ id: 'fixture-lead', label: 'Ada Keeper' }]}
                        hasPrevious={false}
                        hasNext={false}
                        onPrevious={onPrevious}
                        onNext={onNext}
                        onQueryChange={onQueryChange}
                        {...latest}
                    />
                </MantineProvider>
            </NextIntlClientProvider>,
        )
    await act(async () => {
        draw()
    })
    const rerender = async (next: Partial<Parameters<typeof AuditListScreen>[0]>) => {
        latest = { ...latest, ...next }
        await act(async () => {
            draw()
        })
    }
    unmounts.push(() => root.unmount())
    const all = (id: string) => [...container.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)]
    const one = (id: string) => all(id)[0]
    const text = () => container.textContent ?? ''
    return { container, one, all, text, onQueryChange, onPrevious, onNext, rerender }
}

/** React's controlled inputs ignore a plain value write: set it through the element's own setter. */
async function type(element: HTMLElement, value: string) {
    const prototype = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(prototype, 'value')!.set!
    await act(async () => {
        setter.call(element, value)
        element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
    })
}

const submit = async (form: HTMLElement) => {
    await act(async () => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
}

describe('AuditListScreen', () => {
    it('says who did what, which, and the app’s line and link', async () => {
        const { text, one, all } = await mount({
            rows: [
                row({ id: 'a', detail: 'Mooring fees', href: '/dockets/1' }),
                row({
                    id: 'b',
                    action: 'schedule.fired',
                    which: 'digest-email',
                    actor: { kind: 'system', name: 'scheduler' },
                }),
                row({ id: 'c', actor: { kind: 'erased' }, detail: 'only a line' }),
                row({ id: 'd', actor: { kind: 'machine' } }),
                row({ id: 'e', actor: { kind: 'person', label: null } }),
            ],
        })
        expect(all('audit-list-row')).toHaveLength(5)
        expect(text()).toContain('Ada Keeper: filed a docket')
        expect(text()).toContain('(digest-email)')
        expect(text()).toContain('An erased person: filed a docket')
        expect(text()).toContain('A service credential: filed a docket')
        expect(text()).toContain('Someone: filed a docket')
        expect(one('audit-list-link')?.getAttribute('href')).toBe('/dockets/1')
        expect(one('audit-list-link')?.textContent).toBe('Mooring fees')
        expect(one('audit-list-detail')?.textContent).toBe('only a line')
    })

    it('badges how an actor came when it was not a session, in words, never the kind itself', async () => {
        const { all } = await mount({
            rows: [
                row({ id: 'token', credentialKind: 'api-token' }),
                row({ id: 'key', credentialKind: 'service-key' }),
                row({ id: 'mail', credentialKind: 'inbound-email' }),
                row({ id: 'app', credentialKind: 'fixture-badge' }),
                row({ id: 'session', credentialKind: 'session' }),
                row({ id: 'none', credentialKind: null }),
                row({ id: 'unsaid' }),
            ],
        })
        const badges = all('audit-list-row').map(
            (tr) => tr.querySelector('[data-testid="audit-list-credential"]')?.textContent ?? null,
        )
        expect(badges).toEqual([
            'by API token',
            'by service key',
            'by email',
            'by another credential',
            null,
            null,
            null,
        ])
        expect(all('audit-list-table')[0]!.textContent).not.toContain('fixture-badge')
    })

    it('shows the filters, with SSSB’s and the app’s group labels', async () => {
        const { one } = await mount()
        const options = [...one('audit-list-group')!.querySelectorAll('option')].map((o) => o.textContent)
        expect(options).toEqual(['All activity', 'Dockets', 'Jobs and schedules'])
        expect(one('audit-list-actor')).toBeDefined()
        expect(one('audit-list-clear')).toBeDefined()
    })

    it('hands back what was chosen when the form is submitted, and nothing empty', async () => {
        const { one, onQueryChange } = await mount()
        await type(one('audit-list-group')!, 'jobs')
        await type(one('audit-list-actor')!, 'fixture-lead')
        await type(one('audit-list-from')!, '2026-12-01')
        await type(one('audit-list-search')!, '  moor  ')
        expect(onQueryChange).not.toHaveBeenCalled()
        await submit(one('audit-list-filters')!)
        expect(onQueryChange).toHaveBeenCalledWith({
            group: 'jobs',
            actor: 'fixture-lead',
            from: '2026-12-01',
            q: 'moor',
        })
    })

    it('leaves failed sign-ins out until asked, and hands the choice back with the other filters', async () => {
        const { one, onQueryChange, container } = await mount({ query: { group: 'jobs' } })
        const failed = one('audit-list-failed') as HTMLInputElement
        expect(failed.type).toBe('checkbox')
        expect(failed.checked).toBe(false)
        expect(container.textContent).toContain('Show failed sign-ins')
        await act(async () => {
            failed.click()
        })
        // Applied with the form, as every filter is.
        expect(onQueryChange).not.toHaveBeenCalled()
        await submit(one('audit-list-filters')!)
        expect(onQueryChange).toHaveBeenLastCalledWith({ group: 'jobs', failed: true })
        await act(async () => {
            failed.click()
        })
        await submit(one('audit-list-filters')!)
        expect(onQueryChange).toHaveBeenLastCalledWith({ group: 'jobs' })
    })

    it('starts with failed sign-ins shown when the query asks, and clears that too', async () => {
        const { one, onQueryChange } = await mount({ query: { failed: true } })
        const failed = one('audit-list-failed') as HTMLInputElement
        expect(failed.checked).toBe(true)
        await act(async () => {
            one('audit-list-clear')!.click()
        })
        expect(onQueryChange).toHaveBeenCalledWith({})
        expect(failed.checked).toBe(false)
    })

    it('starts from the query, offers to clear it, and keeps a chosen person who is not offered', async () => {
        const { one, onQueryChange } = await mount({ query: { actor: 'left-the-team', q: 'moor' }, actors: [] })
        const select = one('audit-list-actor') as HTMLSelectElement
        expect(select.value).toBe('left-the-team')
        expect(select.textContent).toContain('Selected person')
        expect((one('audit-list-search') as HTMLInputElement).value).toBe('moor')
        await act(async () => {
            one('audit-list-clear')!.click()
        })
        expect(onQueryChange).toHaveBeenCalledWith({})
    })

    it('takes a new query in place, keeping the control that was used and its focus', async () => {
        const { one, rerender } = await mount()
        const apply = one('audit-list-apply')!
        apply.focus()
        await rerender({ query: { group: 'jobs' } })
        expect(document.activeElement).toBe(apply)
        expect((one('audit-list-group') as HTMLSelectElement).value).toBe('jobs')
    })

    it('says a one-character search is too short, and keeps the other filters', async () => {
        const { one, text, onQueryChange } = await mount()
        await type(one('audit-list-group')!, 'jobs')
        await type(one('audit-list-search')!, ' a ')
        await submit(one('audit-list-filters')!)
        expect(onQueryChange).not.toHaveBeenCalled()
        expect(text()).toContain('Type at least two characters.')
        await type(one('audit-list-search')!, 'ab')
        await submit(one('audit-list-filters')!)
        expect(onQueryChange).toHaveBeenCalledWith({ group: 'jobs', q: 'ab' })
    })

    it('shows a group the URL names before the groups arrive', async () => {
        const { one } = await mount({ query: { group: 'dockets' }, groups: [] })
        expect((one('audit-list-group') as HTMLSelectElement).value).toBe('dockets')
        expect(one('audit-list-group')!.textContent).toContain('Selected type')
    })

    it('keeps one status line that says what changed', async () => {
        const { one, rerender } = await mount({ loading: true })
        const status = one('audit-list-status')!
        expect(status.getAttribute('role')).toBe('status')
        expect(status.textContent).toContain('Loading')
        await rerender({ loading: false, rows: [row({ id: 'a' }), row({ id: 'b' })] })
        expect(one('audit-list-status')).toBe(status)
        expect(status.textContent).toContain('2 entries shown')
    })

    it('keeps the focus on the page button pressed, marking it unavailable once there is no page that way', async () => {
        const { one, rerender, onNext } = await mount({ hasNext: true, rows: [row({})] })
        const next = one('audit-list-next')!
        next.focus()
        await act(async () => {
            next.click()
        })
        expect(onNext).toHaveBeenCalledTimes(1)
        // The glue loads the next page: neither button acts meanwhile, and both stay, the focus with them.
        await rerender({ loading: true, rows: [], hasPrevious: true, hasNext: false })
        expect(one('audit-list-next')).toBe(next)
        expect(document.activeElement).toBe(next)
        expect(next.getAttribute('aria-disabled')).toBe('true')
        expect(one('audit-list-previous')!.getAttribute('aria-disabled')).toBe('true')
        // The last page landed: Previous acts, Next does not, and pressing it does nothing.
        await rerender({ loading: false, rows: [row({})] })
        expect(one('audit-list-previous')!.getAttribute('aria-disabled')).toBe('false')
        await act(async () => {
            next.click()
        })
        expect(onNext).toHaveBeenCalledTimes(1)
        expect(document.activeElement).toBe(next)
    })

    it('leaves focus on a filter control when new filters replace the pages', async () => {
        const { one, rerender } = await mount({ hasNext: true, rows: [row({})] })
        const apply = one('audit-list-apply')!
        await submit(one('audit-list-filters')!)
        apply.focus()
        // The new query's page is not in yet: no pager, and focus stays where the person put it.
        await rerender({ hasNext: false, loading: true, query: { group: 'jobs' } })
        expect(document.activeElement).toBe(apply)
        expect(one('audit-list-pager')).toBeUndefined()
    })

    it('clears what was typed and not applied, and reads a pasted tab as a space', async () => {
        const { one, onQueryChange } = await mount()
        await type(one('audit-list-search')!, 'x')
        await submit(one('audit-list-filters')!)
        await act(async () => {
            one('audit-list-clear')!.click()
        })
        expect((one('audit-list-search') as HTMLInputElement).value).toBe('')
        await type(one('audit-list-search')!, 'moor\tfee')
        await submit(one('audit-list-filters')!)
        expect(onQueryChange).toHaveBeenLastCalledWith({ q: 'moor fee' })
    })

    it('hides the actor filter when nobody is offered', async () => {
        const { one } = await mount({ actors: [] })
        expect(one('audit-list-actor')).toBeUndefined()
    })

    it('says it is empty, or that nothing matches, and says a refusal', async () => {
        expect((await mount()).text()).toContain('No activity yet.')
        expect((await mount({ query: { q: 'zz' } })).text()).toContain('Nothing matches these filters.')
        const refused = await mount({ failed: true, query: { q: 'zz' } })
        expect(refused.one('audit-list-error')?.getAttribute('role')).toBe('alert')
        expect(refused.one('audit-list-empty')).toBeUndefined()
        expect((await mount({ loading: true })).one('audit-list-loading')).toBeDefined()
    })

    it('offers Previous and Next only when there is a page that way, in a labelled nav, and asks for it', async () => {
        expect((await mount()).one('audit-list-pager')).toBeUndefined()
        const { one, onNext, onPrevious } = await mount({ hasPrevious: true, hasNext: true, rows: [row({})] })
        expect(one('audit-list-pager')!.tagName).toBe('NAV')
        expect(one('audit-list-pager')!.getAttribute('aria-label')).toBe('Pages of activity')
        expect(one('audit-list-previous')!.textContent).toBe('Previous page')
        expect(one('audit-list-next')!.textContent).toBe('Next page')
        await act(async () => {
            one('audit-list-previous')!.click()
            one('audit-list-next')!.click()
        })
        expect(onPrevious).toHaveBeenCalledTimes(1)
        expect(onNext).toHaveBeenCalledTimes(1)
        // The first page: Next alone acts.
        const first = await mount({ hasNext: true, rows: [row({})] })
        expect(first.one('audit-list-previous')!.getAttribute('aria-disabled')).toBe('true')
    })
})
