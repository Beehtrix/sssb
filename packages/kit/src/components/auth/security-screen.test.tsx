import { MantineProvider } from '@mantine/core'
import axe from 'axe-core'
import { NextIntlClientProvider } from 'next-intl'
import { act, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { formatBackupCode, secondFactorState, type SecondFactorState } from '../../core/second-factor'
import enFramework from '../../i18n/messages/en.json'
import esFramework from '../../i18n/messages/es.json'
import type {
    AuthenticatorKey,
    ProofNeeded,
    SecondFactorChallenge,
    SecondFactorClient,
    SecondFactorOutcome,
    SecondFactorProof,
} from '../../ports/second-factor'
import { ScreenLayout } from '../screen-layout'
import {
    SecurityScreen,
    SecurityScreenContext,
    type SecurityScreenExtras,
    type SecurityScreenProps,
} from './security-screen'

/**
 * The security screen over a stub client: what each state shows and asks, that nothing is changed without the proof
 * the client asks for, that backup codes are shown once and then gone, and that no state breaks accessibility. The
 * secret and the codes here are made up and belong to no one.
 */
const copy = enFramework.auth
const KEY: AuthenticatorKey = {
    secret: 'FAKEFAKEFAKE2345',
    uri: 'otpauth://totp/Example:ada%40example.test?secret=FAKEFAKEFAKE2345&issuer=Example',
}
const CODES = ['aaaaabbbbb', 'cccccddddd', 'eeeeefffff'] as const

const NONE = secondFactorState({ authenticator: false, phone: false, backupCodes: false })
const APP = secondFactorState({ authenticator: true, phone: false, backupCodes: true })
const PHONE = secondFactorState({ authenticator: false, phone: true, backupCodes: true })

type Confirming<T> = Extract<SecondFactorOutcome<T>, { status: 'confirm' }>
/** A challenge that asks for `needs` and answers each proof from `answers`, in turn. */
function challenge<T>(
    needs: readonly ProofNeeded[],
    ...answers: SecondFactorOutcome<T>[]
): Omit<Confirming<T>, 'confirm' | 'cancel'> & {
    confirm: Mock<(proof: SecondFactorProof) => Promise<SecondFactorOutcome<T>>>
    cancel: Mock<() => void>
} {
    const confirm = vi.fn<(proof: SecondFactorProof) => Promise<SecondFactorOutcome<T>>>(async () => {
        const next = answers.shift()
        if (!next) throw new Error('the stub has no more answers')
        return next
    })
    return { status: 'confirm', needs, confirm, cancel: vi.fn<() => void>() }
}

const done = <T,>(value: T): SecondFactorOutcome<T> => ({ status: 'done', value })

interface Stub extends SecondFactorClient {
    read: ReturnType<typeof vi.fn<SecondFactorClient['read']>>
    startAuthenticator: ReturnType<typeof vi.fn<SecondFactorClient['startAuthenticator']>>
    confirmAuthenticator: ReturnType<typeof vi.fn<SecondFactorClient['confirmAuthenticator']>>
    removeAuthenticator: ReturnType<typeof vi.fn<SecondFactorClient['removeAuthenticator']>>
    regenerateBackupCodes: ReturnType<typeof vi.fn<SecondFactorClient['regenerateBackupCodes']>>
    verify: ReturnType<typeof vi.fn<SecondFactorClient['verify']>>
}

function stubClient(state: { current: SecondFactorState }): Stub {
    return {
        read: vi.fn(async () => state.current),
        startAuthenticator: vi.fn(async () => done(KEY)),
        confirmAuthenticator: vi.fn(async () => done({ backupCodes: CODES })),
        removeAuthenticator: vi.fn(
            async () => challenge<void>(['code'], done(undefined)) as SecondFactorChallenge<void>,
        ),
        regenerateBackupCodes: vi.fn(async () =>
            challenge<{ backupCodes: readonly string[] }>(['code'], done({ backupCodes: CODES })),
        ),
        verify: vi.fn(async () => challenge<void>(['code'], done(undefined)) as SecondFactorChallenge<void>),
    }
}

const unmounts: Array<() => void> = []
const writeText = vi.fn<(text: string) => Promise<void>>()
beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    writeText.mockReset().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
})
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
})

/** What a test may pass the screen beside its client, its initial state and `onChanged`. */
type ScreenExtras = Omit<SecurityScreenProps, 'client' | 'initial' | 'onChanged'>

async function render(
    initial: SecondFactorState | undefined,
    {
        state = { current: initial ?? NONE },
        locale = 'en',
        strict = false,
        extras = {},
        context,
        appPage = false,
    }: {
        state?: { current: SecondFactorState }
        locale?: 'en' | 'es'
        strict?: boolean
        extras?: ScreenExtras
        context?: SecurityScreenExtras
        /** The screen inside an app's own page: its `main`, its `h1` (`app-heading`), and `ScreenLayout` embedding. */
        appPage?: boolean
    } = {},
) {
    const client = stubClient(state)
    const onChanged = vi.fn()
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const screenWith = (props: ScreenExtras, provided: SecurityScreenExtras | undefined) => {
        const screen = (
            <SecurityScreenContext.Provider value={provided ?? {}}>
                <SecurityScreen client={client} initial={initial} onChanged={onChanged} {...props} />
            </SecurityScreenContext.Provider>
        )
        return (
            <NextIntlClientProvider locale={locale} messages={locale === 'en' ? enFramework : esFramework}>
                <MantineProvider>
                    {appPage ? (
                        <main>
                            <h1 id="app-heading" tabIndex={-1}>
                                {copy.securityTitle}
                            </h1>
                            <ScreenLayout embedded>{screen}</ScreenLayout>
                        </main>
                    ) : (
                        screen
                    )}
                </MantineProvider>
            </NextIntlClientProvider>
        )
    }
    const screen = screenWith(extras, context)
    await act(async () => root.render(strict ? <StrictMode>{screen}</StrictMode> : screen))
    /** The host's page read again from the server: the same screen, given what it says now. */
    const rerender = (props: ScreenExtras, provided?: SecurityScreenExtras) =>
        act(async () => root.render(screenWith(props, provided)))
    const unmount = () => {
        root.unmount()
        container.remove()
    }
    unmounts.push(unmount)
    return { client, onChanged, container, state, unmount, rerender }
}

const settleUi = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))))
const id = (container: HTMLElement, testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
const click = async (container: HTMLElement, testId: string) => {
    const element = id(container, testId)
    if (!element) throw new Error(`no ${testId} on the screen`)
    await act(async () => element.click())
    await settleUi()
}
async function type(container: HTMLElement, testId: string, value: string) {
    const field = id(container, testId) as HTMLInputElement
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
        field.dispatchEvent(new Event('input', { bubbles: true }))
    })
}
const submit = async (container: HTMLElement) => {
    await act(async () => {
        container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await settleUi()
}
const alertText = (container: HTMLElement) => container.querySelector('[role="alert"]')?.textContent
const text = (container: HTMLElement) => container.textContent ?? ''
const buttons = (container: HTMLElement) => [...container.querySelectorAll('button')].map((b) => b.textContent)

/** Walks to the backup codes by setting up an authenticator. */
async function setUp(screen: Awaited<ReturnType<typeof render>>) {
    await click(screen.container, 'security-set-up')
    await type(screen.container, 'security-code', '123456')
    await submit(screen.container)
}

describe('the overview', () => {
    it('opens on no factor when the caller passes no state, as an absent field reads', async () => {
        const { container } = await render(undefined, { state: { current: APP } })
        expect(id(container, 'security-authenticator-status')?.textContent).toBe(copy.securityAuthenticatorOff)
        expect(buttons(container)).toEqual([copy.securitySetUp])
    })

    it('offers only Set up when nothing is set up, and mentions no backup codes', async () => {
        const { container } = await render(NONE)
        expect(text(container)).toContain(copy.securityAuthenticatorOff)
        expect(buttons(container)).toEqual([copy.securitySetUp])
        expect(id(container, 'security-backup-status')).toBeNull()
    })

    it('offers Remove and New backup codes with an app set up, and says whether codes are on file', async () => {
        const { container } = await render(APP)
        expect(id(container, 'security-authenticator-status')?.textContent).toBe(copy.securityAuthenticatorOn)
        expect(id(container, 'security-backup-status')?.textContent).toBe(copy.securityBackupOn)
        expect(buttons(container)).toEqual([copy.securityRemove, copy.securityNewBackupCodes])
    })

    it('says no backup codes are on file when there are none', async () => {
        const { container } = await render(secondFactorState({ authenticator: true, phone: false, backupCodes: false }))
        expect(id(container, 'security-backup-status')?.textContent).toBe(copy.securityBackupOff)
    })

    it('shows a phone factor as set up and managed elsewhere, with no action on it', async () => {
        const { container } = await render(PHONE)
        expect(id(container, 'security-phone-status')?.textContent).toBe(copy.securityPhoneOn)
        // The only action is the authenticator's own: nothing removes or replaces what this screen does not manage.
        expect(buttons(container)).toEqual([copy.securitySetUp])
        expect(id(container, 'security-remove')).toBeNull()
        expect(id(container, 'security-new-codes')).toBeNull()
    })
})

describe('setting up an authenticator app', () => {
    it('shows the QR code, the secret and a code field the focus is on, then the backup codes, once', async () => {
        const state = { current: NONE }
        const screen = await render(NONE, { state })
        const { container, client } = screen
        await click(container, 'security-set-up')
        expect(client.startAuthenticator).toHaveBeenCalledTimes(1)

        const qr = id(container, 'security-qr')!
        expect(qr.getAttribute('role')).toBe('img')
        expect(qr.getAttribute('aria-label')).toBe(copy.securityQrLabel)
        expect(qr.querySelector('svg')).not.toBeNull()
        // The text is the secret itself, set in groups of four by the markup around it.
        const secret = id(container, 'security-secret')!
        expect(secret.textContent).toBe(KEY.secret)
        expect([...secret.children].map((group) => group.textContent)).toEqual(['FAKE', 'FAKE', 'FAKE', '2345'])
        const code = id(container, 'security-code') as HTMLInputElement
        expect(document.activeElement).toBe(code)
        expect(code.getAttribute('autocomplete')).toBe('one-time-code')
        expect(code.getAttribute('inputmode')).toBe('numeric')
        // Nothing but the person's own typing is sent to the client.
        expect(client.confirmAuthenticator).not.toHaveBeenCalled()

        await type(container, 'security-code', ' 123 456 ')
        state.current = APP
        await submit(container)
        expect(client.confirmAuthenticator.mock.calls).toEqual([['123456']])

        const list = id(container, 'security-backup-codes')!
        expect([...list.querySelectorAll('li')].map((item) => item.textContent)).toEqual(CODES.map(formatBackupCode))
        expect(text(container)).toContain(copy.securityBackupLead)
        expect(screen.onChanged).not.toHaveBeenCalled()
    })

    it('copies the secret', async () => {
        const { container } = await render(NONE)
        await click(container, 'security-set-up')
        await click(container, 'security-copy-secret')
        expect(writeText.mock.calls).toEqual([[KEY.secret]])
        expect([...container.querySelectorAll('[role="status"]')].map((node) => node.textContent)).toContain(
            copy.securityCopied,
        )
    })

    it('says so when it cannot copy', async () => {
        writeText.mockRejectedValue(new Error('blocked'))
        const { container } = await render(NONE)
        await click(container, 'security-set-up')
        await click(container, 'security-copy-secret')
        expect(text(container)).toContain(copy.securityCopyFailed)
    })

    it.each([
        ['invalid-code', copy.securitySetupCodeError],
        ['too-many-attempts', copy.securityTooManyAttempts],
        ['failed', copy.securityActionFailed],
    ] as const)('stays on the step, with the secret, when the code is refused: %s', async (reason, message) => {
        const { container, client } = await render(NONE)
        client.confirmAuthenticator.mockResolvedValueOnce({ status: 'refused', reason })
        await click(container, 'security-set-up')
        await type(container, 'security-code', '000000')
        await submit(container)
        expect(alertText(container)).toBe(message)
        expect(id(container, 'security-secret')?.textContent).toBe(KEY.secret)
        expect(id(container, 'security-backup-codes')).toBeNull()
        expect((id(container, 'security-code') as HTMLInputElement).getAttribute('aria-invalid')).toBe('true')
        // The next try goes through.
        await type(container, 'security-code', '123456')
        await submit(container)
        expect(id(container, 'security-backup-codes')).not.toBeNull()
    })

    it('stays on the step when the client throws', async () => {
        const { container, client } = await render(NONE)
        client.confirmAuthenticator.mockRejectedValueOnce(new Error('network down'))
        await click(container, 'security-set-up')
        await type(container, 'security-code', '123456')
        await submit(container)
        expect(alertText(container)).toBe(copy.securityActionFailed)
        expect(id(container, 'security-secret')).not.toBeNull()
    })

    it('confirms once however often the form is submitted before it has rendered', async () => {
        const { container, client } = await render(NONE)
        client.confirmAuthenticator.mockReturnValue(new Promise(() => {}))
        await click(container, 'security-set-up')
        await type(container, 'security-code', '123456')
        await act(async () => {
            const form = container.querySelector('form')!
            form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
            form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
        })
        expect(client.confirmAuthenticator).toHaveBeenCalledTimes(1)
    })

    it('does not send a blank code', async () => {
        const { container, client } = await render(NONE)
        await click(container, 'security-set-up')
        await type(container, 'security-code', '   ')
        await submit(container)
        expect(client.confirmAuthenticator).not.toHaveBeenCalled()
    })

    it('goes back to the overview on Cancel and drops the secret', async () => {
        const { container } = await render(NONE)
        await click(container, 'security-set-up')
        await click(container, 'security-cancel')
        expect(id(container, 'security-secret')).toBeNull()
        expect(text(container)).not.toContain(KEY.secret)
        expect(id(container, 'security-set-up')).not.toBeNull()
    })

    it('starts once however often Set up is pressed', async () => {
        const { container, client } = await render(NONE)
        client.startAuthenticator.mockReturnValue(new Promise(() => {}))
        const button = id(container, 'security-set-up')!
        await act(async () => {
            button.click()
            button.click()
        })
        expect(client.startAuthenticator).toHaveBeenCalledTimes(1)
    })

    it.each([
        [{ status: 'refused', reason: 'too-many-attempts' } as const, copy.securityTooManyAttempts],
        [{ status: 'refused', reason: 'failed' } as const, copy.securityActionFailed],
    ])('says so on the overview when setting up cannot start', async (outcome, message) => {
        const { container, client } = await render(NONE)
        client.startAuthenticator.mockResolvedValueOnce(outcome)
        await click(container, 'security-set-up')
        expect(alertText(container)).toBe(message)
        expect(id(container, 'security-secret')).toBeNull()
    })

    it('shows the proof step first when the client asks for one, and carries on with the key after it', async () => {
        const { container, client } = await render(NONE)
        const asked = challenge<AuthenticatorKey>(['password'], done(KEY))
        client.startAuthenticator.mockResolvedValueOnce(asked)
        await click(container, 'security-set-up')
        expect(id(container, 'confirm-identity')).not.toBeNull()
        expect(id(container, 'security-secret')).toBeNull()
        await type(container, 'confirm-identity-password', 'a made-up password')
        await submit(container)
        expect(asked.confirm.mock.calls).toEqual([[{ password: 'a made-up password' }]])
        expect(id(container, 'security-secret')?.textContent).toBe(KEY.secret)
    })
})

describe('the backup codes', () => {
    it('needs the saved tick before Done, and are gone after it', async () => {
        const state = { current: NONE }
        const screen = await render(NONE, { state })
        const { container, onChanged } = screen
        // The client reads the new state the moment the app is turned on, behind the codes.
        state.current = APP
        await setUp(screen)
        expect(text(container)).toContain(formatBackupCode(CODES[0]))
        expect((id(container, 'security-done') as HTMLButtonElement).disabled).toBe(true)
        await click(container, 'security-done')
        expect(id(container, 'security-backup-codes')).not.toBeNull()
        expect(onChanged).not.toHaveBeenCalled()

        await act(async () => (container.querySelector('input[type="checkbox"]') as HTMLInputElement).click())
        expect((id(container, 'security-done') as HTMLButtonElement).disabled).toBe(false)
        await click(container, 'security-done')

        for (const code of CODES) {
            expect(text(container)).not.toContain(code)
            expect(text(container)).not.toContain(formatBackupCode(code))
            expect(container.innerHTML).not.toContain(code)
        }
        expect(id(container, 'security-backup-codes')).toBeNull()
        expect(onChanged).toHaveBeenCalledTimes(1)
        // The overview shows what the client read after the change.
        expect(id(container, 'security-authenticator-status')?.textContent).toBe(copy.securityAuthenticatorOn)
        expect(buttons(container)).toEqual([copy.securityRemove, copy.securityNewBackupCodes])
    })

    it('copies all of them, one to a line', async () => {
        const screen = await render(NONE)
        await setUp(screen)
        await click(screen.container, 'security-copy-codes')
        expect(writeText.mock.calls).toEqual([[CODES.map(formatBackupCode).join('\n')]])
    })

    it('says they are shown once and each works once', async () => {
        const screen = await render(NONE)
        await setUp(screen)
        expect(text(screen.container)).toContain(copy.securityBackupLead)
        expect(copy.securityBackupLead).toMatch(/only now/)
        expect(copy.securityBackupLead).toMatch(/works once/)
    })

    it('are not shown again by the overview or kept after the screen is left', async () => {
        const screen = await render(NONE)
        await setUp(screen)
        act(screen.unmount)
        expect(document.body.innerHTML).not.toContain(CODES[0])
        // Nor are they put anywhere that outlives the page.
        const kept = JSON.stringify([{ ...localStorage }, { ...sessionStorage }, location.href])
        expect(kept).not.toContain(CODES[0])
        expect(kept).not.toContain(KEY.secret)
    })
})

describe('proof before a change', () => {
    it('does not ask the client to remove until the person confirms, and not without the proof', async () => {
        const { container, client } = await render(APP)
        await click(container, 'security-remove')
        // The confirmation names what goes.
        expect(id(container, 'security-remove-body')?.textContent).toBe(copy.securityRemoveBodyLast)
        expect(copy.securityRemoveBodyLast).toMatch(/authenticator app and every backup code/)
        expect(client.removeAuthenticator).not.toHaveBeenCalled()

        const asked = challenge<void>(['password', 'code'], done(undefined))
        client.removeAuthenticator.mockResolvedValueOnce(asked)
        await click(container, 'security-remove-confirm')
        expect(client.removeAuthenticator).toHaveBeenCalledTimes(1)
        // Asked, not done: nothing has happened, and the screen did not answer for the person.
        expect(asked.confirm).not.toHaveBeenCalled()
        expect(id(container, 'confirm-identity-password')).not.toBeNull()
        expect(id(container, 'confirm-identity-code')).not.toBeNull()
        expect(document.activeElement).toBe(id(container, 'confirm-identity-password'))
        expect(client.read).not.toHaveBeenCalled()
    })

    it('says the other second factor stays when the person has one', async () => {
        const { container } = await render(secondFactorState({ authenticator: true, phone: true, backupCodes: true }))
        await click(container, 'security-remove')
        expect(id(container, 'security-remove-body')?.textContent).toBe(copy.securityRemoveBodyKeep)
    })

    it('takes the proof as typed, refuses a wrong one and asks again, then removes and reads again', async () => {
        const state = { current: APP }
        const { container, client, onChanged } = await render(APP, { state })
        const asked = challenge<void>(
            ['password', 'code'],
            { status: 'refused', reason: 'invalid-code' },
            done(undefined),
        )
        client.removeAuthenticator.mockResolvedValueOnce(asked)
        await click(container, 'security-remove')
        await click(container, 'security-remove-confirm')

        await type(container, 'confirm-identity-password', 'wrong password')
        await type(container, 'confirm-identity-code', ' 111 222 ')
        await submit(container)
        expect(asked.confirm.mock.calls).toEqual([
            [{ password: 'wrong password', code: '111222', kind: 'authenticator' }],
        ])
        expect(alertText(container)).toBe(copy.confirmIdentityError)
        // What was typed does not stay in the page, and the person is back at the first field.
        expect((id(container, 'confirm-identity-password') as HTMLInputElement).value).toBe('')
        expect((id(container, 'confirm-identity-code') as HTMLInputElement).value).toBe('')
        expect(document.activeElement).toBe(id(container, 'confirm-identity-password'))
        expect(onChanged).not.toHaveBeenCalled()

        state.current = NONE
        await type(container, 'confirm-identity-password', 'right password')
        await type(container, 'confirm-identity-code', '333444')
        await submit(container)
        expect(asked.confirm).toHaveBeenCalledTimes(2)
        expect(client.read).toHaveBeenCalled()
        expect(onChanged).toHaveBeenCalledTimes(1)
        expect(id(container, 'confirm-identity')).toBeNull()
        expect(id(container, 'security-notice')?.textContent).toBe(copy.securityRemoved)
        expect(id(container, 'security-authenticator-status')?.textContent).toBe(copy.securityAuthenticatorOff)
        expect(buttons(container)).toEqual([copy.securitySetUp])
    })

    it('asks a second time when the client does', async () => {
        const state = { current: APP }
        const { container, client } = await render(APP, { state })
        const second = challenge<void>(['password'], done(undefined))
        const first = challenge<void>(['code'], second as unknown as SecondFactorOutcome<void>)
        client.removeAuthenticator.mockResolvedValueOnce(first)
        await click(container, 'security-remove')
        await click(container, 'security-remove-confirm')
        expect(id(container, 'confirm-identity-password')).toBeNull()
        await type(container, 'confirm-identity-code', '123456')
        await submit(container)
        expect(first.confirm).toHaveBeenCalledTimes(1)
        // The new step is the new challenge: password only, fields empty, focus on its field.
        expect(id(container, 'confirm-identity-code')).toBeNull()
        expect(document.activeElement).toBe(id(container, 'confirm-identity-password'))
        await type(container, 'confirm-identity-password', 'a made-up password')
        await submit(container)
        expect(second.confirm.mock.calls).toEqual([[{ password: 'a made-up password' }]])
        expect(id(container, 'confirm-identity')).toBeNull()
    })

    it.each([
        ['too-many-attempts', copy.confirmIdentityTooManyAttempts],
        ['failed', copy.confirmIdentityFailed],
    ] as const)('says when the proof is refused: %s', async (reason, message) => {
        const { container, client } = await render(APP)
        const asked = challenge<void>(['code'], { status: 'refused', reason })
        client.removeAuthenticator.mockResolvedValueOnce(asked)
        await click(container, 'security-remove')
        await click(container, 'security-remove-confirm')
        await type(container, 'confirm-identity-code', '123456')
        await submit(container)
        expect(alertText(container)).toBe(message)
        expect(id(container, 'confirm-identity')).not.toBeNull()
    })

    it('takes a backup code in place of the app code, when the person switches', async () => {
        const { container, client } = await render(APP)
        const asked = challenge<void>(['code'], done(undefined))
        client.removeAuthenticator.mockResolvedValueOnce(asked)
        await click(container, 'security-remove')
        await click(container, 'security-remove-confirm')
        const authenticator = id(container, 'confirm-identity-code') as HTMLInputElement
        expect(authenticator.getAttribute('autocomplete')).toBe('one-time-code')
        await click(container, 'confirm-identity-switch')
        const backup = id(container, 'confirm-identity-code') as HTMLInputElement
        expect(backup.getAttribute('autocomplete')).toBe('off')
        expect(document.activeElement).toBe(backup)
        await type(container, 'confirm-identity-code', ' AAAAA-bbbbb ')
        await submit(container)
        expect(asked.confirm.mock.calls).toEqual([[{ code: 'aaaaabbbbb', kind: 'backup' }]])
    })

    it('asks a phone holder for the texted code before a set-up, then for a backup code when they switch', async () => {
        const { container, client } = await render(PHONE)
        const asked = challenge<AuthenticatorKey>(['phone-code', 'code'], done(KEY), done(KEY))
        client.startAuthenticator.mockResolvedValueOnce(asked)
        await click(container, 'security-set-up')
        expect(id(container, 'confirm-identity-phone-sent')?.textContent).toBe(copy.confirmIdentityPhoneSent)
        const texted = id(container, 'confirm-identity-code') as HTMLInputElement
        expect(container.querySelector(`label[for="${texted.id}"]`)?.textContent).toContain(copy.codeLabelPhone)
        expect(texted.getAttribute('autocomplete')).toBe('one-time-code')
        expect(id(container, 'confirm-identity-switch')?.textContent).toBe(copy.codeChoiceAuthenticator)
        await type(container, 'confirm-identity-code', '654 321')
        await submit(container)
        expect(asked.confirm.mock.calls).toEqual([[{ code: '654321', kind: 'phone' }]])
        expect(id(container, 'security-secret')?.textContent).toContain(KEY.secret)
    })

    it('cycles the code it asks for, and offers no switch when only a texted code is taken', async () => {
        const { container, client } = await render(PHONE)
        client.startAuthenticator.mockResolvedValueOnce(challenge<AuthenticatorKey>(['phone-code', 'code']))
        await click(container, 'security-set-up')
        await click(container, 'confirm-identity-switch')
        expect(id(container, 'confirm-identity-switch')?.textContent).toBe(copy.codeChoiceBackup)
        expect(id(container, 'confirm-identity-phone-sent')).toBeNull()
        await click(container, 'confirm-identity-switch')
        expect(id(container, 'confirm-identity-switch')?.textContent).toBe(copy.codeChoiceTextMessage)
        await click(container, 'confirm-identity-switch')
        expect(id(container, 'confirm-identity-phone-sent')).not.toBeNull()
        await click(container, 'confirm-identity-cancel')

        client.startAuthenticator.mockResolvedValueOnce(challenge<AuthenticatorKey>(['phone-code']))
        await click(container, 'security-set-up')
        expect(id(container, 'confirm-identity-code')).not.toBeNull()
        expect(id(container, 'confirm-identity-switch')).toBeNull()
    })

    it('calls confirm once however often the form is submitted while it answers', async () => {
        const { container, client } = await render(APP)
        const asked = challenge<void>(['code'])
        asked.confirm.mockReturnValue(new Promise(() => {}))
        client.removeAuthenticator.mockResolvedValueOnce(asked)
        await click(container, 'security-remove')
        await click(container, 'security-remove-confirm')
        await type(container, 'confirm-identity-code', '123456')
        // Both before React has rendered the first: only the screen's own hold stops the second.
        await act(async () => {
            const form = container.querySelector('form')!
            form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
            form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
        })
        expect(asked.confirm).toHaveBeenCalledTimes(1)
        // Cancel is held while a proof is being tried: an answer must never arrive for a flow the person left.
        expect((id(container, 'confirm-identity-cancel') as HTMLButtonElement).disabled).toBe(true)
    })

    it('does not send an empty proof', async () => {
        const { container, client } = await render(APP)
        const asked = challenge<void>(['password', 'code'])
        client.removeAuthenticator.mockResolvedValueOnce(asked)
        await click(container, 'security-remove')
        await click(container, 'security-remove-confirm')
        await type(container, 'confirm-identity-password', 'a made-up password')
        await submit(container)
        expect(asked.confirm).not.toHaveBeenCalled()
    })

    it('cancels the challenge and returns to the overview, changing nothing', async () => {
        const { container, client, onChanged } = await render(APP)
        const asked = challenge<void>(['code'])
        client.removeAuthenticator.mockResolvedValueOnce(asked)
        await click(container, 'security-remove')
        await click(container, 'security-remove-confirm')
        await click(container, 'confirm-identity-cancel')
        expect(asked.cancel).toHaveBeenCalledTimes(1)
        expect(asked.confirm).not.toHaveBeenCalled()
        expect(id(container, 'confirm-identity')).toBeNull()
        expect(buttons(container)).toEqual([copy.securityRemove, copy.securityNewBackupCodes])
        // The state is read again (a step cancelled may sit behind a change already made), but nothing is announced.
        expect(client.read).toHaveBeenCalledTimes(1)
        expect(onChanged).not.toHaveBeenCalled()
    })

    it('reads the state again when the person cancels a step the app was set up behind', async () => {
        const state = { current: NONE }
        const { container, client, onChanged } = await render(NONE, { state })
        // The app's code was taken, and what followed (new backup codes) asked for a proof the person then cancels.
        const asked = challenge<{ backupCodes: readonly string[] }>(['code'])
        client.confirmAuthenticator.mockResolvedValueOnce(asked)
        await click(container, 'security-set-up')
        await type(container, 'security-code', '123456')
        await submit(container)
        state.current = APP
        await click(container, 'confirm-identity-cancel')
        expect(asked.cancel).toHaveBeenCalledTimes(1)
        expect(client.read).toHaveBeenCalledTimes(1)
        expect(id(container, 'security-authenticator-status')?.textContent).toBe(copy.securityAuthenticatorOn)
        expect(buttons(container)).toEqual([copy.securityRemove, copy.securityNewBackupCodes])
        // The state is not what it was when the screen opened, so the caller hears of it.
        expect(onChanged).toHaveBeenCalledTimes(1)
    })

    it('cancels a challenge it is left holding', async () => {
        const screen = await render(APP)
        const asked = challenge<void>(['code'])
        screen.client.removeAuthenticator.mockResolvedValueOnce(asked)
        await click(screen.container, 'security-remove')
        await click(screen.container, 'security-remove-confirm')
        act(screen.unmount)
        expect(asked.cancel).toHaveBeenCalledTimes(1)
    })

    it('leaves the overview without a change when removing is refused at the start', async () => {
        const { container, client, onChanged } = await render(APP)
        client.removeAuthenticator.mockResolvedValueOnce({ status: 'refused', reason: 'too-many-attempts' })
        await click(container, 'security-remove')
        await click(container, 'security-remove-confirm')
        expect(alertText(container)).toBe(copy.securityTooManyAttempts)
        expect(buttons(container)).toEqual([copy.securityRemove, copy.securityNewBackupCodes])
        expect(onChanged).not.toHaveBeenCalled()
    })

    it('goes back from the removal question without calling the client', async () => {
        const { container, client } = await render(APP)
        await click(container, 'security-remove')
        await click(container, 'security-cancel')
        expect(client.removeAuthenticator).not.toHaveBeenCalled()
        expect(id(container, 'security-remove')).not.toBeNull()
    })
})

describe('a challenge the screen cannot keep', () => {
    const pendingChallenge = <T,>() => {
        let resolve!: (outcome: SecondFactorChallenge<T>) => void
        const promise = new Promise<SecondFactorChallenge<T>>((done) => (resolve = done))
        return { promise, resolve }
    }

    it('is cancelled when it arrives after the person has left', async () => {
        const screen = await render(APP)
        const late = pendingChallenge<void>()
        screen.client.removeAuthenticator.mockReturnValueOnce(late.promise)
        await click(screen.container, 'security-remove')
        await click(screen.container, 'security-remove-confirm')
        act(screen.unmount)
        const asked = challenge<void>(['code'])
        await act(async () => late.resolve(asked))
        expect(asked.cancel).toHaveBeenCalledTimes(1)
        expect(asked.confirm).not.toHaveBeenCalled()
    })

    it('is cancelled when it answers a proof after the person has left', async () => {
        const screen = await render(APP)
        const second = challenge<void>(['code'])
        const answer = pendingChallenge<void>()
        const first = challenge<void>(['code'])
        first.confirm.mockReturnValue(answer.promise)
        screen.client.removeAuthenticator.mockResolvedValueOnce(first)
        await click(screen.container, 'security-remove')
        await click(screen.container, 'security-remove-confirm')
        await type(screen.container, 'confirm-identity-code', '123456')
        await submit(screen.container)
        act(screen.unmount)
        await act(async () => answer.resolve(second))
        expect(first.cancel).toHaveBeenCalledTimes(1)
        expect(second.cancel).toHaveBeenCalledTimes(1)
    })

    it('does not strand the person when the client cannot cancel it', async () => {
        const { container, client } = await render(APP)
        const asked = challenge<void>(['code'])
        asked.cancel.mockImplementation(() => {
            throw new Error('already gone')
        })
        client.removeAuthenticator.mockResolvedValueOnce(asked)
        await click(container, 'security-remove')
        await click(container, 'security-remove-confirm')
        await click(container, 'confirm-identity-cancel')
        expect(id(container, 'confirm-identity')).toBeNull()
        expect(id(container, 'security-remove')).not.toBeNull()
    })

    it.each([[[]], [['webauthn']], [['password', 'webauthn']]] as const)(
        'is refused, and cancelled, when it asks for what the screen cannot collect: %j',
        async (needs) => {
            const { container, client } = await render(APP)
            const asked = challenge<void>(needs as unknown as readonly ('password' | 'code')[])
            client.removeAuthenticator.mockResolvedValueOnce(asked)
            await click(container, 'security-remove')
            await click(container, 'security-remove-confirm')
            expect(id(container, 'confirm-identity')).toBeNull()
            expect(alertText(container)).toBe(copy.securityActionFailed)
            expect(asked.cancel).toHaveBeenCalledTimes(1)
            expect(asked.confirm).not.toHaveBeenCalled()
        },
    )

    it("leaves a spent proof step, and drops the unusable challenge, when one follows the person's proof", async () => {
        const screen = await render(NONE)
        const { container, client } = screen
        const unusable = challenge<{ backupCodes: readonly string[] }>(['webauthn' as 'code'])
        const first = challenge<{ backupCodes: readonly string[] }>(['code'], unusable)
        client.confirmAuthenticator.mockResolvedValueOnce(first)
        await click(container, 'security-set-up')
        await type(container, 'security-code', '123456')
        await submit(container)
        await type(container, 'confirm-identity-code', '654321')
        await submit(container)
        expect(id(container, 'confirm-identity')).toBeNull()
        expect(alertText(container)).toBe(copy.securityActionFailed)
        expect(unusable.cancel).toHaveBeenCalledTimes(1)
        // Nothing is left to cancel, or to answer again, when the person goes.
        act(screen.unmount)
        expect(first.cancel).not.toHaveBeenCalled()
        expect(first.confirm).toHaveBeenCalledTimes(1)
    })
})

describe('what the overview shows after a change', () => {
    it('is the known result at once, before the client has been read again', async () => {
        const { container, client } = await render(APP)
        client.read.mockReturnValue(new Promise(() => {}))
        client.removeAuthenticator.mockResolvedValueOnce(challenge<void>(['code'], done(undefined)))
        await click(container, 'security-remove')
        await click(container, 'security-remove-confirm')
        await type(container, 'confirm-identity-code', '123456')
        await submit(container)
        expect(buttons(container)).toEqual([copy.securitySetUp])
        expect(id(container, 'security-authenticator-status')?.textContent).toBe(copy.securityAuthenticatorOff)
    })

    it('shows an app just set up at once, before the client has been read again', async () => {
        const screen = await render(NONE)
        screen.client.read.mockReturnValue(new Promise(() => {}))
        await setUp(screen)
        await act(async () => (screen.container.querySelector('input[type="checkbox"]') as HTMLInputElement).click())
        await click(screen.container, 'security-done')
        expect(id(screen.container, 'security-authenticator-status')?.textContent).toBe(copy.securityAuthenticatorOn)
        expect(buttons(screen.container)).toEqual([copy.securityRemove, copy.securityNewBackupCodes])
    })

    it('is the newest read, whichever answers last', async () => {
        const { container, client } = await render(APP)
        client.read.mockRejectedValueOnce(new Error('network down'))
        client.removeAuthenticator.mockResolvedValueOnce(challenge<void>(['code'], done(undefined)))
        await click(container, 'security-remove')
        await click(container, 'security-remove-confirm')
        await type(container, 'confirm-identity-code', '123456')
        await submit(container)
        expect(id(container, 'security-read-error')).not.toBeNull()
        let answerOld!: (value: SecondFactorState) => void
        let answerNew!: (value: SecondFactorState) => void
        client.read
            .mockReturnValueOnce(new Promise((resolve) => (answerOld = resolve)))
            .mockReturnValueOnce(new Promise((resolve) => (answerNew = resolve)))
        await click(container, 'security-retry')
        await click(container, 'security-retry')
        await act(async () => answerNew(NONE))
        await act(async () => answerOld(APP))
        expect(id(container, 'security-authenticator-status')?.textContent).toBe(copy.securityAuthenticatorOff)
    })
})

describe('under React StrictMode', () => {
    it('does not take focus on mount, and puts it on the first field of the proof step', async () => {
        const { container, client } = await render(APP, { strict: true })
        expect(document.activeElement).toBe(document.body)
        client.removeAuthenticator.mockResolvedValueOnce(challenge<void>(['password', 'code']))
        await click(container, 'security-remove')
        await click(container, 'security-remove-confirm')
        expect(document.activeElement).toBe(id(container, 'confirm-identity-password'))
    })
})

describe('new backup codes', () => {
    it('are shown only after the proof, and replace what the person had', async () => {
        const state = { current: APP }
        const { container, client, onChanged } = await render(APP, { state })
        const asked = challenge<{ backupCodes: readonly string[] }>(['code'], done({ backupCodes: CODES }))
        client.regenerateBackupCodes.mockResolvedValueOnce(asked)
        await click(container, 'security-new-codes')
        expect(client.regenerateBackupCodes).toHaveBeenCalledTimes(1)
        expect(id(container, 'security-backup-codes')).toBeNull()
        expect(text(container)).not.toContain(formatBackupCode(CODES[0]))

        await type(container, 'confirm-identity-code', '123456')
        await submit(container)
        expect(asked.confirm.mock.calls).toEqual([[{ code: '123456', kind: 'authenticator' }]])
        expect([...id(container, 'security-backup-codes')!.querySelectorAll('li')].map((li) => li.textContent)).toEqual(
            CODES.map(formatBackupCode),
        )
        expect(onChanged).not.toHaveBeenCalled()

        await act(async () => (container.querySelector('input[type="checkbox"]') as HTMLInputElement).click())
        await click(container, 'security-done')
        expect(text(container)).not.toContain(formatBackupCode(CODES[0]))
        expect(onChanged).toHaveBeenCalledTimes(1)
    })

    it('are never shown when the proof is refused', async () => {
        const { container, client } = await render(APP)
        client.regenerateBackupCodes.mockResolvedValueOnce(
            challenge<{ backupCodes: readonly string[] }>(['code'], { status: 'refused', reason: 'invalid-code' }),
        )
        await click(container, 'security-new-codes')
        await type(container, 'confirm-identity-code', '000000')
        await submit(container)
        expect(alertText(container)).toBe(copy.confirmIdentityError)
        expect(id(container, 'security-backup-codes')).toBeNull()
    })
})

describe('when the screen cannot read the state', () => {
    it('says so and offers to try again', async () => {
        const state = { current: APP }
        const { container, client } = await render(APP, { state })
        client.read.mockRejectedValueOnce(new Error('network down'))
        client.removeAuthenticator.mockResolvedValueOnce(challenge<void>(['code'], done(undefined)))
        await click(container, 'security-remove')
        await click(container, 'security-remove-confirm')
        await type(container, 'confirm-identity-code', '123456')
        state.current = NONE
        await submit(container)
        expect(id(container, 'security-read-error')?.textContent).toBe(copy.securityReadError)
        await click(container, 'security-retry')
        expect(id(container, 'security-read-error')).toBeNull()
        expect(id(container, 'security-authenticator-status')?.textContent).toBe(copy.securityAuthenticatorOff)
    })
})

describe('a person whose session lacks a required second factor', () => {
    const pendingOn = (signInAgain: () => void | Promise<boolean | void> = vi.fn()) => ({
        returnTo: '/en/dashboard',
        signInAgain,
    })

    it('says one is required and offers only set-up and sign-out while nothing is set up', async () => {
        const signInAgain = vi.fn()
        const { container } = await render(NONE, { extras: { pending: pendingOn(signInAgain) } })
        expect(id(container, 'security-pending-lead')?.textContent).toBe(copy.securityPendingLead)
        expect(buttons(container)).toEqual([copy.securitySetUp, copy.signOut])
        expect(id(container, 'security-continue')).toBeNull()
        await click(container, 'security-sign-out')
        expect(signInAgain).toHaveBeenCalledTimes(1)
    })

    it('keeps the way out away while backup codes are on screen, then asks to sign in again', async () => {
        const state = { current: NONE }
        const signInAgain = vi.fn()
        const screen = await render(NONE, { state, extras: { pending: pendingOn(signInAgain) } })
        const { container } = screen
        await click(container, 'security-set-up')
        expect(id(container, 'security-sign-out')).toBeNull()
        await type(container, 'security-code', '123456')
        state.current = APP
        await submit(container)
        expect(id(container, 'security-backup-codes')).not.toBeNull()
        expect(id(container, 'security-sign-in-again')).toBeNull()
        await act(async () => (container.querySelector('input[type="checkbox"]') as HTMLInputElement).click())
        await click(container, 'security-done')
        expect(screen.onChanged).toHaveBeenCalledTimes(1)
        // The server still says pending: a code now, or signing in again.
        await screen.rerender({ pending: pendingOn(signInAgain) })
        expect(text(container)).toContain(copy.securityPendingVerifyLead)
        expect(id(container, 'security-verify')).not.toBeNull()
        expect(id(container, 'security-continue')).toBeNull()
        await click(container, 'security-sign-in-again')
        expect(signInAgain).toHaveBeenCalledTimes(1)
    })

    it('takes a code from a person with an app, and offers Continue once the server counts the session', async () => {
        const signInAgain = vi.fn()
        const screen = await render(APP, { extras: { pending: pendingOn(signInAgain) } })
        const { container, client } = screen
        const step = challenge<void>(['code'], { status: 'refused', reason: 'invalid-code' }, done(undefined))
        client.verify.mockResolvedValueOnce(step)
        expect(buttons(container)).toEqual([
            copy.securityRemove,
            copy.securityNewBackupCodes,
            copy.securityPendingVerify,
            copy.securitySignInAgain,
        ])
        await click(container, 'security-verify')
        expect(client.verify).toHaveBeenCalledTimes(1)
        // The way out stays away while the step is open.
        expect(id(container, 'security-sign-in-again')).toBeNull()
        await type(container, 'confirm-identity-code', '000000')
        await submit(container)
        expect(alertText(container)).toBe(copy.confirmIdentityError)
        expect(screen.onChanged).not.toHaveBeenCalled()
        await type(container, 'confirm-identity-code', '123456')
        await submit(container)
        expect(step.confirm).toHaveBeenLastCalledWith({ code: '123456', kind: 'authenticator' })
        // The code was taken: the host asks the server again.
        expect(id(container, 'confirm-identity')).toBeNull()
        expect(screen.onChanged).toHaveBeenCalledTimes(1)
        await screen.rerender({})
        expect(id(container, 'security-continue')?.getAttribute('href')).toBe('/en/dashboard')
        expect(id(container, 'security-verify')).toBeNull()
        expect(id(container, 'security-sign-in-again')).toBeNull()
        expect(signInAgain).not.toHaveBeenCalled()
    })

    it('keeps signing in again when the server does not yet count a session that gave a code', async () => {
        const signInAgain = vi.fn()
        const screen = await render(APP, { extras: { pending: pendingOn(signInAgain) } })
        await click(screen.container, 'security-verify')
        await type(screen.container, 'confirm-identity-code', '123456')
        await submit(screen.container)
        expect(screen.onChanged).toHaveBeenCalledTimes(1)
        await screen.rerender({ pending: pendingOn(signInAgain) })
        expect(id(screen.container, 'security-continue')).toBeNull()
        // Says the code was taken, and offers only what can still help: signing in again.
        expect(id(screen.container, 'security-pending-finish')?.textContent).toBe(copy.securityPendingCodeTaken)
        expect(id(screen.container, 'security-verify')).toBeNull()
        expect(id(screen.container, 'security-sign-in-again')?.getAttribute('data-variant')).toBe('filled')
        await click(screen.container, 'security-sign-in-again')
        expect(signInAgain).toHaveBeenCalledTimes(1)
    })

    it('holds both ways on while a code is being asked for, and the code while signing out', async () => {
        const screen = await render(APP, { extras: { pending: pendingOn(() => new Promise<boolean>(() => {})) } })
        let answer: (outcome: SecondFactorChallenge<void>) => void = () => {}
        screen.client.verify.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
        await click(screen.container, 'security-verify')
        expect(id(screen.container, 'security-sign-in-again')?.hasAttribute('disabled')).toBe(true)
        expect(id(screen.container, 'security-verify')?.hasAttribute('disabled')).toBe(true)
        await act(async () => answer({ status: 'refused', reason: 'failed' }))
        await settleUi()
        expect(id(screen.container, 'security-sign-in-again')?.hasAttribute('disabled')).toBe(false)
        await click(screen.container, 'security-sign-in-again')
        expect(id(screen.container, 'security-verify')?.hasAttribute('disabled')).toBe(true)
    })

    it('says so when the code cannot be asked for, and changes nothing', async () => {
        const screen = await render(APP, { extras: { pending: pendingOn() } })
        screen.client.verify.mockResolvedValueOnce({ status: 'refused', reason: 'too-many-attempts' })
        await click(screen.container, 'security-verify')
        expect(alertText(screen.container)).toBe(copy.securityTooManyAttempts)
        expect(screen.onChanged).not.toHaveBeenCalled()
        expect(id(screen.container, 'security-sign-in-again')).not.toBeNull()
    })

    it('offers a person whose one factor is a phone only signing in again, since a code cannot be asked for', async () => {
        const { container, client } = await render(PHONE, { extras: { pending: pendingOn() } })
        expect(id(container, 'security-verify')).toBeNull()
        expect(text(container)).toContain(copy.securityPendingFinish)
        expect(id(container, 'security-sign-in-again')).not.toBeNull()
        expect(client.verify).not.toHaveBeenCalled()
    })

    it('offers Continue to where they were going once the server says they are no longer pending', async () => {
        const screen = await render(APP, { extras: { pending: pendingOn() } })
        await screen.rerender({ homeHref: '/en/dashboard' })
        const link = id(screen.container, 'security-continue')!
        expect(link.getAttribute('href')).toBe('/en/dashboard')
        expect(link.textContent).toBe(copy.securityContinue)
        expect(id(screen.container, 'security-pending-lead')).toBeNull()
        expect(id(screen.container, 'security-home')).toBeNull()
        expect(id(screen.container, 'security-sign-in-again')).toBeNull()
    })

    it.each([
        ['answers false', async () => false],
        ['rejects', async () => Promise.reject(new Error('offline'))],
    ])('says so and offers it again when the sign-out %s', async (_, signInAgain) => {
        const { container } = await render(APP, { extras: { pending: pendingOn(signInAgain) } })
        await click(container, 'security-sign-in-again')
        expect(alertText(container)).toBe(copy.refusedSignOutError)
        expect(id(container, 'security-sign-in-again')?.hasAttribute('data-loading')).toBe(false)
    })

    it('reads both from a host that can only provide them around it, a prop winning', async () => {
        const screen = await render(APP, { context: { pending: pendingOn(), homeHref: '/en' } })
        expect(id(screen.container, 'security-sign-in-again')).not.toBeNull()
        await screen.rerender({ homeHref: '/mine' }, { homeHref: '/theirs' })
        expect(id(screen.container, 'security-continue')).not.toBeNull()
        const signedIn = await render(APP, { extras: { homeHref: '/mine' }, context: { homeHref: '/theirs' } })
        expect(id(signedIn.container, 'security-home')?.getAttribute('href')).toBe('/mine')
    })

    it.each(['en', 'es'] as const)('has no accessibility violations (%s)', async (locale) => {
        const scan = async (container: HTMLElement) =>
            expect((await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })).violations).toEqual(
                [],
            )
        const none = await render(NONE, { locale, extras: { pending: pendingOn() } })
        await scan(none.container)
        // One screen at a time: a page has one main landmark.
        act(none.unmount)
        unmounts.pop()
        const enrolled = await render(APP, { locale, extras: { pending: pendingOn(async () => false) } })
        await click(enrolled.container, 'security-sign-in-again')
        await scan(enrolled.container)
        await enrolled.rerender({})
        await scan(enrolled.container)
    })
})

describe('accessibility', () => {
    it.each(['en', 'es'] as const)('has no violations in any state (%s)', async (locale) => {
        // Colour needs a layout engine, which a unit test does not have.
        const scan = async (container: HTMLElement) => {
            const result = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })
            expect(result.violations).toEqual([])
            return result
        }
        const state = { current: NONE }
        const screen = await render(NONE, { locale, state })
        const { container, client } = screen
        await scan(container)

        await click(container, 'security-set-up')
        expect((await scan(container)).passes.map(({ id: rule }) => rule)).toContain('label')
        client.confirmAuthenticator.mockResolvedValueOnce({ status: 'refused', reason: 'invalid-code' })
        await type(container, 'security-code', '000000')
        await submit(container)
        expect(alertText(container)).toBeTruthy()
        await scan(container)

        await type(container, 'security-code', '123456')
        state.current = APP
        await submit(container)
        await scan(container)
        await act(async () => (container.querySelector('input[type="checkbox"]') as HTMLInputElement).click())
        await click(container, 'security-done')
        await scan(container)

        await click(container, 'security-remove')
        await scan(container)
        client.removeAuthenticator.mockResolvedValueOnce(
            challenge<void>(['password', 'code'], { status: 'refused', reason: 'invalid-code' }),
        )
        await click(container, 'security-remove-confirm')
        await scan(container)
        await type(container, 'confirm-identity-password', 'a made-up password')
        await type(container, 'confirm-identity-code', '123456')
        await submit(container)
        expect(alertText(container)).toBeTruthy()
        await scan(container)
    })

    it('puts focus on the heading of the view it returns to', async () => {
        const { container } = await render(APP)
        await click(container, 'security-remove')
        expect(document.activeElement?.hasAttribute('data-view-heading')).toBe(true)
        await click(container, 'security-cancel')
        expect(document.activeElement?.hasAttribute('data-view-heading')).toBe(true)
        expect(document.activeElement?.tagName).toBe('H1')
    })
})

describe('inside an app page (embedded, headed by the app)', () => {
    const appHeading = () => document.getElementById('app-heading')

    it('renders no heading of its own and no landmark', async () => {
        const { container } = await render(APP, { appPage: true, extras: { headingId: 'app-heading' } })
        expect(container.querySelectorAll('h1')).toHaveLength(1)
        expect(container.querySelectorAll('main')).toHaveLength(1)
        expect(id(container, 'security-screen')?.tagName).toBe('DIV')
    })

    it("focuses the app's heading when a step returns to the overview, and a step's own heading in it", async () => {
        const { container } = await render(APP, { appPage: true, extras: { headingId: 'app-heading' } })
        await click(container, 'security-remove')
        expect(document.activeElement?.tagName).toBe('H2')
        expect(document.activeElement?.hasAttribute('data-view-heading')).toBe(true)
        await click(container, 'security-cancel')
        expect(document.activeElement).toBe(appHeading())
    })

    it("focuses the app's heading after Done on the backup codes", async () => {
        const state = { current: NONE }
        const screen = await render(NONE, { state, appPage: true, extras: { headingId: 'app-heading' } })
        state.current = APP
        await setUp(screen)
        await act(async () => (screen.container.querySelector('input[type="checkbox"]') as HTMLInputElement).click())
        await click(screen.container, 'security-done')
        expect(id(screen.container, 'security-backup-codes')).toBeNull()
        expect(document.activeElement).toBe(appHeading())
    })

    it('keeps its own h1, and focuses it, when embedded without headingId', async () => {
        const { container } = await render(APP, { extras: { embedded: true } })
        expect(container.querySelector('main')).toBeNull()
        await click(container, 'security-remove')
        await click(container, 'security-cancel')
        expect(document.activeElement?.tagName).toBe('H1')
        expect(container.contains(document.activeElement)).toBe(true)
    })

    it.each(['en', 'es'] as const)('has no accessibility violations (%s)', async (locale) => {
        const scan = async (container: HTMLElement) =>
            expect((await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })).violations).toEqual(
                [],
            )
        const screen = await render(APP, { locale, appPage: true, extras: { headingId: 'app-heading' } })
        await scan(screen.container)
        await click(screen.container, 'security-remove')
        await scan(screen.container)
        await screen.rerender({ headingId: 'app-heading', continueTo: '/en/tickets' })
        await click(screen.container, 'security-cancel')
        await scan(screen.container)
    })
})

describe('continueTo', () => {
    it('offers Continue to a signed-in person with no pending state, as a screen mounted after the step would', async () => {
        const { container } = await render(APP, { extras: { continueTo: '/en/tickets', homeHref: '/en/dashboard' } })
        const link = id(container, 'security-continue')!
        expect(link.getAttribute('href')).toBe('/en/tickets')
        expect(link.textContent).toBe(copy.securityContinue)
        expect(id(container, 'security-home')).toBeNull()
        // It cannot say this session passed a second factor: nothing here saw it do so.
        expect(text(container)).not.toContain(copy.securityPendingDone)
    })

    it('reads it from the context too, a prop winning', async () => {
        const fromContext = await render(APP, { context: { continueTo: '/en/a' } })
        expect(id(fromContext.container, 'security-continue')?.getAttribute('href')).toBe('/en/a')
        const both = await render(APP, { extras: { continueTo: '/en/b' }, context: { continueTo: '/en/a' } })
        expect(id(both.container, 'security-continue')?.getAttribute('href')).toBe('/en/b')
    })

    it('waits while the person is pending, and still offers it once the screen mounts again without pending', async () => {
        const pending = await render(APP, {
            extras: { continueTo: '/en/tickets', pending: { returnTo: '/en/tickets', signInAgain: () => {} } },
        })
        expect(id(pending.container, 'security-continue')).toBeNull()
        expect(id(pending.container, 'security-sign-in-again')).not.toBeNull()
        pending.unmount()
        unmounts.pop()
        // The frame appears around the page once the session counts: a new screen, which never saw `pending`.
        const framed = await render(APP, { appPage: true, extras: { continueTo: '/en/tickets' } })
        expect(id(framed.container, 'security-continue')?.getAttribute('href')).toBe('/en/tickets')
    })

    it('takes the focus to its heading when it mounts with the way on, as the screen it replaces held it', async () => {
        const own = await render(APP, { extras: { continueTo: '/en/tickets' } })
        expect(document.activeElement?.tagName).toBe('H1')
        expect(own.container.contains(document.activeElement)).toBe(true)
        own.unmount()
        unmounts.pop()
        await render(APP, { appPage: true, extras: { continueTo: '/en/tickets', headingId: 'app-heading' } })
        expect(document.activeElement).toBe(document.getElementById('app-heading'))
    })

    it('takes the focus once, and leaves it where the person puts it after', async () => {
        const screen = await render(APP, {
            appPage: true,
            extras: { continueTo: '/en/tickets', headingId: 'app-heading' },
        })
        expect(document.activeElement).toBe(document.getElementById('app-heading'))
        const onward = id(screen.container, 'security-continue')!
        onward.focus()
        await screen.rerender({ continueTo: '/en/tickets', headingId: 'app-heading', homeHref: '/en/dashboard' })
        // Its heading changes too (the app no longer heads it): still no second pull.
        await screen.rerender({ continueTo: '/en/elsewhere' })
        expect(document.activeElement).toBe(onward)
    })

    it('takes no focus on mount without the way on, or while the person is pending', async () => {
        ;(document.activeElement as HTMLElement | null)?.blur()
        const plain = await render(APP, { extras: { homeHref: '/en/dashboard' } })
        expect(document.activeElement).toBe(document.body)
        plain.unmount()
        unmounts.pop()
        await render(APP, {
            extras: { continueTo: '/en/tickets', pending: { returnTo: '/en/tickets', signInAgain: () => {} } },
        })
        expect(document.activeElement).toBe(document.body)
    })

    it("prefers where the pending person was going, held from this screen's own pending state", async () => {
        const screen = await render(APP, {
            extras: { pending: { returnTo: '/en/was-going', signInAgain: () => {} } },
        })
        await screen.rerender({ continueTo: '/en/elsewhere' })
        expect(id(screen.container, 'security-continue')?.getAttribute('href')).toBe('/en/was-going')
    })
})
