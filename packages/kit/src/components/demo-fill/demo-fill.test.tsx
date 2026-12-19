import { MantineProvider } from '@mantine/core'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import enFramework from '../../i18n/messages/en.json'
import esFramework from '../../i18n/messages/es.json'
import { AuthenticatorSetup } from '../auth/authenticator-setup'
import { ConfirmIdentityStep } from '../auth/confirm-identity-step'
import { SecondFactorStep } from '../auth/second-factor-step'
import { DemoFillProvider, type DemoFillSources } from './control'
import { DemoFill, type DemoSecret } from '../demo-fill'

/**
 * The demo fill: the slot each secret field renders (nothing without a simulated host), the control a host provides,
 * and each of SSSB's secret fields with it: the sign-in's code step, the confirm-identity step and the set-up.
 */
const copy = enFramework.shell

const unmounts: Array<() => void> = []
beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
})

async function render(node: ReactNode, sources: DemoFillSources | null, locale: 'en' | 'es' = 'en') {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () =>
        root.render(
            <NextIntlClientProvider locale={locale} messages={locale === 'en' ? enFramework : esFramework}>
                <MantineProvider>
                    {sources ? <DemoFillProvider sources={sources}>{node}</DemoFillProvider> : node}
                </MantineProvider>
            </NextIntlClientProvider>,
        ),
    )
    unmounts.push(() => {
        root.unmount()
        container.remove()
    })
    return container
}

const fillButton = (container: HTMLElement, kind: string) =>
    container.querySelector<HTMLButtonElement>(`[data-testid="demo-fill-${kind}"]`)
const press = (element: HTMLElement) => act(async () => element.click())
const named = (container: HTMLElement, name: string) =>
    container.querySelector<HTMLInputElement>(`input[name="${name}"]`)!

/** Sources that answer fixed values, recording what each was asked. */
function fixedSources(): { sources: DemoFillSources; asked: DemoSecret[] } {
    const asked: DemoSecret[] = []
    const answer = (value: string) => async (secret: DemoSecret) => {
        asked.push(secret)
        return value
    }
    return {
        asked,
        sources: {
            'authenticator-code': answer('123456'),
            'backup-code': answer('abcde12345'),
            'setup-code': answer('654321'),
        },
    }
}

describe('the slot', () => {
    it('renders nothing without a simulated host: a real build provides none', async () => {
        const onFill = vi.fn()
        const container = await render(<DemoFill secret={{ kind: 'authenticator-code' }} onFill={onFill} />, null)
        expect(container.querySelector('[data-demo-fill]')).toBeNull()
        expect(container.querySelector('button')).toBeNull()
    })

    it('renders nothing for a kind its host has no source for (a password, until the world gives people one)', async () => {
        const { sources } = fixedSources()
        const container = await render(<DemoFill secret={{ kind: 'password' }} onFill={vi.fn()} />, sources)
        expect(container.querySelector('[data-demo-fill]')).toBeNull()
    })
})

describe('the control', () => {
    it("is labelled as the demo's, in the reader's language, and names no panel", async () => {
        const { sources } = fixedSources()
        const en = await render(<DemoFill secret={{ kind: 'authenticator-code' }} onFill={vi.fn()} />, sources)
        expect(fillButton(en, 'authenticator-code')!.textContent).toBe(copy.demoFillAuthenticatorCode)
        const es = await render(<DemoFill secret={{ kind: 'backup-code' }} onFill={vi.fn()} />, sources, 'es')
        expect(fillButton(es, 'backup-code')!.textContent).toBe(esFramework.shell.demoFillBackupCode)
        const keys = Object.keys(copy).filter((name) => name.startsWith('demoFill')) as (keyof typeof copy)[]
        for (const catalog of [copy, esFramework.shell]) {
            for (const key of keys) {
                // Every button's label starts with the demo's name; no line of it names the panel.
                if (!['demoFillNothing', 'demoFillNoCodeYet'].includes(key)) expect(catalog[key]).toMatch(/^Demo: /)
                expect(catalog[key]).not.toMatch(/simulat|panel/i)
            }
        }
    })

    it('hands the value to onFill, and asks for the secret the field named', async () => {
        const { sources, asked } = fixedSources()
        const onFill = vi.fn()
        const container = await render(
            <DemoFill secret={{ kind: 'backup-code', person: 'ana' }} onFill={onFill} />,
            sources,
        )
        await press(fillButton(container, 'backup-code')!)
        expect(onFill.mock.calls).toEqual([['abcde12345']])
        expect(asked).toEqual([{ kind: 'backup-code', person: 'ana' }])
    })

    it('asks once for two presses that come before the answer', async () => {
        let answer: (value: string) => void = () => undefined
        const source = vi.fn(
            () =>
                new Promise<string>((resolve) => {
                    answer = resolve
                }),
        )
        const onFill = vi.fn()
        const container = await render(<DemoFill secret={{ kind: 'authenticator-code' }} onFill={onFill} />, {
            'authenticator-code': source,
        })
        const button = fillButton(container, 'authenticator-code')!
        await act(async () => {
            button.click()
            button.click()
        })
        await act(async () => answer('123456'))
        expect(source).toHaveBeenCalledTimes(1)
        expect(onFill.mock.calls).toEqual([['123456']])
    })

    it('says there is nothing to fill in when the source has none, or cannot answer', async () => {
        const onFill = vi.fn()
        const container = await render(<DemoFill secret={{ kind: 'authenticator-code' }} onFill={onFill} />, {
            'authenticator-code': async () => null,
            'backup-code': async () => {
                throw new Error('world down')
            },
        })
        await press(fillButton(container, 'authenticator-code')!)
        // An app's codes are good once each: none left means the next comes with the clock.
        expect(container.querySelector('[role="status"]')!.textContent).toBe(copy.demoFillNoCodeYet)
        expect(onFill).not.toHaveBeenCalled()

        const failing = await render(<DemoFill secret={{ kind: 'backup-code' }} onFill={onFill} />, {
            'backup-code': async () => {
                throw new Error('world down')
            },
        })
        await press(fillButton(failing, 'backup-code')!)
        expect(failing.querySelector('[role="status"]')!.textContent).toBe(copy.demoFillNothing)
        expect(onFill).not.toHaveBeenCalled()
    })

    it('drops an answer that comes after the field has gone', async () => {
        let answer: (value: string) => void = () => undefined
        const onFill = vi.fn()
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        const tree = (shown: boolean) => (
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider>
                    <DemoFillProvider
                        sources={{
                            'authenticator-code': () =>
                                new Promise<string>((resolve) => {
                                    answer = resolve
                                }),
                        }}
                    >
                        {shown ? <DemoFill secret={{ kind: 'authenticator-code' }} onFill={onFill} /> : null}
                    </DemoFillProvider>
                </MantineProvider>
            </NextIntlClientProvider>
        )
        await act(async () => root.render(tree(true)))
        await press(fillButton(container, 'authenticator-code')!)
        await act(async () => root.render(tree(false)))
        await act(async () => answer('123456'))
        expect(onFill).not.toHaveBeenCalled()
        act(() => root.unmount())
        container.remove()
    })
})

describe("the sign-in's code step", () => {
    const step = (factors: Parameters<typeof SecondFactorStep>[0]['factors'], person?: string) => (
        <SecondFactorStep
            factors={factors}
            person={person}
            onSend={async () => false}
            onVerify={async () => true}
            onBack={() => undefined}
        />
    )

    it('fills the authenticator code of the person being signed in, and a backup code once that is chosen', async () => {
        const { sources, asked } = fixedSources()
        const container = await render(step([{ kind: 'authenticator' }, { kind: 'backup' }], 'ana'), sources)
        await press(fillButton(container, 'authenticator-code')!)
        expect(named(container, 'code').value).toBe('123456')
        expect(document.activeElement).toBe(named(container, 'code'))

        await press(container.querySelector<HTMLButtonElement>('[data-testid="second-factor-choose-backup"]')!)
        expect(fillButton(container, 'authenticator-code')).toBeNull()
        await press(fillButton(container, 'backup-code')!)
        expect(named(container, 'code').value).toBe('abcde12345')
        expect(asked).toEqual([
            { kind: 'authenticator-code', person: 'ana' },
            { kind: 'backup-code', person: 'ana' },
        ])
    })

    it('offers no fill for a code the world does not send (a phone, an email)', async () => {
        const { sources } = fixedSources()
        const container = await render(step([{ kind: 'phone', destination: '+1*******99' }]), sources)
        expect(container.querySelector('[data-demo-fill]')).toBeNull()
    })

    it('shows no fill outside a simulated world', async () => {
        const container = await render(step([{ kind: 'authenticator' }]), null)
        expect(container.querySelector('[data-demo-fill]')).toBeNull()
    })
})

describe('the confirm-identity step', () => {
    const confirm = (needs: Parameters<typeof ConfirmIdentityStep>[0]['needs']) => (
        <ConfirmIdentityStep
            needs={needs}
            error={null}
            busy={false}
            onSubmit={async () => undefined}
            onCancel={() => undefined}
        />
    )

    it("fills the session's own code, and a backup code once that is chosen", async () => {
        const { sources, asked } = fixedSources()
        const container = await render(confirm(['code']), sources)
        await press(fillButton(container, 'authenticator-code')!)
        expect(named(container, 'code').value).toBe('123456')
        await press(container.querySelector<HTMLButtonElement>('[data-testid="confirm-identity-switch"]')!)
        await press(fillButton(container, 'backup-code')!)
        expect(named(container, 'code').value).toBe('abcde12345')
        // No person: the session's own.
        expect(asked).toEqual([{ kind: 'authenticator-code' }, { kind: 'backup-code' }])
    })

    it('fills a password where its host has a source for one, and offers none for a texted code', async () => {
        const container = await render(confirm(['password', 'phone-code']), {
            password: async () => 'correct horse',
        })
        await press(fillButton(container, 'password')!)
        expect(named(container, 'password').value).toBe('correct horse')
        expect(fillButton(container, 'authenticator-code')).toBeNull()
    })

    it('shows no fill outside a simulated world', async () => {
        const container = await render(confirm(['password', 'code']), null)
        expect(container.querySelector('[data-demo-fill]')).toBeNull()
    })
})

describe("the security screen's set-up", () => {
    const setUp = (
        <AuthenticatorSetup
            secretKey={{ secret: 'JBSWY3DPEHPK3PXP', uri: 'otpauth://totp/x?secret=JBSWY3DPEHPK3PXP' }}
            error={null}
            busy={false}
            onConfirm={async () => undefined}
            onCancel={() => undefined}
        />
    )

    it('fills the code the app shows for the secret being set up', async () => {
        const { sources, asked } = fixedSources()
        const container = await render(setUp, sources)
        await press(fillButton(container, 'setup-code')!)
        expect(named(container, 'code').value).toBe('654321')
        expect(asked).toEqual([{ kind: 'setup-code' }])
    })

    it('shows no fill outside a simulated world', async () => {
        const container = await render(setUp, null)
        expect(container.querySelector('[data-demo-fill]')).toBeNull()
    })
})
