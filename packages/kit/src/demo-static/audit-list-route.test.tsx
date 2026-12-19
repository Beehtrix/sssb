import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import type { AuditEntry } from '../components/simulator/events-app'
import { DisplayTimeZoneProvider } from '../components/time-zone'
import enFramework from '../i18n/messages/en.json'
import { mergeMessages, type MessageTree } from '../i18n/messages'
import { AuditListRoute } from './audit-list-route'

// The static demo's twin of the activity page (safeinsights/sssb#473) holds the server's rules: the active tenant and
// team only, no person's own copy, names for the team's members only, the same filters, and no ids or pseudonyms.

const APP: MessageTree = {
    auditActions: { docket: { created: 'filed a docket' } },
    auditGroups: { dockets: 'Dockets' },
}
const PSEUDONYM = 'erased:00000000-0000-4000-8000-000000000042'

const entry = (overrides: Partial<AuditEntry> & { id: string }): AuditEntry => ({
    at: '2026-12-05T10:00:00.000Z',
    action: 'docket.created',
    subjectType: 'Docket',
    subjectId: 'docket-1',
    actorUserId: 'fixture-lead',
    tenantSlug: 'harbor',
    orgSlug: 'depot',
    ...overrides,
})

const ENTRIES: AuditEntry[] = [
    entry({ id: 'own' }),
    entry({ id: 'erased', actorUserId: PSEUDONYM }),
    entry({ id: 'stranger', actorUserId: 'someone-else' }),
    entry({ id: 'other-team', orgSlug: 'annex', actorUserId: 'annex-only' }),
    entry({ id: 'other-tenant', tenantSlug: 'lakeside' }),
    entry({ id: 'no-team', orgSlug: null }),
    entry({ id: 'copy', action: 'personal-data.export-downloaded' }),
]

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    document.body.innerHTML = ''
    window.location.hash = ''
})

async function mount(search = '', entries: readonly AuditEntry[] = ENTRIES) {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={mergeMessages(enFramework as MessageTree, APP)}>
                <DisplayTimeZoneProvider timeZone="UTC">
                    <MantineProvider>
                        <AuditListRoute
                            entries={entries}
                            members={[
                                { id: 'fixture-lead', name: 'Ada Keeper', email: 'ada@example.test', status: 'active' },
                            ]}
                            tenantSlug="harbor"
                            orgSlug="depot"
                            search={search}
                        />
                    </MantineProvider>
                </DisplayTimeZoneProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    const rows = () => container.querySelectorAll('[data-testid="audit-list-row"]')
    return { container, rows, text: () => container.textContent ?? '' }
}

describe('the static demo’s activity page', () => {
    it("lists the active team's rows only, never a person's own copy, with ids and pseudonyms nowhere", async () => {
        const { rows, text, container } = await mount()
        expect(rows()).toHaveLength(3)
        expect(text()).toContain('Ada Keeper: filed a docket')
        expect(text()).toContain('An erased person: filed a docket')
        expect(text()).toContain('Someone: filed a docket')
        const markup = container.innerHTML
        for (const secret of [PSEUDONYM, 'someone-else', 'annex-only']) expect(markup).not.toContain(secret)
    })

    it('offers only the team’s named people, filters by them, and refuses any other', async () => {
        const named = await mount('actor=fixture-lead')
        expect(named.rows()).toHaveLength(1)
        const refused = await mount('actor=someone-else')
        expect(refused.rows()).toHaveLength(0)
        expect(refused.container.querySelector('[data-testid="audit-list-error"]')).not.toBeNull()
        const people = [...named.container.querySelectorAll('[data-testid="audit-list-actor"] option')]
        expect(people.map((o) => o.textContent)).toEqual(['Anyone', 'Ada Keeper'])
    })

    it('lists a failed sign-in only when the URL asks, as the server does', async () => {
        const withSignIns = [
            ...ENTRIES,
            entry({ id: 'in', action: 'sign-in.succeeded', subjectType: 'User', subjectId: 'fixture-lead' }),
            entry({ id: 'refused', action: 'sign-in.failed', subjectType: 'PersonalToken', subjectId: 'token-1' }),
        ]
        const hidden = await mount('group=sign-ins', withSignIns)
        expect(hidden.rows()).toHaveLength(1)
        expect(hidden.text()).toContain('Ada Keeper: signed in')
        const shown = await mount('group=sign-ins&failed=1', withSignIns)
        expect(shown.rows()).toHaveLength(2)
        expect(shown.text()).toContain('Ada Keeper: tried to use a personal API token that no longer works')
    })

    it('offers SSSB’s writers who acted in the team after its people, labelled as their rows read', async () => {
        const withWriter = [...ENTRIES, entry({ id: 'mail', actorUserId: 'system:inbound-email' })]
        const { container, rows } = await mount('', withWriter)
        const options = [...container.querySelectorAll('[data-testid="audit-list-actor"] option')]
        expect(options.map((o) => o.textContent)).toEqual(['Anyone', 'Ada Keeper', 'Inbound email'])
        expect(rows()).toHaveLength(4)
        expect((await mount('actor=system%3Ainbound-email', withWriter)).rows()).toHaveLength(1)
    })

    it('shows one page at the URL’s cursor, moving by a new history entry, and back to the one before', async () => {
        const many = Array.from({ length: 25 }, (_, index) =>
            entry({
                id: `row-${String(index).padStart(2, '0')}`,
                at: `2026-12-05T10:${String(index).padStart(2, '0')}:00.000Z`,
            }),
        )
        const first = await mount('', many)
        expect(first.rows()).toHaveLength(20)
        const one = (id: string) => first.container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
        expect(one('audit-list-previous').getAttribute('aria-disabled')).toBe('true')
        await act(async () => {
            one('audit-list-next').click()
        })
        const second = window.location.hash.replace(/^#\//, '')
        expect(second).toMatch(/^org\/activity\?cursor=/)
        const later = await mount(second.slice(second.indexOf('?') + 1), many)
        expect(later.rows()).toHaveLength(5)
        const laterOne = (id: string) => later.container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
        expect(laterOne('audit-list-next').getAttribute('aria-disabled')).toBe('true')
        await act(async () => {
            laterOne('audit-list-previous').click()
        })
        expect(window.location.hash).toBe('#/org/activity')
    })

    it('searches and bounds by day as the server does', async () => {
        expect((await mount('q=ada')).rows()).toHaveLength(1)
        expect((await mount('q=docket-1')).rows()).toHaveLength(0)
        expect((await mount('from=2026-12-06')).rows()).toHaveLength(0)
        expect((await mount('from=2026-12-05&to=2026-12-05')).rows()).toHaveLength(3)
    })
})
