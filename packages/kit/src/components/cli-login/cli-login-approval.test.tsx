import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import { CliLoginApproval } from './cli-login-approval'

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
})

const CHALLENGE = 'A'.repeat(43)
const REDIRECT = 'http://127.0.0.1:53682/callback'
const query = (more: Record<string, string> = {}) =>
    `?${new URLSearchParams({
        redirect_uri: REDIRECT,
        code_challenge: CHALLENGE,
        code_challenge_method: 'S256',
        state: 'st4te',
        label: 'my laptop',
        ...more,
    }).toString()}`

async function mount(
    search: string,
    onApprove = vi.fn<(input: Record<string, unknown>) => Promise<string>>(() =>
        Promise.resolve('http://127.0.0.1:53682/callback?code=c&state=st4te'),
    ),
) {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const navigate = vi.fn<(url: string) => void>()
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider>
                    <CliLoginApproval search={search} team="depot" onApprove={onApprove} navigate={navigate} />
                </MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    const get = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
    return {
        container,
        navigate,
        onApprove,
        get,
        async click(id: string) {
            await act(async () => {
                get(id)!.click()
            })
        },
    }
}

describe('CliLoginApproval', () => {
    it('shows no buttons and goes nowhere for an invalid redirect', async () => {
        for (const bad of ['https://evil.test/cb', 'http://localhost:1/cb']) {
            const screen = await mount(query({ redirect_uri: bad }))
            expect(screen.get('cli-login-invalid')).not.toBeNull()
            expect(screen.container.querySelectorAll('button')).toHaveLength(0)
            expect(screen.navigate).not.toHaveBeenCalled()
        }
    })

    it('offers to return an invalid request to the tool', async () => {
        const screen = await mount(query({ code_challenge_method: 'plain' }))
        expect(screen.get('cli-login-invalid')).not.toBeNull()
        await screen.click('cli-login-return')
        const url = new URL(screen.navigate.mock.calls[0]![0])
        expect(url.origin + url.pathname).toBe(REDIRECT)
        expect(url.searchParams.get('error')).toBe('invalid_request')
        expect(url.searchParams.get('state')).toBe('st4te')
        expect(screen.onApprove).not.toHaveBeenCalled()
    })

    it('shows the tool address and prefilled label', async () => {
        const screen = await mount(query())
        expect(screen.get('cli-login-approval')!.textContent).toContain('127.0.0.1:53682')
        expect(screen.get('cli-login-label')!.getAttribute('value')).toBe('my laptop')
    })

    it('approves with the request and navigates to the resolved address', async () => {
        const screen = await mount(query({ label: '  my laptop ' }))
        await screen.click('cli-login-approve')
        expect(screen.onApprove).toHaveBeenCalledWith({
            redirectUri: REDIRECT,
            codeChallenge: CHALLENGE,
            state: 'st4te',
            label: 'my laptop',
            expiresInDays: 90,
        })
        expect(screen.navigate).toHaveBeenCalledWith('http://127.0.0.1:53682/callback?code=c&state=st4te')
        expect(screen.get('cli-login-done')).not.toBeNull()
    })

    it('denies with access_denied and the state', async () => {
        const screen = await mount(query())
        await screen.click('cli-login-deny')
        const url = new URL(screen.navigate.mock.calls[0]![0])
        expect(url.searchParams.get('error')).toBe('access_denied')
        expect(url.searchParams.get('state')).toBe('st4te')
        expect(screen.get('cli-login-denied')).not.toBeNull()
        expect(screen.onApprove).not.toHaveBeenCalled()
    })

    it('shows the specific reason of a refusal, and a generic one otherwise', async () => {
        const erasing = await mount(
            query(),
            vi.fn(() => Promise.reject(new Error('erasing'))),
        )
        await erasing.click('cli-login-approve')
        expect(erasing.get('cli-login-error')!.textContent).toBe(enFramework.cliLogin.errors.erasing)
        expect(erasing.navigate).not.toHaveBeenCalled()

        const other = await mount(
            query(),
            vi.fn(() => Promise.reject(new Error('boom'))),
        )
        await other.click('cli-login-approve')
        expect(other.get('cli-login-error')!.textContent).toBe(enFramework.cliLogin.errors.failed)
    })
})
