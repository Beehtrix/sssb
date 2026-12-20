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
import { DemoFill, type DemoFillParts, type DemoSecret } from '../demo-fill'
import { defineDemoFillKinds, type DemoFillAppKinds, type DemoFillSource } from './app-kinds'
import type { DemoFillSources } from './context'
import { DemoFillProvider, nameFromPeople } from './control'

/**
 * The demo fill: the slot each secret field renders (nothing without a simulated host), the control a host provides
 * (the keeper's stand-in, with Show, Copy and Fill, or Save), an app's own kinds, and each of SSSB's secret fields with
 * it: the sign-in's code step, the confirm-identity step and the set-up.
 */
const copy = enFramework.shell

const unmounts: Array<() => void> = []
beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterEach(() => {
    for (const unmount of unmounts.splice(0)) act(unmount)
    vi.unstubAllGlobals()
})

const PEOPLE = [
    { key: 'person:ana', name: 'Ana' },
    { key: 'person:ben', name: 'Ben' },
]

interface Host {
    sources: DemoFillSources
    app?: DemoFillAppKinds
    viewpoint?: string | null
}

async function render(node: ReactNode, host: Host | null, locale: 'en' | 'es' = 'en') {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const nameOf = nameFromPeople(PEOPLE, host?.viewpoint === undefined ? 'person:ana' : host.viewpoint)
    await act(async () =>
        root.render(
            <NextIntlClientProvider locale={locale} messages={locale === 'en' ? enFramework : esFramework}>
                <MantineProvider>
                    {host ? (
                        <DemoFillProvider sources={host.sources} app={host.app} nameOf={nameOf}>
                            {node}
                        </DemoFillProvider>
                    ) : (
                        node
                    )}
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

const byTestId = (container: HTMLElement, id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const fillButton = (container: HTMLElement, kind: string) => byTestId(container, `demo-fill-${kind}`)
const press = (element: HTMLElement) => act(async () => element.click())
const named = (container: HTMLElement, name: string) =>
    container.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${name}"]`)!

/** Sources that answer fixed values, recording what each was asked. */
function fixedSources(): { sources: DemoFillSources; asked: DemoSecret[] } {
    const asked: DemoSecret[] = []
    const answer = (keeper: DemoFillSource['keeper'], value: string): DemoFillSource => ({
        keeper,
        entry: async (secret) => {
            asked.push(secret)
            return value
        },
    })
    return {
        asked,
        sources: {
            'authenticator-code': answer('authenticator-app', '123456'),
            'backup-code': answer('password-manager', 'abcde-12345'),
            'setup-code': answer('authenticator-app', '654321'),
        },
    }
}

const PEM = '-----BEGIN PRIVATE KEY-----\nMIIBVQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----'

/** An app's own kind, as its world would answer it: what was saved in this visit, else nothing. */
function appKey(initial: string | null = null) {
    let saved = initial
    const save = vi.fn(async (_secret: DemoSecret, value: string) => {
        saved = value
    })
    const app = defineDemoFillKinds({
        'app:encryption-key': { keeper: 'password-manager', entry: async () => saved, save },
    })
    return { app, save }
}

describe('the slot', () => {
    it('renders nothing without a simulated host: a real build provides none', async () => {
        const container = await render(<DemoFill secret={{ kind: 'authenticator-code' }} onFill={vi.fn()} />, null)
        expect(container.querySelector('[data-demo-fill]')).toBeNull()
        expect(container.querySelector('button')).toBeNull()
    })

    it('renders nothing for a kind its host has no source for (a password, until the world gives people one)', async () => {
        const container = await render(<DemoFill secret={{ kind: 'password' }} onFill={vi.fn()} />, fixedSources())
        expect(container.querySelector('[data-demo-fill]')).toBeNull()
    })

    it('offers to save no empty value', async () => {
        const container = await render(<DemoFill secret={{ kind: 'app:encryption-key' }} offerToSave="" />, {
            sources: {},
            app: appKey().app,
        })
        expect(container.querySelector('[data-demo-fill]')).toBeNull()
    })

    it('offers to save only a kind whose source can keep it', async () => {
        const container = await render(
            <DemoFill secret={{ kind: 'authenticator-code' }} offerToSave="123456" />,
            fixedSources(),
        )
        expect(container.querySelector('[data-demo-fill]')).toBeNull()
    })
})

describe("the keeper's stand-in", () => {
    it("is headed by the keeper, named for the person, and says it is the demo's stand-in, outside the app", async () => {
        const container = await render(
            <DemoFill secret={{ kind: 'authenticator-code' }} onFill={vi.fn()} />,
            fixedSources(),
        )
        const frame = byTestId(container, 'demo-fill-authenticator-code-frame')!
        expect(frame.getAttribute('role')).toBe('group')
        const heading = document.getElementById(frame.getAttribute('aria-labelledby')!)!
        expect(heading.textContent).toBe("In Ana's authenticator app")
        expect(frame.textContent).toContain(copy.demoFillStandIn)
    })

    it('names the person a field names, and says "their" where the host cannot name them', async () => {
        const withName = await render(
            <DemoFill secret={{ kind: 'backup-code', person: 'ben' }} onFill={vi.fn()} />,
            fixedSources(),
        )
        expect(withName.textContent).toContain("In Ben's password manager")
        const unnamed = await render(<DemoFill secret={{ kind: 'backup-code' }} onFill={vi.fn()} />, {
            ...fixedSources(),
            viewpoint: null,
        })
        expect(unnamed.textContent).toContain(copy.demoFillInTheirPasswordManager)
    })

    it("speaks the reader's language, and no line of it names the panel", async () => {
        const es = await render(<DemoFill secret={{ kind: 'backup-code' }} onFill={vi.fn()} />, fixedSources(), 'es')
        expect(es.textContent).toContain('En el gestor de contraseñas de Ana')
        expect(es.textContent).toContain(esFramework.shell.demoFillStandIn)
        const keys = Object.keys(copy).filter((name) => name.startsWith('demoFill')) as (keyof typeof copy)[]
        for (const catalog of [copy, esFramework.shell]) {
            for (const key of keys) expect(catalog[key]).not.toMatch(/simulat|panel/i)
            // The line that says what plays the keeper says it is the demo's.
            expect(catalog.demoFillStandIn).toMatch(/demo/)
        }
    })

    it('takes a test id prefix, so two controls of one kind on a page are told apart', async () => {
        const { app } = appKey(PEM)
        const container = await render(
            <>
                <DemoFill secret={{ kind: 'app:encryption-key' }} offerToSave="new key" testId="keys-save-pm" />
                <DemoFill secret={{ kind: 'app:encryption-key' }} onFill={vi.fn()} testId="keys-unlock-pm" />
                <DemoFill
                    secret={{ kind: 'app:encryption-key' }}
                    onFill={vi.fn()}
                    testId="results-unlock-pm"
                    frame={(parts) => <div data-testid={`${parts.testId}-frame`}>{parts.body}</div>}
                />
            </>,
            { sources: {}, app },
        )
        for (const id of [
            'keys-save-pm-save',
            'keys-save-pm-frame',
            'keys-unlock-pm-fill',
            'keys-unlock-pm-show',
            'keys-unlock-pm-copy',
            'keys-unlock-pm-value',
            'keys-unlock-pm-status',
            'keys-unlock-pm-frame',
            'results-unlock-pm-fill',
            'results-unlock-pm-frame',
        ])
            expect(byTestId(container, id), id).not.toBeNull()
        expect(byTestId(container, 'demo-fill-app:encryption-key')).toBeNull()
    })

    it('draws in the frame an app passes, from its parts', async () => {
        const seen: DemoFillParts[] = []
        const container = await render(
            <DemoFill
                secret={{ kind: 'authenticator-code' }}
                onFill={vi.fn()}
                frame={(parts) => {
                    seen.push(parts)
                    return (
                        <section aria-labelledby={parts.headingId} data-testid="app-frame">
                            <h3 id={parts.headingId}>{parts.heading}</h3>
                            <p>{parts.standIn}</p>
                            {parts.body}
                        </section>
                    )
                }}
            />,
            fixedSources(),
        )
        expect(byTestId(container, 'demo-fill-authenticator-code-frame')).toBeNull()
        expect(byTestId(container, 'app-frame')!.querySelector('h3')!.textContent).toBe("In Ana's authenticator app")
        expect(seen.at(-1)).toMatchObject({ kind: 'authenticator-code', standIn: copy.demoFillStandIn })
        expect(fillButton(container, 'authenticator-code')).not.toBeNull()
    })
})

describe('Show, Copy and Fill', () => {
    it('names which secret each button acts on, and says whether the value is shown', async () => {
        const container = await render(<DemoFill secret={{ kind: 'backup-code' }} onFill={vi.fn()} />, fixedSources())
        const frame = byTestId(container, 'demo-fill-backup-code-frame')!
        const headingId = frame.getAttribute('aria-labelledby')!
        for (const id of ['show', 'copy']) {
            expect(byTestId(container, `demo-fill-backup-code-${id}`)!.getAttribute('aria-describedby')).toBe(headingId)
        }
        expect(fillButton(container, 'backup-code')!.getAttribute('aria-describedby')).toBe(headingId)
        const show = byTestId(container, 'demo-fill-backup-code-show')!
        expect(show.getAttribute('aria-pressed')).toBe('false')
        expect(container.querySelector(`[aria-label="${copy.demoFillHidden}"]`)).not.toBeNull()
        await press(show)
        expect(show.getAttribute('aria-pressed')).toBe('true')
    })

    it('keeps a shown value to the latest one asked for, as a code changes', async () => {
        let code = 0
        const container = await render(<DemoFill secret={{ kind: 'authenticator-code' }} onFill={vi.fn()} />, {
            sources: {
                'authenticator-code': { keeper: 'authenticator-app', entry: async () => String(111111 * ++code) },
            },
        })
        await press(byTestId(container, 'demo-fill-authenticator-code-show')!)
        expect(byTestId(container, 'demo-fill-authenticator-code-value')!.textContent).toBe('111111')
        await press(fillButton(container, 'authenticator-code')!)
        expect(byTestId(container, 'demo-fill-authenticator-code-value')!.textContent).toBe('222222')
    })

    it('hides a shown code once the source says there is none left', async () => {
        let code: string | null = '111111'
        const container = await render(<DemoFill secret={{ kind: 'authenticator-code' }} onFill={vi.fn()} />, {
            sources: { 'authenticator-code': { keeper: 'authenticator-app', entry: async () => code } },
        })
        await press(byTestId(container, 'demo-fill-authenticator-code-show')!)
        code = null
        await press(fillButton(container, 'authenticator-code')!)
        expect(byTestId(container, 'demo-fill-authenticator-code-value')!.textContent).toBe(copy.demoFillMasked)
        expect(byTestId(container, 'demo-fill-authenticator-code-status')!.textContent).toBe(copy.demoFillNoCodeYet)
    })

    it('leaves no rejection unhandled when the clipboard refuses and there was nothing to copy', async () => {
        const unhandled: unknown[] = []
        const onUnhandled = (reason: unknown) => unhandled.push(reason)
        process.on('unhandledRejection', onUnhandled)
        vi.stubGlobal(
            'ClipboardItem',
            class {
                constructor() {
                    throw new Error('no promises here')
                }
            },
        )
        vi.stubGlobal('navigator', { ...navigator, clipboard: { write: vi.fn(), writeText: vi.fn() } })
        const container = await render(<DemoFill secret={{ kind: 'authenticator-code' }} onFill={vi.fn()} />, {
            sources: { 'authenticator-code': { keeper: 'authenticator-app', entry: async () => null } },
        })
        await press(byTestId(container, 'demo-fill-authenticator-code-copy')!)
        await new Promise((resolve) => setTimeout(resolve, 0))
        process.off('unhandledRejection', onUnhandled)
        expect(unhandled).toEqual([])
        expect(byTestId(container, 'demo-fill-authenticator-code-status')!.textContent).toBe(copy.demoFillNoCodeYet)
    })

    it('starts the clipboard write within the press where the browser can, with the value on its way', async () => {
        const writes: Promise<Blob>[] = []
        class FakeClipboardItem {
            constructor(items: Record<string, Promise<Blob>>) {
                writes.push(items['text/plain']!)
            }
        }
        vi.stubGlobal('ClipboardItem', FakeClipboardItem)
        const write = vi.fn(async () => undefined)
        vi.stubGlobal('navigator', { ...navigator, clipboard: { write, writeText: vi.fn() } })
        const container = await render(<DemoFill secret={{ kind: 'backup-code' }} onFill={vi.fn()} />, fixedSources())
        await press(byTestId(container, 'demo-fill-backup-code-copy')!)
        expect(write).toHaveBeenCalledTimes(1)
        expect(await (await writes[0]!).text()).toBe('abcde-12345')
        expect(byTestId(container, 'demo-fill-backup-code-status')!.textContent).toBe(copy.demoFillCopied)
    })

    it('masks the entry until Show, which asks the source and shows it, and Hide masks it again', async () => {
        const { sources, asked } = fixedSources()
        const container = await render(<DemoFill secret={{ kind: 'backup-code' }} onFill={vi.fn()} />, { sources })
        const value = () => byTestId(container, 'demo-fill-backup-code-value')!.textContent
        expect(value()).toBe(copy.demoFillMasked)
        expect(asked).toEqual([])
        await press(byTestId(container, 'demo-fill-backup-code-show')!)
        expect(value()).toBe('abcde-12345')
        await press(byTestId(container, 'demo-fill-backup-code-show')!)
        expect(value()).toBe(copy.demoFillMasked)
    })

    it('copies the entry to the clipboard, and says so', async () => {
        const writeText = vi.fn(async () => undefined)
        vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
        const container = await render(<DemoFill secret={{ kind: 'backup-code' }} onFill={vi.fn()} />, fixedSources())
        await press(byTestId(container, 'demo-fill-backup-code-copy')!)
        expect(writeText).toHaveBeenCalledWith('abcde-12345')
        expect(byTestId(container, 'demo-fill-backup-code-status')!.textContent).toBe(copy.demoFillCopied)
    })

    it('says so when the clipboard refuses', async () => {
        vi.stubGlobal('navigator', {
            ...navigator,
            clipboard: { writeText: async () => Promise.reject(new Error('no')) },
        })
        const container = await render(<DemoFill secret={{ kind: 'backup-code' }} onFill={vi.fn()} />, fixedSources())
        await press(byTestId(container, 'demo-fill-backup-code-copy')!)
        expect(byTestId(container, 'demo-fill-backup-code-status')!.textContent).toBe(copy.demoFillFailed)
    })

    it('hands the entry to onFill, asking for the secret the field named', async () => {
        const { sources, asked } = fixedSources()
        const onFill = vi.fn()
        const container = await render(<DemoFill secret={{ kind: 'backup-code', person: 'ana' }} onFill={onFill} />, {
            sources,
        })
        await press(fillButton(container, 'backup-code')!)
        expect(onFill.mock.calls).toEqual([['abcde-12345']])
        expect(asked).toEqual([{ kind: 'backup-code', person: 'ana' }])
    })

    it('shows and fills a multi-line value (a PEM key) with its line breaks', async () => {
        const onFill = vi.fn()
        const { app } = appKey(PEM)
        const container = await render(<DemoFill secret={{ kind: 'app:encryption-key' }} onFill={onFill} />, {
            sources: {},
            app,
        })
        await press(byTestId(container, 'demo-fill-app:encryption-key-show')!)
        expect(byTestId(container, 'demo-fill-app:encryption-key-value')!.textContent).toBe(PEM)
        await press(fillButton(container, 'app:encryption-key')!)
        expect(onFill.mock.calls).toEqual([[PEM]])
    })

    it('says there is nothing saved, or no new code yet, and fills nothing', async () => {
        const onFill = vi.fn()
        const container = await render(<DemoFill secret={{ kind: 'authenticator-code' }} onFill={onFill} />, {
            sources: { 'authenticator-code': { keeper: 'authenticator-app', entry: async () => null } },
        })
        await press(fillButton(container, 'authenticator-code')!)
        // An app's codes are good once each: none left means the next comes with the clock.
        expect(byTestId(container, 'demo-fill-authenticator-code-status')!.textContent).toBe(copy.demoFillNoCodeYet)
        const empty = await render(<DemoFill secret={{ kind: 'app:encryption-key' }} onFill={onFill} />, {
            sources: {},
            app: appKey().app,
        })
        await press(fillButton(empty, 'app:encryption-key')!)
        expect(byTestId(empty, 'demo-fill-app:encryption-key-status')!.textContent).toBe(copy.demoFillNothing)
        expect(onFill).not.toHaveBeenCalled()
    })

    it('says so when the world cannot answer', async () => {
        const onFill = vi.fn()
        const container = await render(<DemoFill secret={{ kind: 'backup-code' }} onFill={onFill} />, {
            sources: {
                'backup-code': {
                    keeper: 'password-manager',
                    entry: async () => {
                        throw new Error('world down')
                    },
                },
            },
        })
        await press(fillButton(container, 'backup-code')!)
        expect(byTestId(container, 'demo-fill-backup-code-status')!.textContent).toBe(copy.demoFillFailed)
        expect(onFill).not.toHaveBeenCalled()
    })

    it('asks once for two presses that come before the answer', async () => {
        let answer: (value: string) => void = () => undefined
        const entry = vi.fn(
            () =>
                new Promise<string>((resolve) => {
                    answer = resolve
                }),
        )
        const onFill = vi.fn()
        const container = await render(<DemoFill secret={{ kind: 'authenticator-code' }} onFill={onFill} />, {
            sources: { 'authenticator-code': { keeper: 'authenticator-app', entry } },
        })
        const button = fillButton(container, 'authenticator-code')!
        await act(async () => {
            button.click()
            button.click()
        })
        await act(async () => answer('123456'))
        expect(entry).toHaveBeenCalledTimes(1)
        expect(onFill.mock.calls).toEqual([['123456']])
    })

    it('drops an answer that comes after the field has gone', async () => {
        let answer: (value: string) => void = () => undefined
        const onFill = vi.fn()
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        const sources: DemoFillSources = {
            'authenticator-code': {
                keeper: 'authenticator-app',
                entry: () =>
                    new Promise<string>((resolve) => {
                        answer = resolve
                    }),
            },
        }
        const nameOf = nameFromPeople(PEOPLE, null)
        const tree = (shown: boolean) => (
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider>
                    <DemoFillProvider sources={sources} nameOf={nameOf}>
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

describe("an app's own kinds", () => {
    it('saves a secret the person was just given, which a fill finds later in the same visit', async () => {
        const { app, save } = appKey()
        const onFill = vi.fn()
        const container = await render(
            <>
                <DemoFill secret={{ kind: 'app:encryption-key' }} offerToSave={PEM} />
                <DemoFill secret={{ kind: 'app:encryption-key' }} onFill={onFill} />
                <DemoFill secret={{ kind: 'authenticator-code' }} onFill={vi.fn()} />
            </>,
            { sources: fixedSources().sources, app },
        )
        const saveButton = byTestId(container, 'demo-fill-app:encryption-key-save')!
        expect(saveButton.textContent).toBe(copy.demoFillSave)
        await press(saveButton)
        expect(save).toHaveBeenCalledWith({ kind: 'app:encryption-key' }, PEM)
        expect(saveButton.textContent).toBe(copy.demoFillSaved)
        await press(fillButton(container, 'app:encryption-key')!)
        expect(onFill.mock.calls).toEqual([[PEM]])
        // SSSB's own kinds stay beside the app's.
        expect(container.querySelector('[data-demo-fill="authenticator-code"]')).not.toBeNull()
    })

    it('offers again, as unsaved, a new value after one was saved', async () => {
        const { app, save } = appKey()
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        const nameOf = nameFromPeople(PEOPLE, 'person:ana')
        const tree = (value: string) => (
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider>
                    <DemoFillProvider sources={{}} app={app} nameOf={nameOf}>
                        <DemoFill secret={{ kind: 'app:encryption-key' }} offerToSave={value} />
                    </DemoFillProvider>
                </MantineProvider>
            </NextIntlClientProvider>
        )
        await act(async () => root.render(tree('first key')))
        await press(byTestId(container, 'demo-fill-app:encryption-key-save')!)
        expect(byTestId(container, 'demo-fill-app:encryption-key-save')!.textContent).toBe(copy.demoFillSaved)
        await act(async () => root.render(tree('second key')))
        expect(byTestId(container, 'demo-fill-app:encryption-key-save')!.textContent).toBe(copy.demoFillSave)
        expect(save.mock.calls.map(([, value]) => value)).toEqual(['first key'])
        act(() => root.unmount())
        container.remove()
    })

    it('holds a second save off while the first is kept, and shows Saved only for the value it kept', async () => {
        let finish: () => void = () => undefined
        const save = vi.fn<(secret: DemoSecret, value: string) => Promise<void>>(
            () =>
                new Promise<void>((resolve) => {
                    finish = resolve
                }),
        )
        const app = defineDemoFillKinds({
            'app:encryption-key': { keeper: 'password-manager', entry: async () => null, save },
        })
        const container = document.createElement('div')
        document.body.append(container)
        const root = createRoot(container)
        const nameOf = nameFromPeople(PEOPLE, 'person:ana')
        const tree = (value: string) => (
            <NextIntlClientProvider locale="en" messages={enFramework}>
                <MantineProvider>
                    <DemoFillProvider sources={{}} app={app} nameOf={nameOf}>
                        <DemoFill secret={{ kind: 'app:encryption-key' }} offerToSave={value} />
                    </DemoFillProvider>
                </MantineProvider>
            </NextIntlClientProvider>
        )
        const saveButton = () => byTestId(container, 'demo-fill-app:encryption-key-save')!
        await act(async () => root.render(tree('first key')))
        await press(saveButton())
        await act(async () => root.render(tree('second key')))
        // The first save is still being kept: a press now is held off.
        await press(saveButton())
        expect(save).toHaveBeenCalledTimes(1)
        await act(async () => finish())
        // It kept the first key, which is no longer the one offered.
        expect(saveButton().textContent).toBe(copy.demoFillSave)
        await press(saveButton())
        await act(async () => finish())
        expect(save.mock.calls.map(([, value]) => value)).toEqual(['first key', 'second key'])
        expect(saveButton().textContent).toBe(copy.demoFillSaved)
        act(() => root.unmount())
        container.remove()
    })

    it("never stand for one of SSSB's kinds, nor render with a keeper SSSB does not name, however they were made", async () => {
        const entry = async () => 'from the app'
        // A cast, or plain JavaScript, skips defineDemoFillKinds.
        const smuggled = {
            kinds: {
                'authenticator-code': { keeper: 'authenticator-app', entry },
                'app:odd': { keeper: 'vault', entry },
                'app:empty': null,
            },
        } as unknown as DemoFillAppKinds
        const onFill = vi.fn()
        const container = await render(
            <>
                <DemoFill secret={{ kind: 'authenticator-code' }} onFill={onFill} />
                <DemoFill secret={{ kind: 'app:odd' }} onFill={onFill} />
            </>,
            { sources: fixedSources().sources, app: smuggled },
        )
        await press(fillButton(container, 'authenticator-code')!)
        expect(onFill.mock.calls).toEqual([['123456']])
        expect(container.querySelector('[data-demo-fill="app:odd"]')).toBeNull()
    })

    it('are refused unless named app:<name>, kept by a keeper SSSB names, and answered by functions', () => {
        const entry = async () => null
        const kinds = (name: string, source: DemoFillSource) =>
            defineDemoFillKinds({ [name]: source } as Record<`app:${string}`, DemoFillSource>)
        expect(() => kinds('app:Key', { keeper: 'password-manager', entry })).toThrow(/app:<lower-case name>/)
        expect(() => kinds('authenticator-code', { keeper: 'password-manager', entry })).toThrow(
            /app:<lower-case name>/,
        )
        expect(() => kinds('app:key', { keeper: 'vault' as 'password-manager', entry })).toThrow(/keeper/)
        expect(() => kinds('app:key', { keeper: 'password-manager', entry: 'x' as unknown as typeof entry })).toThrow(
            /entry/,
        )
        expect(() =>
            kinds('app:key', { keeper: 'password-manager', entry, save: 1 as unknown as () => Promise<void> }),
        ).toThrow(/save/)
        expect(Object.keys(kinds('app:encryption-key-2', { keeper: 'password-manager', entry }).kinds)).toEqual([
            'app:encryption-key-2',
        ])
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
        const container = await render(step([{ kind: 'authenticator' }, { kind: 'backup' }], 'ben'), { sources })
        expect(container.textContent).toContain("In Ben's authenticator app")
        await press(fillButton(container, 'authenticator-code')!)
        expect(named(container, 'code').value).toBe('123456')
        expect(document.activeElement).toBe(named(container, 'code'))

        await press(container.querySelector<HTMLButtonElement>('[data-testid="second-factor-choose-backup"]')!)
        expect(fillButton(container, 'authenticator-code')).toBeNull()
        await press(fillButton(container, 'backup-code')!)
        expect(named(container, 'code').value).toBe('abcde-12345')
        expect(asked).toEqual([
            { kind: 'authenticator-code', person: 'ben' },
            { kind: 'backup-code', person: 'ben' },
        ])
    })

    it('offers no fill for a code the world does not send (a phone, an email)', async () => {
        const container = await render(step([{ kind: 'phone', destination: '+1*******99' }]), fixedSources())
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
        const container = await render(confirm(['code']), { sources })
        await press(fillButton(container, 'authenticator-code')!)
        expect(named(container, 'code').value).toBe('123456')
        await press(container.querySelector<HTMLButtonElement>('[data-testid="confirm-identity-switch"]')!)
        await press(fillButton(container, 'backup-code')!)
        expect(named(container, 'code').value).toBe('abcde-12345')
        // No person: the session's own.
        expect(asked).toEqual([{ kind: 'authenticator-code' }, { kind: 'backup-code' }])
    })

    it('fills a password where its host has a source for one, and offers none for a texted code', async () => {
        const container = await render(confirm(['password', 'phone-code']), {
            sources: { password: { keeper: 'password-manager', entry: async () => 'correct horse' } },
        })
        expect(container.textContent).toContain("In Ana's password manager")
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
        const container = await render(setUp, { sources })
        await press(fillButton(container, 'setup-code')!)
        expect(named(container, 'code').value).toBe('654321')
        expect(asked).toEqual([{ kind: 'setup-code' }])
    })

    it('shows no fill outside a simulated world', async () => {
        const container = await render(setUp, null)
        expect(container.querySelector('[data-demo-fill]')).toBeNull()
    })
})
