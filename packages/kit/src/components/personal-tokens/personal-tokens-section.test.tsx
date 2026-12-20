import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import esFramework from '../../i18n/messages/es.json'
import type { PersonalTokenRow } from '../../db/personal-tokens'
import { PersonalTokensSection } from './personal-tokens-section'

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
})

const row = (id: string, more: Partial<PersonalTokenRow> = {}): PersonalTokenRow => ({
    id,
    orgId: 'org-1',
    teamName: 'Harbor',
    label: `tool ${id}`,
    createdAt: '2026-12-01T09:00:00Z',
    expiresAt: null,
    lastUsedAt: null,
    revokedAt: null,
    revokedReason: null,
    ...more,
})

async function mount(tokens: PersonalTokenRow[], handlers: Partial<ComponentProps<typeof PersonalTokensSection>> = {}) {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const props = {
        onMint: vi.fn<(input: { label: string; expiresInDays: number | null }) => Promise<string>>(() =>
            Promise.resolve('sssb_secret_text'),
        ),
        onRevoke: vi.fn<(id: string) => Promise<void>>(() => Promise.resolve()),
        ...handlers,
    }
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider>
                    <PersonalTokensSection tokens={tokens} {...props} />
                </MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    const all = (id: string) => [...container.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)]
    const get = (id: string) => all(id)[0] ?? null
    return {
        container,
        props,
        get,
        all,
        async click(el: HTMLElement) {
            await act(async () => {
                el.click()
            })
        },
        async fillAndCreate(value: string) {
            const input = container.querySelector<HTMLInputElement>('input')!
            await act(async () => {
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
                input.dispatchEvent(new Event('input', { bubbles: true }))
            })
            await act(async () => {
                get('personal-tokens-create')!.click()
            })
        },
    }
}

describe('PersonalTokensSection', () => {
    it('shows a new token once, and Done hides it', async () => {
        const screen = await mount([])
        await screen.fillAndCreate('  my laptop ')
        expect(screen.props.onMint).toHaveBeenCalledWith({ label: 'my laptop', expiresInDays: 90 })
        expect(screen.get('personal-tokens-secret')!.textContent).toContain('sssb_secret_text')
        await screen.click(screen.get('personal-tokens-done')!)
        expect(screen.get('personal-tokens-secret')).toBeNull()
        expect(screen.container.textContent).not.toContain('sssb_secret_text')
    })

    it('keeps the create button off until the label has text', async () => {
        const screen = await mount([])
        expect((screen.get('personal-tokens-create') as HTMLButtonElement).disabled).toBe(true)
    })

    it('asks before revoking, then revokes', async () => {
        const screen = await mount([row('a')])
        await screen.click(screen.get('personal-tokens-revoke')!)
        expect(screen.props.onRevoke).not.toHaveBeenCalled()
        await screen.click(screen.get('personal-tokens-revoke-yes')!)
        expect(screen.props.onRevoke).toHaveBeenCalledWith('a')
    })

    it('can back out of a revoke', async () => {
        const screen = await mount([row('a')])
        await screen.click(screen.get('personal-tokens-revoke')!)
        await screen.click(screen.get('personal-tokens-revoke-no')!)
        expect(screen.props.onRevoke).not.toHaveBeenCalled()
        expect(screen.get('personal-tokens-revoke')).not.toBeNull()
    })

    it('renders active, expired and revoked tokens, offering revoke only on the active one', async () => {
        const screen = await mount([
            row('a'),
            row('b', { expiresAt: '2020-01-01T00:00:00Z' }),
            row('c', { revokedAt: '2026-12-02T00:00:00Z', revokedReason: 'member-removed' }),
        ])
        expect(screen.all('personal-tokens-row').map((r) => r.dataset['state'])).toEqual([
            'active',
            'expired',
            'revoked',
        ])
        expect(screen.all('personal-tokens-row')[2]!.textContent).toContain('you left the team')
        expect(screen.all('personal-tokens-revoke')).toHaveLength(1)
    })

    it("judges a row's status by `nowMs` when the host gives one, else by when it was drawn", async () => {
        const lapsesIn2030 = row('a', { expiresAt: '2030-01-01T00:00:00Z' })
        const states = async (nowMs?: number) =>
            (await mount([lapsesIn2030], nowMs === undefined ? {} : { nowMs }))
                .all('personal-tokens-row')
                .map((r) => r.dataset['state'])
        expect(await states()).toEqual(['active'])
        expect(await states(Date.parse('2031-01-01T00:00:00Z'))).toEqual(['expired'])
        expect(await states(Date.parse('2029-01-01T00:00:00Z'))).toEqual(['active'])
    })

    it('says the specific reason when a mint is refused with a known code', async () => {
        const screen = await mount([], { onMint: vi.fn(() => Promise.reject(new Error('too-many'))) })
        await screen.fillAndCreate('x')
        expect(screen.get('personal-tokens-error')!.textContent).toContain('too many tokens')
        expect(screen.get('personal-tokens-secret')).toBeNull()
    })

    it('says a generic message for any other failure', async () => {
        const screen = await mount([], { onMint: vi.fn(() => Promise.reject(new Error('boom'))) })
        await screen.fillAndCreate('x')
        expect(screen.get('personal-tokens-error')!.textContent).toContain('That did not work')
    })
})

// Every reason a token can be revoked for (the CHECK's list, migrations 0039 and 0044), held to the type: a reason added
// there and not here fails to typecheck, and one without a label in either catalog shows its raw key on the profile.
const REVOKED_REASONS = {
    owner: true,
    standing: true,
    'member-removed': true,
    restore: true,
    'second-factor': true,
    cap: true,
    app: true,
} as const satisfies Record<NonNullable<PersonalTokenRow['revokedReason']>, true>

describe('the revoked reasons', () => {
    it.each([
        ['en', enFramework],
        ['es', esFramework],
    ])('each has a label in the %s catalog', (_locale, catalog) => {
        const labels = (catalog as { personalTokens: { revokedReason: Record<string, unknown> } }).personalTokens
            .revokedReason
        for (const reason of Object.keys(REVOKED_REASONS)) {
            expect(typeof labels[reason], reason).toBe('string')
        }
        expect(Object.keys(labels).sort()).toStrictEqual(Object.keys(REVOKED_REASONS).sort())
    })
})
