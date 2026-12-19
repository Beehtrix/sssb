import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { secondFactorState, type SecondFactorState } from '../core/second-factor'
import enFramework from '../i18n/messages/en.json'
import type { SecondFactorClient } from '../ports/second-factor'
import { AuditListScreen } from './audit-list-screen'
import { SecurityScreen } from './auth/security-screen'
import { OrgScreen } from './org-screen'
import type { ScreenLayoutProps } from './parts'
import { PersonalDataHeldNoticeScreen } from './personal-data/held-notice-screen'
import { PersonalDataRequestsScreen } from './personal-data/requests-screen'
import { ProfileScreen } from './profile-screen'
import { ScreenLayout, type ScreenLayoutOptions, type ScreenPart } from './screen-layout'

/**
 * SSSB's six page screens inside an app's own page (safeinsights/sssb#650) and styled by part (safeinsights/sssb#651):
 * embedded by prop and by `ScreenLayout`, headed by the app through `headingId`, a prop over the context key by key,
 * and the class, inline style and `data-part` of each card, table and button, by weight.
 */

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
})

const asyncNoop = () => Promise.resolve()
const APP: SecondFactorState = secondFactorState({ authenticator: true, phone: false, backupCodes: true })

function client(state: SecondFactorState): SecondFactorClient {
    const refused = async () => ({ status: 'refused' as const, reason: 'failed' as const })
    return {
        read: async () => state,
        startAuthenticator: refused,
        confirmAuthenticator: refused,
        removeAuthenticator: refused,
        regenerateBackupCodes: refused,
        verify: refused,
    }
}

type Weight = 'primary' | 'secondary' | 'danger'

interface Case {
    name: string
    render: (layout: ScreenLayoutProps) => ReactNode
    /** Whether the screen heads itself with an `h1` in this state. */
    heading: boolean
    cards: number
    tables: number
    /** The buttons on screen, by test id (a prefix is enough), and the weight each must be. */
    buttons: Record<string, Weight>
}

const CASES: Case[] = [
    {
        name: 'SecurityScreen',
        render: (layout) => <SecurityScreen client={client(APP)} initial={APP} {...layout} />,
        heading: true,
        cards: 1,
        tables: 0,
        buttons: { 'security-remove': 'secondary', 'security-new-codes': 'secondary' },
    },
    {
        name: 'OrgScreen',
        render: (layout) => (
            <OrgScreen
                orgName="Harbor"
                members={[
                    { id: 'u1', name: 'Ada', email: 'ada@example.test', role: 'admin', status: 'active' },
                    { id: 'u2', name: 'Cy', email: 'cy@example.test', role: 'member', status: 'active' },
                    { id: 'i1', name: null, email: 'dee@example.test', role: 'member', status: 'invited' },
                ]}
                roles={['admin', 'member']}
                canManage
                onInvite={asyncNoop}
                viewer={{ id: 'u1', role: 'admin' }}
                onRemove={asyncNoop}
                onRevoke={asyncNoop}
                onRename={asyncNoop}
                {...layout}
            />
        ),
        heading: true,
        cards: 4,
        tables: 2,
        buttons: {
            'member-remove-': 'secondary',
            'invite-revoke-': 'secondary',
            'invite-submit': 'primary',
            'rename-submit': 'primary',
        },
    },
    {
        name: 'AuditListScreen',
        render: (layout) => (
            <AuditListScreen
                rows={[
                    {
                        id: 'a1',
                        at: '2026-12-01T10:00:00Z',
                        action: 'org.renamed',
                        which: null,
                        actor: { kind: 'person', label: 'Ada' },
                        credentialKind: null,
                    },
                ]}
                query={{}}
                groups={[]}
                actors={[]}
                hasPrevious
                hasNext
                onPrevious={() => {}}
                onNext={() => {}}
                onQueryChange={() => {}}
                {...layout}
            />
        ),
        heading: true,
        cards: 0,
        tables: 1,
        buttons: {
            'audit-list-apply': 'primary',
            'audit-list-clear': 'secondary',
            'audit-list-previous': 'secondary',
            'audit-list-next': 'secondary',
        },
    },
    {
        name: 'PersonalDataRequestsScreen',
        render: (layout) => (
            <PersonalDataRequestsScreen
                requests={[
                    {
                        requestId: 'r1',
                        kind: 'erase',
                        state: 'requested',
                        email: 'cy@example.test',
                        holdUntil: null,
                        pauseReason: null,
                        lastError: null,
                        createdAt: '2026-12-01T10:00:00Z',
                        actions: ['approve', 'cancel'],
                    },
                ]}
                found={{
                    userId: 'u2',
                    name: 'Cy',
                    emails: ['cy@example.test'],
                    openExport: false,
                    openErase: false,
                }}
                acceptanceHits={null}
                onFind={asyncNoop}
                onApprove={asyncNoop}
                onPause={asyncNoop}
                onResume={asyncNoop}
                onCancel={asyncNoop}
                onRequestExportFor={asyncNoop}
                onRequestEraseFor={asyncNoop}
                onFindAcceptances={asyncNoop}
                {...layout}
            />
        ),
        heading: true,
        cards: 3,
        tables: 1,
        buttons: {
            'personal-data-find-submit': 'primary',
            'personal-data-find-export': 'secondary',
            'personal-data-find-erase': 'danger',
            'personal-data-approve': 'secondary',
            'personal-data-cancel': 'danger',
            'personal-data-acceptance-submit': 'primary',
        },
    },
    {
        name: 'PersonalDataHeldNoticeScreen',
        render: (layout) => (
            <PersonalDataHeldNoticeScreen
                notice={{ requestId: 'r1', email: 'cy@example.test', holdUntil: '2026-12-15T09:00:00Z' }}
                paused={false}
                onPause={asyncNoop}
                {...layout}
            />
        ),
        heading: true,
        cards: 0,
        tables: 0,
        buttons: { 'held-notice-pause': 'primary' },
    },
    {
        name: 'PersonalDataHeldNoticeScreen with nothing to act on',
        render: (layout) => (
            <PersonalDataHeldNoticeScreen notice={null} paused={false} onPause={asyncNoop} {...layout} />
        ),
        heading: false,
        cards: 0,
        tables: 0,
        buttons: {},
    },
    {
        name: 'ProfileScreen',
        render: (layout) => (
            <ProfileScreen
                initial={{ name: 'Ada', locale: 'en' }}
                email="ada@example.test"
                locales={['en', 'es']}
                onSave={asyncNoop}
                onSecurity={() => {}}
                {...layout}
            />
        ),
        heading: true,
        cards: 2,
        tables: 0,
        buttons: { 'profile-save': 'primary', 'profile-security': 'secondary' },
    },
]

async function mount(node: ReactNode, context?: ScreenLayoutOptions) {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider>{context ? <ScreenLayout {...context}>{node}</ScreenLayout> : node}</MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => {
        root.unmount()
        container.remove()
    })
    return container
}

const rootOf = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-part="root"]')!
const parts = (container: HTMLElement, name: string) => [
    ...container.querySelectorAll<HTMLElement>(`[data-part~="${name}"]`),
]
const button = (container: HTMLElement, testId: string) =>
    container.querySelector<HTMLElement>(`button[data-testid^="${testId}"]`)!

/** An embedded root: no landmark, and none of `Container`'s width or padding. */
function expectEmbedded(container: HTMLElement) {
    expect(container.querySelector('main')).toBeNull()
    const root = rootOf(container)
    expect(root.tagName).toBe('DIV')
    expect(root.className).not.toMatch(/Container/)
    expect(root.getAttribute('style') ?? '').not.toMatch(/padding|max-width/)
}

describe.each(CASES)('$name', (screen) => {
    it('is a page of its own by default: a main landmark with its own heading', async () => {
        const container = await mount(screen.render({}))
        const root = rootOf(container)
        expect(root.tagName).toBe('MAIN')
        expect(container.querySelectorAll('h1')).toHaveLength(screen.heading ? 1 : 0)
        if (screen.heading) expect(container.querySelector('h1')!.getAttribute('data-part')).toBe('heading')
    })

    it('embeds by prop, keeping its h1', async () => {
        const container = await mount(screen.render({ embedded: true }))
        expectEmbedded(container)
        expect(container.querySelectorAll('h1')).toHaveLength(screen.heading ? 1 : 0)
    })

    it('embeds by ScreenLayout, keeping its h1', async () => {
        const container = await mount(screen.render({}), { embedded: true })
        expectEmbedded(container)
        expect(container.querySelectorAll('h1')).toHaveLength(screen.heading ? 1 : 0)
    })

    it('renders no h1 when the app heads the page (headingId)', async () => {
        const container = await mount(screen.render({ headingId: 'app-heading' }), { embedded: true })
        expect(container.querySelector('h1')).toBeNull()
        expect(parts(container, 'heading')).toHaveLength(0)
    })

    it("takes a prop over ScreenLayout's key", async () => {
        const container = await mount(screen.render({ embedded: false }), { embedded: true })
        expect(rootOf(container).tagName).toBe('MAIN')
    })

    it('gives every card, table and button its class and data-part, buttons by weight', async () => {
        // Every part, so a part added to `ScreenPart` without a case here fails to compile.
        const classNames: Record<ScreenPart, string> = {
            root: 'c-root',
            heading: 'c-heading',
            card: 'c-card',
            table: 'c-table',
            button: 'c-button',
            primaryButton: 'c-primary',
            secondaryButton: 'c-secondary',
            dangerButton: 'c-danger',
        }
        const container = await mount(screen.render({}), { classNames })
        expect(rootOf(container).classList).toContain('c-root')
        expect(container.querySelectorAll('.c-heading')).toHaveLength(screen.heading ? 1 : 0)
        expect(parts(container, 'card')).toHaveLength(screen.cards)
        for (const card of parts(container, 'card')) expect(card.classList).toContain('c-card')
        expect(parts(container, 'table')).toHaveLength(screen.tables)
        for (const table of parts(container, 'table')) {
            expect(table.tagName).toBe('TABLE')
            expect(table.classList).toContain('c-table')
        }
        // Every button the screen renders is a part: none is left unnamed.
        const buttons = [...container.querySelectorAll<HTMLElement>('button[data-testid]')]
        expect(buttons.length).toBeGreaterThanOrEqual(Object.keys(screen.buttons).length)
        for (const each of buttons)
            expect(each.getAttribute('data-part'), each.getAttribute('data-testid') ?? undefined).toMatch(
                /^button \w+Button$/,
            )
        for (const [testId, weight] of Object.entries(screen.buttons)) {
            const each = button(container, testId)
            expect(each.getAttribute('data-part')).toBe(`button ${weight}Button`)
            expect(each.classList).toContain('c-button')
            expect(each.classList).toContain(`c-${weight}`)
        }
    })

    it('applies styles inline, a prop part over the context part', async () => {
        const container = await mount(screen.render({ styles: { card: { outlineColor: 'red' } } }), {
            styles: {
                card: { outlineColor: 'blue' },
                table: { outlineColor: 'green' },
                button: { outlineColor: 'purple' },
            },
        })
        for (const card of parts(container, 'card')) expect(card.style.outlineColor).toBe('red')
        for (const table of parts(container, 'table')) expect(table.style.outlineColor).toBe('green')
        for (const testId of Object.keys(screen.buttons)) {
            expect(button(container, testId).style.outlineColor).toBe('purple')
        }
    })
})

describe('bare cards', () => {
    const cardScreens = CASES.filter((screen) => screen.cards > 0)

    it.each(cardScreens)('$name: cards keep their border unless bare', async (screen) => {
        const framed = await mount(screen.render({}))
        for (const card of parts(framed, 'card')) expect(card.hasAttribute('data-with-border')).toBe(true)
        const bare = await mount(screen.render({}), { bare: true })
        for (const card of parts(bare, 'card')) {
            expect(card.hasAttribute('data-with-border')).toBe(false)
            expect(card.getAttribute('style') ?? '').not.toMatch(/--card-padding|--paper-radius/)
        }
    })

    it('bare leaves buttons as they are', async () => {
        const [profile] = CASES.filter((screen) => screen.name === 'ProfileScreen')
        const plain = await mount(profile!.render({}))
        const bare = await mount(profile!.render({ bare: true }))
        expect(button(bare, 'profile-save').outerHTML).toBe(button(plain, 'profile-save').outerHTML)
    })
})

describe('the weight of a button a step shows', () => {
    it('OrgScreen: the inline confirmation is danger, its cancel secondary', async () => {
        const container = await mount(CASES[1]!.render({}))
        await act(async () => button(container, 'member-remove-').click())
        expect(button(container, 'confirm-action').getAttribute('data-part')).toBe('button dangerButton')
        expect(button(container, 'cancel-action').getAttribute('data-part')).toBe('button secondaryButton')
    })

    it('SecurityScreen: removing the app is danger, its cancel secondary', async () => {
        const container = await mount(CASES[0]!.render({}))
        await act(async () => button(container, 'security-remove').click())
        expect(button(container, 'security-remove-confirm').getAttribute('data-part')).toBe('button dangerButton')
        expect(button(container, 'security-cancel').getAttribute('data-part')).toBe('button secondaryButton')
    })

    it('SecurityScreen: setting an app up is primary', async () => {
        const none = secondFactorState({ authenticator: false, phone: false, backupCodes: false })
        const container = await mount(<SecurityScreen client={client(none)} initial={none} />)
        expect(button(container, 'security-set-up').getAttribute('data-part')).toBe('button primaryButton')
    })

    it('PersonalDataRequestsScreen: confirming an erasure is danger, dismissing it secondary', async () => {
        const container = await mount(CASES[3]!.render({}))
        await act(async () => button(container, 'personal-data-find-erase').click())
        expect(button(container, 'personal-data-find-erase-confirm').getAttribute('data-part')).toBe(
            'button dangerButton',
        )
        expect(button(container, 'personal-data-find-erase-dismiss').getAttribute('data-part')).toBe(
            'button secondaryButton',
        )
    })
})

describe('a prop over ScreenLayout, and ScreenLayout over one around it', () => {
    const profile = CASES.find((screen) => screen.name === 'ProfileScreen')!
    const org = CASES.find((screen) => screen.name === 'OrgScreen')!

    it("takes the prop's bare over the context's", async () => {
        const container = await mount(profile.render({ bare: false }), { bare: true })
        for (const card of parts(container, 'card')) expect(card.hasAttribute('data-with-border')).toBe(true)
    })

    it("takes a prop's class for a part over the context's, keeping the context's other parts", async () => {
        const container = await mount(org.render({ classNames: { card: 'prop-card' } }), {
            classNames: { card: 'ctx-card', primaryButton: 'ctx-primary' },
        })
        for (const card of parts(container, 'card')) {
            expect(card.classList).toContain('prop-card')
            expect(card.classList).not.toContain('ctx-card')
        }
        expect(button(container, 'invite-submit').classList).toContain('ctx-primary')
    })

    it('merges a ScreenLayout inside another, the inner one winning part by part', async () => {
        const container = await mount(
            <ScreenLayout embedded classNames={{ card: 'page-card' }}>
                {org.render({})}
            </ScreenLayout>,
            { classNames: { card: 'frame-card', table: 'frame-table' } },
        )
        expectEmbedded(container)
        for (const card of parts(container, 'card')) {
            expect(card.classList).toContain('page-card')
            expect(card.classList).not.toContain('frame-card')
        }
        for (const table of parts(container, 'table')) expect(table.classList).toContain('frame-table')
    })

    it("lets styles.root change a whole page's vertical padding", async () => {
        const plain = await mount(profile.render({}))
        expect(rootOf(plain).style.paddingBlock).toBe('var(--mantine-spacing-xl)')
        const container = await mount(profile.render({ styles: { root: { paddingBlock: '4px' } } }))
        expect(rootOf(container).style.paddingBlock).toBe('4px')
    })

    it("keeps a button's own layout under the app's styles", async () => {
        const container = await mount(profile.render({}), { styles: { button: { outlineColor: 'purple' } } })
        for (const testId of ['profile-save', 'profile-security']) {
            expect(button(container, testId).style.alignSelf).toBe('start')
            expect(button(container, testId).style.outlineColor).toBe('purple')
        }
    })

    it("keeps the context's class for a part the prop gives undefined", async () => {
        const container = await mount(org.render({ classNames: { card: undefined } }), {
            classNames: { card: 'frame-card' },
        })
        for (const card of parts(container, 'card')) expect(card.classList).toContain('frame-card')
    })
})
