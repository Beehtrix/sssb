import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import { DeviceApproval } from './device-approval'

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
})

type Found = { label: string; requestedAt: string } | null
const found = (): Found => ({ label: 'my laptop', requestedAt: new Date(Date.now() - 120_000).toISOString() })

async function mount(
    onLookUp = vi.fn<(code: string) => Promise<Found>>(() => Promise.resolve(found())),
    onDecide = vi.fn<(input: Record<string, unknown>) => Promise<boolean>>(() => Promise.resolve(true)),
) {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider>
                    <DeviceApproval team="depot" onLookUp={onLookUp} onDecide={onDecide} />
                </MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    const get = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
    const screen = {
        container,
        onLookUp,
        onDecide,
        get,
        async click(id: string) {
            await act(async () => {
                get(id)!.click()
            })
        },
        async lookUp(code = 'BCDF-GHJK') {
            const input = get('device-code') as HTMLInputElement
            await act(async () => {
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
                setter.call(input, code)
                input.dispatchEvent(new Event('input', { bubbles: true }))
            })
            await screen.click('device-continue')
        },
    }
    return screen
}

describe('DeviceApproval', () => {
    it('looks up the typed code', async () => {
        const screen = await mount()
        await screen.lookUp('BCDF-GHJK')
        expect(screen.onLookUp).toHaveBeenCalledWith('BCDF-GHJK')
    })

    it('says so for an unknown code', async () => {
        const screen = await mount(vi.fn(() => Promise.resolve(null)))
        await screen.lookUp()
        expect(screen.get('device-error')!.textContent).toBe(enFramework.deviceLogin.errors.unknown)
        expect(screen.get('device-approve')).toBeNull()
    })

    it('shows the label and the team to confirm', async () => {
        const screen = await mount()
        await screen.lookUp()
        const text = screen.container.textContent ?? ''
        expect(text).toContain('my laptop')
        expect(text).toContain('depot')
        expect(screen.get('device-label')!.getAttribute('value')).toBe('my laptop')
    })

    it('approves with the typed code, label and expiry', async () => {
        const screen = await mount()
        await screen.lookUp()
        await screen.click('device-approve')
        expect(screen.onDecide).toHaveBeenCalledWith({
            userCode: 'BCDF-GHJK',
            approve: true,
            label: 'my laptop',
            expiresInDays: 90,
            team: 'depot',
        })
        expect(screen.get('device-done')).not.toBeNull()
    })

    it('denies without a label or expiry', async () => {
        const screen = await mount()
        await screen.lookUp()
        await screen.click('device-deny')
        expect(screen.onDecide).toHaveBeenCalledWith({
            userCode: 'BCDF-GHJK',
            approve: false,
            label: '',
            expiresInDays: null,
            team: 'depot',
        })
        expect(screen.get('device-denied')).not.toBeNull()
    })

    it('goes back to the code when it no longer names a request', async () => {
        const screen = await mount(
            undefined,
            vi.fn(() => Promise.resolve(false)),
        )
        await screen.lookUp()
        await screen.click('device-approve')
        expect(screen.get('device-error')!.textContent).toBe(enFramework.deviceLogin.errors.expired)
        expect(screen.get('device-code')).not.toBeNull()
    })

    it('shows the reason of a rejection, and a generic one otherwise', async () => {
        const limited = await mount(vi.fn(() => Promise.reject(new Error('too-many'))))
        await limited.lookUp()
        expect(limited.get('device-error')!.textContent).toBe(enFramework.deviceLogin.errors['too-many'])

        const other = await mount(
            undefined,
            vi.fn(() => Promise.reject(new Error('boom'))),
        )
        await other.lookUp()
        await other.click('device-approve')
        expect(other.get('device-error')!.textContent).toBe(enFramework.deviceLogin.errors.failed)
    })

    it('never reads the address', async () => {
        const read = vi.spyOn(window, 'location', 'get')
        await mount()
        expect(read).not.toHaveBeenCalled()
        read.mockRestore()
    })
})
