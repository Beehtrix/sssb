import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PersonalDataOperatorRow, PersonalDataPersonFound } from '../../core/personal-data-view'
import enFramework from '../../i18n/messages/en.json'
import { PersonalDataRequestsScreen } from './requests-screen'

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
})

const row = (requestId: string, more: Partial<PersonalDataOperatorRow> = {}): PersonalDataOperatorRow => ({
    requestId,
    kind: 'erase',
    state: 'requested',
    email: `${requestId}@example.test`,
    holdUntil: null,
    pauseReason: null,
    lastError: null,
    createdAt: '2026-12-01T09:00:00Z',
    actions: ['approve', 'pause', 'cancel'],
    ...more,
})

const person: PersonalDataPersonFound = {
    userId: 'user-1',
    name: 'Ada Keeper',
    emails: ['ada@example.test', 'ada.keeper@example.test'],
    openErase: false,
    openExport: false,
}

type Props = ComponentProps<typeof PersonalDataRequestsScreen>

async function mount(props: Partial<Props> = {}) {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const calls = {
        onFind: vi.fn<(email: string) => Promise<void>>(() => Promise.resolve()),
        onApprove: vi.fn<(id: string) => Promise<void>>(() => Promise.resolve()),
        onPause: vi.fn<(id: string, reason: string) => Promise<void>>(() => Promise.resolve()),
        onResume: vi.fn<(id: string) => Promise<void>>(() => Promise.resolve()),
        onCancel: vi.fn<(id: string) => Promise<void>>(() => Promise.resolve()),
        onRequestExportFor: vi.fn<(id: string) => Promise<void>>(() => Promise.resolve()),
        onRequestEraseFor: vi.fn<(id: string) => Promise<void>>(() => Promise.resolve()),
        onFindAcceptances: vi.fn<(email: string) => Promise<void>>(() => Promise.resolve()),
    }
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider>
                    <PersonalDataRequestsScreen
                        requests={[]}
                        found={null}
                        acceptanceHits={null}
                        {...calls}
                        {...props}
                    />
                </MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    const get = <T extends HTMLElement = HTMLElement>(id: string, within: ParentNode = container) =>
        within.querySelector<T>(`[data-testid="${id}"]`)
    return {
        container,
        calls,
        get,
        rows: () => [...container.querySelectorAll<HTMLElement>('[data-testid="personal-data-request-row"]')],
        async click(id: string, within: ParentNode = container) {
            await act(async () => {
                get(id, within)!.click()
            })
        },
        async type(id: string, value: string) {
            const input = get<HTMLInputElement>(id)!
            await act(async () => {
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
                input.dispatchEvent(new Event('input', { bubbles: true }))
            })
        },
        async choose(label: string, select = 'personal-data-pause-reason') {
            await act(async () => {
                get(select)!.click()
            })
            const option = [...container.querySelectorAll<HTMLElement>('[role="option"]')].find(
                (o) => o.textContent === label,
            )!
            await act(async () => {
                option.click()
            })
        },
    }
}

const testids = (container: HTMLElement) =>
    [...container.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid') ?? '')

describe('PersonalDataRequestsScreen: find a person', () => {
    it('searches for the trimmed address', async () => {
        const screen = await mount()
        expect(screen.get<HTMLButtonElement>('personal-data-find-submit')!.disabled).toBe(true)
        await screen.type('personal-data-find-input', '  ada@example.test ')
        await screen.click('personal-data-find-submit')
        expect(screen.calls.onFind).toHaveBeenCalledWith('ada@example.test')
    })

    it('says when no one has the address', async () => {
        const screen = await mount({ found: 'not-found' })
        expect(screen.get('personal-data-find-none')!.textContent).toBe(enFramework.personalDataRequests.findNotFound)
    })

    // A person the identity provider does not hold (safeinsights/sssb#400): offered only where the glue passes the call.
    it('offers to erase what the searched address holds, with a reason and a second click', async () => {
        const onRequestEraseWithoutAccount = vi.fn<(email: string, reason: string) => Promise<void>>(() =>
            Promise.resolve(),
        )
        const screen = await mount({ found: 'not-found', onRequestEraseWithoutAccount })
        expect(screen.get('personal-data-find-no-account')).toBeNull()
        await screen.type('personal-data-find-input', ' outside@example.test ')
        await screen.click('personal-data-find-submit')
        // Edited after the search: the address searched is what is erased.
        await screen.type('personal-data-find-input', 'someone.else@example.test')
        const erase = screen.get<HTMLButtonElement>('personal-data-find-no-account-erase')!
        expect(erase.disabled, 'no reason chosen yet').toBe(true)
        expect(erase.textContent, 'it names the address it erases').toContain('outside@example.test')
        await screen.choose(
            enFramework.personalDataRequests.noAccountReasons['inbound-sender'],
            'personal-data-find-no-account-reason',
        )
        await screen.click('personal-data-find-no-account-erase')
        expect(onRequestEraseWithoutAccount).not.toHaveBeenCalled()
        await screen.click('personal-data-find-no-account-confirm')
        expect(onRequestEraseWithoutAccount).toHaveBeenCalledWith('outside@example.test', 'inbound-sender')
    })

    it('offers no earlier address while a new search is unanswered, nor after one that failed', async () => {
        const onRequestEraseWithoutAccount = vi.fn<(email: string, reason: string) => Promise<void>>(() =>
            Promise.resolve(),
        )
        const screen = await mount({ found: 'not-found', onRequestEraseWithoutAccount })
        await screen.type('personal-data-find-input', 'first@example.test')
        await screen.click('personal-data-find-submit')
        expect(screen.get('personal-data-find-no-account')).not.toBeNull()
        screen.calls.onFind.mockRejectedValueOnce(new Error('409'))
        await screen.type('personal-data-find-input', 'second@example.test')
        await screen.click('personal-data-find-submit')
        expect(screen.get('personal-data-find-no-account')).toBeNull()
    })

    it("asks for the reason again for each address searched: one address's reason is never another's", async () => {
        const onRequestEraseWithoutAccount = vi.fn<(email: string, reason: string) => Promise<void>>(() =>
            Promise.resolve(),
        )
        const screen = await mount({ found: 'not-found', onRequestEraseWithoutAccount })
        await screen.type('personal-data-find-input', 'first@example.test')
        await screen.click('personal-data-find-submit')
        await screen.choose(
            enFramework.personalDataRequests.noAccountReasons.invitee,
            'personal-data-find-no-account-reason',
        )
        expect(screen.get<HTMLButtonElement>('personal-data-find-no-account-erase')!.disabled).toBe(false)
        await screen.type('personal-data-find-input', 'second@example.test')
        await screen.click('personal-data-find-submit')
        expect(screen.get<HTMLButtonElement>('personal-data-find-no-account-erase')!.disabled).toBe(true)
    })

    it('offers nothing for an address nobody has where the glue does not pass the call', async () => {
        const screen = await mount({ found: 'not-found' })
        await screen.type('personal-data-find-input', 'outside@example.test')
        await screen.click('personal-data-find-submit')
        expect(screen.get('personal-data-find-none')).not.toBeNull()
        expect(screen.get('personal-data-find-no-account')).toBeNull()
    })

    it('shows a found person and requests a copy for them', async () => {
        const screen = await mount({ found: person })
        expect(screen.get('personal-data-find-result')!.textContent).toContain('Ada Keeper')
        expect(screen.get('personal-data-find-result')!.textContent).toContain('ada.keeper@example.test')
        await screen.click('personal-data-find-export')
        expect(screen.calls.onRequestExportFor).toHaveBeenCalledWith('user-1')
    })

    it('needs a second click to start an erasure', async () => {
        const screen = await mount({ found: person })
        await screen.click('personal-data-find-erase')
        expect(screen.calls.onRequestEraseFor).not.toHaveBeenCalled()
        await screen.click('personal-data-find-erase-confirm')
        expect(screen.calls.onRequestEraseFor).toHaveBeenCalledWith('user-1')
    })

    it('can back out of the erasure confirm', async () => {
        const screen = await mount({ found: person })
        await screen.click('personal-data-find-erase')
        await screen.click('personal-data-find-erase-dismiss')
        expect(screen.get('personal-data-find-erase-confirm')).toBeNull()
        expect(screen.get('personal-data-find-erase')).not.toBeNull()
    })

    it('disables a request that is already open', async () => {
        const screen = await mount({ found: { ...person, openExport: true, openErase: true } })
        expect(screen.get<HTMLButtonElement>('personal-data-find-export')!.disabled).toBe(true)
        expect(screen.get<HTMLButtonElement>('personal-data-find-erase')!.disabled).toBe(true)
    })

    it('says so and keeps the confirm step when the server refuses', async () => {
        const screen = await mount({
            found: person,
            onRequestEraseFor: () => Promise.reject(new Error('403')),
        })
        await screen.click('personal-data-find-erase')
        await screen.click('personal-data-find-erase-confirm')
        expect(screen.get('personal-data-error')!.getAttribute('role')).toBe('alert')
        expect(screen.get('personal-data-error')!.textContent).toBe(enFramework.personalDataRequests.error)
        expect(screen.get('personal-data-find-erase-confirm')).not.toBeNull()
    })
})

describe('PersonalDataRequestsScreen: open requests', () => {
    it('says when there are none', async () => {
        const screen = await mount()
        expect(screen.get('personal-data-requests-empty')).not.toBeNull()
        expect(screen.rows()).toHaveLength(0)
    })

    it('shows one row per request, with its state, person, hold end and reason', async () => {
        const screen = await mount({
            requests: [
                row('a'),
                row('b', {
                    state: 'paused',
                    holdUntil: '2026-12-15T09:00:00Z',
                    pauseReason: 'handover',
                    actions: ['resume', 'cancel'],
                }),
                row('c', { kind: 'export', email: null, actions: [] }),
            ],
        })
        const rows = screen.rows()
        expect(rows.map((r) => [r.dataset['requestId'], r.dataset['state']])).toEqual([
            ['a', 'requested'],
            ['b', 'paused'],
            ['c', 'requested'],
        ])
        expect(rows[1]!.textContent).toContain('Dec 15, 2026')
        expect(rows[1]!.textContent).toContain(enFramework.personalDataRequests.pauseReasons.handover)
        expect(rows[0]!.textContent).toContain('a@example.test')
    })

    it('shows only the buttons listed in the row actions', async () => {
        const screen = await mount({
            requests: [
                row('a', { actions: ['approve'] }),
                row('b', { actions: ['resume', 'cancel'] }),
                row('c', { actions: [] }),
            ],
        })
        const buttons = screen.rows().map((r) => testids(r).filter((id) => id !== 'personal-data-request-row'))
        expect(buttons).toEqual([['personal-data-approve'], ['personal-data-resume', 'personal-data-cancel'], []])
    })

    it('calls the matching callback with the request id', async () => {
        const screen = await mount({
            requests: [row('a', { actions: ['approve'] }), row('b', { actions: ['resume', 'cancel'] })],
        })
        const [a, b] = screen.rows()
        await screen.click('personal-data-approve', a)
        await screen.click('personal-data-resume', b)
        await screen.click('personal-data-cancel', b)
        expect(screen.calls.onApprove).toHaveBeenCalledWith('a')
        expect(screen.calls.onResume).toHaveBeenCalledWith('b')
        expect(screen.calls.onCancel).toHaveBeenCalledWith('b')
    })

    it('needs a reason to pause, and passes it on', async () => {
        const screen = await mount({ requests: [row('a')] })
        await screen.click('personal-data-pause')
        expect(screen.get<HTMLButtonElement>('personal-data-pause-confirm')!.disabled).toBe(true)
        await screen.choose(enFramework.personalDataRequests.pauseReasons['legal-hold'])
        expect(screen.get<HTMLButtonElement>('personal-data-pause-confirm')!.disabled).toBe(false)
        await screen.click('personal-data-pause-confirm')
        expect(screen.calls.onPause).toHaveBeenCalledWith('a', 'legal-hold')
    })

    it('can back out of a pause', async () => {
        const screen = await mount({ requests: [row('a')] })
        await screen.click('personal-data-pause')
        await screen.click('personal-data-pause-dismiss')
        expect(screen.get('personal-data-pause-confirm')).toBeNull()
        expect(screen.get('personal-data-pause')).not.toBeNull()
    })

    it('says so and keeps the pause form when the server refuses', async () => {
        const screen = await mount({
            requests: [row('a')],
            onPause: () => Promise.reject(new Error('403')),
        })
        await screen.click('personal-data-pause')
        await screen.choose(enFramework.personalDataRequests.pauseReasons.dispute)
        await screen.click('personal-data-pause-confirm')
        expect(screen.get('personal-data-error')).not.toBeNull()
        expect(screen.get('personal-data-pause-confirm')).not.toBeNull()
    })
})

describe('PersonalDataRequestsScreen: agreement acceptances', () => {
    it('searches for the trimmed address', async () => {
        const screen = await mount()
        await screen.type('personal-data-acceptance-input', ' gone@example.test ')
        await screen.click('personal-data-acceptance-submit')
        expect(screen.calls.onFindAcceptances).toHaveBeenCalledWith('gone@example.test')
    })

    it('lists the acceptances under their pseudonym, and says when there are none', async () => {
        const hits = [
            {
                pseudonym: 'p-7f3a',
                acceptances: [{ agreementId: 'terms', version: 3, acceptedAt: '2026-03-04T12:00:00Z' }],
            },
        ]
        const screen = await mount({ acceptanceHits: hits })
        const hit = screen.get('personal-data-acceptance-hit')!
        expect(hit.textContent).toContain('p-7f3a')
        expect(hit.textContent).toContain('terms')
        expect(hit.textContent).toContain('version 3')
        expect(hit.textContent).toContain('Mar 4, 2026')
        const none = await mount({ acceptanceHits: [] })
        expect(none.get('personal-data-acceptance-hit')).toBeNull()
        expect(none.get('personal-data-acceptance-none')).not.toBeNull()
    })
})

describe('PersonalDataRequestsScreen: no download', () => {
    it('never offers one, whatever the rows and the person', async () => {
        const screen = await mount({
            found: { ...person, openExport: true },
            requests: [row('a', { kind: 'export', state: 'done', actions: ['cancel'] }), row('b')],
        })
        expect(testids(screen.container).filter((id) => /download/i.test(id))).toEqual([])
        expect(screen.container.querySelector('a[href]')).toBeNull()
        expect(screen.container.textContent?.toLowerCase()).not.toContain('download')
    })
})
