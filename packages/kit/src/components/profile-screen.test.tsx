import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import enFramework from '../i18n/messages/en.json'
import { secondFactorState, type SecondFactorState } from '../core/second-factor'
import { ProfileScreen, type ProfileValues } from './profile-screen'

/**
 * The auth adapters refuse a profile name that is blank or longer than 256 characters, so the screen holds the same
 * rule before it saves, and a save that fails anyway is said, with what the person typed still in the form.
 */

const unmounts: Array<() => void> = []
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
})

async function renderScreen(
    onSave: (values: ProfileValues) => Promise<void>,
    security: { secondFactor?: SecondFactorState; onSecurity?: () => void } = {},
    locales: string[] = ['en', 'es'],
) {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
        root.render(
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider>
                    <ProfileScreen
                        initial={{ name: 'Ada Keeper', locale: 'en' }}
                        email="ada@example.test"
                        locales={locales}
                        onSave={onSave}
                        {...security}
                    />
                </MantineProvider>
            </NextIntlClientProvider>,
        )
    })
    unmounts.push(() => root.unmount())
    const name = container.querySelector<HTMLInputElement>('[data-testid="profile-name"]')!
    return {
        container,
        name,
        async type(value: string) {
            await act(async () => {
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, value)
                name.dispatchEvent(new Event('input', { bubbles: true }))
            })
        },
        async save() {
            await act(async () => {
                container.querySelector<HTMLButtonElement>('[data-testid="profile-save"]')!.click()
            })
        },
    }
}

describe('ProfileScreen', () => {
    it('offers the language field only when there is more than one locale to choose', async () => {
        const two = await renderScreen(() => Promise.resolve())
        expect(two.container.querySelector('[data-testid="profile-locale"]')).not.toBeNull()
        const one = await renderScreen(() => Promise.resolve(), {}, ['en'])
        expect(one.container.querySelector('[data-testid="profile-locale"]')).toBeNull()
        expect(one.container.querySelector('[data-testid="profile-name"]')).not.toBeNull()
    })

    it('does not submit a blank name, and says why', async () => {
        const onSave = vi.fn(() => Promise.resolve())
        const screen = await renderScreen(onSave)
        await screen.type('   ')
        await screen.save()
        expect(onSave).not.toHaveBeenCalled()
        expect(screen.container.textContent).toContain(enFramework.profile.nameRequired)
    })

    it('does not submit a name longer than the adapters accept', async () => {
        const onSave = vi.fn(() => Promise.resolve())
        const screen = await renderScreen(onSave)
        await screen.type('x'.repeat(257))
        await screen.save()
        expect(onSave).not.toHaveBeenCalled()
    })

    it('shows an alert and keeps the typed name when the save fails', async () => {
        const screen = await renderScreen(() => Promise.reject(new Error('403')))
        await screen.type('Ada K.')
        await screen.save()
        expect(screen.container.querySelector('[role="alert"]')?.textContent).toBe(enFramework.profile.saveError)
        expect(screen.name.value).toBe('Ada K.')
        expect(screen.container.querySelector('[data-testid="profile-saved"]')).toBeNull()
    })
})

describe('ProfileScreen security card', () => {
    const save = () => Promise.resolve()
    const card = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-testid="profile-security"]')

    it('is not rendered without onSecurity, and carries no placeholder', async () => {
        const { container } = await renderScreen(save, {
            secondFactor: secondFactorState({ authenticator: true, phone: false, backupCodes: true }),
        })
        expect(card(container)).toBeNull()
        expect(container.textContent).not.toContain(enFramework.profile.securitySection)
        expect(container.querySelector('[data-testid="security-soon"]')).toBeNull()
    })

    it('says whether sign-in asks for a code, and opens the security screen', async () => {
        const onSecurity = vi.fn()
        const on = await renderScreen(save, {
            secondFactor: secondFactorState({ authenticator: true, phone: false, backupCodes: false }),
            onSecurity,
        })
        expect(on.container.querySelector('[data-testid="security-status"]')?.textContent).toBe(
            enFramework.profile.securityStatusOn,
        )
        await act(async () => card(on.container)!.click())
        expect(onSecurity).toHaveBeenCalledTimes(1)
        expect(card(on.container)?.textContent).toBe(enFramework.profile.securityManage)
    })

    it('says sign-in asks for the password only when nothing is set up', async () => {
        const { container } = await renderScreen(save, {
            secondFactor: secondFactorState({ authenticator: false, phone: false, backupCodes: false }),
            onSecurity: () => {},
        })
        expect(container.querySelector('[data-testid="security-status"]')?.textContent).toBe(
            enFramework.profile.securityStatusOff,
        )
    })

    it('says nothing of the state when it was not given', async () => {
        const { container } = await renderScreen(save, { onSecurity: () => {} })
        expect(container.querySelector('[data-testid="security-status"]')).toBeNull()
        expect(card(container)).not.toBeNull()
    })
})
